import type { StatementSync } from 'node:sqlite';
import type { PlanInterview } from '../../core/plan-head-dev.ts';
import type { RepoContext } from '../db/context.ts';

/** D195 (`plans.db` migration 8): a plan's head dev (`plan_head_devs`). */
export interface HeadDevRecord {
  readonly planId: string;
  /** The head dev's session, `null` until it was started. */
  readonly sessionId: string | null;
  /** "Questions go to the head dev". */
  readonly routing: boolean;
  readonly interview: PlanInterview | null;
  /** The plan existed before D195: the head dev's first message is the catch-up interview. */
  readonly catchUp: boolean;
  /** Why the last start failed, `null` = none. */
  readonly problem: string | null;
  readonly startedAt: string | null;
  /** A hash of the rules its session was last given (`headDevRulesHash`), `null` = never recorded. */
  readonly rules: string | null;
  readonly createdAt: string;
}

/** The questions of a routed question batch, as stored. */
export interface HeadDevStoredQuestion {
  readonly id: string;
  readonly text: string;
  readonly header: string | null;
  readonly options: ReadonlyArray<{ readonly label: string; readonly description: string | null }>;
  readonly multiSelect: boolean;
}

/** D195: a step's ask routed to the head dev (`plan_head_dev_asks`). */
export interface HeadDevAskRecord {
  readonly id: string;
  readonly planId: string;
  readonly itemId: string;
  /** The step's run session. */
  readonly sessionId: string;
  readonly kind: 'question' | 'needs-you';
  /** The question batch id, or the turn wait's time (a needs-you stop). */
  readonly ref: string;
  /** The step as the plan names it (its key, else its title), when it asked. */
  readonly label: string;
  readonly questions: readonly HeadDevStoredQuestion[];
  /** A needs-you stop's ask (`null` for a question). */
  readonly ask: string | null;
  readonly state: 'held' | 'answered' | 'fallback' | 'closed';
  readonly answer: string | null;
  readonly source: string | null;
  readonly byDeveloper: boolean;
  readonly fallbackReason: string | null;
  readonly createdAt: string;
  readonly answeredAt: string | null;
}

