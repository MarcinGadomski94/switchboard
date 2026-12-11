import { ACCOUNT_BINDINGS_KEY, type AccountBoundTo, type BindingProfile, accountOwner, accountUsableBy, identityOwnerOf, readLocalBindings } from '../../core/account-bindings.ts';
import { USER_PROFILE_ACCOUNTS_SETTING } from '../../core/user-profiles.ts';
import { currentProfileForCreate, currentProfileScope } from '../user-profiles/context.ts';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  type AccountActionKind,
  type AccountProfile,
  type AccountSettings,
  ACCOUNT_BLOCKED_KEY,
  ACCOUNT_SETTINGS_KEY,
  type ProfileNeedsYou,
  readAccountBlocks,
  type ExhaustedMark,
  type LimitWindow,
  type ProfileSignIn,
  type ProfileSnapshot,
  type ProfileUsage,
  cleanProfileName,
  creditsPause,
  defaultProfileId,
  overallChoiceOf,
  pickProfileForNewSession,
  readAccountSettings,
} from '../../core/accounts.ts';
import { CLI_LABELS, CLI_PROVIDERS, type CliProviderId, isCliProviderId } from '../../core/cli-providers.ts';
import { accountCredits } from '../../core/credits.ts';
import { ACCOUNT_IDENTITIES_KEY, type PeerAccounts, type PeerOnlyAccount, type RemoteCopy, accountIdentity, newestUsage, spentAcross } from '../../core/shared-accounts.ts';
import type { ProfileRecord } from '../db/repos/profiles.ts';
import type { Store } from '../db/store.ts';
import { type RunResult, runCommand, succeeded } from '../exec.ts';
import { childEnv } from '../supervisor/argv.ts';
import type { CliRegistry } from '../cli/registry.ts';
import type { ProviderUsage } from '../cli/bridge-common.ts';
import { claudeSignIn, codexSignIn, opencodeSignIn } from '../cli/status.ts';
import { defaultDir, shareSettings } from './share.ts';

