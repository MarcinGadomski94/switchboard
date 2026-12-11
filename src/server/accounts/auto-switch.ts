import path from 'node:path';
import { type AccountPreference, type LimitHit, type LimitStrictness, type SwitchDecision, type SwitchTrigger, clock, decideAccountSwitch, exhaustedUntil, firstProfileWithAllowance, hasAllowance, parseLimitError, sessionProfileId } from '../../core/accounts.ts';
import { type SingleAccountHint, hintCue } from '../../core/account-hint.ts';
import { CLI_LABELS, type CliProviderId } from '../../core/cli-providers.ts';
import { LOW_CREDITS_PCT, creditsInUse, creditsLeftPct, creditsMoneyText, creditsResetDay } from '../../core/credits.ts';
import type { SessionEvent } from '../../core/api.ts';
import type { CliStatusService } from '../cli/status.ts';
import type { SessionRecord } from '../db/repos/sessions.ts';
import type { Store } from '../db/store.ts';
import type { SystemItemService } from '../inbox/system-items.ts';
import type { SessionSupervisor } from '../supervisor/supervisor.ts';
import type { AccountService } from './service.ts';

/** Options of {@link AutoSwitcher}. */
export interface AutoSwitcherOptions {
  readonly store: Store;
  readonly supervisor: SessionSupervisor;
  readonly accounts: AccountService;
  /** Where exports of a switch go (`<dataDir>/handovers`). */
  readonly dataDir: string;
  /** Inbox items for "every account is spent" and a failed switch. */
  readonly systemItems?: Pick<SystemItemService, 'accountNotice'> & Partial<Pick<SystemItemService, 'creditNotice'>>;
  /** CLIs' status (a "switch to another CLI" rule checks the target can be chosen). */
  readonly clis?: Pick<CliStatusService, 'refusal'>;
  readonly now?: () => number;
  /**
   * D138: a session's chosen account (its Project's, else the overall choice; `AccountChoice.preference`):
   * the switcher's preferred target, and the divider says so when the session leaves it. Absent: none.
   */
  readonly preference?: (session: SessionRecord) => Promise<AccountPreference>;
  /**
   * D142: this machine's "can't switch accounts" hint of a CLI (one usable account here, more on a
   * paired machine; `AccountHint.hintFor`), for the cue in the out-of-usage / could-not-switch items.
   */
  readonly hint?: (cli: CliProviderId) => Promise<SingleAccountHint | null>;
  /** Gap between the periodic threshold / reset checks (default 30 s). */
  readonly intervalMs?: number;
  readonly onError?: (error: unknown) => void;
  readonly log?: (line: string) => void;
}

/** The text of a failed turn's result event (its text, errors and label). */
function resultText(event: SessionEvent): string | null {
  const payload = event.payload as { type?: string; isError?: boolean; text?: string | null; errors?: string[] } | null;
  if (!payload || payload.type !== 'result' || payload.isError !== true) return null;
  return [payload.text, ...(payload.errors ?? []), event.label].filter((part): part is string => typeof part === 'string' && part !== '').join(' · ');
}

/**
 * D63 (`docs/accounts.md` → *Rules*): switches sessions to another account of their
 * CLI when a usage limit is hit. Two triggers feed the pure decision
 * (`core/accounts.ts` → `decideAccountSwitch`): the CLI's own **limit error** (a
 * failed turn's result, read as it arrives), and a periodic check of the **thresholds**
 * and of **resets** ("switch back to the first account"). Every switch goes through
 * `SessionSupervisor.switchAccount` (a divider in the chat); a failed one, and
 * "every account is spent", raise an Inbox item. No loops: a profile known to be
 * spent is never a target until its reset, and the periodic switches keep a cooldown.
 */
export class AutoSwitcher {
  readonly #o: AutoSwitcherOptions;
  readonly #busy = new Set<string>();
  #timer: NodeJS.Timeout | undefined;
  #off: (() => void) | null = null;
  #ticking: Promise<void> | null = null;
  readonly #pending = new Set<Promise<unknown>>();