type Row = Record<string, unknown>;

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parse(value: unknown): unknown {
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function headDev(row: Row): HeadDevRecord {
  const interview = parse(row['interview']);
  return {
    planId: String(row['plan_id']),
    sessionId: text(row['session_id']),
    routing: Number(row['routing']) === 1,
    interview: Array.isArray(interview) ? (interview as PlanInterview) : null,
    catchUp: Number(row['catch_up']) === 1,
    problem: text(row['problem']),
    startedAt: text(row['started_at']),
    rules: text(row['rules']),
    createdAt: String(row['created_at']),
  };
}

function ask(row: Row): HeadDevAskRecord {
  const question = parse(row['question']) as { questions?: unknown; ask?: unknown; label?: unknown } | null;
  return {
    id: String(row['id']),
    planId: String(row['plan_id']),
    itemId: String(row['item_id']),
    sessionId: String(row['session_id']),
    kind: row['kind'] === 'needs-you' ? 'needs-you' : 'question',
    ref: String(row['ref']),
    label: typeof question?.label === 'string' ? question.label : String(row['item_id']),
    questions: Array.isArray(question?.questions) ? (question.questions as HeadDevStoredQuestion[]) : [],
    ask: typeof question?.ask === 'string' ? question.ask : null,
    state: String(row['state']) as HeadDevAskRecord['state'],
    answer: text(row['answer']),
    source: text(row['source']),
    byDeveloper: Number(row['by_developer']) === 1,
    fallbackReason: text(row['fallback_reason']),
    createdAt: String(row['created_at']),
    answeredAt: text(row['answered_at']),
  };
}

/**
 * D195 · the head devs' storage in `plans.db` (migration 8). Synchronous (node:sqlite) so the
 * Inbox's routing hooks can decide before anything is published.
 */
export class HeadDevRepository {
  readonly #ctx: RepoContext;
  readonly #statements = new Map<string, StatementSync>();

  constructor(ctx: RepoContext) {
    this.#ctx = ctx;
  }

  #statement(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#ctx.db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  /** Plan `planId`'s head dev row, `null` = none. */
  get(planId: string): HeadDevRecord | null {
    const row = this.#statement('SELECT * FROM plan_head_devs WHERE plan_id = ?').get(planId) as Row | undefined;
    return row ? headDev(row) : null;
  }

  /** Every head dev row. */
  list(): HeadDevRecord[] {
    return (this.#statement('SELECT * FROM plan_head_devs ORDER BY created_at, plan_id').all() as Row[]).map(headDev);
  }

  /** The plan whose head dev is session `sessionId`, `null` = none. */
  planOfSession(sessionId: string): string | null {
    const row = this.#statement('SELECT plan_id FROM plan_head_devs WHERE session_id = ?').get(sessionId) as Row | undefined;
    return row ? String(row['plan_id']) : null;
  }

  /** Makes plan `planId`'s row when it has none (answers the row). */
  ensure(planId: string, input: { readonly routing?: boolean; readonly interview?: PlanInterview | null; readonly catchUp?: boolean } = {}): HeadDevRecord {
    this.#statement('INSERT OR IGNORE INTO plan_head_devs (plan_id, routing, interview, catch_up, created_at) VALUES (?, ?, ?, ?, ?)').run(
      planId,
      input.routing === false ? 0 : 1,
      input.interview ? JSON.stringify(input.interview) : null,
      input.catchUp === true ? 1 : 0,
      this.#ctx.now(),
    );
    return this.get(planId) as HeadDevRecord;
  }

  update(planId: string, patch: { readonly sessionId?: string | null; readonly routing?: boolean; readonly interview?: PlanInterview | null; readonly problem?: string | null; readonly startedAt?: string | null; readonly catchUp?: boolean; readonly rules?: string | null }): void {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    if (patch.sessionId !== undefined) (sets.push('session_id = ?'), values.push(patch.sessionId));
    if (patch.routing !== undefined) (sets.push('routing = ?'), values.push(patch.routing ? 1 : 0));
    if (patch.interview !== undefined) (sets.push('interview = ?'), values.push(patch.interview ? JSON.stringify(patch.interview) : null));
    if (patch.problem !== undefined) (sets.push('problem = ?'), values.push(patch.problem));
    if (patch.startedAt !== undefined) (sets.push('started_at = ?'), values.push(patch.startedAt));
    if (patch.catchUp !== undefined) (sets.push('catch_up = ?'), values.push(patch.catchUp ? 1 : 0));
    if (patch.rules !== undefined) (sets.push('rules = ?'), values.push(patch.rules));
    if (sets.length === 0) return;
    this.#ctx.db.prepare(`UPDATE plan_head_devs SET ${sets.join(', ')} WHERE plan_id = ?`).run(...values, planId);
  }

  // ── asks ──────────────────────────────────────────────────────────────

  /** Stores a held ask; `null` when one for the same step, kind and ref exists already. */
  addAsk(input: { readonly id: string; readonly planId: string; readonly itemId: string; readonly sessionId: string; readonly kind: 'question' | 'needs-you'; readonly ref: string; readonly label: string; readonly questions: readonly HeadDevStoredQuestion[]; readonly ask: string | null }): HeadDevAskRecord | null {
    const result = this.#statement('INSERT OR IGNORE INTO plan_head_dev_asks (id, plan_id, item_id, session_id, kind, ref, question, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      input.id,
      input.planId,
      input.itemId,
      input.sessionId,
      input.kind,
      input.ref,
      JSON.stringify(input.kind === 'question' ? { label: input.label, questions: input.questions } : { label: input.label, ask: input.ask }),
      'held',
      this.#ctx.now(),
    );
    return Number(result.changes) > 0 ? this.ask(input.id) : null;
  }

  ask(id: string): HeadDevAskRecord | null {
    const row = this.#statement('SELECT * FROM plan_head_dev_asks WHERE id = ?').get(id) as Row | undefined;
    return row ? ask(row) : null;
  }

  /** The ask of step session `sessionId` for `kind` / `ref`, `null` = none. */
  askFor(sessionId: string, kind: 'question' | 'needs-you', ref: string): HeadDevAskRecord | null {
    const row = this.#statement('SELECT * FROM plan_head_dev_asks WHERE session_id = ? AND kind = ? AND ref = ?').get(sessionId, kind, ref) as Row | undefined;
    return row ? ask(row) : null;
  }

  /** Every held ask (all plans). */
  held(): HeadDevAskRecord[] {
    return (this.#statement("SELECT * FROM plan_head_dev_asks WHERE state = 'held' ORDER BY created_at, id").all() as Row[]).map(ask);
  }

  /** Plan `planId`'s asks, newest first (at most `limit`). */
  asksOf(planId: string, limit = 200): HeadDevAskRecord[] {
    return (this.#statement('SELECT * FROM plan_head_dev_asks WHERE plan_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(planId, limit) as Row[]).map(ask);
  }

  /** Answers a held ask; `false` when it is no longer held. */
  answer(id: string, input: { readonly answer: string; readonly source: string; readonly byDeveloper: boolean }): boolean {
    const result = this.#statement("UPDATE plan_head_dev_asks SET state = 'answered', answer = ?, source = ?, by_developer = ?, answered_at = ? WHERE id = ? AND state = 'held'").run(input.answer, input.source, input.byDeveloper ? 1 : 0, this.#ctx.now(), id);
    return Number(result.changes) > 0;
  }

  /** Moves a held ask to `fallback` or `closed` with `reason`; `false` when it is no longer held. */
  release(id: string, state: 'fallback' | 'closed', reason: string): boolean {
    const result = this.#statement("UPDATE plan_head_dev_asks SET state = ?, fallback_reason = ?, answered_at = ? WHERE id = ? AND state = 'held'").run(state, reason, this.#ctx.now(), id);
    return Number(result.changes) > 0;
  }

  // ── Skip interview ────────────────────────────────────────────────────

  grantSkip(sessionId: string): void {
    this.#statement('INSERT OR REPLACE INTO plan_interview_skips (session_id, granted_at) VALUES (?, ?)').run(sessionId, this.#ctx.now());
  }

  /** Uses session `sessionId`'s Skip interview (once): `true` when there was one. */
  takeSkip(sessionId: string): boolean {
    const result = this.#statement('DELETE FROM plan_interview_skips WHERE session_id = ?').run(sessionId);
    return Number(result.changes) > 0;
  }

  hasSkip(sessionId: string): boolean {
    return this.#statement('SELECT 1 FROM plan_interview_skips WHERE session_id = ?').get(sessionId) !== undefined;
  }
}