/** A refusal with an API status. */
export class AccountError extends Error {
  override name = 'AccountError';
  readonly status: number;
  readonly code: string;
  readonly field: string | null;
  constructor(status: number, code: string, message: string, field: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

/** Options of {@link AccountService}. */
export interface AccountServiceOptions {
  readonly store: Store;
  /** Profiles' folders live under `<dataDir>/profiles/<cli>/<id>` (mode 0700). */
  readonly dataDir: string;
  readonly registry: CliRegistry;
  /** The base environment of the children (default `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  /** Time limit of one status check (ms, default 20 s). */
  readonly timeoutMs?: number;
}

const TTL_MS = 60_000;

interface Checked {
  readonly at: number;
  readonly signIn: ProfileSignIn;
  readonly account: string | null;
}

/** D98: a change of this machine's accounts the paired machines should hear about. */
export type LocalAccountChange =
  | { readonly kind: 'name'; readonly profileId: string; readonly name: string }
  | { readonly kind: 'order'; readonly cli: CliProviderId }
  | { readonly kind: 'spent' }
  /** A profile was added, removed, enabled / disabled or its account changed. */
  | { readonly kind: 'list' };

/**
 * D98 (`docs/accounts.md` → *Shared across paired machines*): what the paired
 * machines' accounts tell this machine's (`SharedAccounts`).
 */
export interface SharedAccountsSource {
  /** Every copy of `identity` on the paired machines: the connected ones' and the last known of the others. */
  copies(identity: string): readonly RemoteCopy[];
  /** Each paired machine's accounts as last known (`online` = connected now). */
  peers(): Promise<readonly PeerAccounts[]>;
  /** This machine's name (the label of its own accounts once others are shown). */
  selfName(): Promise<string>;
  /** Records and sends a local change (never throws). */
  changed(change: LocalAccountChange): Promise<void>;
}

/**
 * D192 (`docs/accounts.md` → *Accounts bound to a profile*): the Switchboard profiles the accounts
 * are bound to (the profiles service; set once it exists).
 */
export interface AccountBindingSource {
  /**
   * One consistent read: every profile with its bound identities (removed ones `live: false`) and
   * `liveOf` (a live profile itself, a merged-away one's live survivor, else `null`).
   */
  snapshot(): Promise<{ readonly profiles: readonly BindingProfile[]; readonly liveOf: (profileId: string) => string | null }>;
  /** A live profile's name (`null`: none). */
  nameOf(profileId: string): Promise<string | null>;
  /** Binds identity `identity` to profile `to` (`null`: Everyone), synced with the profiles. */
  bindIdentity(identity: string, to: string | null): Promise<void>;
  /** Whether profile `profileId` is an admin (D173; absent: no). */
  isAdmin?(profileId: string): Promise<boolean>;
  /** A profile's peer-link id (D172; absent: the id itself). */
  linkOf?(profileId: string): string;
  /** A profile id as paired computer `machineId` sent it → this computer's id (D172; absent: the id itself). */
  fromRemote?(machineId: string, profileId: string): string;
}

/** D192 review: the bindings this computer keeps for accounts that forgot their identity (signed out): `{ <account id>: <profile id> }`. */
const ACCOUNT_KEPT_BINDINGS_KEY = 'accounts.keptBindings';

/** The environment variable that points each CLI at a profile's folder. */
export const PROFILE_ENV: Readonly<Record<CliProviderId, string>> = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', opencode: 'XDG_DATA_HOME' };

function quote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * D63 (`docs/accounts.md`): the account profiles of each CLI: their folders, the
 * environment a process of a profile gets, their sign-in status (the CLI's own
 * status command, never a credential file), their usage and which are spent, and
 * the rules (`accounts.settings`). The switching itself is the supervisor's
 * (`switchAccount`) driven by `AutoSwitcher`.
 */
export class AccountService {
  readonly #options: AccountServiceOptions;
  readonly #checks = new Map<string, Checked>();
  readonly #providerUsage = new Map<string, ProviderUsage>();
  /** D98: each profile's last known identity (setting `accounts.identities`), loaded on first use. */
  #identities: Map<string, { readonly identity: string; readonly account: string | null }> | null = null;
  #shared: SharedAccountsSource | null = null;
  #bindings: AccountBindingSource | null = null;

  constructor(options: AccountServiceOptions) {
    this.#options = options;
  }

  /** D98: the paired machines' accounts (set once the peer service exists). */
  useShared(shared: SharedAccountsSource | null): void {
    this.#shared = shared;
  }

  /** D192: the profiles accounts may be bound to (set once the profiles service exists). */
  useBindings(bindings: AccountBindingSource | null): void {
    this.#bindings = bindings;
  }

  /** D98: the paired machines' accounts, `null` when not shared. */
  get shared(): SharedAccountsSource | null {
    return this.#shared;
  }

  async #identityMap(): Promise<Map<string, { readonly identity: string; readonly account: string | null }>> {
    if (this.#identities) return this.#identities;
    const stored = await this.#store.settings.get(ACCOUNT_IDENTITIES_KEY);
    const map = new Map<string, { identity: string; account: string | null }>();
    if (typeof stored === 'object' && stored !== null && !Array.isArray(stored)) {
      for (const [id, value] of Object.entries(stored as Record<string, unknown>)) {
        const v = value as { identity?: unknown; account?: unknown } | null;
        if (v && typeof v.identity === 'string') map.set(id, { identity: v.identity, account: typeof v.account === 'string' ? v.account : null });
      }
    }
    this.#identities ??= map;
    return this.#identities;
  }

  async #saveIdentities(): Promise<void> {
    const map = await this.#identityMap();
    await this.#store.settings.set(ACCOUNT_IDENTITIES_KEY, Object.fromEntries(map));
  }

  /** D98: the identity of the account a profile was last seen signed in to (`null` = unknown / signed out / never merged). */
  async identityOf(id: string): Promise<string | null> {
    return (await this.#identityMap()).get(id)?.identity ?? null;
  }

  /** D98: remembers what a status check said about the profile's account (a sign-out forgets it; an unknown answer keeps it). */
  async #rememberIdentity(id: string, cli: CliProviderId, signIn: ProfileSignIn, account: string | null): Promise<void> {
    const map = await this.#identityMap();
    const before = map.get(id);
    if (signIn === 'signed-out') {
      if (!before) return;
      // D192 review: its binding by identity stays its owner's (kept on this computer).
      await this.#keepOwnerLocally(id, before.identity).catch(() => undefined);
      map.delete(id);
    } else if (signIn === 'signed-in') {
      const identity = accountIdentity(cli, account);
      if (identity === null) {
        if (account === null || !before) return;
        await this.#keepOwnerLocally(id, before.identity).catch(() => undefined);
        map.delete(id);
      } else {
        if (before?.identity === identity && before.account === account) return;
        map.set(id, { identity, account });
        // D192: bound on this computer before its identity was known: now bound by identity (synced).
        await this.#moveLocalBinding(id, identity).catch(() => undefined);
      }
    } else {
      return;
    }
    await this.#saveIdentities();
    await this.#changed({ kind: 'list' });
  }

  /** D98: the copies of a profile's account on paired machines. */
  async #copies(id: string): Promise<{ readonly identity: string | null; readonly copies: readonly RemoteCopy[] }> {
    const identity = await this.identityOf(id);
    return { identity, copies: identity !== null && this.#shared ? this.#shared.copies(identity) : [] };
  }

  async #changed(change: LocalAccountChange): Promise<void> {
    await this.#shared?.changed(change).catch(() => undefined);
    this.#localChanged();
  }

  readonly #listeners = new Set<() => void>();

