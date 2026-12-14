import type { RunFolderMoved, RunFolderOwner } from '../../core/plan-run-folder.ts';

/**
 * D99 · the seams Plans plugs into the rest of Switchboard (`docs/plans-removal.md` lists
 * every call site). Each is a no-op until a {@link PlanService} registers itself for the store
 * (`registerPlanHooks`). Keyed by the main `Store` object (one app, one store), like Team's.
 */
export interface PlanHooks {
  /** D83: session `from` was continued in the fresh session `to` (its todos, ids kept, moved there). */
  sessionContinued(from: string, to: string): Promise<void>;
  /** D102: the Inbox's "Ready to merge" item's Merge: answers `null` when merged, else why not. */
  inboxMerge(planId: string, itemId: string): Promise<string | null>;
  /** D115 follow-ups: the Inbox's "wait for repositories" item's Ask again: answers `null` when asked, else why not (absent: refused). */
  inboxAskRepos?(planId: string): Promise<string | null>;
  /** D108: every plan item that ended (merged, failed, blocked), for Insights; `null` while Plans is off or `plans.db` is unavailable. */
  outcomes(): Promise<PlanItemOutcome[] | null>;
  /** Team (D100) hook (docs/team-removal.md), D100 follow-up 2026-10-16: the plan items of these todos (Team's sidebar member rows name them); empty while off. */
  itemsOfTodos(todoIds: readonly string[]): Promise<PlanItemRef[]>;
  /** D134 (Usage breakdown): the sessions that run plan items (their kind is "plan step"); empty while unavailable. */
  runSessionIds?(): Promise<string[]>;
  /**
   * D137 (the archive): the sessions a plan still needs: the source (owner) session of every plan
   * that is not finished (`plan`), and every item's run session while its plan runs or is paused
   * (`plan-step`); `null` while `plans.db` is unavailable (the archive then deletes nothing).
   */
  archiveHolds?(): Promise<ReadonlyMap<string, 'plan' | 'plan-step'> | null>;
  /** D151: every plan whose runs go into a sidebar folder, with its state (the folder-move rule). */
  runFolders?(): Promise<RunFolderOwner[]>;
  /** D151: the projects whose runs folder a sidebar move took elsewhere (an activity line each). */
  runFoldersMoved?(moves: readonly RunFolderMoved[]): Promise<void>;
  /**
   * D195: a new question batch of session `sessionId`: `true` when it is a plan step's question
   * routed to the plan's head dev (held: not in the developer's Inbox, no toast), `false` = as before.
   */
  routeQuestion?(input: PlanQuestionAsk): Promise<boolean>;
  /**
   * D195: session `sessionId`'s turn ended waiting for the developer (D124, the turn wait at `at`):
   * `true` when it is a plan step's needs-you stop routed to the plan's head dev (no "Waiting for you" item is raised).
   */
  routeTurnWait?(input: { readonly sessionId: string; readonly at: string; readonly ask: string | null }): Promise<boolean>;
  /** D195: the question batches held for a head dev now (left out of the developer's Inbox). */
  heldBatchIds?(): ReadonlySet<string>;
  /** D195: the Inbox's "Interview first" item's Skip interview: answers `null` when granted, else why not. */
  inboxSkipInterview?(sessionId: string): Promise<string | null>;
}

/** D195: a new question batch as the routing hook gets it. */
export interface PlanQuestionAsk {
  readonly sessionId: string;
  readonly batchId: string;
  readonly questions: ReadonlyArray<{ readonly id: string; readonly text: string; readonly header: string | null; readonly options: ReadonlyArray<{ readonly label: string; readonly description: string | null }>; readonly multiSelect: boolean }>;
}

/** D100 follow-up 2026-10-16: a plan item as Team's sidebar names a member's current item. */
export interface PlanItemRef {
  readonly todoId: string;
  /** Its ticket key (`PROJ-14`), `null` when it has none. */
  readonly key: string | null;
  readonly title: string;
}

/** D108: a plan item's outcome as Insights reads it (`docs/insights.md` → *Outcomes and rework*). */
export interface PlanItemOutcome {
  readonly itemId: string;
  readonly runSessionId: string | null;
  readonly outcome: 'merged' | 'failed' | 'blocked';
  /** When it ended: merged / done / last change (ISO). */
  readonly at: string;
}

const registry = new WeakMap<object, PlanHooks>();

/** Registers Plans' hooks for `store`; returns the unregister function. */
export function registerPlanHooks(store: object, hooks: PlanHooks): () => void {
  registry.set(store, hooks);
  return () => {
    if (registry.get(store) === hooks) registry.delete(store);
  };
}

/**
 * D83 seam (Continue in a fresh session): the plans whose source is `from` follow it to `to`, and
 * items run by `from` are run by `to`. A no-op while Plans is off: the move is then made when Plans
 * is switched on (from the sessions' `continuedTo` / `continuedFrom` links, `docs/plans.md`).
 */
export async function plansFollowContinuation(store: object, from: string, to: string): Promise<void> {
  await registry.get(store)?.sessionContinued(from, to);
}

/**
 * D102 seam (the Inbox's "Ready to merge" item, `system-items.ts`): merges plan item `itemId`
 * of plan `planId`. Answers `null` when merged, else the refusal's message (Plans off included).
 */