  constructor(options: AutoSwitcherOptions) {
    this.#o = options;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  #error(error: unknown): void {
    (this.#o.onError ?? ((e) => console.error('switchboard accounts:', e)))(error);
  }

  /** Starts listening to the supervisor's events and the periodic checks. */
  start(): void {
    if (this.#off) return;
    this.#off = this.#o.supervisor.on('event', ({ sessionId, event, profileId }) => {
      const text = resultText(event);
      if (text === null) return;
      const run = this.onFailedTurn(sessionId, text, profileId).catch((error: unknown) => this.#error(error));
      this.#pending.add(run);
      void run.finally(() => this.#pending.delete(run));
    });
    this.#timer = setInterval(() => void this.tick().catch((error: unknown) => this.#error(error)), this.#o.intervalMs ?? 30_000);
    this.#timer.unref();
  }

  /** Stops listening and waits for a switch in progress. */
  async stop(): Promise<void> {
    this.#off?.();
    this.#off = null;
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#ticking?.catch(() => undefined);
    await Promise.allSettled([...this.#pending]);
  }

  /**
   * A turn of the session failed with `text`: a usage limit of its account switches it. `ranOn` = the
   * account the failing CLI process was started with (the supervisor's event says it). When the session
   * is on another account by now (it was switched while the old process still reported), only that
   * account is marked spent and the session stays where it is: before (2026-12-11), the late error of the
   * account it left marked the account it moved to spent, until the first one's reset.
   */
  async onFailedTurn(sessionId: string, text: string, ranOn?: string): Promise<void> {
    const session = await this.#o.store.sessions.get(sessionId);
    if (!session || session.hooked || session.closedAt !== null) return;
    const hit = parseLimitError(text, session.provider as LimitStrictness, new Date(this.#now()));
    if (!hit) return;
    if (ranOn !== undefined && ranOn !== sessionProfileId(session)) {
      await this.#markLeft(session.provider, ranOn, hit);
      return;
    }
    await this.#decide(sessionId, { kind: 'limit', hit });
  }

  /** The account a session already left hit its limit (a late error of its old process): mark it, move nothing. */
  async #markLeft(cli: CliProviderId, profileId: string, hit: LimitHit): Promise<void> {
    const accounts = this.#o.accounts;
    // As `#decide`: a single login is never marked (accounts are dormant until a CLI has a second one).
    const enabled = (await this.#o.store.profiles.list(cli)).filter((p) => p.enabled);
    if (enabled.length < 2 || !enabled.some((p) => p.id === profileId)) return;
    const usage = (await accounts.snapshots(cli, { keep: profileId })).find((p) => p.id === profileId)?.usage ?? null;
    await accounts.markExhausted({ profileId, until: exhaustedUntil(hit, usage, this.#now()), window: hit.window, text: hit.text });
  }

  /** One periodic check of every live session: thresholds, then resets. Overlapping calls share the run. */
  tick(): Promise<void> {
    this.#ticking ??= this.#tick().finally(() => {
      this.#ticking = null;
    });
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    // D103: the credit notices do not depend on automatic switching being on.
    await this.#watchCredits().catch((error: unknown) => this.#error(error));
    // D103: messages held while new turns paused go out once an account has allowance (also with switching off: then nothing pauses).
    await this.releaseHeld().catch((error: unknown) => this.#error(error));
    const settings = await this.#o.accounts.settings();
    if (!settings.enabled) return;
    for (const live of this.#o.supervisor.liveSessions()) {
      if (!settings.perCli[live.provider]) continue;
      await this.#decide(live.id, { kind: 'threshold' }, live.idle);
      if (settings.afterReset === 'back-to-first') await this.#decide(live.id, { kind: 'reset' }, live.idle);
    }
  }

  /**
   * D103 (`docs/accounts.md` → *Credits*): one Inbox item (and so the devices'
   * push, D73) when an account starts paying from credits, once per time it does
   * (keyed by the account and the reset that ends it), and one when its credits
   * left fall below {@link LOW_CREDITS_PCT} % of the limit (once per credit period).
   * Accounts of this machine and, merged by identity (D98), their newest readings
   * from paired machines.
   */
  async #watchCredits(): Promise<void> {
    const items = this.#o.systemItems;
    if (!items?.creditNotice) return;
    const now = this.#now();
    for (const profile of await this.#o.accounts.list({ check: false })) {
      const credits = profile.usage?.credits;
      if (!profile.enabled || profile.cli !== 'claude' || !credits) continue;
      const key = profile.identity ?? profile.id;
      const money = creditsMoneyText(credits);
      if (creditsInUse(credits, now) && credits.until) {
        // Minutes only: the two readings carry the same reset with different sub-second parts.
        await items.creditNotice({
          kind: 'account-credits',
          title: `${profile.name} is using credits`,
          detail: `${profile.name} is past its plan limit, so its requests are paid from credits until ${clock(credits.until, new Date(now))}${money ? ` (${money})` : ''}. Switchboard moves its sessions to an account with allowance as soon as one has it (Settings → Accounts).`,
          dedupe: `credits:${key}:${credits.until.slice(0, 16)}`,
          // D192: an account bound to a profile: only that profile's Inbox shows it.
          profileId: profile.id,
        });
      }
      const pct = creditsLeftPct(credits);
      if (pct !== null && pct < LOW_CREDITS_PCT) {
        const period = credits.resetsAt?.slice(0, 10) ?? new Date(now).toISOString().slice(0, 7);
        await items.creditNotice({
          kind: 'account-credits-low',
          title: `${profile.name}: credits running low`,
          detail: `${money ?? 'Less than 20 % of the credit limit is left'}${credits.resetsAt ? `; the credits reset on ${creditsResetDay(credits.resetsAt)}` : ''}.`,
          dedupe: `credits-low:${key}:${period}`,
          profileId: profile.id,
        });
      }
    }
  }

  /**
   * D103 (`docs/accounts.md` → *Credits*): every session with messages held for an
   * account with allowance (`queued: "credits"`), once new turns no longer pause
   * (an account reset, here or by a paired machine's reading; or the setting
   * changed): an unpinned session on an account without allowance first switches to
   * the first one that has it ("moved off credits: Private has allowance again"),
   * then its held messages go out in order on that account.
   */
  async releaseHeld(): Promise<void> {
    const { supervisor, accounts, store } = this.#o;
    for (const sessionId of await supervisor.heldSessionIds()) {
      const session = await store.sessions.get(sessionId);
      if (!session || session.closedAt !== null || !session.attached || session.hooked) continue;
      if (await accounts.creditsPause(session.provider)) continue;
      if (this.#busy.has(sessionId)) continue;
      this.#busy.add(sessionId);
      try {
        const settings = await accounts.settings();
        const now = this.#now();
        if (settings.enabled && settings.perCli[session.provider] && !session.profilePinned) {
          // D192: only accounts the session's profile may use (and the one it is on).
          const profiles = await accounts.snapshots(session.provider, { check: true, userProfile: session.userProfileId ?? 'default', keep: sessionProfileId(session) });
          const current = profiles.find((p) => p.id === sessionProfileId(session));
          const target = current && !hasAllowance(current, settings, 'hard', now) ? firstProfileWithAllowance(profiles, settings, now, current.id) : null;
          if (target) {
            await supervisor.switchAccount(sessionId, target.id, { reason: `moved off credits: ${target.name} has allowance again`, handoverDir: path.join(this.#o.dataDir, 'handovers') });
          }
        }
        const sent = await supervisor.sendHeld(sessionId);
        if (sent > 0) (this.#o.log ?? ((line: string) => console.info(`switchboard accounts: ${line}`)))(`${sessionId}: ${sent} held message(s) sent`);
      } finally {
        this.#busy.delete(sessionId);
      }
    }
  }

  /** Decides for one session and carries the decision out (a no-op while one runs for it). */
  async #decide(sessionId: string, trigger: SwitchTrigger, idle = true): Promise<void> {
    if (this.#busy.has(sessionId)) return;
    this.#busy.add(sessionId);
    try {
      const session = await this.#o.store.sessions.get(sessionId);
      if (!session || session.hooked || session.closedAt !== null || !session.attached) return;
      const accounts = this.#o.accounts;
      const now = this.#now();
      const settings = await accounts.settings();
      // Accounts are dormant until a CLI has a second one (or "switch to another CLI" is the rule): a single login is never touched.
      const enabled = (await this.#o.store.profiles.list(session.provider)).filter((p) => p.enabled).length;
      if (enabled < 2 && !(trigger.kind === 'limit' && settings.exhausted.action === 'switch-cli')) {
        // D142: nothing to switch to here, but a paired machine has more: one item says where (no mark, no switch).
        if (trigger.kind === 'limit') await this.#dormantCue(session, trigger.hit.text, trigger.hit.resetsAt);
        return;
      }
      const decision = decideAccountSwitch({
        settings,
        cli: session.provider,
        trigger,
        // Each profile's sign-in is read first (cached 60 s): a signed-out account is never a target.
        // D192: only accounts the session's profile may use (and the one it is on, which may be another profile's by now).
        profiles: await accounts.snapshots(session.provider, { check: true, userProfile: session.userProfileId ?? 'default', keep: sessionProfileId(session) }),
        currentId: sessionProfileId(session),
        pinned: session.profilePinned,
        idle,
        lastSwitchAt: this.#o.supervisor.lastAccountSwitch(sessionId),
        now,
        // D138: the chosen account (a pin is `pinned` above, never a preference here).
        preferredId: await this.#preferred(session),
      });
      if (decision.mark) await accounts.markExhausted(decision.mark);
      await this.#carryOut(sessionId, session.provider, trigger, decision);
    } finally {
      this.#busy.delete(sessionId);
    }
  }

  /** D142: the cue of `cli`'s hint (" 1 more account is signed in on Mac — add it here."), `''` when it does not hold. */
  async #cue(cli: CliProviderId): Promise<string> {
    const hint = await this.#o.hint?.(cli).catch(() => null);
    return hint ? ` ${hintCue(hint)}.` : '';
  }

  /**
   * D142: a session on a CLI with a single enabled account hit its limit (D63 *Dormant*: no mark, no
   * switch). When a paired machine has another account of that CLI, the "every account is out of
   * usage" item says so; otherwise nothing, as before.
   */
  async #dormantCue(session: SessionRecord, text: string, resetsAt: string | null): Promise<void> {
    const settings = await this.#o.accounts.settings();
    if (!settings.enabled || !settings.perCli[session.provider]) return;
    const cue = await this.#cue(session.provider);
    if (cue === '') return;
    const name = session.title ?? session.id;
    await this.#o.systemItems?.accountNotice({
      kind: 'account-exhausted',
      sessionId: session.id,
      title: `Every ${CLI_LABELS[session.provider]} account is out of usage`,
      detail: `${name}: ${text}.${cue}`,
      dedupe: `account-exhausted:${session.id}:${resetsAt ?? text}`,
    });
  }

  async #preferred(session: SessionRecord): Promise<string | null> {
    if (!this.#o.preference || session.profilePinned) return null;
    const pref = await this.#o.preference(session).catch(() => null);
    return pref && pref.source !== 'pinned' ? pref.profileId : null;
  }

  async #carryOut(sessionId: string, cli: 'claude' | 'codex' | 'opencode', trigger: SwitchTrigger, decision: SwitchDecision): Promise<void> {
    const handoverDir = path.join(this.#o.dataDir, 'handovers');
    const log = this.#o.log ?? ((line: string) => console.info(`switchboard accounts: ${line}`));
    const notice = async (kind: 'account-exhausted' | 'account-switch-failed', title: string, detail: string): Promise<void> => {
      // D142: when a paired machine has another account of this CLI that this machine lacks, the item says so.
      const cue = await this.#cue(cli);
      await this.#o.systemItems?.accountNotice({ kind, sessionId, title, detail: `${detail}${cue}`, dedupe: `${kind}:${sessionId}:${decision.mark?.until ?? decision.reason}` });
    };
    const name = (await this.#o.store.sessions.get(sessionId))?.title ?? sessionId;
    switch (decision.action) {
      case 'none':
        if (decision.mark && decision.reason.includes('pinned')) {
          log(`${sessionId} hit a usage limit but is pinned to its account`);
          await notice('account-exhausted', `${name} hit its usage limit`, `The session is pinned to its account, so Switchboard did not switch it (${decision.mark.text ?? 'usage limit'}). Switch its account from the session header, or unpin it.`);
        }
        return;
      case 'switch':
        try {
          await this.#o.supervisor.switchAccount(sessionId, decision.to as string, { reason: decision.reason, handoverDir, ...(trigger.kind === 'limit' ? { interrupted: true } : {}), ...(decision.label ? { label: decision.label } : {}) });
          log(`${sessionId} switched account (${decision.reason})`);
        } catch (error) {
          this.#error(error);
          await notice('account-switch-failed', `Could not switch the account of ${name}`, `${error instanceof Error ? error.message : String(error)} (${decision.reason}).`);
        }
        return;
      case 'switch-cli': {
        const to = decision.toCli as 'claude' | 'codex' | 'opencode';
        const refusal = await this.#o.clis?.refusal(to);
        if (refusal) {
          await notice('account-exhausted', `Every ${CLI_LABELS[cli]} account is out of usage`, `${name} could not move to ${CLI_LABELS[to]}: ${refusal}.`);
          return;
        }
        try {
          await this.#o.supervisor.switchProvider(sessionId, to, { capacity: { ok: false, reason: decision.reason }, handoverDir });
          log(`${sessionId} handed over to ${to} (${decision.reason})`);
        } catch (error) {
          this.#error(error);
          await notice('account-switch-failed', `Could not hand ${name} over to ${CLI_LABELS[to]}`, error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case 'exhausted':
        log(`${sessionId}: ${decision.reason}`);
        await notice('account-exhausted', `Every ${CLI_LABELS[cli]} account is out of usage`, `${name}: ${decision.reason}. ${decision.mark?.until ? `The first one is usable again at ${decision.mark.until}.` : ''}`.trim());
        return;
    }
  }
}