  /** D142: `listener` runs after a local change of the accounts or of the rules (the "can't switch" hint looks again). */
  onLocalChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #localChanged(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        // A listener's own problem: never the change's.
      }
    }
  }

  get #store(): Store {
    return this.#options.store;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  get #baseEnv(): NodeJS.ProcessEnv {
    return this.#options.env ?? process.env;
  }

  // ── settings ────────────────────────────────────────────────────────────────

  async settings(): Promise<AccountSettings> {
    return readAccountSettings(await this.#store.settings.get(ACCOUNT_SETTINGS_KEY));
  }

  /**
   * Merges a (partial) settings object over the stored one; each field is read defensively.
   * D138: `choice` (per CLI, `null` = Automatic) is merged per CLI and checked (an enabled
   * profile of that CLI); an older client's `newSessions` alone sets the choice from its rule.
   * Moving the running sessions is `AccountChoice.setOverall`'s (`PUT /api/accounts/choice`).
   */
  async setSettings(patch: unknown): Promise<AccountSettings> {
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new AccountError(422, 'invalid', 'the body must be a settings object');
    const current = await this.settings();
    const p = patch as Record<string, Record<string, unknown> | unknown>;
    let choice: Record<string, string> = { ...current.choice };
    if (p['choice'] !== undefined) {
      const given = p['choice'];
      if (typeof given !== 'object' || given === null || Array.isArray(given)) throw new AccountError(422, 'invalid', 'choice is an object of CLI → account id (or null for Automatic)', 'choice');
      for (const [cli, id] of Object.entries(given as Record<string, unknown>)) {
        if (!isCliProviderId(cli)) continue;
        if (id === null || id === '') delete choice[cli];
        else if (typeof id === 'string') choice[cli] = await this.#chosenProfile(cli, id);
        else throw new AccountError(422, 'invalid', 'an account id or null', 'choice');
      }
    } else if (p['newSessions'] !== undefined) {
      // An older client: its "New sessions start on" rule is the choice now.
      const ns = { ...current.newSessions, ...((p['newSessions'] as object) ?? {}) } as { rule?: unknown; fixed?: unknown };
      choice = {};
      if (ns.rule === 'fixed' && typeof ns.fixed === 'object' && ns.fixed !== null) {
        for (const [cli, id] of Object.entries(ns.fixed as Record<string, unknown>)) if (isCliProviderId(cli) && typeof id === 'string' && id !== '') choice[cli] = id;
      }
    }
    const merged = {
      ...current,
      ...p,
      perCli: { ...current.perCli, ...((p['perCli'] as object) ?? {}) },
      thresholds: { ...current.thresholds, ...((p['thresholds'] as object) ?? {}) },
      choice,
      exhausted: { ...current.exhausted, ...((p['exhausted'] as object) ?? {}) },
    };
    const next = readAccountSettings(merged);
    if (next.exhausted.action === 'switch-cli' && next.exhausted.cli === null) throw new AccountError(422, 'invalid', 'pick the CLI to switch to', 'exhausted.cli');
    await this.#store.settings.set(ACCOUNT_SETTINGS_KEY, next);
    this.#localChanged();
    return next;
  }

  /** D138: `id` when it is an enabled profile of `cli`; 422 `choice` otherwise. */
  async #chosenProfile(cli: CliProviderId, id: string): Promise<string> {
    const record = await this.#store.profiles.get(id);
    if (!record || record.cli !== cli) throw new AccountError(422, 'invalid', `no ${CLI_LABELS[cli]} account ${id}`, 'choice');
    if (!record.enabled) throw new AccountError(422, 'invalid', `the account ${record.name} is disabled`, 'choice');
    return id;
  }

  /** D138: the overall account choice of `cli` (`null` = Automatic; a profile that is gone or disabled counts as Automatic). */
  async overallChoice(cli: CliProviderId): Promise<string | null> {
    const id = overallChoiceOf(await this.settings(), cli);
    if (id === null) return null;
    const record = await this.#store.profiles.get(id);
    return record && record.cli === cli && record.enabled ? id : null;
  }

  // ── profiles ────────────────────────────────────────────────────────────────

  /** `<dataDir>/profiles/<cli>`. */
  profilesDir(cli: CliProviderId): string {
    return path.join(this.#options.dataDir, 'profiles', cli);
  }

  async #record(id: string): Promise<ProfileRecord> {
    const record = await this.#store.profiles.get(id);
    if (!record) throw new AccountError(404, 'not-found', `no profile ${id}`);
    return record;
  }

  /** The record of a profile id (a session's), `null` when it is gone. */
  async find(id: string): Promise<ProfileRecord | null> {
    return this.#store.profiles.get(id);
  }

  /** Adds a profile last in its CLI's order: its folder is created (0700) and, with `shareSettings`, filled from the Default's. */
  async create(input: { readonly cli: CliProviderId; readonly name: unknown; readonly shareSettings?: boolean }): Promise<ProfileRecord> {
    const name = cleanProfileName(input.name);
    if (name === null) throw new AccountError(422, 'invalid', 'the name must be 1-40 characters', 'name');
    if (!CLI_PROVIDERS.includes(input.cli)) throw new AccountError(422, 'invalid', 'unknown CLI', 'cli');
    const existing = await this.#store.profiles.list(input.cli);
    if (existing.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new AccountError(409, 'conflict', `${name} already exists for this CLI`, 'name');
    const id = (await import('node:crypto')).randomUUID();
    const dir = path.join(this.profilesDir(input.cli), id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const share = input.shareSettings !== false;
    const record = await this.#store.profiles.create({ id, cli: input.cli, name, dir, shareSettings: share });
    if (share) await this.syncShared(record.id).catch(() => undefined);
    await this.#changed({ kind: 'list' });
    return record;
  }

  /** Links the Default's settings into the profile again (after the Default changed). */
  async syncShared(id: string): Promise<{ readonly shared: readonly string[]; readonly mcp: string }> {
    const record = await this.#record(id);
    if (record.dir === null) return { shared: [], mcp: 'none' };
    const result = await shareSettings(record.cli, defaultDir(record.cli, this.#baseEnv), record.dir);
    return { shared: result.shared, mcp: result.mcp };
  }

  async update(id: string, patch: { readonly name?: unknown; readonly enabled?: unknown; readonly shareSettings?: unknown }): Promise<ProfileRecord> {
    const record = await this.#record(id);
    const next: { name?: string; enabled?: boolean; shareSettings?: boolean } = {};
    if (patch.name !== undefined) {
      const name = cleanProfileName(patch.name);
      if (name === null) throw new AccountError(422, 'invalid', 'the name must be 1-40 characters', 'name');
      if ((await this.#store.profiles.list(record.cli)).some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) throw new AccountError(409, 'conflict', `${name} already exists for this CLI`, 'name');
      next.name = name;
    }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new AccountError(422, 'invalid', 'enabled must be true or false', 'enabled');
      next.enabled = patch.enabled;
    }
    if (patch.shareSettings !== undefined) {
      if (typeof patch.shareSettings !== 'boolean') throw new AccountError(422, 'invalid', 'shareSettings must be true or false', 'shareSettings');
      if (record.builtin) throw new AccountError(422, 'invalid', 'the Default profile is what the others share', 'shareSettings');
      next.shareSettings = patch.shareSettings;
    }
    const updated = (await this.#store.profiles.update(id, next)) ?? record;
    if (next.shareSettings === true) await this.syncShared(id).catch(() => undefined);
    // D98: a name given here is the account's name on the paired machines too.
    if (next.name !== undefined && next.name !== record.name) await this.#changed({ kind: 'name', profileId: id, name: next.name });
    else if (next.enabled !== undefined && next.enabled !== record.enabled) await this.#changed({ kind: 'list' });
    return updated;
  }

  /** The new priority order of a CLI's profiles (every id must be that CLI's). */
  async reorder(cli: CliProviderId, ids: unknown): Promise<void> {
    const have = await this.#store.profiles.list(cli);
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !have.some((p) => p.id === id)) || new Set(ids).size !== ids.length) {
      throw new AccountError(422, 'invalid', 'order must list profile ids of this CLI, each once', 'order');
    }
    await this.#store.profiles.reorder(cli, ids as string[]);
    // D98: the order is shared with the paired machines too.
    await this.#changed({ kind: 'order', cli });
  }

  /**
   * Deletes a profile (never the built-in Default, never one a live process runs
   * on). Its sessions go back to the Default. The folder is removed only with
   * `removeFiles` and only when it is inside this Switchboard's `profiles/` folder:
   * the developer's own folders are never deleted. Its login is not signed out here.
   */
  async remove(id: string, options: { readonly removeFiles?: boolean; readonly live: (profileId: string) => boolean }): Promise<void> {
    const record = await this.#record(id);
    if (record.builtin) throw new AccountError(409, 'builtin', 'the built-in Default profile cannot be deleted');
    if (options.live(id)) throw new AccountError(409, 'in-use', 'a session is running on this profile: switch it to another account first');
    this.#store.db.prepare("UPDATE sessions SET profile_id = NULL WHERE profile_id = ?").run(id);
    await this.#store.profiles.delete(id);
    this.#checks.delete(id);
    if ((await this.#identityMap()).delete(id)) await this.#saveIdentities();
    // D192: this computer's own binding of it goes with it (a binding by identity stays: the account may be elsewhere).
    const local = await this.#localBindings();
    if (local[id] !== undefined) {
      delete local[id];
      await this.#store.settings.set(ACCOUNT_BINDINGS_KEY, local);
    }
    await this.#changed({ kind: 'list' });
    if (options.removeFiles === true && record.dir !== null && this.#inside(record.dir)) await rm(record.dir, { recursive: true, force: true });
  }

  #inside(dir: string): boolean {
    const root = path.resolve(this.#options.dataDir, 'profiles');
    const relative = path.relative(root, path.resolve(dir));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  }

  // ── D192: accounts bound to a profile ──────────────────────────────────────

  async #localBindings(): Promise<Record<string, string>> {
    return readLocalBindings(await this.#store.settings.get(ACCOUNT_BINDINGS_KEY));
  }

  async #moveLocalBinding(id: string, identity: string): Promise<void> {
    const local = await this.#localBindings();
    const owner = local[id];
    if (owner === undefined || !this.#bindings) return;
    const { profiles, liveOf } = await this.#bindings.snapshot();
    const live = liveOf(owner);
    const kept = await this.#keptBindings();
    const byIdentity = identityOwnerOf(profiles, identity);
    // A binding kept only while the identity was forgotten yields to the identity's own (it may have moved
    // meanwhile); one the developer chose here while it had no identity is the newer intent: it moves to the identity.
    const chosen = kept[id] === undefined;
    if (live !== null && (byIdentity === undefined || (chosen && byIdentity !== live))) await this.#bindings.bindIdentity(identity, live);
    delete local[id];
    await this.#store.settings.set(ACCOUNT_BINDINGS_KEY, local);
    if (!chosen) {
      delete kept[id];
      await this.#store.settings.set(ACCOUNT_KEPT_BINDINGS_KEY, kept);
    }
  }

  async #keptBindings(): Promise<Record<string, string>> {
    return readLocalBindings(await this.#store.settings.get(ACCOUNT_KEPT_BINDINGS_KEY));
  }

  /**
   * D192 review: an account forgets its identity (signed out, or another answer): its owner by identity
   * is kept as this computer's own binding, so the account stays its profile's (hidden, refused) until
   * it is signed in again (then the binding follows the new identity, {@link #moveLocalBinding}).
   */
  async #keepOwnerLocally(id: string, identity: string): Promise<void> {
    if (!this.#bindings) return;
    const owner = identityOwnerOf((await this.#bindings.snapshot()).profiles, identity);
    if (owner === undefined || owner === null) return;
    const local = await this.#localBindings();
    if (local[id] !== undefined) return;
    local[id] = owner;
    await this.#store.settings.set(ACCOUNT_BINDINGS_KEY, local);
    const kept = await this.#keptBindings();
    kept[id] = owner;
    await this.#store.settings.set(ACCOUNT_KEPT_BINDINGS_KEY, kept);
  }

  /** D192: every account's owner (`account id → profile id`, `null` = Everyone), one consistent read of the profiles. */
  async owners(): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    const records = await this.#store.profiles.list();
    const snapshot = (await this.#bindings?.snapshot()) ?? { profiles: [], liveOf: () => null };
    const local = await this.#localBindings();
    const identities = await this.#identityMap();
    for (const record of records) {
      out.set(record.id, accountOwner({ accountId: record.id, identity: identities.get(record.id)?.identity ?? null, profiles: snapshot.profiles, local, liveOf: snapshot.liveOf }));
    }
    return out;
  }

  /** D192: the profile an account identity is bound to (a paired computer's account not here: by identity only). */
  async identityOwner(identity: string): Promise<string | null> {
    return identityOwnerOf((await this.#bindings?.snapshot())?.profiles ?? [], identity) ?? null;
  }

  /**
   * D192 review: whether the request's profile sees accounts of owner `owner` (`null` = Everyone's):
   * outside a request or Switchboard's own work, and an admin, every account; another profile only
   * Everyone's and its own. For the views that list accounts (Insights, the usage breakdown).
   */
  async viewerSees(): Promise<(owner: string | null) => boolean> {
    const scope = currentProfileScope();
    if (scope === undefined || scope === '*') return () => true;
    if (scope !== null && (await this.#bindings?.isAdmin?.(scope))) return () => true;
    return (owner) => owner === null || owner === scope;
  }

  /** D192 review: a profile's peer-link id (what the D98 exchange sends as an account's owner). */
  linkOf(profileId: string): string {
    return this.#bindings?.linkOf?.(profileId) ?? profileId;
  }

  /**
   * D192 review: the profile a paired computer's account (one not on this computer) is bound to: by
   * identity (the synced binding) when it has one, else the owner its machine sent (a Codex / OpenCode
   * account bound there), mapped to this computer's id; a profile not live here: Everyone.
   */
  async peerOnlyOwner(account: Pick<PeerOnlyAccount, 'identity' | 'machines'>): Promise<string | null> {
    const snapshot = await this.#bindings?.snapshot();
    if (!snapshot) return null;
    if (account.identity !== null) {
      const byIdentity = identityOwnerOf(snapshot.profiles, account.identity);
      if (byIdentity !== undefined) return byIdentity;
    }
    for (const machine of account.machines) {
      if (machine.owner === undefined) continue;
      const local = this.#bindings?.fromRemote?.(machine.id, machine.owner) ?? machine.owner;
      return snapshot.liveOf(local);
    }
    return null;
  }

  /** D192: the profile account `accountId` is bound to (`null` = Everyone, or an unknown account). */
  async ownerOf(accountId: string): Promise<string | null> {
    return (await this.owners()).get(accountId) ?? null;
  }

  /**
   * D192: whether the agents of profile `userProfile` may run on account `accountId` (`null` = the
   * Default of `cli`). `userProfile` `undefined`: no profile in question (every account).
   */
  async usableBy(accountId: string | null, cli: CliProviderId, userProfile: string | null | undefined): Promise<boolean> {
    if (userProfile === undefined) return true;
    return accountUsableBy(await this.ownerOf(accountId ?? defaultProfileId(cli)), userProfile);
  }

  async #boundView(accountId: string, owner: string | null): Promise<{ boundTo?: AccountBoundTo }> {
    const boundTo = await this.boundTo(accountId, owner);
    return boundTo ? { boundTo } : {};
  }

  /** D192: an account's binding as the API shows it (`null` = Everyone). */
  async boundTo(accountId: string, owner?: string | null): Promise<AccountBoundTo | null> {
    const id = owner === undefined ? await this.ownerOf(accountId) : owner;
    if (id === null) return null;
    return { id, name: (await this.#bindings?.nameOf(id)) ?? id, synced: (await this.identityOf(accountId)) !== null };
  }

  /**
   * D192 · `PUT /api/accounts/{id}/profile`: binds account `accountId` to profile `to` (`null`:
   * Everyone). An account with an identity (Claude Code) is bound by identity on the profile (synced
   * to the paired computers); one without is bound on this computer only.
   */
  async bind(accountId: string, to: string | null): Promise<void> {
    await this.#record(accountId);
    const identity = await this.identityOf(accountId);
    const local = await this.#localBindings();
    if (identity !== null && this.#bindings) {
      await this.#bindings.bindIdentity(identity, to);
      delete local[accountId];
    } else if (to === null) {
      delete local[accountId];
    } else {
      local[accountId] = to;
    }
    await this.#store.settings.set(ACCOUNT_BINDINGS_KEY, local);
    // A binding chosen here is the developer's, no longer one kept for a forgotten identity.
    const kept = await this.#keptBindings();
    if (kept[accountId] !== undefined) {
      delete kept[accountId];
      await this.#store.settings.set(ACCOUNT_KEPT_BINDINGS_KEY, kept);
    }
    this.#localChanged();
  }

  // ── environment and folders ────────────────────────────────────────────────

  /** The environment a process of `profileId` (null = the Default) gets on top of the base: the CLI's folder variable. */
  async envFor(profileId: string | null, cli: CliProviderId): Promise<NodeJS.ProcessEnv> {
    const record = profileId ? await this.#store.profiles.get(profileId) : null;
    if (!record || record.cli !== cli || record.dir === null) return {};
    return { [PROFILE_ENV[cli]]: record.dir };
  }

  /** The folder where a profile's CLI keeps its files (Default: the base environment's / home default); `null` for OpenCode's Default. */
  async dirOf(profileId: string | null, cli: CliProviderId): Promise<string | null> {
    const record = profileId ? await this.#store.profiles.get(profileId) : null;
    if (record && record.cli === cli && record.dir !== null) return record.dir;
    return defaultDir(cli, this.#baseEnv);
  }

  /** Every Claude Code config folder Switchboard may find a transcript in: the base one, then each profile's. */
  async claudeConfigDirs(): Promise<string[]> {
    const dirs = [defaultDir('claude', this.#baseEnv) as string];
    for (const profile of await this.#store.profiles.list('claude')) if (profile.dir !== null) dirs.push(profile.dir);
    return dirs;
  }

  // ── status ──────────────────────────────────────────────────────────────────

  /** The CLI's own status for the profile (cached 60 s; `refresh` runs it again). Never reads a credential file. */
  async check(id: string, options: { readonly refresh?: boolean } = {}): Promise<{ readonly signIn: ProfileSignIn; readonly account: string | null }> {
    const cached = this.#checks.get(id);
    if (!options.refresh && cached && this.#now() - cached.at < TTL_MS) return { signIn: cached.signIn, account: cached.account };
    const record = await this.#record(id);
    const command = await this.#options.registry.command(record.cli);
    const env = { ...childEnv(this.#baseEnv), ...(await this.envFor(id, record.cli)) };
    const run = (args: readonly string[]): Promise<RunResult> =>
      runCommand(command, args, { cwd: this.#options.dataDir, env, timeoutMs: this.#options.timeoutMs ?? 20_000, maxOutputBytes: 1024 * 1024 });
    let signIn: ProfileSignIn = 'unknown';
    let account: string | null = null;
    if (record.cli === 'claude') {
      const result = await run(['auth', 'status', '--json']);
      const parsed = claudeStatus(result);
      signIn = parsed.signIn;
      account = parsed.account;
    } else if (record.cli === 'codex') {
      const result = codexSignIn(await run(['login', 'status']), env);
      signIn = result.signedIn === true ? 'signed-in' : result.signedIn === false ? 'signed-out' : 'unknown';
      account = result.account;
    } else {
      const raw = await run(['auth', 'list']);
      const result = opencodeSignIn(raw);
      // A profile's own data folder holds only its credentials: none = signed out (the Default may use environment keys).
      signIn = result.signedIn === true ? 'signed-in' : record.builtin || !succeeded(raw) ? 'unknown' : 'signed-out';
      account = result.account;
    }
    const checked = { at: this.#now(), signIn, account };
    this.#checks.set(id, checked);
    await this.#rememberIdentity(id, record.cli, signIn, account).catch(() => undefined);
    return { signIn, account };
  }

  /** D98: `true` once a status check of the profile ran in this process. */
  checked(id: string): boolean {
    return this.#checks.has(id);
  }

  /** Forget a profile's cached status (after a sign-in or sign-out). */
  forget(id: string): void {
    this.#checks.delete(id);
  }

  // ── usage and spent marks ───────────────────────────────────────────────────

  /** A Codex profile's own rate-limit windows, as its sessions' bridges report them. */
  recordProviderUsage(profileId: string, usage: ProviderUsage): void {
    this.#providerUsage.set(profileId, usage);
  }

  async usageOf(record: ProfileRecord): Promise<ProfileUsage | null> {
    if (record.cli === 'claude') {
      const reading = await this.#store.usage.latest(undefined, record.id);
      if (!reading) return null;
      const fields = { fiveHourPct: reading.fiveHourPct, fiveHourResetsAt: reading.fiveHourResetsAt, sevenDayPct: reading.sevenDayPct, sevenDayResetsAt: reading.sevenDayResetsAt };
      // D103: the credit state from the same readings (the newest rate_limit_event's overage, the newest get_usage's extra_usage).
      const [event, getUsage] = await Promise.all([this.#store.usage.latest('rate_limit_event', record.id), this.#store.usage.latest('get_usage', record.id)]);
      const credits = accountCredits(
        {
          event: event ? { raw: event.raw, at: event.receivedAt } : null,
          getUsage: getUsage ? { raw: getUsage.raw, at: getUsage.receivedAt } : null,
          latest: fields,
        },
        new Date(this.#now()),
      );
      return { ...fields, receivedAt: reading.receivedAt, ...(credits ? { credits } : {}) };
    }
    const usage = this.#providerUsage.get(record.id);
    if (!usage) return null;
    const five = usage.windows.find((w) => w.minutes !== null && w.minutes <= 600) ?? null;
    const week = usage.windows.find((w) => w.minutes !== null && w.minutes > 600) ?? null;
    return { fiveHourPct: five?.pct ?? null, fiveHourResetsAt: five?.resetsAt ?? null, sevenDayPct: week?.pct ?? null, sevenDayResetsAt: week?.resetsAt ?? null, receivedAt: null };
  }

  /** Remembers that a profile is spent until its reset. */
  async markExhausted(mark: ExhaustedMark): Promise<void> {
    await this.#store.profiles.update(mark.profileId, { exhaustedUntil: mark.until, exhaustedWindow: mark.window, exhaustedText: mark.text });
    // D98: the paired machines skip this account until its reset too.
    await this.#changed({ kind: 'spent' });
  }

  // ── D139: the account needs the developer (docs/accounts.md → *The account needs you*) ──

  /** D139: the profiles that wait for the developer (the setting `accounts.blocked`). */
  async blocks(): Promise<Record<string, ProfileNeedsYou>> {
    return readAccountBlocks(await this.#store.settings.get(ACCOUNT_BLOCKED_KEY));
  }

  /** D139: the profile's block, `null` when it does not wait for the developer. */
  async blockOf(profileId: string): Promise<ProfileNeedsYou | null> {
    return (await this.blocks())[profileId] ?? null;
  }

  /**
   * D139: marks the profile as waiting for the developer (or adds `sessionId` to its stopped
   * sessions when it already waits). Answers the block and whether it is new.
   */
  async block(profileId: string, input: { readonly kind: AccountActionKind; readonly text: string; readonly command: string | null; readonly sessionId: string | null }): Promise<{ readonly block: ProfileNeedsYou; readonly fresh: boolean }> {
    const all = await this.blocks();
    const before = all[profileId];
    const sessionIds = [...(before?.sessionIds ?? [])];
    if (input.sessionId !== null && !sessionIds.includes(input.sessionId)) sessionIds.push(input.sessionId);
    const block: ProfileNeedsYou = before
      ? { ...before, kind: input.kind, text: input.text, command: input.command, sessionIds }
      : { kind: input.kind, text: input.text, since: new Date(this.#now()).toISOString(), command: input.command, sessionIds };
    await this.#store.settings.set(ACCOUNT_BLOCKED_KEY, { ...all, [profileId]: block });
    return { block, fresh: before === undefined };
  }

  /** D139: the profile no longer waits (a session on it started, or the developer said it is done). Answers the block it had. */
  async unblock(profileId: string): Promise<ProfileNeedsYou | null> {
    const all = await this.blocks();
    const before = all[profileId] ?? null;
    if (before === null) return null;
    const { [profileId]: _gone, ...rest } = all;
    await this.#store.settings.set(ACCOUNT_BLOCKED_KEY, rest);
    return before;
  }

  async clearExhausted(profileId: string): Promise<void> {
    await this.#store.profiles.update(profileId, { exhaustedUntil: null, exhaustedWindow: null, exhaustedText: null });
  }

  /**
   * The profiles of a CLI as the switch decision sees them. Without `check` only the
   * cached sign-in statuses are used (no command runs: the footer's reads); with it every
   * enabled profile's status is read first (cached 60 s), so a profile that is signed out
   * is never picked as a target.
   * D192: with `userProfile` only the accounts that profile's agents may use (`keep`: one more, the
   * account a session already runs on, which stays even when it is bound to another profile now).
   */
  async snapshots(cli: CliProviderId, options: { readonly check?: boolean; readonly userProfile?: string | null; readonly keep?: string } = {}): Promise<ProfileSnapshot[]> {
    const out: ProfileSnapshot[] = [];
    const all = await this.#store.profiles.list(cli);
    const owners = options.userProfile === undefined ? null : await this.owners();
    const records = owners === null ? all : all.filter((record) => record.id === options.keep || accountUsableBy(owners.get(record.id) ?? null, options.userProfile));
    if (options.check === true) await Promise.all(records.filter((r) => r.enabled).map((r) => this.check(r.id).catch(() => null)));
    const now = this.#now();
    const blocks = await this.blocks();
    for (const record of records) {
      const checked = this.#checks.get(record.id);
      // D98: the same account on a paired machine: its newest reading and a spent mark found there count here too.
      const { copies } = await this.#copies(record.id);
      const own = record.exhaustedUntil !== null ? { until: record.exhaustedUntil, window: (record.exhaustedWindow as LimitWindow | null) ?? 'unknown', text: record.exhaustedText } : null;
      const usage = newestUsage(await this.usageOf(record), copies).usage;
      // 2026-12-11: a mark the account's own reading contradicts (another account's limit) does not count (`markContradicted`).
      const spent = spentAcross(own, copies, now, usage);
      out.push({
        id: record.id,
        name: record.name,
        enabled: record.enabled,
        position: record.position,
        signedIn: checked ? (checked.signIn === 'signed-in' ? true : checked.signIn === 'signed-out' ? false : null) : null,
        exhaustedUntil: spent.exhausted?.until ?? null,
        usage,
        ...(blocks[record.id] ? { blocked: true } : {}),
      });
    }
    return out;
  }

  /**
   * D103: new turns of `cli` pause (the setting is "pause new turns" and no account
   * has allowance): when one is back, or `false` when turns may run.
   */
  async creditsPause(cli: CliProviderId): Promise<{ readonly until: string | null; readonly name: string | null } | false> {
    const settings = await this.settings();
    if (settings.outOfAllowance !== 'pause') return false;
    return creditsPause(settings, cli, await this.snapshots(cli), this.#now());
  }

  /**
   * The profile a new session of `cli` starts on (`null` = the Default / none has allowance).
   * D138: `preferred` is the chosen account (a Project's); absent = the overall choice; it is a
   * preference: out of allowance, the automatic pick takes over.
   */
  /** D165: the active user profile's default account for `cli` (`undefined`: none set, or outside a request). */
  async #profileDefault(cli: CliProviderId, userProfile?: string): Promise<string | undefined> {
    const profile = userProfile ?? currentProfileForCreate();
    if (!profile) return undefined;
    const all = (await this.#store.settings.get(USER_PROFILE_ACCOUNTS_SETTING)) as Record<string, Record<string, unknown>> | undefined;
    const id = all?.[profile]?.[cli];
    return typeof id === 'string' && (await this.#store.profiles.get(id))?.enabled ? id : undefined;
  }

  /**
   * D192: `userProfile` = the Switchboard profile the new agent works in (absent: the request's;
   * `null` / outside a request: no profile in question, every account). Only the accounts it may use
   * are considered; when the pick falls back to the Default (`null`) and that one is bound to another
   * profile, the first usable account is answered instead, and none at all is 409 `no-account`.
   */
  async pick(cli: CliProviderId, options: { readonly check?: boolean; readonly preferred?: string | null; readonly userProfile?: string | null } = {}): Promise<string | null> {
    const userProfile = (options.userProfile !== undefined ? options.userProfile : currentProfileForCreate()) ?? undefined;
    const records = await this.#store.profiles.list(cli);
    // D165: without a chosen account, the default account of the profile the request works in (when it set one for this CLI).
    // `userProfile: null` (the computer's pick: the footer's active account, the usage meter) takes no profile's default
    // either, also inside a request: else the page's /api/system and the hub's `system` (no request) disagreed on the
    // active account, and its row showed one account's "out" with another's bars (2026-12-11).
    const preferred = options.preferred !== undefined ? options.preferred : options.userProfile === null ? undefined : await this.#profileDefault(cli, userProfile);
    const scoped = userProfile === undefined ? {} : { userProfile };
    // One account (the Default only): nothing to choose between, and no status command to run.
    const snapshots = await this.snapshots(cli, records.filter((r) => r.enabled).length < 2 || options.check === false ? scoped : { ...scoped, check: true });
    const picked = pickProfileForNewSession(await this.settings(), cli, snapshots, this.#now(), preferred);
    if (picked !== null || userProfile === undefined) return picked;
    if (snapshots.some((snapshot) => snapshot.id === defaultProfileId(cli))) return null;
    // D192: the Default is another profile's: the first account this profile may use (spent or not).
    const first = [...snapshots].filter((snapshot) => snapshot.enabled && snapshot.signedIn !== false).sort((a, b) => a.position - b.position)[0];
    if (first) return first.id;
    throw new AccountError(409, 'no-account', `No ${CLI_LABELS[cli]} account here may be used by this profile: every one is bound to another profile. Add one for it in Settings › Profiles, or bind one to it in Settings › Accounts.`);
  }

  // ── the API's view ──────────────────────────────────────────────────────────

  /**
   * Every profile with its status (`refresh` runs each CLI's status command again).
   * D98: merged with the same accounts on paired machines (their newest reading,
   * their spent marks, where else each is) unless `local` (this machine's own facts:
   * the exchange, a paired machine's request).
   * D192: each carries `boundTo` (its profile; absent = Everyone); with `viewer` (not an admin) another
   * profile's accounts are left out.
   */
  async list(options: { readonly refresh?: boolean; readonly check?: boolean; readonly local?: boolean; readonly viewer?: { readonly profile: string | null; readonly admin: boolean } } = {}): Promise<AccountProfile[]> {
    const owners = await this.owners();
    const viewer = options.viewer;
    const records = (await this.#store.profiles.list()).filter((record) => !viewer || viewer.admin || accountUsableBy(owners.get(record.id) ?? null, viewer.profile ?? ''));
    const counts = new Map<string, number>();
    for (const row of this.#store.db.prepare("SELECT COALESCE(profile_id, 'default-' || provider) AS p, COUNT(*) AS n FROM sessions WHERE closed_at IS NULL GROUP BY p").all()) {
      counts.set(String(row['p']), Number(row['n']));
    }
    const checks = options.check === false ? null : await Promise.all(records.map((record) => this.check(record.id, options.refresh === true ? { refresh: true } : {}).catch(() => ({ signIn: 'unknown' as const, account: null }))));
    const now = this.#now();
    const blocks = await this.blocks();
    const out: AccountProfile[] = [];
    for (const [index, record] of records.entries()) {
      const checked = checks?.[index] ?? this.#checks.get(record.id) ?? { signIn: 'unknown' as const, account: null };
      const spent = record.exhaustedUntil !== null && Date.parse(record.exhaustedUntil) > now;
      const ownUsage = await this.usageOf(record);
      const ownSpent = spent ? { until: record.exhaustedUntil as string, window: (record.exhaustedWindow as LimitWindow | null) ?? 'unknown', text: record.exhaustedText } : null;
      const { identity, copies } = options.local === true ? { identity: await this.identityOf(record.id), copies: [] } : await this.#copies(record.id);
      const newest = newestUsage(ownUsage, copies);
      const across = spentAcross(ownSpent, copies, now, newest.usage);
      const elsewhere = copies.filter((c) => c.online).map((c) => ({ machineId: c.machineId, machineName: c.machineName, profileId: c.account.profileId, name: c.account.name }));
      out.push({
        id: record.id,
        cli: record.cli,
        name: record.name,
        dir: record.dir,
        builtin: record.builtin,
        enabled: record.enabled,
        position: record.position,
        shareSettings: record.shareSettings,
        signIn: checked.signIn,
        account: checked.account,
        usage: newest.usage,
        exhausted: across.exhausted ? { ...across.exhausted, ...(across.from !== null ? { machine: across.from } : {}) } : null,
        signInCommand: signInCommand(record),
        sessions: counts.get(record.id) ?? 0,
        ...(identity !== null ? { identity } : {}),
        ...(elsewhere.length > 0 ? { elsewhere } : {}),
        ...(newest.from !== null ? { usageFrom: newest.from } : {}),
        ...(blocks[record.id] ? { needsYou: blocks[record.id] as ProfileNeedsYou } : {}),
        ...(await this.#boundView(record.id, owners.get(record.id) ?? null)),
      });
    }
    return out;
  }
}

/** `claude auth status --json`: `{loggedIn, email?, subscriptionType?}`; the exit code when the JSON cannot be read. */
export function claudeStatus(result: RunResult): { readonly signIn: ProfileSignIn; readonly account: string | null } {
  try {
    const json = JSON.parse(result.stdout) as Record<string, unknown>;
    if (typeof json['loggedIn'] === 'boolean') {
      const parts = [json['email'], json['subscriptionType']].filter((x): x is string => typeof x === 'string' && x !== '');
      return { signIn: json['loggedIn'] ? 'signed-in' : 'signed-out', account: parts.length > 0 ? parts.join(' · ') : null };
    }
  } catch {
    // Not JSON: the exit code decides, as it always did.
  }
  const fallback = claudeSignIn(result);
  return { signIn: result.error ? 'unknown' : fallback.signedIn ? 'signed-in' : 'signed-out', account: null };
}

/** The terminal command that signs a profile in by hand. */
export function signInCommand(record: Pick<ProfileRecord, 'cli' | 'dir'>): string {
  const env = record.dir === null ? '' : `${PROFILE_ENV[record.cli]}=${quote(record.dir)} `;
  const command = record.cli === 'claude' ? 'claude auth login --claudeai' : record.cli === 'codex' ? 'codex login' : 'opencode auth login';
  return `${env}${command}`;
}

export { defaultProfileId };
