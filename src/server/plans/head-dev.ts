import { createHash, randomBytes } from 'node:crypto';
import { turnWaits } from '../../core/derive/turn-status.ts';
import {
  HEAD_DEV_ANSWER_TIMEOUT_MS,
  headDevInstruction,
  headDevRulesUpdateMessage,
  INTERVIEW_REQUIRED_MESSAGE,
  type PlanHeadDevEntry,
  type PlanHeadDevView,
  type PlanStepWatch,
  type PlanInterview,
  type HeadDevStepCheck,
  HEAD_DEV_STEP_CHECK_MS,
  batchAnswers,
  headDevAnswerNote,
  headDevAskMessage,
  headDevFallbackText,
  headDevFallsBack,
  headDevInterviewMessage,
  headDevLiveness,
  headDevReplyText,
  headDevRoute,
  headDevSeedMessage,
  headDevStatus,
  headDevStepCheckMessage,
  headDevStepCheckReason,
  headDevStepEventMessage,
  headDevStepEvents,
  headDevTitle,
  interviewNotesText,
  readInterview,
} from '../../core/plan-head-dev.ts';
import type { PlanItem } from '../../core/plans.ts';
import type { Store } from '../db/store.ts';
import type { HubBus, HubMessage } from '../hub/bus.ts';
import { inboxChangedPayload, isBatchWaiting, toQuestion } from '../inbox/wire.ts';
import type { SchedulerClock } from '../schedules/scheduler.ts';
import type { PlansDb } from './db.ts';
import type { HeadDevAskRecord, HeadDevRecord } from './head-dev-repo.ts';
import type { PlanQuestionAsk } from './hooks.ts';
import type { PlanItemRecord, PlanRecord } from './repo.ts';
import { type PlanEnvironment, PlanError } from './service.ts';

/** D195: how often the held asks are looked at again (timeouts, a head dev that stopped, answered elsewhere). */
export const HEAD_DEV_SWEEP_MS = 30_000;

/** D195 · the test servers' answer timeout (`SWITCHBOARD_PLAN_HEAD_DEV_TIMEOUT_MS`, at least 100), `null` = the default. */
export function headDevTimeoutFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): number | null {
  const raw = env['SWITCHBOARD_PLAN_HEAD_DEV_TIMEOUT_MS'];
  if (raw === undefined || raw.trim() === '') return null;
  const ms = Number(raw);
  return Number.isFinite(ms) && ms >= 100 ? Math.floor(ms) : null;
}

/** What {@link PlanHeadDevs} needs from the plan service. */
export interface HeadDevHost {
  readonly store: Store;
  readonly bus: HubBus;
  readonly env: PlanEnvironment;
  readonly clock: SchedulerClock;
  readonly timeoutMs?: number;
  readonly sweepMs?: number;
  /** D217: how long a step runs before its first check, and between checks (default {@link HEAD_DEV_STEP_CHECK_MS}). */
  readonly stepCheckMs?: number;
  readonly onError: (error: unknown) => void;
  /** `plans.db` while open. */
  db(): PlansDb | null;
  /** Publishes `planChanged` for the plan. */
  publish(planId: string): Promise<void>;
  /** D217: the plan's items as its page shows them. */
  items(plan: PlanRecord): Promise<readonly PlanItem[]>;
  /** Adds a line to the plan's activity (kind `head-dev`). */
  activity(planId: string, text: string): Promise<void>;
  /** Appends `text` to the plan's notes (as `by`). */
  appendNotes(planId: string, text: string, by: string): Promise<void>;
  /** D216: moves the plan's head dev into the plan's folder (chosen while the head dev was starting). */
  place(planId: string): Promise<void>;
  /** The plan's external context for an ask (a Jira plan's epic), `''` when none. */
  askContext(planId: string): Promise<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function over(plan: PlanRecord): boolean {
  return plan.state === 'done' || plan.state === 'cancelled';
}

function cut(text: string, max: number): string {
  const folded = text.replace(/\s+/g, ' ').trim();
  return folded.length > max ? `${folded.slice(0, max - 1).trimEnd()}…` : folded;
}

/** A short hash of the head dev's current rules for plan `planId` (a change in them sends them again). */
function headDevRulesHash(planId: string, planTitle: string): string {
  return createHash('sha256').update(headDevInstruction({ planId, planTitle })).digest('hex').slice(0, 16);
}

/**
 * D195 · a plan's **head dev** (`docs/plans.md` → *The head dev (D195)*): one agent session per plan
 * (same folder, CLI and account rules as the plan's own agent), started when the plan is made (and,
 * for plans made before D195, at the first start after the update, in the background), seeded with
 * the plan, its notes, its interview and its context.
 *
 * Routing: a step's new question batch ({@link routeQuestion}, from the question pipeline) and its
 * needs-you stop ({@link routeTurnWait}, from D124's "Waiting for you") go to the head dev when the
 * plan runs (or is paused), its switch is on and its head dev is there: the ask is **held** (not in
 * the developer's Needs you) and the head dev gets a message; it answers with `plan_answer_step`
 * ({@link answer}). A held ask falls back to the developer (never lost) when the head dev does not
 * act within the timeout, stops or is gone, the switch goes off, or the plan ends.
 *
 * The interview gate ({@link gate}): an agent's `plan_create` needs an interview record, unless the
 * developer chose **Skip interview** on the Inbox item the refusal raised (once).
 */
export class PlanHeadDevs {
  readonly #host: HeadDevHost;
  readonly #timeoutMs: number;
  readonly #sweepMs: number;
  readonly #stepCheckMs: number;
  /** D217: when each running step was last checked (in memory: after a restart the wait starts again, so steps can start up first). */
  readonly #checked = new Map<string, number>();
  #activatedAt = 0;
  /** Question batches held for a head dev now (the Inbox leaves them out). */
  readonly #held = new Set<string>();
  /** Asks the head dev is answering right now (the sweep leaves them alone). */
  readonly #answering = new Set<string>();
  /** Starts in flight, per plan. */
  readonly #starting = new Map<string, Promise<void>>();
  #unsubscribe: (() => void) | null = null;
  #timer: unknown = null;
  #soon: unknown = null;
  #sweeping: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(host: HeadDevHost) {
    this.#host = host;
    this.#timeoutMs = host.timeoutMs ?? HEAD_DEV_ANSWER_TIMEOUT_MS;
    this.#stepCheckMs = host.stepCheckMs ?? HEAD_DEV_STEP_CHECK_MS;
    this.#sweepMs = host.sweepMs ?? Math.min(HEAD_DEV_SWEEP_MS, Math.max(50, Math.floor(this.#timeoutMs / 2)));
  }