export async function plansInboxMerge(store: object, planId: string, itemId: string): Promise<string | null> {
  const hooks = registry.get(store);
  return hooks ? hooks.inboxMerge(planId, itemId) : 'Plans is not available (it has not started)';
}

/**
 * D115 follow-ups seam (the Inbox's "wait for repositories" item, `system-items.ts`): asks plan
 * `planId`'s agent again to pick its items' repositories. Answers `null` when asked, else the
 * refusal's message (Plans off included).
 */
export async function plansInboxAskRepos(store: object, planId: string): Promise<string | null> {
  const hooks = registry.get(store);
  if (!hooks) return 'Plans is not available (it has not started)';
  return hooks.inboxAskRepos ? hooks.inboxAskRepos(planId) : 'this Switchboard cannot ask the plan\'s agent';
}

/**
 * D108 seam (Insights, `src/server/insights/service.ts`): the plan items' outcomes; `null`
 * while Plans is off (no hooks registered) or its database is unavailable.
 */
export async function plansInsightOutcomes(store: object): Promise<PlanItemOutcome[] | null> {
  const hooks = registry.get(store);
  return hooks ? hooks.outcomes() : null;
}

/**
 * Team (D100) hook (docs/team-removal.md), D100 follow-up 2026-10-16 seam (Team's sidebar member rows, `src/server/team/service.ts`): the
 * plan items of the todos `todoIds` (their keys and titles); empty while Plans is off.
 */
export async function plansItemsOfTodos(store: object, todoIds: readonly string[]): Promise<PlanItemRef[]> {
  const hooks = registry.get(store);
  return hooks && todoIds.length > 0 ? hooks.itemsOfTodos(todoIds) : [];
}

/**
 * D134 seam (Insights → Usage breakdown, `src/server/insights/usage.ts`): the sessions that run
 * plan items; empty while Plans is unavailable.
 */
export async function plansRunSessionIds(store: object): Promise<string[]> {
  const hooks = registry.get(store);
  return hooks?.runSessionIds ? hooks.runSessionIds() : [];
}

/**
 * D137 seam (the archive, `src/server/sessions/archive.ts`): the sessions plans still need, which
 * the archive never deletes; empty without Plans (no hooks registered: demo mode, tests), `null`
 * while Plans has not opened `plans.db` or cannot (the archive then deletes nothing).
 */
export async function plansArchiveHolds(store: object): Promise<ReadonlyMap<string, 'plan' | 'plan-step'> | null> {
  const hooks = registry.get(store);
  return hooks?.archiveHolds ? hooks.archiveHolds() : new Map();
}

/**
 * D151 seam (the sidebar's folder move, `src/server/api/sidebar.ts`): the plans whose runs go into a
 * sidebar folder, with their state; empty without Plans (no hooks registered) or while `plans.db` is
 * not open (a move is then not held).
 */
export async function plansRunFolders(store: object): Promise<RunFolderOwner[]> {
  const hooks = registry.get(store);
  return hooks?.runFolders ? hooks.runFolders() : [];
}

const NOTHING_HELD: ReadonlySet<string> = new Set();

/**
 * D195 seam (the question pipeline, `src/server/inbox/pipeline.ts`): whether a new question batch is a
 * plan step's question that goes to the plan's head dev (`true`: held, not the developer's); `false`
 * without Plans or when it is not routed. A failing hook never holds a question.
 */
export async function plansRouteQuestion(store: object, input: PlanQuestionAsk): Promise<boolean> {
  const hooks = registry.get(store);
  if (!hooks?.routeQuestion) return false;
  return hooks.routeQuestion(input).catch((error: unknown) => {
    console.error('switchboard plans head dev:', error);
    return false;
  });
}

/** D195 seam (D124's "Waiting for you", `src/server/inbox/turn-waiting.ts`): whether a step's needs-you stop goes to its plan's head dev. */
export async function plansRouteTurnWait(store: object, input: { readonly sessionId: string; readonly at: string; readonly ask: string | null }): Promise<boolean> {
  const hooks = registry.get(store);
  if (!hooks?.routeTurnWait) return false;
  return hooks.routeTurnWait(input).catch((error: unknown) => {
    console.error('switchboard plans head dev:', error);
    return false;
  });
}

/** D195 seam (`src/server/inbox/wire.ts`): the question batches held for a head dev (empty without Plans). */
export function plansHeldBatchIds(store: object): ReadonlySet<string> {
  return registry.get(store)?.heldBatchIds?.() ?? NOTHING_HELD;
}

/** D195 seam (the "Interview first" item's Skip interview, `system-items.ts`): answers `null` when granted. */
export async function plansInboxSkipInterview(store: object, sessionId: string): Promise<string | null> {
  const hooks = registry.get(store);
  if (!hooks) return 'Plans is not available (it has not started)';
  return hooks.inboxSkipInterview ? hooks.inboxSkipInterview(sessionId) : 'this Switchboard cannot skip the interview';
}

/** D151 seam: tells Plans which projects' runs folders a sidebar move took elsewhere (each gets an activity line). */
export async function plansRunFoldersMoved(store: object, moves: readonly RunFolderMoved[]): Promise<void> {
  const hooks = registry.get(store);
  if (hooks?.runFoldersMoved && moves.length > 0) await hooks.runFoldersMoved(moves);
}