  #db(): PlansDb {
    const db = this.#host.db();
    if (!db) throw new PlanError(503, 'plans-unavailable', 'plans.db is not open');
    return db;
  }

  /** The question batches held for a head dev (the Inbox leaves them out). */
  heldBatchIds(): ReadonlySet<string> {
    return this.#held;
  }

  // ── lifecycle ─────────────────────────────────────────────────────────

  /**
   * At activation: the held asks are read back, the sweep starts, and every plan that is not done
   * or cancelled gets its head dev in the background, one at a time (plans made before D195
   * included: migration 8 gave them a row with the catch-up interview). A plan whose head dev
   * session still exists keeps it, so a restart starts nothing new. Answers the background work.
   */
  activate(): Promise<void> {
    const db = this.#db();
    this.#held.clear();
    for (const ask of db.headDevs.held()) if (ask.kind === 'question') this.#held.add(ask.ref);
    this.#activatedAt = this.#host.clock.now().getTime();
    this.#unsubscribe ??= this.#host.bus.subscribe((message) => this.#onMessage(message));
    this.#arm();
    this.#sweepSoon();
    const work = this.#backfill().catch((error: unknown) => this.#host.onError(error));
    this.#backfilling = work;
    return work;
  }

  /** The background backfill of {@link activate} ({@link close} waits for it). */
  #backfilling: Promise<void> = Promise.resolve();

  async #backfill(): Promise<void> {
    const db = this.#host.db();
    if (!db) return;
    for (const plan of await db.plans.list()) {
      if (this.#closed) return;
      if (over(plan)) continue;
      // A plan without a row was made without D195 (it gets the catch-up interview).
      if (!db.headDevs.get(plan.id)) db.headDevs.ensure(plan.id, { catchUp: true });
      await this.ensureStarted(plan.id);
      await this.#sendRules(plan);
    }
  }

  /**
   * 2026-12-15: the head dev's rules are in its first message, so a Switchboard update that changes them
   * would not reach a head dev already running: its open session gets the current rules once (recorded as `rules`).
   */
  async #sendRules(plan: PlanRecord): Promise<void> {
    const db = this.#host.db();
    const row = db?.headDevs.get(plan.id);
    if (!db || !row || !row.routing || row.sessionId === null || this.#closed) return;
    const rules = headDevRulesHash(plan.id, plan.title);
    if (row.rules === rules) return;
    const session = await this.#host.store.sessions.get(row.sessionId);
    if (!session || session.closedAt !== null) return;
    await this.#host.env.send(row.sessionId, headDevRulesUpdateMessage({ planId: plan.id, planTitle: plan.title }));
    db.headDevs.update(plan.id, { rules });
  }

  /**
   * Stops the sweep and the listener, then waits for everything in flight (the backfill, the
   * starts, the sweep): after it resolves nothing here touches `plans.db` (the service closes it next).
   */
  async close(): Promise<void> {
    this.#closed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#timer !== null) this.#host.clock.clearTimeout(this.#timer);
    if (this.#soon !== null) this.#host.clock.clearTimeout(this.#soon);
    this.#timer = null;
    this.#soon = null;
    await this.#backfilling.catch(() => undefined);
    while (this.#starting.size > 0) await Promise.all([...this.#starting.values()].map((run) => run.catch(() => undefined)));
    await this.#sweeping.catch(() => undefined);
  }

  /** `true` once {@link close} started (tests). */
  get closed(): boolean {
    return this.#closed;
  }

  /** Timers running (tests). */
  activeTimers(): number {
    return (this.#timer !== null ? 1 : 0) + (this.#soon !== null ? 1 : 0);
  }

  /** Resolves once the starts and the sweep in flight are done (tests). */
  async idle(): Promise<void> {
    await Promise.all([...this.#starting.values()].map((run) => run.catch(() => undefined)));
    await this.#sweeping.catch(() => undefined);
  }

  #arm(): void {
    if (this.#closed || this.#timer !== null) return;
    this.#timer = this.#host.clock.setTimeout(() => {
      this.#timer = null;
      this.sweep();
      this.#arm();
    }, this.#sweepMs);
  }

  #sweepSoon(): void {
    if (this.#closed || this.#soon !== null) return;
    this.#soon = this.#host.clock.setTimeout(() => {
      this.#soon = null;
      this.sweep();
    }, 50);
  }

  #onMessage(message: HubMessage): void {
    if (message.name === 'sessionUpdated') {
      const db = this.#host.db();
      if (!db) return;
      const id = message.payload.id;
      if (db.headDevs.planOfSession(id) !== null || db.headDevs.held().some((ask) => ask.sessionId === id)) this.#sweepSoon();
      return;
    }
    if (message.name === 'inboxChanged' && this.#held.size > 0) this.#sweepSoon();
  }

  // ── a plan's head dev ─────────────────────────────────────────────────

  /** A plan was made: its row (with the interview record, if any), then (unless `start` is `false`: the caller starts it later) its head dev, in the background. */
  planCreated(planId: string, interview: PlanInterview | null, start = true): void {
    const db = this.#host.db();
    if (!db) return;
    db.headDevs.ensure(planId, { interview, catchUp: false });
    if (start) void this.ensureStarted(planId);
  }

  /**
   * Starts plan `planId`'s head dev unless it has a live one (one start at a time per plan): only
   * while its switch is on and the plan is not done or cancelled, and only with an environment that
   * can start sessions (`PlanEnvironment.startHeadDev`). A failure is the row's `problem` and an activity line.
   */
  ensureStarted(planId: string): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const running = this.#starting.get(planId);
    if (running) return running;
    const run = this.#start(planId)
      .catch((error: unknown) => this.#host.onError(error))
      .finally(() => {
        if (this.#starting.get(planId) === run) this.#starting.delete(planId);
      });
    this.#starting.set(planId, run);
    return run;
  }

  async #start(planId: string): Promise<void> {
    const start = this.#host.env.startHeadDev;
    const db = this.#host.db();
    if (!start || !db || this.#closed) return;
    const plan = await db.plans.get(planId);
    if (!plan || over(plan) || this.#closed) return;
    const row = db.headDevs.get(planId) ?? db.headDevs.ensure(planId, { catchUp: true });
    if (!row.routing) return;
    let again = false;
    if (row.sessionId !== null) {
      const session = await this.#host.store.sessions.get(row.sessionId);
      if (session && session.closedAt === null) return;
      again = true;
    }
    const task = await this.#seed(plan, row);
    // Closing: no new session (the next start starts it).
    if (this.#closed) return;
    const started = await start({ plan, title: headDevTitle(plan.title), task });
    if (!started.ok) {
      db.headDevs.update(planId, { problem: started.message });
      await this.#host.activity(planId, `Could not start the head dev: ${started.message}`);
      await this.#host.publish(planId);
      return;
    }
    db.headDevs.update(planId, { sessionId: started.sessionId, startedAt: this.#host.clock.now().toISOString(), problem: null, rules: headDevRulesHash(plan.id, plan.title) });
    if ((await db.plans.get(planId))?.sidebarFolder?.id !== plan.sidebarFolder?.id) await this.#host.place(planId).catch((error: unknown) => this.#host.onError(error));
    await this.#host.activity(planId, again ? 'Head dev started again (the last one was gone)' : row.catchUp ? 'Head dev started: it interviews you once about what the remaining steps need' : 'Head dev started');
    await this.#host.publish(planId);
  }

  /** The head dev's first message: its instruction and the plan (items, briefs, notes, interview, context). */
  async #seed(plan: PlanRecord, row: HeadDevRecord): Promise<string> {
    const db = this.#db();
    const items = [];
    for (const item of await db.plans.items(plan.id)) {
      const todo = await this.#host.store.todos.get(item.todoId);
      const brief = [todo?.description ?? '', todo?.plan ?? ''].map((part) => part.trim()).filter((part) => part !== '').join('\n\n');
      items.push({ label: item.key ?? item.id, id: item.id, title: todo?.title ?? item.title, state: item.state, brief });
    }
    return headDevSeedMessage({
      planId: plan.id,
      planTitle: plan.title,
      items,
      notes: plan.answers?.notes ?? null,
      interview: row.interview,
      context: await this.#host.askContext(plan.id),
      catchUp: row.catchUp && (row.interview === null || row.interview.length === 0),
    });
  }

  /** Whether session `sessionId` is plan `planId`'s head dev. */
  isHeadDev(sessionId: string, planId: string): boolean {
    const row = this.#host.db()?.headDevs.get(planId);
    return row !== null && row !== undefined && row.sessionId === sessionId;
  }

  /** `POST /api/plans/{id}/head-dev`: starts the head dev again when it is gone (the switch must be on). */
  async restart(planId: string): Promise<void> {
    const db = this.#db();
    const plan = await db.plans.get(planId);
    if (!plan) throw new PlanError(404, 'not-found', `no plan ${planId}`);
    if (over(plan)) throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const row = db.headDevs.ensure(planId, { catchUp: true });
    if (!row.routing) throw new PlanError(409, 'off', 'questions do not go to the head dev: turn "Questions go to the head dev" on first');
    if (!this.#host.env.startHeadDev) throw new PlanError(503, 'unavailable', 'this Switchboard cannot start a head dev');
    await this.ensureStarted(planId);
  }

  /**
   * "Questions go to the head dev" (`PUT /api/plans/{id}` `headDevRouting`): on starts the head dev
   * when it has none (a plan made before D195, or one whose head dev is gone); off gives every held
   * ask back to the developer.
   */
  async setRouting(planId: string, on: boolean, by: string): Promise<void> {
    const db = this.#db();
    const row = db.headDevs.ensure(planId, { routing: on, catchUp: true });
    if (row.routing === on && !(on && row.sessionId === null)) {
      if (on) void this.ensureStarted(planId);
      return;
    }
    db.headDevs.update(planId, { routing: on });
    await this.#host.activity(planId, `Questions go to ${on ? 'the head dev' : 'you'} (by ${by})`);
    if (on) void this.ensureStarted(planId);
    else for (const ask of db.headDevs.held().filter((candidate) => candidate.planId === planId)) await this.#fallback(ask, 'off');
  }

  // ── routing ───────────────────────────────────────────────────────────

  /** The plan step run session `sessionId` works on, with its plan (`null` = not a plan step). */
  async #stepOf(sessionId: string): Promise<{ readonly plan: PlanRecord; readonly item: PlanItemRecord } | null> {
    const db = this.#host.db();
    if (!db) return null;
    const items = await db.plans.itemsByRunSession(sessionId);
    const item = items[items.length - 1];
    if (!item || item.state !== 'running') return null;
    const plan = await db.plans.get(item.planId);
    return plan ? { plan, item } : null;
  }

  /** Whether plan `planId`'s step asks go to the head dev now (see {@link headDevRoute}). */
  async #routes(plan: PlanRecord, kind: 'question' | 'needs-you'): Promise<HeadDevRecord | null> {
    const row = this.#host.db()?.headDevs.get(plan.id) ?? null;
    const session = row?.sessionId ? await this.#host.store.sessions.get(row.sessionId) : null;
    const decision = headDevRoute({ kind, planState: plan.state, routing: row?.routing ?? false, headDev: headDevLiveness(session ? { status: session.status, closedAt: session.closedAt } : null, row?.sessionId != null) });
    return decision.to === 'head-dev' ? row : null;
  }

  /** The question pipeline's hook: a plan step's new question batch is held for the head dev (`true`). */
  async routeQuestion(input: PlanQuestionAsk): Promise<boolean> {
    if (this.#closed) return false;
    const step = await this.#stepOf(input.sessionId);
    if (!step) return false;
    const row = await this.#routes(step.plan, 'question');
    if (!row) return false;
    const ask = this.#db().headDevs.addAsk({
      id: `q${randomBytes(4).toString('hex')}`,
      planId: step.plan.id,
      itemId: step.item.id,
      sessionId: input.sessionId,
      kind: 'question',
      ref: input.batchId,
      label: step.item.key ?? step.item.title,
      questions: input.questions.map((question) => ({ id: question.id, text: question.text, header: question.header, options: question.options.map((option) => ({ label: option.label, description: option.description })), multiSelect: question.multiSelect })),
      ask: null,
    });
    if (!ask) return false;
    this.#held.add(input.batchId);
    void this.#tell(step.plan, step.item, ask, row);
    return true;
  }

  /** D124's hook: a plan step's needs-you stop goes to the head dev (`true`: no "Waiting for you" item). */
  async routeTurnWait(input: { readonly sessionId: string; readonly at: string; readonly ask: string | null }): Promise<boolean> {
    if (this.#closed) return false;
    const db = this.#host.db();
    if (!db) return false;
    const known = db.headDevs.askFor(input.sessionId, 'needs-you', input.at);
    if (known) return known.state === 'held' || known.state === 'answered';
    const step = await this.#stepOf(input.sessionId);
    if (!step) return false;
    const row = await this.#routes(step.plan, 'needs-you');
    if (!row) return false;
    const ask = db.headDevs.addAsk({ id: `q${randomBytes(4).toString('hex')}`, planId: step.plan.id, itemId: step.item.id, sessionId: input.sessionId, kind: 'needs-you', ref: input.at, label: step.item.key ?? step.item.title, questions: [], ask: input.ask });
    if (!ask) return false;
    void this.#tell(step.plan, step.item, ask, row);
    return true;
  }

  /** Sends the head dev the routed ask (a failed send gives it back to the developer). */
  async #tell(plan: PlanRecord, item: PlanItemRecord, ask: HeadDevAskRecord, row: HeadDevRecord): Promise<void> {
    try {
      const session = await this.#host.store.sessions.get(ask.sessionId);
      const text = headDevAskMessage({
        planId: plan.id,
        planTitle: plan.title,
        questionId: ask.id,
        step: { label: ask.label, title: item.title, sessionId: ask.sessionId, agent: session ? (session.title ?? session.name) : ask.sessionId },
        kind: ask.kind,
        questions: ask.questions,
        ask: ask.ask,
      });
      await this.#host.activity(plan.id, `${ask.label} asked the head dev: ${cut(ask.kind === 'question' ? ask.questions.map((question) => question.text).join(' · ') : (ask.ask ?? 'its turn ended waiting for you'), 160)}`);
      await this.#host.publish(plan.id);
      await this.#host.env.send(row.sessionId as string, text);
    } catch (error) {
      this.#host.onError(error);
      await this.#fallback(ask, 'gone').catch((failure: unknown) => this.#host.onError(failure));
    }
  }

  // ── answers ───────────────────────────────────────────────────────────

  /**
   * `POST /agent/v1/plans/{planId}/head-dev/answers` (`plan_answer_step`), only for the plan's head
   * dev: answers a held ask. A question batch is answered as the developer would (an option's label,
   * or an own answer); a needs-you stop's agent gets the answer as a message. The answer is appended
   * to the plan's notes and is a line of the plan's activity.
   */
  async answer(callerSessionId: string, planId: string, body: unknown): Promise<{ readonly questionId: string; readonly step: string; readonly kind: 'question' | 'needs-you'; readonly notes: boolean }> {
    const db = this.#db();
    const row = db.headDevs.get(planId);
    if (!row || row.sessionId !== callerSessionId) throw new PlanError(403, 'not-head-dev', `only the head dev of plan ${planId} answers its steps' asks`);
    const input = isRecord(body) ? body : {};
    const id = typeof input['questionId'] === 'string' ? input['questionId'].trim() : '';
    const ask = id === '' ? null : db.headDevs.ask(id);
    if (!ask || ask.planId !== planId) throw new PlanError(404, 'not-found', `no question ${id || '(none given)'} of plan ${planId}`);
    if (ask.state !== 'held') {
      const why = ask.state === 'answered' ? 'it is answered already' : ask.state === 'fallback' ? `it went back to the developer (${ask.fallbackReason ?? 'timeout'}): they answer it` : `it is closed (${ask.fallbackReason ?? 'answered elsewhere'})`;
      throw new PlanError(409, 'not-held', `question ${id} of ${ask.label}: ${why}`);
    }
    const raw = input['answers'];
    const answers = typeof raw === 'string' ? [raw] : Array.isArray(raw) && raw.every((entry) => typeof entry === 'string') ? (raw as string[]) : null;
    if (!answers || answers.length === 0 || answers.every((entry) => entry.trim() === '')) throw new PlanError(422, 'invalid', 'give answers: one text per question, in order', 'answers');
    const source = typeof input['source'] === 'string' ? input['source'].trim() : '';
    if (source === '') throw new PlanError(422, 'invalid', 'give source: where the answer comes from (the plan notes, the interview, a ticket, the code, or the developer)', 'source');
    const fromDeveloper = input['fromDeveloper'] === true;
    // 2026-12-15: the sweep skips this ask until it is stored as answered (it closed it as "answered elsewhere" mid-answer).
    this.#answering.add(ask.id);
    try {
      if (ask.kind === 'question') {
        const found = await this.#host.store.questions.getBatchWithQuestions(ask.ref);
        if (!found || !isBatchWaiting(found.batch)) {
          db.headDevs.release(ask.id, 'closed', 'answered elsewhere');
          this.#held.delete(ask.ref);
          await this.#host.publish(planId);
          throw new PlanError(409, 'not-held', `question ${id} of ${ask.label} was answered elsewhere or is gone`);
        }
        const mapped = batchAnswers(found.questions.map((question) => ({ id: question.id, options: question.options, multiSelect: question.multiSelect })), answers);
        if (!mapped.ok) throw new PlanError(422, 'invalid', mapped.problem, 'answers');
        const answerQuestion = this.#host.env.answerQuestion;
        if (!answerQuestion) throw new PlanError(503, 'unavailable', 'this Switchboard cannot answer a question for a step');
        const refused = await answerQuestion(ask.ref, { answers: mapped.answers });
        if (refused !== null) throw new PlanError(409, 'not-held', `the step's question could not be answered: ${refused}`);
      } else {
        await this.#host.env.send(ask.sessionId, headDevReplyText({ answer: answers.join('\n'), source, fromDeveloper }));
      }
      db.headDevs.answer(ask.id, { answer: answers.join('\n'), source, byDeveloper: fromDeveloper });
    } finally {
      this.#answering.delete(ask.id);
    }
    this.#held.delete(ask.ref);
    let notes = true;
    try {
      await this.#host.appendNotes(planId, headDevAnswerNote({ stepLabel: ask.label, questions: ask.kind === 'question' ? ask.questions.map((question) => question.text) : [ask.ask ?? 'its turn ended waiting for the developer'], answers, source, fromDeveloper }), 'the head dev');
    } catch (error) {
      notes = false;
      if (!(error instanceof PlanError)) this.#host.onError(error);
    }
    await this.#host.activity(planId, `Head dev answered ${ask.label} (source: ${cut(source, 120)})${fromDeveloper ? ' — you decided it' : ''}`);
    await this.#host.publish(planId);
    await this.#publishInbox();
    return { questionId: ask.id, step: ask.label, kind: ask.kind, notes };
  }

  /**
   * `POST /agent/v1/plans/{planId}/interview` (`plan_record_interview`): the plan's interview record,
   * made after the plan (a Jira import's interview): kept with the head dev (added to an earlier
   * record), appended to the plan's notes, and sent to a live head dev.
   */
  async recordInterview(callerSessionId: string, planId: string, body: unknown, by: string): Promise<{ readonly entries: number }> {
    const db = this.#db();
    const plan = await db.plans.get(planId);
    if (!plan) throw new PlanError(404, 'not-found', `no plan ${planId}`);
    if (over(plan)) throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const read = readInterview(isRecord(body) ? body['interview'] : undefined);
    if (!read.ok) throw new PlanError(422, 'invalid', read.kind === 'missing' ? 'give interview: the questions you asked the developer and their answers ([{ question, answer }], at least one)' : read.problem, 'interview');
    const row = db.headDevs.ensure(planId, { catchUp: false });
    const merged = [...(row.interview ?? []), ...read.interview];
    db.headDevs.update(planId, { interview: merged });
    await this.#host.appendNotes(planId, interviewNotesText(read.interview, `Interview with the developer (recorded by ${by})`), by);
    const session = row.sessionId ? await this.#host.store.sessions.get(row.sessionId) : null;
    if (row.sessionId && session && session.closedAt === null && row.sessionId !== callerSessionId) {
      await this.#host.env.send(row.sessionId, headDevInterviewMessage({ planId, planTitle: plan.title, interview: read.interview, by })).catch((error: unknown) => this.#host.onError(error));
    }
    await this.#host.activity(planId, `Interview recorded by ${by} (${read.interview.length} answer${read.interview.length === 1 ? '' : 's'})`);
    await this.#host.publish(planId);
    return { entries: read.interview.length };
  }

  // ── the interview gate ────────────────────────────────────────────────

  /**
   * D195 ruling 4: an agent's `plan_create` needs an interview record. Answers the record, or `null`
   * when the developer's Skip interview lets this one through (it is used once the plan is made:
   * {@link consumeSkip}). Without either: the "Interview first" Inbox item is raised on the agent and
   * the call is refused (422 `interview-required`, the text tells the agent to interview first).
   */
  async gate(sessionId: string, value: unknown): Promise<PlanInterview | null> {
    const read = readInterview(value);
    if (read.ok) return read.interview;
    if (read.kind === 'invalid') throw new PlanError(422, 'invalid', `${read.problem}. ${INTERVIEW_REQUIRED_MESSAGE}`, 'interview');
    if (this.#db().headDevs.hasSkip(sessionId)) return null;
    const session = await this.#host.store.sessions.get(sessionId);
    const who = session ? (session.title ?? session.name) : 'An agent';
    await this.#host.env.interviewNotice?.({ sessionId, title: `Interview first: ${cut(who, 80)} wants to make a plan`, detail: 'Its plan_create was refused because it has not interviewed you yet. Answer its questions in its chat, or choose Skip interview to let it make this one plan without an interview.' }).catch((error: unknown) => this.#host.onError(error));
    throw new PlanError(422, 'interview-required', INTERVIEW_REQUIRED_MESSAGE, 'interview');
  }

  /** The plan was made: a Skip interview is used up, and the "Interview first" items close. */
  async consumeSkip(sessionId: string, skipped: boolean): Promise<void> {
    if (skipped) this.#db().headDevs.takeSkip(sessionId);
    await this.#host.env.closeInterviewNotices?.(sessionId, skipped ? 'skipped' : 'interviewed').catch((error: unknown) => this.#host.onError(error));
  }

  /** The Inbox's Skip interview (the developer only: an Inbox action): lets the agent's next plan_create through once, and tells it. */
  async grantSkip(sessionId: string): Promise<string | null> {
    const db = this.#host.db();
    if (!db) return 'Plans is not available';
    if (!(await this.#host.store.sessions.get(sessionId))) return 'the agent is gone';
    db.headDevs.grantSkip(sessionId);
    await this.#host.env.send(sessionId, 'The developer chose Skip interview: your next plan_create goes through without an interview record (this one time). Call plan_create again now.').catch((error: unknown) => this.#host.onError(error));
    return null;
  }

  // ── fallback ──────────────────────────────────────────────────────────

  /** Looks at every held ask once (timeouts, a head dev that stopped, an ask answered elsewhere). */
  sweep(): void {
    const next = this.#sweeping.then(() => this.#sweepOnce()).then(() => this.#checkSteps());
    this.#sweeping = next.catch((error: unknown) => this.#host.onError(error));
  }

  async #sweepOnce(): Promise<void> {
    const db = this.#host.db();
    if (!db || this.#closed) return;
    const now = this.#host.clock.now().getTime();
    for (const ask of db.headDevs.held()) {
      if (this.#answering.has(ask.id)) continue;
      const plan = await db.plans.get(ask.planId);
      if (!plan) {
        db.headDevs.release(ask.id, 'closed', 'the plan is gone');
        this.#held.delete(ask.ref);
        continue;
      }
      if (ask.kind === 'question') {
        const batch = await this.#host.store.questions.getBatch(ask.ref);
        if (!batch || !isBatchWaiting(batch)) {
          await this.#close(ask, 'answered elsewhere');
          continue;
        }
      } else {
        const step = await this.#host.store.sessions.get(ask.sessionId);
        if (!step || step.closedAt !== null || !turnWaits(step.turnWait) || step.turnWait.at !== ask.ref) {
          await this.#close(ask, 'the step went on');
          continue;
        }
      }
      if (over(plan)) {
        await this.#fallback(ask, 'plan-over');
        continue;
      }
      const row = db.headDevs.get(plan.id);
      if (!row || !row.routing) {
        await this.#fallback(ask, 'off');
        continue;
      }
      const head = row.sessionId ? await this.#host.store.sessions.get(row.sessionId) : null;
      const asking = head ? (await this.#host.store.questions.listBatches({ sessionId: head.id, states: ['open', 'stale'] })).some(isBatchWaiting) || turnWaits(head.turnWait) : false;
      const why = headDevFallsBack({
        heldAt: Date.parse(ask.createdAt),
        now,
        timeoutMs: this.#timeoutMs,
        headDev: headDevLiveness(head ? { status: head.status, closedAt: head.closedAt } : null, row.sessionId !== null),
        headDevWorking: head?.status === 'run',
        headDevAsking: asking,
      });
      if (why) await this.#fallback(ask, why);
    }
  }

  /** D217: the earliest time running step `itemId` is checked (again). */
  #nextCheckAt(itemId: string, startedAt: string): number {
    return Math.max(Date.parse(startedAt), this.#checked.get(itemId) ?? this.#activatedAt) + this.#stepCheckMs;
  }

  /** D218: what the watch looks at in plan `plan`, for its page. */
  async #watchOf(plan: PlanRecord): Promise<PlanStepWatch> {
    const steps: Array<PlanStepWatch['steps'][number]> = [];
    for (const item of (await this.#host.db()?.plans.items(plan.id)) ?? []) {
      if (item.state !== 'running' || item.startedAt === null) continue;
      const session = item.runSessionId ? await this.#host.store.sessions.get(item.runSessionId) : null;
      const checked = this.#checked.get(item.id);
      steps.push({ itemId: item.id, lastActivityAt: session?.lastActivityAt ?? null, checkedAt: checked === undefined ? null : new Date(checked).toISOString(), nextAt: new Date(this.#nextCheckAt(item.id, item.startedAt)).toISOString() });
    }
    return { everyMinutes: Math.round(this.#stepCheckMs / 60_000), steps };
  }

  /**
   * D217 · the watch over long-running steps: a step that has run for {@link HEAD_DEV_STEP_CHECK_MS}
   * and stopped, went quiet or runs past its estimate is put to its plan's head dev, all such steps
   * of the plan in one message, again after each further interval until it moves on. While the head
   * dev works or waits for the developer it gets none (they would pile up): it is asked once it is free.
   */
  async #checkSteps(): Promise<void> {
    const db = this.#host.db();
    if (!db || this.#closed) return;
    const now = this.#host.clock.now().getTime();
    const running = new Set<string>();
    for (const plan of await db.plans.list()) {
      if (plan.state !== 'running' && plan.state !== 'paused') continue;
      const due = new Set<string>();
      for (const item of await db.plans.items(plan.id)) {
        if (item.state !== 'running' || item.startedAt === null) continue;
        running.add(item.id);
        if (now >= this.#nextCheckAt(item.id, item.startedAt)) due.add(item.id);
      }
      const row = db.headDevs.get(plan.id);
      if (due.size === 0 || !row?.routing || row.sessionId === null) continue;
      const head = await this.#host.store.sessions.get(row.sessionId);
      if (!head || head.closedAt !== null || head.status === 'run' || head.status === 'need' || head.status === 'fail') continue;
      const steps: HeadDevStepCheck[] = [];
      for (const item of await this.#host.items(plan)) {
        if (!due.has(item.id)) continue;
        const session = item.runSessionId ? await this.#host.store.sessions.get(item.runSessionId) : null;
        const lastActivityAt = session?.lastActivityAt ?? null;
        const reason = headDevStepCheckReason({ item, lastActivityAt, now, afterMs: this.#stepCheckMs });
        if (reason === null) continue;
        const minutesSince = (at: string): number => Math.max(0, Math.round((now - Date.parse(at)) / 60_000));
        steps.push({ item, reason, runningMinutes: minutesSince(item.startedAt as string), quietMinutes: lastActivityAt === null ? null : minutesSince(lastActivityAt), todoState: (await this.#host.store.todos.get(item.todoId))?.state ?? null });
      }
      if (steps.length === 0 || this.#closed) continue;
      for (const step of steps) this.#checked.set(step.item.id, now);
      await this.#host.env.send(row.sessionId, headDevStepCheckMessage({ planId: plan.id, planTitle: plan.title, steps }));
      await this.#host.activity(plan.id, `Switchboard asked the head dev to check ${steps.map((step) => step.item.key ?? step.item.title).join(', ')}`);
      await this.#host.publish(plan.id);
    }
    for (const id of this.#checked.keys()) if (!running.has(id)) this.#checked.delete(id);
  }

  async #close(ask: HeadDevAskRecord, reason: string): Promise<void> {
    // Being answered: the answer settles it (the sweep may have read it as held just before).
    if (this.#answering.has(ask.id) || !this.#db().headDevs.release(ask.id, 'closed', reason)) return;
    this.#held.delete(ask.ref);
    await this.#host.publish(ask.planId);
  }

  /** Gives a held ask back to the developer: the question batch shows in the Inbox (with its toast), a needs-you stop raises "Waiting for you". */
  async #fallback(ask: HeadDevAskRecord, why: 'gone' | 'timeout' | 'off' | 'plan-over'): Promise<void> {
    const db = this.#db();
    const text = headDevFallbackText(ask.label, why, Math.round(this.#timeoutMs / 60_000));
    if (!db.headDevs.release(ask.id, 'fallback', why)) return;
    this.#held.delete(ask.ref);
    if (ask.kind === 'question') {
      const found = await this.#host.store.questions.getBatchWithQuestions(ask.ref);
      if (found) this.#host.bus.publish('questionBatch', { sessionId: found.batch.sessionId, batchId: found.batch.id, questions: found.questions.map((question) => toQuestion(question, found.batch)) });
      await this.#publishInbox();
    } else {
      await this.#host.env.needsYouAgain?.({ sessionId: ask.sessionId, at: ask.ref, ask: ask.ask }).catch((error: unknown) => this.#host.onError(error));
    }
    await this.#host.activity(ask.planId, text);
    await this.#host.publish(ask.planId);
  }

  async #publishInbox(): Promise<void> {
    this.#host.bus.publish('inboxChanged', await inboxChangedPayload(this.#host.store));
  }

  // ── the view ──────────────────────────────────────────────────────────

  /** Plan `plan`'s head dev, its log and the items with an ask held for it (`null` when it has no head dev row). */
  async view(plan: PlanRecord): Promise<{ readonly headDev: PlanHeadDevView; readonly log: PlanHeadDevEntry[]; readonly heldItems: ReadonlySet<string> } | null> {
    const db = this.#host.db();
    const row = db?.headDevs.get(plan.id) ?? null;
    if (!db || !row) return null;
    const session = row.sessionId ? await this.#host.store.sessions.get(row.sessionId) : null;
    const asking = session ? (await this.#host.store.questions.listBatches({ sessionId: session.id, states: ['open', 'stale'] })).some(isBatchWaiting) || (session.status === 'need' && turnWaits(session.turnWait)) : false;
    const asks = db.headDevs.asksOf(plan.id);
    const heldItems = new Set(asks.filter((ask) => ask.state === 'held').map((ask) => ask.itemId));
    return {
      headDev: {
        sessionId: row.sessionId,
        routing: row.routing,
        status: headDevStatus({ routing: row.routing, sessionId: row.sessionId, session: session ? { status: session.status, closedAt: session.closedAt } : null, asking, planOver: over(plan) }),
        held: asks.filter((ask) => ask.state === 'held').length,
        interviewed: row.interview !== null && row.interview.length > 0,
        problem: row.problem,
        ...(plan.state === 'running' || plan.state === 'paused' ? { watch: await this.#watchOf(plan) } : {}),
      },
      log: asks.map((ask) => ({
        id: ask.id,
        itemId: ask.itemId,
        stepLabel: ask.label,
        kind: ask.kind,
        question: ask.kind === 'question' ? ask.questions.map((question) => question.text).join('\n') : (ask.ask ?? ''),
        state: ask.state,
        answer: ask.answer,
        source: ask.source,
        byDeveloper: ask.byDeveloper,
        at: ask.createdAt,
        answeredAt: ask.answeredAt,
        fallbackReason: ask.fallbackReason,
      })),
      heldItems,
    };
  }

  /** D197: plan `planId`'s interview record (`null` = none). */
  interviewOf(planId: string): PlanInterview | null {
    return this.#host.db()?.headDevs.get(planId)?.interview ?? null;
  }

  // ── step events (D197) ────────────────────────────────────────────────

  /** D197: the step events told (or primed) since start, by {@link HeadDevStepEvent.key}. */
  readonly #told = new Set<string>();

  /** D197: at activation, the events plan `planId`'s items are in already are never told (a restart tells nothing again). */
  primeStepEvents(items: readonly PlanItem[]): void {
    for (const event of headDevStepEvents(items)) this.#told.add(event.key);
  }

  /**
   * D197 · after every change of plan `plan` (its view's `items`): each step event not told before
   * (done, stopped, failed, red checks, ready to merge) is sent to its head dev, once, while the plan
   * runs or is paused, its switch is on and its head dev session is open. An event seen while it
   * cannot be told is not told later.
   */
  async stepEvents(plan: PlanRecord, items: readonly PlanItem[]): Promise<void> {
    const fresh = headDevStepEvents(items).filter((event) => !this.#told.has(event.key));
    if (fresh.length === 0) return;
    for (const event of fresh) this.#told.add(event.key);
    if (this.#closed || (plan.state !== 'running' && plan.state !== 'paused')) return;
    const row = this.#host.db()?.headDevs.get(plan.id);
    if (!row || !row.routing || row.sessionId === null) return;
    const session = await this.#host.store.sessions.get(row.sessionId);
    if (!session || session.closedAt !== null) return;
    for (const event of fresh) await this.#host.env.send(row.sessionId, headDevStepEventMessage({ planId: plan.id, planTitle: plan.title, event })).catch((error: unknown) => this.#host.onError(error));
  }

  /** D199 · a plan-wide event (the tests switched to local) for plan `plan`'s head dev, gated like {@link stepEvents}; not told later. */
  async planEvent(plan: PlanRecord, text: string): Promise<void> {
    if (this.#closed || (plan.state !== 'running' && plan.state !== 'paused')) return;
    const row = this.#host.db()?.headDevs.get(plan.id);
    if (!row || !row.routing || row.sessionId === null) return;
    const session = await this.#host.store.sessions.get(row.sessionId);
    if (!session || session.closedAt !== null) return;
    await this.#host.env.send(row.sessionId, `Plan "${plan.title}" [${plan.id}]: ${text}`).catch((error: unknown) => this.#host.onError(error));
  }

  /** D137: the head dev sessions of plans that are not done or cancelled (the archive keeps them). */
  async liveSessions(): Promise<string[]> {
    const db = this.#host.db();
    if (!db) return [];
    const out: string[] = [];
    for (const row of db.headDevs.list()) {
      if (row.sessionId === null) continue;
      const plan = await db.plans.get(row.planId);
      if (plan && !over(plan)) out.push(row.sessionId);
    }
    return out;
  }
}
