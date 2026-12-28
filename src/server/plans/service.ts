import { randomBytes, randomUUID } from 'node:crypto';
import { SIDEBAR_FOLDER_NAME_MAX, folderOfSession, placeSession, runParentFolder, runSubfolder } from '../../core/sidebar-layout.ts';
import { type RunFolderMoved, type RunFolderOwner, folderPathLabel, runFolderMovedText, runFolderOwners } from '../../core/plan-run-folder.ts';
import type { RecordChanges } from '../../core/sidebar-records.ts';
import { effectiveSessionStatus, turnWaits } from '../../core/derive/turn-status.ts';
import type { SessionStatus } from '../../core/model.ts';
import { COORDINATIONS, PHASES, SESSION_MODES, WORK_TYPES } from '../../core/model.ts';
import { shortNameFromTitle } from '../../core/session-title.ts';
import {
  DEFAULT_PLAN_BASE,
  DEFAULT_PLAN_CONCURRENCY,
  DEFAULT_PLAN_USAGE_THRESHOLD,
  PLAN_CONCURRENCY_MAX,
  maxAgentsChangedText,
  notesChangedText,
  pausedByText,
  PLAN_ITEMS_MAX,
  PLAN_MERGE_MODES,
  PLAN_NOTES_MAX,
  PLAN_TITLE_MAX,
  type AgentPlanSummary,
  type Plan,
  type PlanAnswers,
  type PlanChecks,
  type PlanEdge,
  type PlanExternalRef,
  type PlanSidebarFolderRef,
  type PlanItemFacts,
  type PlanMergeMode,
  type PlanTests,
  type PlanWaitingOn,
  type PlansState,
  PLAN_ACTIVITY_MAX,
  PLAN_ITEM_SPANS_MAX,
  PLAN_STOPPED_GRACE_MS,
  planItemSpanKind,
  PLANS_OFF_REASON,
  PLAN_NO_TARGET,
  agentsMerge,
  developerConfirms,
  developerMerges,
  findCycle,
  forbiddenTargetReason,
  isBranchName,
  itemLabel,
  normalizeItemKey,
  pickReposMessage,
  planChecksMessage,
  planLocalTestsMessage,
  PLAN_TESTS_NOT_STARTED_REASON,
  planConflictMessage,
  planItemBranch,
  planItemBrief,
  PLAN_RUN_MESSAGE_MAX,
  planRuleChangedMessage,
  planView,
  PLAN_MARKED_DONE_NOTE,
  importedItemStart,
  PLAN_DONE_UNMERGED,
  PLAN_NOTHING_TO_MERGE,
  PLAN_REOPENED_PREFIX,
  doneByGitDetection,
  planEarlyStartWarning,
  planJiraToldNote,
  planMergeMessage,
  planMergedByYouNote,
  planReopenedWhy,
  withoutOtherKeys,
  protectedTargetRefusal,
  readyItems,
  stoppedExcerpt,
  stoppedSince,
  backgroundHold,
  PLAN_BACKGROUND_HOLD_MS,
  type PlanBackgroundWait,
  type PlanAccounts,
  readPlanAccounts,
  type PlanAgentExtras,
  type PlanArtifactRef,
  planItemDetailText,
  plainFolderTargetRefusal,
} from '../../core/plans.ts';
import { PlansDb } from './db.ts';
import { PlanHeadDevs } from './head-dev.ts';
import { notesWithInterview } from '../../core/plan-head-dev.ts';
import { type PlanItemOutcome, type PlanItemRef, registerPlanHooks } from './hooks.ts';
import { registerCiMergeOwner } from '../ci/hooks.ts';
import type { PlanItemPatch, PlanItemRecord, PlanRecord, PlanRepository } from './repo.ts';
import type { TodoRecord } from '../db/repos/todos.ts';
import { type ReviewWaitSample, type ReviewWaits, learnReviewWaits, reviewWaitKind } from '../../core/estimate-learning.ts';
import { liveWorkingMs } from '../../core/todo-actuals.ts';
import { estimateLearnerFor } from '../todos/estimate-learning.ts';

import type { Store } from '../db/store.ts';
import type { HubBus, HubMessage } from '../hub/bus.ts';
import { SYSTEM_CLOCK, type SchedulerClock } from '../schedules/scheduler.ts';
import { TodoError, type TodoService } from '../todos/service.ts';
import type { PlanGitPort, PlanRepoState } from './git.ts';
import { BranchMergeError, BranchMergeGit, type BranchMergeInput, type BranchMergePlan } from '../worktrees/branch-merge.ts';

/** D167: how long the developer's learned waits are kept before plans.db is read again. */
const REVIEW_WAITS_TTL_MS = 5 * 60_000;

/** Why the service refused a call: maps to the HTTP answer of the route. */
export class PlanError extends Error {
  override name = 'PlanError';
  readonly status: number;
  readonly code: string;
  readonly field: string | null;
  /** D102: a refused Merge's conflicting files (`conflicts`), else empty. */
  readonly conflicts: readonly string[];
  constructor(status: number, code: string, message: string, field: string | null = null, conflicts: readonly string[] = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.conflicts = conflicts;
  }

  /** The answer body: `{ error, message }`, with `errors: [{ field, message }]` for a 422 on a field (D102: `conflicts` for a refused Merge). */
  body(): Record<string, unknown> {
    if (this.field !== null) return { error: this.code, message: this.message, errors: [{ field: this.field, message: this.message }] };
    return this.conflicts.length > 0 ? { error: this.code, message: this.message, conflicts: this.conflicts } : { error: this.code, message: this.message };
  }
}

/** A plan repo resolved to its main checkout. */
export interface PlanRepoRef {
  readonly name: string;
  readonly repoPath: string;
}

/** What {@link PlanEnvironment.run} gets: everything a plan item's run needs (D76's machinery with the plan's overrides). */
export interface PlanRunInput {
  readonly plan: PlanRecord;
  readonly item: PlanItemRecord;
  readonly todo: TodoRecord;
  /** The branch's base name (`PROJ-123-<slug>` / `todo/<slug>`). */
  readonly branch: string;
  /**
   * Solution → the ref the worktree is cut from (the target branch); `null` (D99 follow-up
   * 2026-10-15, a plan without a target branch) = D76's own cut (the source's branch, or the
   * source folder without a worktree).
   */
  readonly from: Readonly<Record<string, string>> | null;
  readonly repoPaths: readonly string[];
  readonly task: (branch: string | null) => string;
  readonly answers: { readonly workType: NonNullable<PlanAnswers['workType']>; readonly mode: NonNullable<PlanAnswers['mode']>; readonly phase: NonNullable<PlanAnswers['phase']>; readonly coordination: PlanAnswers['coordination'] } | null;
}

/**
 * D99: what the plan service needs from the rest of Switchboard (the real one is
 * `environment.ts`; the scheduler's unit tests pass fakes).
 */
export interface PlanEnvironment {
  /**
   * The source session's folder kind and the plan repos resolved to their main checkouts:
   * `names` (a workspace's solutions; `null` = the session's own), or the one repo of a repo
   * folder. Throws {@link PlanError} (404 no session, 409 no folder, 422 an unknown repo).
   */
  repos(sourceSessionId: string, names: readonly string[] | null): Promise<{ readonly kind: 'workspace' | 'repo' | 'plain'; readonly repos: readonly PlanRepoRef[]; /** A plain folder: its path and the git repos inside it (for the refusal). */ readonly root?: string; readonly inside?: readonly string[] }>;
  /**
   * D115: the solutions of the source session's workspace an item may work in (`writable`, the
   * Repositories picker's list: read-only ones left out) and the read-only ones (refused by name);
   * `null` when the source's folder is not a workspace. Absent (tests' fakes): names are checked by {@link repos} only.
   */
  workspaceSolutions?(sourceSessionId: string): Promise<{ readonly writable: readonly string[]; readonly readOnly: readonly string[] } | null>;
  /** Starts the item's run (a todo run, D76, with the plan's branch, cut, brief and answers). */
  run(input: PlanRunInput): Promise<{ readonly ok: true; readonly sessionId: string; readonly branch: string | null } | { readonly ok: false; readonly message: string }>;
  /** Why starting this todo now would be held (its account at or above the plan's usage threshold, or spent), `null` = it may start. */
  usageHeld(plan: PlanRecord, todo: TodoRecord): Promise<string | null>;
  /** Sends a service message to a session (red checks, a conflict, a changed merge rule). */
  send(sessionId: string, text: string): Promise<void>;
  /**
   * D139: why run session `sessionId` cannot start again now (its account needs the developer:
   * "the account Work needs you — accept Anthropic's updated terms"), `null` = it can. Absent (tests' fakes): never.
   */
  accountBlockOf?(sessionId: string): Promise<string | null>;
  /**
   * D160: the background command run session `sessionId` waits on now ({@link planBackgroundWait}
   * of its live activity), `null` = none. Absent (tests' fakes): never.
   */
  backgroundWaitOf?(sessionId: string): PlanBackgroundWait | null;
  /** D139: starts a failed run session again, the same session (`SessionSupervisor.restartStopped`). Absent: a stopped item restarts as a fresh run. */
  restartSession?(sessionId: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
  /** Raises an Inbox system item (once per `dedupe`). */
  notice(input: { readonly kind: 'plan-ready' | 'plan-conflict' | 'plan-confirm' | 'plan-reopened'; readonly sessionId: string; readonly title: string; readonly detail: string; readonly dedupe: string }): Promise<void>;
  /** D102: raises the Inbox's "Ready to merge: <item> (<plan>)" item (Merge / Open plan; once per `dedupe`). */
  mergeNotice(input: PlanMergeNotice): Promise<void>;
  /** D102: closes the open "Ready to merge" items of plan item `itemId` (merged, sent back, failed, …) with `outcome`. */
  closeMergeNotice(itemId: string, outcome: string): Promise<void>;
  /**
   * D109: `true` while the shared PR watcher sends red checks to the session itself (Settings →
   * CI & pull requests → *Send CI failures to the session*, on by default), with the failing
   * job's log: Plans then sends no checks message of its own. Absent = `false` (tests).
   */
  ciSendsFailures?(): Promise<boolean>;
  /** D109: a PR was opened for a run session's branch (Open PR): the shared watcher reads it now. */
  prOpened?(sessionId: string): Promise<void>;
  /** D145: an item's work was merged (the Merge step, its PR, or found in the target): its run session's merged worktrees are cleaned up. */
  itemMerged?(sessionId: string): Promise<void>;
  /**
   * D115 follow-ups: raises the Inbox's "<n> items of <plan> wait for repositories" item (Ask again,
   * Open plan, Dismiss; one open item per plan). Absent (tests' fakes): none is raised.
   */
  pickReposNotice?(input: PlanPickReposNotice): Promise<void>;
  /** D115 follow-ups: closes plan `planId`'s open "wait for repositories" items with `outcome`. */
  closePickReposNotices?(planId: string, outcome: string): Promise<void>;
  /**
   * D120: raises the Inbox's "Stopped: <item> (<plan>)" item (Open session, Dismiss; once per
   * `dedupe`, one per stop episode). Absent (tests' fakes): none is raised.
   */
  stoppedNotice?(input: PlanStoppedNotice): Promise<void>;
  /** D120: closes plan item `itemId`'s open "Stopped" items with `outcome` (it works again, it ended, the plan ended). */
  closeStoppedNotices?(itemId: string, outcome: string): Promise<void>;
  /**
   * D149: raises the Inbox's "Done without merging: <item> (<plan>)" item (Open session, Open PR
   * when there is one, Dismiss; once per `dedupe`): an agents-mode item was done with its work not
   * merged into the target. Absent (tests' fakes): none is raised.
   */
  unmergedNotice?(input: PlanUnmergedNotice): Promise<void>;
  /**
   * D138: the plan's accounts changed (a Start with accounts, an edit): its live sessions (the
   * plan's own and its steps') move to the new accounts, pinned ones excepted. Absent (tests'
   * fakes): nothing moves.
   */
  accountsChanged?(planId: string): Promise<void>;
  /**
   * D117 follow-up: stops a run session's current turn the way the session's Stop does
   * (`POST /api/sessions/{id}/interrupt`, the supervisor's interrupt; the process and the session
   * stay). A hooked terminal session cannot be stopped from here (`hooked`). Absent (tests' fakes): nothing is stopped.
   */
  stopTurn?(sessionId: string): Promise<PlanStopOutcome>;
  /**
   * D195: starts plan `plan`'s head dev: a new session in the plan's own session's folder, with its
   * CLI and the plan's account rules, `task` as its first message. Absent (tests' fakes, the
   * scheduler's unit tests): plans get no head dev and every ask goes to the developer as before.
   */
  startHeadDev?(input: { readonly plan: PlanRecord; readonly title: string; readonly task: string }): Promise<{ readonly ok: true; readonly sessionId: string } | { readonly ok: false; readonly message: string }>;
  /** D195: answers a step's question batch as the developer would (`POST /api/questions/batch/{id}/answers`): `null` when answered, else why not. */
  answerQuestion?(batchId: string, body: unknown): Promise<string | null>;
  /** D195: a step's needs-you stop the head dev gave back: raises its "Waiting for you" item (D124's, same episode key). */
  needsYouAgain?(input: { readonly sessionId: string; readonly at: string; readonly ask: string | null }): Promise<void>;
  /** D195: raises the "Interview first" Inbox item on agent `sessionId` (Skip interview, Open chat, Dismiss; one open per agent). */
  interviewNotice?(input: { readonly sessionId: string; readonly title: string; readonly detail: string }): Promise<void>;
  /** D195: closes agent `sessionId`'s open "Interview first" items with `outcome`. */
  closeInterviewNotices?(sessionId: string, outcome: string): Promise<void>;
}

/** D117 follow-up: what stopping a run session's turn did (`stopped` / `idle` / `timeout` as the Stop answers; `hooked`: not stoppable from here). */
export type PlanStopOutcome = 'stopped' | 'idle' | 'timeout' | 'hooked';

/** D117 follow-up · the answer of `DELETE /api/plans/{id}?stop=1`. */
export interface PlanDeleteResult {
  /** The plan was running or paused and was cancelled first. */
  readonly cancelled: boolean;
  /** The item run sessions whose turn was running, and what stopping each did. */
  readonly stopped: ReadonlyArray<{ readonly itemId: string; readonly sessionId: string; readonly outcome: PlanStopOutcome }>;
}

/** D120: what the Inbox's "Stopped" item says (the item's run session is its session: Open session goes there). */
export interface PlanStoppedNotice {
  readonly sessionId: string;
  readonly planId: string;
  readonly itemId: string;
  readonly title: string;
  readonly detail: string;
  readonly dedupe: string;
}

/** D149: what the Inbox's "Done without merging" item says (`url`: the PR Open PR opens, `null` = none). */
export interface PlanUnmergedNotice extends PlanStoppedNotice {
  readonly url: string | null;
}

/** D115 follow-ups: what the Inbox's "wait for repositories" item says. */
export interface PlanPickReposNotice {
  readonly sessionId: string;
  readonly planId: string;
  readonly title: string;
  readonly detail: string;
  readonly dedupe: string;
}

/**
 * D115 follow-ups: how the plan's agent was asked to pick its items' repositories: `import` (the
 * Jira import's message), `auto` (items without repositories were added: one message for a burst),
 * `again` (Ask again, on the plan page or in the Inbox), `agent` (the agent added them itself: the
 * tool's answer told it).
 */
export type ReposAskVia = 'import' | 'auto' | 'again' | 'agent';

/**
 * D115 follow-ups: what happened to the repositories ask (the Jira lane writes its activity lines
 * from these): `asked` (sent, the check is armed), `failed` (could not be sent), `late` (the check
 * found items still waiting). `labels` are the waiting items' keys or titles.
 */
/**
 * D118 · what a plan's external list adds to its agents' messages, read when they are sent (the
 * Jira lane: a Jira plan's "Jira context"). Registered with {@link PlanService.setContextSource}.
 */
export interface PlanContextSource {
  /**
   * The block of an item's run's first message (after the brief, before the merge rule), read
   * now within `budget` characters; `omitDescription` = the todo's description is the list's own
   * imported text and the block has it fresh. `null` = none (not such a plan). Never blocks a run:
   * a failed read answers a note instead.
   */
  itemContext(input: { readonly planId: string; readonly itemId: string; readonly todoDescription: string | null; readonly budget: number }): Promise<{ readonly text: string; readonly omitDescription: boolean } | null>;
  /** The block an ask to the plan's agent (its order, its repositories) ends with, read now; `null` = none. */
  askContext(planId: string): Promise<string | null>;
}

/**
 * D121: an item was reopened (`auto`: the auto-repair found it marked merged without its branch in
 * the target; `developer`: Reopen). The Jira lane retires its false "merged" / Done write records
 * and answers the key when Jira was told it was merged or Done (nothing is corrected in Jira).
 */
export interface PlanReopenEvent {
  readonly planId: string;
  readonly itemId: string;
  readonly key: string | null;
  readonly target: string | null;
  readonly how: 'auto' | 'developer';
}

/** D121: what a reopen listener answers: the ticket key Jira was told was merged / Done, `null` = none. */
export interface PlanReopenAnswer {
  readonly jiraTold: string | null;
}

/** D121: a reopened item's unknown reading (its PR unreadable, its branch gone) is read again at most this often. */
const REPAIR_RELOOK_MS = 60_000;

/** D121: the stored reason of a reopened item whose run session is closed or gone (its view is D120's `stopped`). */
const REOPENED_STOPPED = 'reopened, and its run session is closed';

export interface ReposAskEvent {
  readonly kind: 'asked' | 'failed' | 'late';
  readonly planId: string;
  readonly via: ReposAskVia | null;
  readonly items: number;
  readonly labels: readonly string[];
  readonly message: string | null;
}

/** D115: how long after the ask the plan's agent may take to pick the repositories before the Inbox says it has not. */
export const PICK_REPOS_TIMEOUT_MS = 15 * 60_000;

/** D115 follow-ups: items without repositories added within this long of each other are asked about in one message. */
export const PICK_REPOS_DEBOUNCE_MS = 2_000;

/**
 * D115 follow-ups, **tests only**: `SWITCHBOARD_PLAN_PICK_REPOS_MS` (whole ms, ≥ 200) replaces the
 * 15-minute wait before "not picked in time"; `null` = the default.
 */
export function pickReposTimeoutFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): number | null {
  const raw = env['SWITCHBOARD_PLAN_PICK_REPOS_MS']?.trim() ?? '';
  const ms = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return Number.isFinite(ms) && ms >= 200 ? ms : null;
}

/**
 * D120, **tests only**: `SWITCHBOARD_PLAN_STOPPED_GRACE_MS` (whole ms, ≥ 100) replaces the 2-minute
 * grace period before an idle item with its todo open shows `stopped`; `null` = the default.
 */
export function stoppedGraceFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): number | null {
  const raw = env['SWITCHBOARD_PLAN_STOPPED_GRACE_MS']?.trim() ?? '';
  const ms = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return Number.isFinite(ms) && ms >= 100 ? ms : null;
}

/** "15 minutes" / "2 seconds": how long a wait reads. */
function waitText(ms: number): string {
  if (ms >= 60_000) {
    const minutes = Math.round(ms / 60_000);
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

/** D102: what the Inbox's "Ready to merge" item says and acts on. */
export interface PlanMergeNotice {
  readonly sessionId: string;
  readonly planId: string;
  readonly itemId: string;
  readonly title: string;
  readonly detail: string;
  readonly dedupe: string;
}

/** D102: the git / gh steps of a plan item's Merge and Open PR (the real one is {@link BranchMergeGit}; tests may pass their own). */
export interface PlanMergePort {
  check(input: BranchMergeInput): Promise<BranchMergePlan>;
  merge(plan: BranchMergePlan): Promise<string>;
  openPullRequest(input: BranchMergeInput, title: string, body: string): Promise<string>;
}

/** Options for {@link PlanService}. */
export interface PlanServiceOptions {
  /** The data folder: `plans.db` is opened there while Plans is on. */
  readonly dataDir: string;
  readonly store: Store;
  readonly bus: HubBus;
  readonly todos: TodoService;
  readonly git: PlanGitPort;
  /** D130 · D71: the sidebar records a Start's runs' subfolder wrote go to the paired machines the layout is shared with (absent: nowhere). */
  readonly sidebarSynced?: (changes: RecordChanges) => void;
  /** D102: the Merge step's git / gh (default {@link BranchMergeGit} with `gh` from PATH). */
  readonly merger?: PlanMergePort;
  readonly env: PlanEnvironment;
  readonly clock?: SchedulerClock;
  /** How often the checks of items waiting on them are read again (default 60 s). */
  readonly pollMs?: number;
  /** D115 follow-ups: the wait after the repositories ask before "not picked in time" (default {@link PICK_REPOS_TIMEOUT_MS}). */
  readonly pickReposTimeoutMs?: number;
  /** D115 follow-ups: the batching window of the automatic repositories ask (default {@link PICK_REPOS_DEBOUNCE_MS}). */
  readonly pickReposDebounceMs?: number;
  /** D120: the grace period before an idle item with its todo open shows `stopped` (default {@link PLAN_STOPPED_GRACE_MS}). */
  readonly stoppedGraceMs?: number;
  /** D195: how long a held ask waits for the head dev to act (default {@link HEAD_DEV_ANSWER_TIMEOUT_MS}). */
  readonly headDevTimeoutMs?: number;
  /** D217: how long a step runs before the head dev is asked to check it, and between checks (tests). */
  readonly headDevStepCheckMs?: number;
  readonly onError?: (error: unknown) => void;
}

/** Input of {@link PlanService.createFromExternal} (the Jira lane's seam). */
export interface ExternalPlanInput {
  readonly sourceSessionId: string;
  readonly title: string;
  /** `null` = no target branch (a plan without a merge step). */
  readonly targetBranch: string | null;
  readonly baseBranch?: string;
  readonly repos?: readonly string[] | null;
  readonly maxConcurrency?: number;
  readonly usageThreshold?: number;
  readonly answers?: Partial<PlanAnswers> | null;
  readonly external: PlanExternalRef | null;
  /**
   * D195: the caller starts the plan's head dev itself ({@link PlanService.startHeadDev}), once the
   * plan's session is where it belongs (an import into a new session places it in its own sidebar
   * subfolder first, so the head dev is placed next to it there). Default: started at once.
   */
  readonly headDevLater?: boolean;
  /** The items; `ref` is the caller's own id for them (e.g. the issue key), used by `edges`. */
  readonly items: ReadonlyArray<{
    readonly ref: string;
    readonly key?: string | null;
    readonly title: string;
    readonly description?: string | null;
    readonly plan?: string | null;
    readonly priority?: string;
    readonly estimateMinutes?: number | null;
    readonly hold?: boolean;
    readonly solutions?: readonly string[];
  }>;
  /** "`to` after `from`", by `ref`. */
  readonly edges: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  /** D185: called after each item is made (`done` = items made so far), for the import's progress. */
  readonly onItem?: (done: number) => void;
}

const DEFAULT_POLL_MS = 60_000;

/** D160: how often an item held by a background command is looked at again (the command's end changes no session status). */
const PLAN_BACKGROUND_RECHECK_MS = 30_000;

function newId(): string {
  return randomBytes(5).toString('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(field: string, message: string): PlanError {
  return new PlanError(422, 'invalid', message, field);
}

/**
 * D150: `sidebarParent` of a Start: the folder the runs' subfolder goes into (a sidebar folder's
 * id); `null` or `'root'` = the top level; absent = the source session's folder (D130, as before).
 */
function checkSidebarParent(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === 'root') return null;
  if (typeof value !== 'string' || value === '') throw invalid('sidebarParent', "sidebarParent is the id of a sidebar folder, or null / 'root' for the top level");
  return value;
}

/**
 * D130: `sidebarFolder` of a Start: the runs' sidebar subfolder's name (trimmed, at most
 * {@link SIDEBAR_FOLDER_NAME_MAX} characters); absent, `null` or empty = none (the runs go next to the source).
 */
function checkSidebarFolderName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid('sidebarFolder', "sidebarFolder is the name of the runs' sidebar subfolder, or empty for none");
  const name = value.trim();
  if (name === '') return null;
  if (name.length > SIDEBAR_FOLDER_NAME_MAX) throw invalid('sidebarFolder', `a sidebar folder's name has at most ${SIDEBAR_FOLDER_NAME_MAX} characters`);
  return name;
}

/**
 * D99 · Plans (`docs/plans.md`): the plans' store, validation and view model, and the
 * scheduler that starts ready items as todo runs and moves them to done. Event driven: a run
 * session's status (`sessionUpdated`), the source sessions' todo changes
 * (`todosChanged`), usage updates (`system`), a poll of the PR checks of the items waiting on
 * them, and once at start (plans that were running before a restart resume). Every change
 * publishes `planChanged`. One scheduling cycle at a time.
 *
 * D132: always on since 2.0 (it graduated from Settings → Experimental). With a broken
 * `plans.db` every call answers 503 `plans-unavailable` and nothing runs. Plans a 1.x build
 * paused when the switch went off ({@link PLANS_OFF_REASON}) stay paused until resumed.
 */
export class PlanService {
  readonly #dataDir: string;
  readonly #store: Store;
  readonly #bus: HubBus;
  readonly #todos: TodoService;
  readonly #git: PlanGitPort;
  readonly #merger: PlanMergePort;
  readonly #env: PlanEnvironment;
  readonly #clock: SchedulerClock;
  readonly #pollMs: number;
  readonly #onError: (error: unknown) => void;
  readonly #sidebarSynced: (changes: RecordChanges) => void;
  /** Run session → its item and the status last seen. */
  readonly #runs = new Map<string, { itemId: string; status: SessionStatus | null }>();
  /** Items to read from git at the next cycle; `true` = also check for a conflict (a turn ended). */
  readonly #dirty = new Map<string, boolean>();
  /** D102: items whose Merge / Open PR / Send back runs now (a second click is refused). */
  readonly #acting = new Set<string>();
  /** D121: done items whose merge was proven (local, remote-tracking or PR evidence): never re-checked. */
  readonly #provenMerged = new Set<string>();
  /** D199: `itemId:sha` heads whose not-started checks detection handled (a multi-repo item's stored checks may be another repo's). */
  readonly #notStartedHeads = new Set<string>();
  /** D121: done items whose last re-check could not tell (unreadable PR, a gone branch) → when (ms). */
  readonly #repairLooked = new Map<string, number>();
  /** D121: the reopen listeners (the Jira lane). */
  readonly #reopenListeners = new Set<(event: PlanReopenEvent) => Promise<PlanReopenAnswer | null | void> | PlanReopenAnswer | null | void>();
  #tail: Promise<void> = Promise.resolve();
  #queued = false;
  #unsubscribe: (() => void) | null = null;
  #poll: unknown = null;
  #closed = false;
  /** D132: `plans.db` was opened (or tried) at start; Plans has no off-switch any more. */
  #enabled = false;
  /** `plans.db` while Plans is on and the file opened. */
  #db: PlansDb | null = null;
  /** Why `plans.db` could not be opened (while on). */
  #problem: string | null = null;
  #offHooks: (() => void) | null = null;
  #offCi: (() => void) | null = null;
  /** The switch changes, one at a time. */
  #switching: Promise<void> = Promise.resolve();
  readonly #pickReposTimeoutMs: number;
  readonly #pickReposDebounceMs: number;
  /** D115 follow-ups: per plan, the "not picked in time" check of its repositories ask (from `plans.repos_asked_at`). */
  readonly #askChecks = new Map<string, unknown>();
  /** Work a timer started (the repositories checks and asks): {@link close} waits for it before `plans.db` closes. */
  readonly #background = new Set<Promise<unknown>>();
  /** D115 follow-ups: per plan, the automatic ask waiting for a burst of added items to end. */
  readonly #askSoon = new Map<string, unknown>();
  readonly #askListeners = new Set<(event: ReposAskEvent) => Promise<void> | void>();
  /** D118: the external list's context (the Jira lane), `null` = none. */
  #contextSource: PlanContextSource | null = null;
  readonly #stoppedGraceMs: number;
  /** D167: the developer's waits read from plans.db (re-read at most every {@link REVIEW_WAITS_TTL_MS}). */
  #waitSamples: { readonly at: number; readonly samples: readonly ReviewWaitSample[] } | null = null;
  /** D120: items shown `stopped` whose Inbox item was raised → the episode (since when its session is idle). */
  readonly #stopped = new Map<string, string>();
  /** D120: items whose stale "Stopped" Inbox items were closed since Plans activated (a restart forgets {@link #stopped}). */
  readonly #stoppedSwept = new Set<string>();
  /** D120: per item, the timer that looks again once its grace period is over. */
  readonly #stoppedTimers = new Map<string, { readonly at: number; readonly handle: unknown }>();
  /** D160: items held off `stopped` by a background command their agent waits on (as last seen). */
  readonly #backgroundHeld = new Set<string>();
  /** D160: per item, when its last background hold was seen ended (the D120 grace counts from it). */
  readonly #backgroundEnded = new Map<string, string>();
  /**
   * D149: agents-mode items whose todo is done and turn over, looked at for this idle episode
   * (`since`: when its session went idle), with the timer that looks again once the grace period is over.
   */
  readonly #unmerged = new Map<string, { readonly since: string; readonly handle: unknown }>();

  constructor(options: PlanServiceOptions) {
    this.#dataDir = options.dataDir;
    this.#store = options.store;
    this.#bus = options.bus;
    this.#todos = options.todos;
    this.#git = options.git;
    this.#merger = options.merger ?? new BranchMergeGit({ gh: ['gh'] });
    this.#env = options.env;
    this.#clock = options.clock ?? SYSTEM_CLOCK;
    this.#pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.#pickReposTimeoutMs = options.pickReposTimeoutMs ?? PICK_REPOS_TIMEOUT_MS;
    this.#pickReposDebounceMs = options.pickReposDebounceMs ?? PICK_REPOS_DEBOUNCE_MS;
    this.#stoppedGraceMs = options.stoppedGraceMs ?? PLAN_STOPPED_GRACE_MS;
    this.#onError = options.onError ?? ((error) => console.error('switchboard plans:', error));
    this.#sidebarSynced = options.sidebarSynced ?? (() => undefined);
    // D195: the plans' head devs (routing of the steps' asks, the interview gate).
    this.#headDevs = new PlanHeadDevs({
      store: this.#store,
      bus: this.#bus,
      env: this.#env,
      clock: this.#clock,
      ...(options.headDevTimeoutMs !== undefined ? { timeoutMs: options.headDevTimeoutMs } : {}),
      ...(options.headDevStepCheckMs !== undefined ? { stepCheckMs: options.headDevStepCheckMs } : {}),
      onError: this.#onError,
      db: () => this.#db,
      publish: (planId) => this.#publish(planId),
      items: async (plan) => (await this.#view(plan)).items,
      activity: async (planId, text) => {
        await this.#repo().addActivity(planId, { kind: 'head-dev', text }, PLAN_ACTIVITY_MAX);
      },
      appendNotes: async (planId, text, by) => {
        await this.setNotes(planId, { notes: text, append: true }, by);
      },
      place: async (planId) => this.#moveAgents(await this.#plan(planId), null),
      askContext: (planId) => this.askContext(planId),
    });
  }

  /** D195: the plans' head devs. */
  readonly #headDevs: PlanHeadDevs;

  /** D195: the plans' head devs (routes and tests). */
  get headDevs(): PlanHeadDevs {
    return this.#headDevs;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────

  /**
   * Registers the seams (the app calls it when ready), opens `plans.db`, starts listening and
   * resumes the running plans (D132: always, there is no switch any more).
   */
  async start(): Promise<void> {
    if (this.#closed) return;
    // D109: the shared PR watcher raises no "ready to merge" item for a running item's session (Plans has its own Merge step).
    this.#offCi ??= registerCiMergeOwner(this.#store, async (sessionId) => this.#enabled && this.#db !== null && this.#runs.has(sessionId));
    this.#offHooks ??= registerPlanHooks(this.#store, {
      sessionContinued: (from, to) => this.sessionContinued(from, to),
      inboxMerge: async (planId, itemId) => {
        try {
          await this.mergeItem(planId, itemId);
          return null;
        } catch (error) {
          if (error instanceof PlanError) return error.conflicts.length > 0 ? `${error.message}: ${error.conflicts.join(', ')}` : error.message;
          throw error;
        }
      },
      // D115 follow-ups: the Inbox's "wait for repositories" item's Ask again.
      inboxAskRepos: async (planId) => {
        try {
          await this.askForRepos(planId, 'again');
          return null;
        } catch (error) {
          if (error instanceof PlanError) return error.message;
          throw error;
        }
      },
      outcomes: () => this.insightOutcomes(),
      itemsOfTodos: (todoIds) => this.itemsOfTodos(todoIds),
      // D134: the Usage breakdown's "plan step" kind.
      runSessionIds: async () => (this.#enabled && this.#db !== null ? this.#repo().runSessionIds() : []),
      // D137: the sessions the archive must keep.
      archiveHolds: () => this.archiveHolds(),
      // D151: the runs folders a folder move must respect, and the projects that follow one.
      runFolders: () => this.runFolders(),
      runFoldersMoved: (moves) => this.runFoldersMoved(moves),
      // D195: a step's questions and needs-you stops go to the plan's head dev; Skip interview.
      routeQuestion: (input) => this.#headDevs.routeQuestion(input),
      routeTurnWait: (input) => this.#headDevs.routeTurnWait(input),
      heldBatchIds: () => this.#headDevs.heldBatchIds(),
      inboxSkipInterview: (sessionId) => this.#headDevs.grantSkip(sessionId),
    });
    await this.#open();
  }

  /**
   * D137 (the archive, `docs/cleanup.md` → *The archive*): the source session of every plan that is
   * not finished (`plan`: draft, running, paused) and the run session of every item of a running or
   * paused plan (`plan-step`); `null` until `plans.db` is open (or while it cannot be). Read-only.
   */
  async archiveHolds(): Promise<Map<string, 'plan' | 'plan-step'> | null> {
    const out = new Map<string, 'plan' | 'plan-step'>();
    if (!this.#enabled || this.#db === null) return null;
    const repo = this.#repo();
    for (const plan of await repo.list()) {
      if (plan.state === 'done' || plan.state === 'cancelled') continue;
      out.set(plan.sourceSessionId, 'plan');
      if (plan.state !== 'running' && plan.state !== 'paused') continue;
      for (const item of await repo.items(plan.id)) if (item.runSessionId && !out.has(item.runSessionId)) out.set(item.runSessionId, 'plan-step');
    }
    // D195: a plan's head dev is kept while its plan is not done or cancelled.
    for (const sessionId of await this.#headDevs.liveSessions()) if (!out.has(sessionId)) out.set(sessionId, 'plan');
    return out;
  }

  /**
   * D151 (`docs/plans.md` → *Moving the runs' folder (D151)*): every plan whose runs go into a
   * sidebar folder (its stored `sidebarFolder`), with its state, for the sidebar's folder-move rule;
   * empty until `plans.db` is open (or while it cannot be). Read-only.
   */
  async runFolders(): Promise<RunFolderOwner[]> {
    if (!this.#enabled || this.#db === null) return [];
    return runFolderOwners(await this.#repo().list());
  }

  /**
   * D151: the projects whose runs folder a sidebar move took elsewhere. Their runs already follow
   * the folder by its id (`RunPlaces`; nothing caches its place or parent, and a move keeps its
   * name), so the next run goes into it at its new place; each gets an activity line "Runs folder
   * moved to <path>" and a `planChanged`.
   */
  async runFoldersMoved(moves: readonly RunFolderMoved[]): Promise<void> {
    if (!this.#enabled || this.#db === null) return;
    const repo = this.#repo();
    for (const move of moves) {
      if (!(await repo.get(move.planId))) continue;
      await repo.addActivity(move.planId, { kind: 'runs-folder', text: runFolderMovedText(move.path) }, PLAN_ACTIVITY_MAX);
      await this.#publish(move.planId);
    }
  }

  /**
   * Team (D100) hook (docs/team-removal.md), D100 follow-up 2026-10-16 (Team's sidebar member rows): the key and title of the plan items
   * of the todos `todoIds`; empty while Plans is off or `plans.db` is unavailable. Read-only.
   */
  async itemsOfTodos(todoIds: readonly string[]): Promise<PlanItemRef[]> {
    if (!this.#enabled || this.#db === null) return [];
    return (await this.#repo().itemsByTodos(todoIds)).map((item) => ({ todoId: item.todoId, key: item.key, title: item.title }));
  }

  /**
   * D108 (Insights, `docs/insights.md` → *Outcomes and rework*): every item that ended:
   * `merged` (stored `done`: its work is in the target), `failed` (stored `failed`: discarded,
   * could not start), `blocked` (any other item whose view state is `blocked`: a dependency
   * failed, its session stopped with an error, a repeated conflict); `null` while Plans is off
   * or `plans.db` is unavailable. Read-only.
   */
  async insightOutcomes(): Promise<PlanItemOutcome[] | null> {
    if (!this.#enabled || this.#db === null) return null;
    const repo = this.#repo();
    const out: PlanItemOutcome[] = [];
    for (const plan of await repo.list()) {
      const records = new Map((await repo.items(plan.id)).map((item) => [item.id, item]));
      // The view states (D99's planView): `blocked` covers dependents of a failed item and stopped sessions.
      for (const view of (await this.#view(plan, repo)).items) {
        const item = records.get(view.id);
        if (!item) continue;
        if (item.state === 'done') out.push({ itemId: item.id, runSessionId: item.runSessionId, outcome: 'merged', at: item.mergedAt ?? item.doneAt ?? item.updatedAt });
        else if (item.state === 'failed') out.push({ itemId: item.id, runSessionId: item.runSessionId, outcome: 'failed', at: item.doneAt ?? item.updatedAt });
        // D139: an item whose run session failed shows `stopped` (Restart) now; for Insights it is still blocked.
        else if (view.state === 'blocked' || view.stoppedBy !== undefined) out.push({ itemId: item.id, runSessionId: item.runSessionId, outcome: 'blocked', at: item.updatedAt });
      }
    }
    return out;
  }

  /** Stops listening and polling, waits for the cycle in flight and closes `plans.db` (the app closes). */
  async close(): Promise<void> {
    this.#closed = true;
    this.#offHooks?.();
    this.#offHooks = null;
    this.#offCi?.();
    this.#offCi = null;
    await this.#switching.catch(() => undefined);
    // No new timer work from here; the work already running (and the head devs' backfill and
    // starts) finishes before plans.db closes, so nothing touches it (or opens the Jira lane's
    // connection on it) after the close.
    this.#stopListening();
    await this.#headDevs.close();
    while (this.#background.size > 0) await Promise.all([...this.#background]);
    await this.idle();
    this.#db?.close();
    this.#db = null;
  }

  /**
   * D132 (Plans graduated in 2.0, `docs/plans-removal.md`): opens `plans.db` (created on first
   * use) once, at start; the plans whose source session is gone are deleted, the running ones
   * resume. There is no off-switch any more.
   */
  #open(): Promise<void> {
    const next = this.#switching.then(() => this.#openNow());
    this.#switching = next.catch((error: unknown) => this.#onError(error));
    return next;
  }

  async #openNow(): Promise<void> {
    if (this.#closed || this.#enabled) return;
    this.#enabled = true;
    try {
      this.#db = await PlansDb.open(this.#dataDir, () => this.#nowIso());
      this.#problem = null;
    } catch (error) {
      // A broken plans.db breaks nothing else: Plans answers 503 and runs nothing.
      this.#db = null;
      this.#problem = `plans.db could not be opened: ${error instanceof Error ? error.message : String(error)}`;
      this.#onError(error);
      return;
    }
    await this.#activate();
  }

  async #activate(): Promise<void> {
    const repo = (this.#db as PlansDb).plans;
    await this.#prune();
    for (const plan of await repo.list()) await this.#syncSpans(repo, plan);
    for (const plan of await repo.list({ states: ['running', 'paused'] })) {
      // D197: what the steps are in already is not told to the head dev again after a restart.
      this.#headDevs.primeStepEvents((await this.#view(plan)).items);
      for (const item of await repo.items(plan.id)) {
        if (item.state !== 'running' || item.runSessionId === null) continue;
        this.#runs.set(item.runSessionId, { itemId: item.id, status: (await this.#store.sessions.get(item.runSessionId))?.status ?? null });
        this.#dirty.set(item.id, false);
      }
    }
    this.#unsubscribe = this.#bus.subscribe((message) => this.#onMessage(message));
    this.#armPoll();
    // D115 follow-ups: a repositories ask sent before a restart (or while Plans was off) is checked when it is due.
    for (const plan of await repo.list()) if (plan.reposAskedAt !== null) this.#armAskCheck(plan.id, this.#askDueIn(plan.reposAskedAt));
    this.kick();
    // D195: the held asks come back and every plan that is not over gets its head dev, in the background (startup is not held up).
    this.#headDevsReady = this.#headDevs.activate();
  }

  /** D195: the head devs' start-up work (tests wait for it). */
  #headDevsReady: Promise<void> = Promise.resolve();

  /** D195: resolves once the head devs' start-up work and the starts in flight are done (tests). */
  async headDevsIdle(): Promise<void> {
    await this.#headDevsReady;
    await this.#headDevs.idle();
  }

  /**
   * D83 (`docs/plans.md` → *Continue in a fresh session*): the plans whose source is `from` move to
   * the fresh session `to` (their items keep their todo ids: the todos moved with their ids), and
   * items run by `from` are run by `to`. Nothing while Plans is off or `plans.db` is broken: the
   * sweep at activation makes the move from the sessions' links.
   */
  async sessionContinued(from: string, to: string): Promise<void> {
    if (!this.#db || from === to) return;
    await this.#move(from, to);
    this.kick();
  }

  async #move(from: string, to: string): Promise<void> {
    const repo = (this.#db as PlansDb).plans;
    const plans = await repo.list({ sourceSessionId: from });
    await repo.moveSource(from, to);
    const run = this.#runs.get(from);
    if (await repo.moveRunSession(from, to)) {
      this.#runs.delete(from);
      if (run) this.#runs.set(to, { ...run, status: (await this.#store.sessions.get(to))?.status ?? null });
    }
    for (const plan of plans) this.#bus.publish('planChanged', { planId: plan.id, state: plan.state });
    for (const item of await repo.itemsByRunSession(to)) if (!plans.some((plan) => plan.id === item.planId)) this.#bus.publish('planChanged', { planId: item.planId, state: (await repo.get(item.planId))?.state ?? null });
  }

  /** The session `sessionId` was continued into, following the chain (`null` = not continued, or the fresh one is gone). */
  async #successor(sessionId: string): Promise<string | null> {
    let at = sessionId;
    const seen = new Set<string>([at]);
    for (;;) {
      const record = await this.#store.sessions.get(at);
      let next = record?.continuedTo ?? null;
      // The old session may have been deleted (Clean-up): the fresh one still names it.
      if (!record) next = (await this.#store.sessions.list()).find((candidate) => candidate.continuedFrom === at)?.id ?? null;
      if (next === null || seen.has(next) || !(await this.#store.sessions.get(next))) return at === sessionId ? null : at;
      seen.add(next);
      at = next;
    }
  }

  /** Follows continued sessions, then deletes the plans of a source session that is gone (the main database's cascade cannot reach `plans.db`); at activation and with each scheduling cycle. */
  async #prune(): Promise<void> {
    const repo = this.#db?.plans;
    if (!repo) return;
    // D83: a source or run session continued in a fresh one (also while Plans was off) is followed first.
    for (const sessionId of new Set([...(await repo.sourceSessionIds()), ...(await repo.runSessionIds())])) {
      const to = await this.#successor(sessionId);
      if (to !== null) await this.#move(sessionId, to);
    }
    for (const sessionId of await repo.sourceSessionIds()) {
      if (await this.#store.sessions.get(sessionId)) continue;
      for (const plan of await repo.list({ sourceSessionId: sessionId })) {
        for (const item of await repo.items(plan.id)) if (item.runSessionId) this.#runs.delete(item.runSessionId);
        await this.#dropReposAsk(plan, 'deleted');
        await repo.delete(plan.id);
        this.#bus.publish('planChanged', { planId: plan.id, state: null });
      }
    }
  }

  #stopListening(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#poll !== null) this.#clock.clearTimeout(this.#poll);
    this.#poll = null;
    for (const timer of [...this.#askChecks.values(), ...this.#askSoon.values()]) this.#clock.clearTimeout(timer);
    this.#askChecks.clear();
    this.#askSoon.clear();
    for (const timer of this.#stoppedTimers.values()) this.#clock.clearTimeout(timer.handle);
    this.#stoppedTimers.clear();
    for (const entry of this.#unmerged.values()) if (entry.handle !== null) this.#clock.clearTimeout(entry.handle);
    this.#unmerged.clear();
    this.#stopped.clear();
    this.#stoppedSwept.clear();
    // D121: a new activation reads every git-detected done item again.
    this.#provenMerged.clear();
    this.#repairLooked.clear();
  }

  /** `GET /api/plans/state`: the switch (answered also while Plans is off). */
  state(): PlansState {
    return { enabled: this.#enabled, available: this.#enabled && this.#db !== null, problem: this.#enabled ? this.#problem : null };
  }

  /** Listeners and timers running (tests: none while off). */
  activeTimers(): number {
    return (this.#unsubscribe ? 1 : 0) + (this.#poll !== null ? 1 : 0) + this.#askChecks.size + this.#askSoon.size + this.#stoppedTimers.size + [...this.#unmerged.values()].filter((entry) => entry.handle !== null).length;
  }

  /** The plans repository. @throws {PlanError} 503 `plans-unavailable` while `plans.db` is broken (or not open yet). */
  #repo(): PlanRepository {
    if (!this.#db) throw new PlanError(503, 'plans-unavailable', this.#problem ?? 'plans.db is not open');
    return this.#db.plans;
  }

  /** D165: a plan's source session, synchronously (`null`: no such plan, or Plans unavailable). */
  sourceSessionOf(planId: string): string | null {
    return this.#db ? this.#db.plans.sourceSessionOf(planId) : null;
  }

  /** Resolves once the queued cycles have run (tests). */
  async idle(): Promise<void> {
    let seen: Promise<void>;
    do {
      seen = this.#tail;
      await seen;
    } while (seen !== this.#tail);
  }

  /** Queues one scheduling cycle (coalesced: a cycle already queued covers this call). */
  kick(): void {
    if (this.#closed || this.#queued || !this.#db) return;
    this.#queued = true;
    this.#tail = this.#tail
      .then(async () => {
        this.#queued = false;
        await this.#cycle();
      })
      .catch((error: unknown) => {
        this.#queued = false;
        this.#onError(error);
      });
  }

  /** Reads the checks of the items waiting on them again (the poll; tests call it directly). */
  pollChecks(): void {
    void this.#pollOnce().catch((error: unknown) => this.#onError(error));
  }

  async #pollOnce(): Promise<void> {
    if (!this.#db) return;
    let any = false;
    for (const plan of await this.#repo().list({ states: ['running', 'paused'] })) {
      for (const item of await this.#repo().items(plan.id)) {
        if (item.state === 'running' && item.waitingOn === 'checks') {
          if (!this.#dirty.has(item.id)) this.#dirty.set(item.id, false);
          any = true;
        }
      }
    }
    if (any) this.kick();
  }

  #armPoll(): void {
    if (this.#closed || !this.#unsubscribe) return;
    this.#poll = this.#clock.setTimeout(() => {
      this.#poll = null;
      this.pollChecks();
      this.#armPoll();
    }, this.#pollMs);
  }

  #onMessage(message: HubMessage): void {
    switch (message.name) {
      case 'sessionUpdated': {
        const run = this.#runs.get(message.payload.id);
        if (!run) return;
        const status = message.payload.status;
        if (status === run.status) return;
        // D124: a turn that ended waiting for the developer reads `need` (its turn wait), and is a turn's end too.
        const turnEnded = run.status === 'run' && (status === 'idle' || status === 'done' || (status === 'need' && turnWaits(message.payload.turnWait)));
        run.status = status;
        this.#dirty.set(run.itemId, turnEnded || this.#dirty.get(run.itemId) === true);
        this.kick();
        return;
      }
      case 'ciChanged': {
        // D109: the shared PR watcher read a run session's PR (checks, review, merged): look at the item now.
        const run = this.#runs.get(message.payload.sessionId);
        if (!run) return;
        if (!this.#dirty.has(run.itemId)) this.#dirty.set(run.itemId, false);
        this.kick();
        return;
      }
      case 'todosChanged':
      case 'system':
        // A source's todo changed (an item's title / estimate, a todo removed), or usage readings moved.
        this.kick();
        return;
      default:
        return;
    }
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /** Every plan of this machine with its view model, oldest first. */
  async list(): Promise<Plan[]> {
    const out: Plan[] = [];
    for (const plan of await this.#repo().list()) out.push(await this.#view(plan));
    return out;
  }

  /** One plan with its view model. @throws {PlanError} 404 */
  async get(planId: string): Promise<Plan> {
    return this.#view(await this.#plan(planId));
  }

  /** D99 seam for the Jira lane: the plans made from external list `system` / `key`, with their view models. */
  async findByExternal(system: string, key: string): Promise<Plan[]> {
    const out: Plan[] = [];
    for (const plan of await this.#repo().findByExternal(system, key)) out.push(await this.#view(plan));
    return out;
  }

  /** The plans whose source is `sessionId` (the agent's `plan_status` without an id). */
  async listOf(sessionId: string): Promise<Plan[]> {
    const out: Plan[] = [];
    for (const plan of await this.#repo().list({ sourceSessionId: sessionId })) out.push(await this.#view(plan));
    return out;
  }

  /**
   * D159 · the agent's `plan_list`: every plan of this machine (a paired machine's are not listed),
   * newest change first, with its source session's title and whether `sessionId` is its source.
   */
  async agentList(sessionId: string): Promise<AgentPlanSummary[]> {
    const out: AgentPlanSummary[] = [];
    const records = [...(await this.#repo().list())].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const record of records) {
      const plan = await this.#view(record);
      const source = await this.#store.sessions.get(record.sourceSessionId);
      out.push({
        id: plan.id,
        title: plan.title,
        state: plan.state,
        mergeMode: plan.mergeMode,
        targetBranch: plan.targetBranch,
        done: plan.progress.done,
        total: plan.progress.total,
        source: source ? (source.title ?? source.name) : null,
        own: record.sourceSessionId === sessionId,
        updatedAt: record.updatedAt,
      });
    }
    return out;
  }

  /**
   * The plan `planId` for the agent's routes. D159: any plan of this machine, not only the ones
   * whose source is `sessionId` (every service check still applies), else 404.
   */
  async agentPlan(_sessionId: string, planId: string): Promise<PlanRecord> {
    const plan = await this.#repo().get(planId);
    if (!plan) throw new PlanError(404, 'not-found', `no plan ${planId} on this computer (plan_list shows them)`);
    return plan;
  }

  /**
   * The plan `planId` only if session `sessionId` is its source, else 404 (the rule before D159;
   * still the Jira lane's: D118's context and the dependency proposals stay the plan's own agent's).
   */
  async ownAgentPlan(sessionId: string, planId: string): Promise<PlanRecord> {
    const plan = await this.#repo().get(planId);
    if (!plan || plan.sourceSessionId !== sessionId) throw new PlanError(404, 'not-found', `no plan ${planId} in this session`);
    return plan;
  }

  /**
   * D159: `plan_add_item` from an agent that is not the plan's source names a todo of its own list:
   * refused with the way out (an item's todo lives in the plan's own session's list).
   */
  async agentItemCheck(sessionId: string, plan: PlanRecord, body: unknown): Promise<void> {
    if (plan.sourceSessionId === sessionId || !isRecord(body) || typeof body['todoId'] !== 'string' || body['todoId'] === '') return;
    const todo = await this.#store.todos.get(body['todoId']);
    if (todo && todo.sessionId === sessionId) throw invalid('todoId', "that todo is in your own list: give title (and description, plan, priority, estimate_minutes) instead; the item's todo goes to the plan's own session");
  }

  /**
   * D159: an agent that is not the plan's source changed it: one activity line naming that
   * agent's session ("<title> (another agent) <what>"), published with the plan. The source's own
   * changes add nothing (as before).
   */
  /**
   * An agent's name as activity lines show it (its title, else its name); `null` for an unknown
   * session. D197: plan `planId`'s head dev is "the head dev".
   */
  async agentName(sessionId: string, planId?: string): Promise<string | null> {
    if (planId !== undefined && this.#headDevs.isHeadDev(sessionId, planId)) return 'the head dev';
    const session = await this.#store.sessions.get(sessionId);
    return session ? (session.title ?? session.name) : null;
  }

  async noteAgentEdit(sessionId: string, planId: string, what: string): Promise<void> {
    const plan = await this.#repo().get(planId);
    if (!plan || plan.sourceSessionId === sessionId) return;
    // D197: the plan's head dev's changes are its own lines ("Head dev changed PROJ-1 (plan)").
    if (this.#headDevs.isHeadDev(sessionId, planId)) {
      await this.#repo().addActivity(planId, { kind: 'head-dev', text: `Head dev ${what}` }, PLAN_ACTIVITY_MAX);
      await this.#publish(planId);
      return;
    }
    const session = await this.#store.sessions.get(sessionId);
    const who = session ? (session.title ?? session.name) : 'another session';
    await this.#repo().addActivity(planId, { kind: 'agent-edit', text: `${who} (another agent) ${what}` }, PLAN_ACTIVITY_MAX);
    await this.#publish(planId);
  }

  // ── D197: what any agent reads of a plan, and messages to its steps ─────

  /** D197: the sessions of plan `plan` whose artifacts it shares: its own, its head dev's and its items' run sessions, with whose they are. */
  async #planSessions(plan: PlanRecord): Promise<Map<string, string>> {
    const out = new Map<string, string>([[plan.sourceSessionId, 'plan']]);
    const head = this.#db?.headDevs.get(plan.id)?.sessionId ?? null;
    if (head !== null) out.set(head, 'head dev');
    for (const item of await this.#repo().items(plan.id)) if (item.runSessionId !== null) out.set(item.runSessionId, `step ${item.key ?? item.title}`);
    return out;
  }

  /** D197: the agent's `plan_status` extras: the interview record and the artifacts of the plan's sessions. */
  async agentExtras(planId: string): Promise<PlanAgentExtras> {
    const plan = await this.#plan(planId);
    const artifacts: PlanArtifactRef[] = [];
    for (const [sessionId, owner] of await this.#planSessions(plan)) {
      // D211: its agents read a draft too; only the developer's lists wait for Keep.
      for (const record of await this.#store.artifacts.list({ sessionId, drafts: true })) artifacts.push({ id: record.id, title: record.title, kind: record.kind, sessionId, owner });
    }
    return { interview: this.#headDevs.interviewOf(planId), artifacts };
  }

  /** D197 · `plan_get_artifact`: the session of artifact `artifactId` when it is one of plan `planId`'s sessions' (else 404). */
  async artifactSession(planId: string, artifactId: string): Promise<string> {
    const plan = await this.#plan(planId);
    const record = await this.#store.artifacts.get(artifactId.trim().replace(/^\[|\]$/g, ''));
    if (!record || record.sessionId === null || !(await this.#planSessions(plan)).has(record.sessionId)) {
      throw new PlanError(404, 'not-found', `no artifact ${artifactId} in the sessions of plan ${planId} (plan_status lists them)`);
    }
    return record.sessionId;
  }

  /** D197 · `plan_get_item`: item `ref` (an id or a key) of plan `planId` in full, from any session. */
  async itemDetail(planId: string, ref: string): Promise<{ readonly text: string }> {
    const itemId = await this.resolveItem(planId, ref);
    const view = await this.get(planId);
    const item = view.items.find((candidate) => candidate.id === itemId);
    if (!item) throw new PlanError(404, 'not-found', `no item ${ref} in plan ${planId}`);
    const todo = await this.#store.todos.get(item.todoId);
    const keyOf = new Map(view.items.map((candidate) => [candidate.id, candidate.key ?? candidate.id]));
    const session = item.runSessionId ? await this.#store.sessions.get(item.runSessionId) : null;
    const worktrees = session ? (await this.#store.worktrees.list({ sessionId: session.id })).map((record) => `${record.repo}: ${record.path}`) : [];
    // D217: while it runs too, so the head dev sees how far it is.
    const lastMessage = item.runSessionId ? await this.#lastAgentMessage(item.runSessionId) : null;
    return {
      text: planItemDetailText({
        planId: view.id,
        planTitle: view.title,
        item,
        after: item.dependsOn.map((id) => keyOf.get(id) ?? id),
        todo: todo ? { title: todo.title, description: todo.description, plan: todo.plan, priority: todo.priority, estimateMinutes: todo.estimateMinutes, state: todo.state } : null,
        worktrees,
        asks: (view.headDevLog ?? []).filter((entry) => entry.itemId === item.id),
        lastMessage,
      }),
    };
  }

  /**
   * D197 · `plan_message_step`: sends `body.message` to item `ref`'s run session (queued when it is
   * busy, as every message Plans sends); refused when it has none or it is closed. The plan's
   * activity names the sender ("the head dev" for its head dev).
   */
  async messageStep(sessionId: string, planId: string, ref: string, body: unknown): Promise<{ readonly step: string; readonly sessionId: string }> {
    const plan = await this.#plan(planId);
    const item = await this.#item(planId, await this.resolveItem(planId, ref));
    const message = isRecord(body) && typeof body['message'] === 'string' ? body['message'].trim() : '';
    if (message === '') throw invalid('message', 'give message: the text for the step\'s agent');
    if (message.length > PLAN_RUN_MESSAGE_MAX) throw invalid('message', `the message is ${message.length} characters; at most ${PLAN_RUN_MESSAGE_MAX}`);
    const label = itemLabel(item);
    const run = item.runSessionId ? await this.#store.sessions.get(item.runSessionId) : null;
    if (!run) throw new PlanError(409, 'no-session', `${label} has no run session (it has not started)`);
    if (run.closedAt !== null) throw new PlanError(409, 'closed', `${label}'s run session is closed`);
    const who = (await this.agentName(sessionId, planId)) ?? 'an agent';
    await this.#env.send(run.id, `Message from ${who} of the plan "${plan.title}" [${plan.id}] about your step ${label}:\n\n${message}`);
    await this.#repo().addActivity(planId, { kind: who === 'the head dev' ? 'head-dev' : 'agent-edit', text: `${who === 'the head dev' ? 'Head dev' : who} messaged ${label}: ${stoppedExcerpt(message)}` }, PLAN_ACTIVITY_MAX);
    await this.#publish(planId);
    return { step: label, sessionId: run.id };
  }

  async #plan(planId: string): Promise<PlanRecord> {
    const plan = await this.#repo().get(planId);
    if (!plan) throw new PlanError(404, 'not-found', `no plan ${planId}`);
    return plan;
  }

  /**
   * D167: the developer's typical waits, learned from every plan's closed "waiting on you" spans
   * (re-read at most every {@link REVIEW_WAITS_TTL_MS}), for plan `folder`.
   */
  async #reviewWaits(repo: PlanRepository, folder: string | null): Promise<ReviewWaits> {
    const now = this.#clock.now().getTime();
    if (!this.#waitSamples || now - this.#waitSamples.at > REVIEW_WAITS_TTL_MS) {
      const folders = new Map<string, string | null>();
      const samples: ReviewWaitSample[] = [];
      for (const span of repo.reviewWaitSpans(500)) {
        if (!folders.has(span.sourceSessionId)) folders.set(span.sourceSessionId, (await this.#store.sessions.get(span.sourceSessionId))?.root ?? null);
        const minutes = Math.max(0, (Date.parse(span.endedAt) - Date.parse(span.startedAt)) / 60_000);
        if (!Number.isFinite(minutes)) continue;
        samples.push({ minutes, kind: reviewWaitKind(span, span), folder: folders.get(span.sourceSessionId) ?? null, endedAt: span.endedAt });
      }
      this.#waitSamples = { at: now, samples };
    }
    return learnReviewWaits(this.#waitSamples.samples, folder);
  }

  async #view(plan: PlanRecord, repo: PlanRepository = this.#repo()): Promise<Plan> {
    const items = await repo.items(plan.id);
    const edges = await repo.edges(plan.id);
    const spans = await repo.spans(plan.id, PLAN_ITEM_SPANS_MAX);
    // D167: the plan's folder and CLI / model, for the learned likely durations.
    const source = await this.#store.sessions.get(plan.sourceSessionId);
    const learner = estimateLearnerFor(this.#store);
    const folder = source?.root ?? null;
    const now = this.#clock.now().getTime();
    const facts: PlanItemFacts[] = [];
    for (const item of items) {
      const session = item.runSessionId ? await this.#store.sessions.get(item.runSessionId) : null;
      const todo = await this.#store.todos.get(item.todoId);
      // D121: a reopened item whose run session is closed or gone shows D120's `stopped` (its turn is over for good).
      const sessionless = reopenedWithoutSession(item) && (!session || session.closedAt !== null);
      const estimateMinutes = todo ? todo.estimateMinutes : item.estimateMinutes;
      const worker = session ?? source;
      const likely = typeof estimateMinutes === 'number' && estimateMinutes > 0 ? learner.likely(estimateMinutes, { folder, provider: worker?.provider ?? null, model: worker?.model ?? null }) : null;
      const worked = todo ? liveWorkingMs({ state: todo.state, workingMs: todo.workingMs ?? null, workingSince: todo.workingSpanStartedAt ?? null, workingShare: todo.workingShare ?? null }, now) : null;
      facts.push({
        ...item,
        title: todo?.title ?? item.title,
        estimateMinutes,
        likelyMinutes: likely && likely.basis !== 'none' ? likely.minutes : null,
        workedMinutes: worked === null ? null : worked / 60_000,
        // D124: a turn over and not working that waits for the developer reads `need`, with its ask (`needs-you`, not D120's `stopped`).
        sessionStatus: sessionless ? 'done' : session ? effectiveSessionStatus(session.status, session.turnWait, session.closedAt !== null) : null,
        sessionAsk: !sessionless && session && session.closedAt === null && turnWaits(session.turnWait) ? (session.turnWait.ask ?? null) : null,
        // D120: a turn over with the todo open is `stopped` once the grace period has passed.
        todoDone: todo ? todo.state === 'done' : undefined,
        idleSince: sessionless ? null : session ? session.lastActivityAt : null,
        // D139: a failed run session whose account needs the developer: "Stopped (account needs you)".
        accountStop: session && session.status === 'fail' && session.closedAt === null && this.#env.accountBlockOf ? await this.#env.accountBlockOf(session.id) : null,
        // D160: a background command its agent waits on holds it off `stopped`.
        ...this.#backgroundFacts(item.id, !sessionless && session && session.closedAt === null ? session.id : null, this.#clock.now().getTime()),
      });
    }
    const perItem = reposPerItem(plan);
    // D167: what the likely durations were learned from (a probe of a typical estimate in the plan's folder), and the developer's waits.
    const probe = learner.likely(90, { folder, provider: source?.provider ?? null, model: source?.model ?? null });
    const waits = await this.#reviewWaits(repo, folder);
    const learning = { basis: probe.basis, sampleSize: probe.sampleSize, reviewWaitMinutes: waits.reviewMinutes, answerWaitMinutes: waits.answerMinutes };
    const model = planView({ mode: plan.mergeMode, targetBranch: plan.targetBranch, maxConcurrency: plan.maxConcurrency, items: facts, edges, now, reposPerItem: perItem, stoppedGraceMs: this.#stoppedGraceMs, learning });
    // D120: a stopped item's reason is its agent's last message (cut).
    const reasons = new Map<string, string>();
    for (const item of model.items) {
      // D139: a failed run session keeps its own reason (an error, or its account needing the developer).
      if (item.state !== 'stopped' || item.stoppedBy !== undefined) continue;
      const stored = items.find((candidate) => candidate.id === item.id);
      if (stored && reopenedWithoutSession(stored) && (!item.runSessionId || (await this.#store.sessions.get(item.runSessionId))?.closedAt != null)) reasons.set(item.id, `${stored.note ?? PLAN_REOPENED_PREFIX}; its run session is closed: reopen it to go on, or Mark done`);
      else if (item.runSessionId) reasons.set(item.id, stoppedExcerpt(await this.#lastAgentMessage(item.runSessionId)));
    }
    // D99 follow-up 2026-10-15: a plan without a merge step waits on the developer's confirmation, stored like the Merge.
    const waitingOn = (on: PlanWaitingOn | null): PlanWaitingOn | null => (plan.mergeMode === 'none' && on === 'merge' ? 'confirm' : on);
    // D195: the plan's head dev, its log, and the steps whose ask waits on it.
    const headDev = await this.#headDevs.view(plan);
    return {
      id: plan.id,
      title: plan.title,
      sourceSessionId: plan.sourceSessionId,
      targetBranch: plan.targetBranch,
      repos: planRepoNames(plan, items),
      reposPerItem: perItem,
      baseBranch: plan.baseBranch,
      mergeMode: plan.mergeMode,
      allowProtectedTarget: plan.allowProtectedTarget,
      maxConcurrency: plan.maxConcurrency,
      tests: plan.tests,
      testsSwitchedAt: plan.testsSwitchedAt,
      testsReason: plan.testsReason,
      usageThreshold: plan.usageThreshold,
      answers: plan.answers,
      state: plan.state,
      external: plan.external,
      sidebarFolder: plan.sidebarFolder,
      accounts: plan.accounts,
      activity: await repo.activity(plan.id),
      held: plan.state === 'paused' ? (plan.pausedReason ?? 'the plan is paused') : plan.state === 'running' ? plan.heldReason : null,
      pausedReason: plan.state === 'paused' ? plan.pausedReason : null,
      items: model.items.map((item) => ({ ...item, reason: reasons.get(item.id) ?? item.reason, waitingOn: waitingOn(item.waitingOn), spans: spans.get(item.id) ?? [], ...(headDev?.heldItems.has(item.id) === true ? { askedHeadDev: true } : {}) })),
      ...(headDev ? { headDev: headDev.headDev, headDevLog: headDev.log } : {}),
      edges,
      criticalPath: model.criticalPath,
      progress: model.progress,
      estimatedMinutesLeft: plan.state === 'done' || plan.state === 'cancelled' ? null : model.estimatedMinutesLeft,
      ...(model.estimate && plan.state !== 'done' && plan.state !== 'cancelled' ? { estimate: model.estimate } : {}),
      createdAt: plan.createdAt,
      updatedAt: plan.updatedAt,
      startedAt: plan.startedAt,
      finishedAt: plan.finishedAt,
      machine: null,
    };
  }

  // ── plan CRUD ───────────────────────────────────────────────────────────

  /**
   * `POST /api/plans`: a draft plan over session `sourceSessionId`'s todo list. Body: `title`,
   * optional `targetBranch` (any branch; missing, `null`, empty or `none` = no target branch: a
   * plan without a merge step, D99 follow-up 2026-10-15), `baseBranch` (default `dev`), `repos` (a workspace's solution names,
   * default the session's), `maxConcurrency` (1–16, default 3), `usageThreshold` (1–100, default
   * 85), `answers` (default the session's start answers), `external`.
   */
  async create(body: unknown): Promise<Plan> {
    this.#repo();
    const input = isRecord(body) ? body : {};
    const sourceSessionId = typeof input['sourceSessionId'] === 'string' ? input['sourceSessionId'] : '';
    if (sourceSessionId === '') throw invalid('sourceSessionId', 'name the session whose todos the plan runs (sourceSessionId)');
    const record = await this.#createRecord(sourceSessionId, input);
    // D195: every plan gets a head dev (the developer's plans have no interview record).
    this.#headDevs.planCreated(record.id, null);
    await this.#publish(record.id);
    return this.get(record.id);
  }

  /**
   * D195 · `POST /agent/v1/plans` (`plan_create`): the interview gate first (an interview record, or
   * the developer's Skip interview; else 422 `interview-required` and the "Interview first" Inbox
   * item), then the plan from the agent's own session, its notes starting with the interview, and
   * its head dev.
   */
  async agentCreate(sessionId: string, body: unknown): Promise<Plan> {
    this.#repo();
    const input = isRecord(body) ? body : {};
    const interview = await this.#headDevs.gate(sessionId, input['interview']);
    let answers = input['answers'];
    if (interview !== null) {
      const given = isRecord(answers) && typeof answers['notes'] === 'string' ? answers['notes'] : null;
      answers = { ...(isRecord(answers) ? answers : {}), notes: notesWithInterview(interview, given) };
    }
    const { interview: _interview, ...rest } = input;
    const record = await this.#createRecord(sessionId, { ...rest, ...(answers !== undefined ? { answers } : {}) });
    this.#headDevs.planCreated(record.id, interview);
    await this.#headDevs.consumeSkip(sessionId, interview === null);
    await this.#publish(record.id);
    return this.get(record.id);
  }

  /** D195: plan_answer_step (the plan's head dev answers a step's ask). */
  async answerStep(sessionId: string, planId: string, body: unknown): Promise<{ readonly plan: Plan; readonly answered: { readonly questionId: string; readonly step: string; readonly kind: 'question' | 'needs-you'; readonly notes: boolean } }> {
    await this.#plan(planId);
    const answered = await this.#headDevs.answer(sessionId, planId, body);
    return { plan: await this.get(planId), answered };
  }

  /** D195: plan_record_interview (the interview record made after the plan, e.g. a Jira import's). */
  async recordInterview(sessionId: string, planId: string, body: unknown): Promise<Plan> {
    await this.#plan(planId);
    const who = (await this.agentName(sessionId, planId)) ?? 'an agent';
    await this.#headDevs.recordInterview(sessionId, planId, body, who);
    return this.get(planId);
  }

  /** D195: `POST /api/plans/{id}/head-dev`: starts the plan's head dev again when it is gone. */
  async restartHeadDev(planId: string): Promise<Plan> {
    await this.#headDevs.restart(planId);
    return this.get(planId);
  }

  async #createRecord(sourceSessionId: string, input: Readonly<Record<string, unknown>>): Promise<PlanRecord> {
    const source = await this.#store.sessions.get(sourceSessionId);
    if (!source) throw new PlanError(404, 'not-found', `no session ${sourceSessionId}`);
    if (source.closedAt !== null) throw new PlanError(409, 'closed', 'the session is closed: reopen it to plan its todos');
    // D106: a chat is no plan source (its todos are run as sessions only after it is continued as one).
    if (source.kind === 'chat') throw new PlanError(409, 'chat', 'a chat is not a plan source: continue it as a session first');
    const title = checkTitle(input['title']);
    const targetBranch = checkTarget(input['targetBranch']);
    const baseBranch = checkBranch(input['baseBranch'], 'baseBranch', DEFAULT_PLAN_BASE);
    const names = input['repos'] === undefined || input['repos'] === null ? null : checkNames(input['repos'], 'repos');
    const resolved = await this.#env.repos(sourceSessionId, names);
    // A target branch needs a repository; a plan without one (no merge step) may run in any folder.
    // D115: a workspace without repos is fine: the plan's agent picks each item's repositories (plan_set_solutions).
    if (targetBranch !== null && resolved.kind === 'plain') throw new PlanError(409, 'not-a-repo', plainFolderTargetRefusal(resolved.root ?? null, resolved.inside ?? []));
    const answers = checkAnswers(input['answers'], { workType: source.workType, mode: source.mode, phase: source.phase, coordination: source.coordination, notes: null });
    const accounts = input['accounts'] === undefined || input['accounts'] === null ? null : await this.#checkAccounts(input['accounts']);
    const created = await this.#repo().create({
      id: newId(),
      title,
      sourceSessionId,
      targetBranch,
      baseBranch,
      repos: resolved.repos.map((repo) => repo.name),
      maxConcurrency: checkInt(input['maxConcurrency'], 'maxConcurrency', 1, PLAN_CONCURRENCY_MAX, DEFAULT_PLAN_CONCURRENCY),
      usageThreshold: checkInt(input['usageThreshold'], 'usageThreshold', 1, 100, DEFAULT_PLAN_USAGE_THRESHOLD),
      answers,
      external: checkExternal(input['external']),
    });
    return accounts !== null && Object.keys(accounts).length > 0 ? ((await this.#repo().update(created.id, { accounts })) ?? created) : created;
  }

  /**
   * D138: `accounts` of a create / update / Start: `{ claude?, codex?, opencode? }`, each a profile id of
   * that CLI that is enabled on this machine (`null` / empty = Automatic). 422 `accounts` otherwise.
   */
  async #checkAccounts(value: unknown): Promise<PlanAccounts> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid('accounts', 'accounts is an object of CLI → account id (or null for Automatic)');
    const accounts = readPlanAccounts(value);
    for (const [cli, id] of Object.entries(accounts)) {
      const profile = await this.#store.profiles.get(id);
      if (!profile || profile.cli !== cli) throw invalid('accounts', `no ${cli} account ${id}`);
      if (!profile.enabled) throw invalid('accounts', `the account ${profile.name} is disabled`);
    }
    return accounts;
  }

  /** D138: merges an `accounts` patch over the plan's (a CLI set to `null` / `''` goes back to Automatic). */
  async #mergedAccounts(current: PlanAccounts, value: unknown): Promise<PlanAccounts> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid('accounts', 'accounts is an object of CLI → account id (or null for Automatic)');
    const next: Record<string, unknown> = { ...current };
    for (const cli of ['claude', 'codex', 'opencode'] as const) {
      if (!(cli in value)) continue;
      const id = (value as Record<string, unknown>)[cli];
      if (id === null || id === '' || id === undefined) delete next[cli];
      else next[cli] = id;
    }
    return this.#checkAccounts(next);
  }

  /**
   * D138: the active Project (plan: not done or cancelled) a session belongs to (its own session or one of its
   * steps' run sessions) with its accounts, `null` when none (or Plans' database is not open). With several, the
   * newest one that has an account set, else the newest.
   */
  async accountsOfSession(sessionId: string): Promise<{ readonly planId: string; readonly title: string; readonly accounts: PlanAccounts } | null> {
    if (!this.#db) return null;
    const repo = this.#db.plans;
    const ids = new Set<string>();
    for (const plan of await repo.list({ sourceSessionId: sessionId })) ids.add(plan.id);
    for (const item of await repo.itemsByRunSession(sessionId)) ids.add(item.planId);
    const plans: PlanRecord[] = [];
    for (const id of ids) {
      const plan = await repo.get(id);
      if (plan && plan.state !== 'done' && plan.state !== 'cancelled') plans.push(plan);
    }
    plans.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const chosen = plans.find((plan) => Object.keys(plan.accounts).length > 0) ?? plans[0];
    return chosen ? { planId: chosen.id, title: chosen.title, accounts: chosen.accounts } : null;
  }

  /**
   * 2026-12-11 · `PUT /agent/v1/plans/{id}/notes` (`plan_set_notes`): sets the plan's notes (the
   * rules every item's brief carries), or with `append: true` adds `notes` after the existing ones
   * (a blank line between). Any time before the plan is done or cancelled (as {@link update}).
   * `by` names the agent in the plan's activity. 422 when `notes` is not text, `append` is not a
   * boolean, there is nothing to append, or the result is over {@link PLAN_NOTES_MAX} characters.
   */
  async setNotes(planId: string, body: unknown, by: string): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const input = isRecord(body) ? body : {};
    const notes = input['notes'];
    const append = input['append'] ?? false;
    if (typeof notes !== 'string') throw invalid('notes', 'notes is text (an empty text clears them)');
    if (typeof append !== 'boolean') throw invalid('append', 'append is true or false');
    const added = notes.trim();
    if (append && added === '') throw invalid('notes', 'there is nothing to append');
    const current = plan.answers?.notes ?? '';
    const next = append && current !== '' ? `${current}\n\n${added}` : added;
    if (next.length > PLAN_NOTES_MAX) throw invalid('notes', `the notes would be ${next.length} characters; at most ${PLAN_NOTES_MAX}`);
    const answers: PlanAnswers = { ...(plan.answers ?? { workType: null, mode: null, phase: null, coordination: null, notes: null }), notes: next === '' ? null : next };
    await this.#repo().update(planId, { answers });
    await this.#repo().addActivity(planId, { kind: 'settings', text: notesChangedText(append, next.length, by) }, PLAN_ACTIVITY_MAX);
    await this.#publish(planId);
    return this.get(planId);
  }

  /** D138: a Project's accounts and its sessions (its own and its steps' run sessions), `null` when there is no such plan. */
  async accountSessions(planId: string): Promise<{ readonly title: string; readonly accounts: PlanAccounts; readonly sessionIds: readonly string[] } | null> {
    if (!this.#db) return null;
    const plan = await this.#db.plans.get(planId);
    if (!plan) return null;
    const ids = [plan.sourceSessionId];
    for (const item of await this.#db.plans.items(planId)) if (item.runSessionId && !ids.includes(item.runSessionId)) ids.push(item.runSessionId);
    return { title: plan.title, accounts: plan.accounts, sessionIds: ids };
  }

  /**
   * `PUT /api/plans/{id}`: `title`, `baseBranch`, `maxConcurrency`, `usageThreshold`, `answers`,
   * `external` any time (before it is done or cancelled); `targetBranch` and `repos` only in a draft.
   */
  async update(planId: string, body: unknown, by = 'you'): Promise<Plan> {
    const plan = await this.#plan(planId);
    const input = isRecord(body) ? body : {};
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const patch: Record<string, unknown> = {};
    if (input['title'] !== undefined) patch['title'] = checkTitle(input['title']);
    if (input['baseBranch'] !== undefined) patch['baseBranch'] = checkBranch(input['baseBranch'], 'baseBranch', DEFAULT_PLAN_BASE);
    if (input['maxConcurrency'] !== undefined) patch['maxConcurrency'] = checkInt(input['maxConcurrency'], 'maxConcurrency', 1, PLAN_CONCURRENCY_MAX, DEFAULT_PLAN_CONCURRENCY);
    if (input['usageThreshold'] !== undefined) patch['usageThreshold'] = checkInt(input['usageThreshold'], 'usageThreshold', 1, 100, DEFAULT_PLAN_USAGE_THRESHOLD);
    if (input['answers'] !== undefined) patch['answers'] = checkAnswers(input['answers'], plan.answers ?? { workType: null, mode: null, phase: null, coordination: null, notes: null });
    if (input['external'] !== undefined) patch['external'] = checkExternal(input['external']);
    if (input['accounts'] !== undefined) patch['accounts'] = await this.#mergedAccounts(plan.accounts, input['accounts']);
    // D195: "Questions go to the head dev".
    const headDevRouting = input['headDevRouting'];
    if (headDevRouting !== undefined && typeof headDevRouting !== 'boolean') throw invalid('headDevRouting', 'headDevRouting is true or false');
    if (input['targetBranch'] !== undefined || input['repos'] !== undefined) {
      if (plan.state !== 'draft') throw new PlanError(409, 'started', 'the target branch and the repos change only before the plan starts');
      if (input['targetBranch'] !== undefined) patch['targetBranch'] = checkTarget(input['targetBranch']);
      const target = input['targetBranch'] !== undefined ? (patch['targetBranch'] as string | null) : plan.targetBranch;
      if (input['repos'] !== undefined || (target !== null && plan.repos.length === 0)) {
        const resolved = await this.#env.repos(plan.sourceSessionId, input['repos'] !== undefined ? checkNames(input['repos'], 'repos') : null);
        // D115: a workspace without repos picks them per item.
        if (target !== null && resolved.kind === 'plain') throw new PlanError(409, 'not-a-repo', plainFolderTargetRefusal(resolved.root ?? null, resolved.inside ?? []));
        patch['repos'] = resolved.repos.map((repo) => repo.name);
      }
    }
    await this.#repo().update(planId, patch);
    if (typeof headDevRouting === 'boolean') await this.#headDevs.setRouting(planId, headDevRouting, by);
    // 2026-11-23: a changed limit of agents at once is a line of the plan's activity; raising it starts waiting items at once (the kick below).
    if (patch['maxConcurrency'] !== undefined && patch['maxConcurrency'] !== plan.maxConcurrency) {
      await this.#repo().addActivity(planId, { kind: 'settings', text: maxAgentsChangedText(plan.maxConcurrency, patch['maxConcurrency'] as number, by) }, PLAN_ACTIVITY_MAX);
    }
    await this.#publish(planId);
    this.kick();
    if (patch['accounts'] !== undefined && JSON.stringify(patch['accounts']) !== JSON.stringify(plan.accounts)) await this.#accountsChanged(planId);
    return this.get(planId);
  }

  /** D138: the plan's sessions follow its new accounts (`PlanEnvironment.accountsChanged`); a failure is logged, never thrown. */
  async #accountsChanged(planId: string): Promise<void> {
    await this.#env.accountsChanged?.(planId).catch((error: unknown) => this.#onError(error));
  }

  /**
   * `DELETE /api/plans/{id}`: removes the plan (its items and edges; the todos and run sessions stay). Refused while running.
   * D117 follow-up, `?stop=1` (`stop: true`): a running or paused plan is cancelled first (as {@link cancel}), then
   * every item run session whose turn is running is stopped the way the session's Stop does (`PlanEnvironment.stopTurn`;
   * the sessions and their worktrees stay), then the plan is removed.
   */
  async remove(planId: string, options: { readonly stop?: boolean } = {}): Promise<PlanDeleteResult> {
    let plan = await this.#plan(planId);
    let cancelled = false;
    const stopped: Array<{ itemId: string; sessionId: string; outcome: PlanStopOutcome }> = [];
    if (options.stop === true) {
      if (plan.state === 'running' || plan.state === 'paused') {
        await this.cancel(planId);
        cancelled = true;
        plan = await this.#plan(planId);
      }
      for (const item of await this.#repo().items(planId)) {
        if (!item.runSessionId) continue;
        const session = await this.#store.sessions.get(item.runSessionId);
        if (!session || session.status !== 'run') continue;
        const outcome = this.#env.stopTurn ? await this.#env.stopTurn(item.runSessionId).catch((error: unknown) => {
          this.#onError(error);
          return 'timeout' as const;
        }) : 'idle';
        stopped.push({ itemId: item.id, sessionId: item.runSessionId, outcome });
      }
    }
    if (plan.state === 'running') throw new PlanError(409, 'running', 'the plan is running: pause or cancel it first');
    for (const item of await this.#repo().items(planId)) {
      if (item.runSessionId) this.#runs.delete(item.runSessionId);
      // D120: its "Stopped" Inbox items go with it.
      this.#clearStoppedTimer(item.id);
      if (this.#stopped.delete(item.id)) await this.#env.closeStoppedNotices?.(item.id, 'deleted').catch((error: unknown) => this.#onError(error));
    }
    await this.#dropReposAsk(plan, 'deleted');
    await this.#repo().delete(planId);
    this.#bus.publish('planChanged', { planId, state: null });
    return { cancelled, stopped };
  }

  // ── items and edges ─────────────────────────────────────────────────────

  /**
   * `POST /api/plans/{id}/items`: adds an existing todo of the source session (`todoId`) or a new
   * one (`todo: { title, description, plan, priority, estimateMinutes }`, added to the source's
   * list by `by`), with an optional `key`, `hold`, `solutions` (a subset of the plan's repos) and
   * `after` (ids or keys of the items it runs after). Answers the plan and the new item's id.
   */
  async addItem(planId: string, body: unknown, by: 'developer' | 'agent' = 'developer'): Promise<{ readonly plan: Plan; readonly itemId: string }> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const input = isRecord(body) ? body : {};
    const items = await this.#repo().items(planId);
    if (items.length >= PLAN_ITEMS_MAX) throw new PlanError(409, 'too-many', `a plan holds at most ${PLAN_ITEMS_MAX} items`);
    const key = normalizeItemKey(input['key']);
    if (key === undefined) throw invalid('key', 'the key must be a ticket key such as PROJ-123');
    if (key !== null && items.some((item) => item.key === key)) throw invalid('key', `the plan has ${key} already`);
    const solutions = await this.#checkSolutions(plan, input['solutions']);
    // D115: a repository that joins a started plan gets its target branch now.
    await this.#joinRepos(plan, items, solutions);
    const hold = input['hold'] === undefined ? false : checkBool(input['hold'], 'hold');
    const after = input['after'] === undefined ? [] : this.#resolveRefs(items, checkNames(input['after'], 'after'), 'after');
    let todo: TodoRecord;
    if (typeof input['todoId'] === 'string' && input['todoId'] !== '') {
      const found = await this.#store.todos.get(input['todoId']);
      if (!found || found.sessionId !== plan.sourceSessionId) throw invalid('todoId', `no todo ${input['todoId']} in the plan's session`);
      if (found.state === 'done') throw invalid('todoId', 'a done todo cannot be planned: reopen it first');
      if (items.some((item) => item.todoId === found.id)) throw invalid('todoId', 'that todo is in the plan already');
      todo = found;
    } else if (isRecord(input['todo'])) {
      try {
        const added = await this.#todos.add(plan.sourceSessionId, input['todo'], by);
        todo = (await this.#store.todos.get(added.todo.id)) as TodoRecord;
      } catch (error) {
        if (error instanceof TodoError) throw new PlanError(error.status, error.code, error.message, error.status === 422 ? 'todo' : null);
        throw error;
      }
    } else {
      throw invalid('todoId', 'give todoId (an existing todo) or todo (a new one: title, description, plan, priority, estimateMinutes)');
    }
    const item = await this.#repo().addItem({ id: newId(), planId, todoId: todo.id, key, title: todo.title, estimateMinutes: todo.estimateMinutes, hold, solutions });
    for (const from of after) await this.#repo().addEdge(planId, from, item.id);
    await this.#repo().touch(planId);
    await this.#publish(planId);
    this.kick();
    // D115 follow-ups: an item without repositories in a plan whose agent picks them: the agent is asked
    // (one message for a burst of added items), or, when it added the item itself, the tool's answer tells it.
    if (reposPerItem(plan) && solutions.length === 0) {
      if (by === 'agent') await this.reposAsked(planId, 'agent');
      else this.#askSoonFor(planId);
    }
    return { plan: await this.get(planId), itemId: item.id };
  }

  /**
   * `PUT /api/plans/{id}/items/{itemId}`: `key` and `solutions` (before it starts), `hold` (until it
   * is merged); D129: its todo's `title`, `description` (`''` / `null` removes it) and
   * `estimateMinutes` (`null` removes it), also only before it starts, edited as `by` through the
   * todo service (its checks and refusals). D197: `description` and `plan` (the handover) change
   * while the item is not done, replaced or (`mode: 'append'`) added after a blank line. Every
   * check runs before anything is written.
   */
  async updateItem(planId: string, itemId: string, body: unknown, by: 'developer' | 'agent' = 'developer'): Promise<Plan> {
    const plan = await this.#plan(planId);
    const item = await this.#item(planId, itemId);
    const input = isRecord(body) ? body : {};
    const patch: PlanItemPatch = {};
    const todoPatch: Record<string, unknown> = {};
    for (const field of ['title', 'estimateMinutes'] as const) if (input[field] !== undefined) todoPatch[field] = input[field];
    // D197: the description and the handover plan change while the item is not done; `mode: 'append'` adds to them after a blank line.
    const mode = input['mode'] ?? 'replace';
    if (mode !== 'replace' && mode !== 'append') throw invalid('mode', 'mode is replace or append');
    const texts: Record<string, unknown> = {};
    for (const field of ['description', 'plan'] as const) if (input[field] !== undefined) texts[field] = input[field];
    if (Object.keys(texts).length > 0) {
      if (item.state === 'done') throw new PlanError(409, 'done', `the item's description and plan change only while it is not done (${itemLabel(item)} is done)`);
      const todo = mode === 'append' ? await this.#store.todos.get(item.todoId) : null;
      for (const [field, value] of Object.entries(texts)) {
        if (mode === 'append' && typeof value !== 'string') throw invalid(field, `${field} is text`);
        const current = todo ? ((field === 'plan' ? todo.plan : todo.description) ?? '').trim() : '';
        todoPatch[field] = mode === 'append' && current !== '' ? `${current}\n\n${String(value).trim()}` : value;
      }
    }
    let solutions: string[] | null = null;
    const early = ['title', 'estimateMinutes'].some((field) => todoPatch[field] !== undefined);
    if (input['key'] !== undefined || input['solutions'] !== undefined || early) {
      if (item.state !== 'pending') {
        const what = early ? "the item's title and estimate" : 'the key and the solutions';
        throw new PlanError(409, 'started', `${what} change only before the item starts (${itemLabel(item)} is ${item.state})`);
      }
      if (input['key'] !== undefined) {
        const key = normalizeItemKey(input['key']);
        if (key === undefined) throw invalid('key', 'the key must be a ticket key such as PROJ-123');
        Object.assign(patch, { key });
      }
      if (input['solutions'] !== undefined) solutions = await this.#checkSolutions(plan, input['solutions']);
    }
    const hold = input['hold'] === undefined ? undefined : checkBool(input['hold'], 'hold');
    // D185: its place in the plan's list (the order steps show and, among steps free to start, run), before it starts.
    let position: number | null = null;
    if (input['position'] !== undefined) {
      if (typeof input['position'] !== 'number' || !Number.isInteger(input['position']) || input['position'] < 0) throw invalid('position', 'the position must be a whole number from 0');
      if (item.state !== 'pending') throw new PlanError(409, 'started', `the order changes only before the item starts (${itemLabel(item)} is ${item.state})`);
      position = input['position'];
    }
    if (Object.keys(todoPatch).length > 0) {
      try {
        await this.#todos.update(plan.sourceSessionId, item.todoId, todoPatch, by);
      } catch (error) {
        if (error instanceof TodoError) throw new PlanError(error.status, error.code, error.message, error.status === 422 ? 'todo' : null);
        throw error;
      }
    }
    if (solutions !== null) {
      await this.#joinRepos(plan, await this.#repo().items(planId), solutions);
      Object.assign(patch, { solutions });
    }
    if (hold !== undefined) {
      await this.#setHolds(plan, { [itemId]: hold });
    }
    if (Object.keys(patch).length > 0) await this.#repo().updateItem(itemId, patch);
    if (position !== null) {
      const ids = (await this.#repo().items(planId)).map((entry) => entry.id).filter((id) => id !== itemId);
      ids.splice(Math.min(position, ids.length), 0, itemId);
      await this.#repo().setOrder(planId, ids);
    }
    await this.#repo().touch(planId);
    await this.#publish(planId);
    // D129: a hold changes when a held item waits for the developer (as `setHolds`).
    if (hold !== undefined) this.kick();
    return this.get(planId);
  }

  /** `DELETE /api/plans/{id}/items/{itemId}`: only an item that has not started (its edges go with it; the todo stays). */
  async removeItem(planId: string, itemId: string): Promise<Plan> {
    const item = await this.#item(planId, itemId);
    if (item.state === 'running' || item.state === 'done') throw new PlanError(409, 'started', `the item is ${item.state}: only an item that has not started can be removed`);
    await this.#repo().removeItem(itemId);
    await this.#repo().touch(planId);
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  /**
   * `POST /api/plans/{id}/edges` `{ from, to }`: item `to` runs after item `from` (ids or keys).
   * A cycle is refused (409 `cycle`, naming it).
   */
  async addEdge(planId: string, body: unknown): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const input = isRecord(body) ? body : {};
    const items = await this.#repo().items(planId);
    const [from] = this.#resolveRefs(items, [String(input['from'] ?? '')], 'from');
    const [to] = this.#resolveRefs(items, [String(input['to'] ?? '')], 'to');
    await this.#addEdge(planId, items, from as string, to as string);
    await this.#repo().touch(planId);
    await this.#publish(planId);
    return this.get(planId);
  }

  async #addEdge(planId: string, items: readonly PlanItemRecord[], from: string, to: string): Promise<void> {
    const edges = await this.#repo().edges(planId);
    const cycle = findCycle(edges, from, to);
    if (cycle) {
      const byId = new Map(items.map((item) => [item.id, item]));
      const names = cycle.map((id) => (byId.get(id) ? itemLabel(byId.get(id) as PlanItemRecord) : id));
      // 2026-11-23: a direct reverse (A → B → A) says how to turn it round.
      const hint = cycle.length === 3 ? `; ${names[0]} already waits on ${names[1]}: remove that dependency first to turn it round` : '';
      throw new PlanError(409, 'cycle', `that dependency would make a cycle: ${names.join(' → ')} (each waits for the next)${hint}`);
    }
    await this.#repo().addEdge(planId, from, to);
  }

  /** `DELETE /api/plans/{id}/edges/{from}/{to}`. */
  async removeEdge(planId: string, from: string, to: string): Promise<Plan> {
    await this.#plan(planId);
    const items = await this.#repo().items(planId);
    const [a] = this.#resolveRefs(items, [from], 'from');
    const [b] = this.#resolveRefs(items, [to], 'to');
    if (!(await this.#repo().removeEdge(planId, a as string, b as string))) throw new PlanError(404, 'not-found', 'no such dependency');
    await this.#repo().touch(planId);
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  /** D129 · the id of the item `ref` (an item id or a key) of plan `planId` (the agent's routes). @throws {PlanError} 422 on `item` for an unknown one. */
  async resolveItem(planId: string, ref: string): Promise<string> {
    await this.#plan(planId);
    const [id] = this.#resolveRefs(await this.#repo().items(planId), [ref], 'item');
    return id as string;
  }

  async #item(planId: string, itemId: string): Promise<PlanItemRecord> {
    const item = await this.#repo().item(itemId);
    if (!item || item.planId !== planId) throw new PlanError(404, 'not-found', `no item ${itemId} in plan ${planId}`);
    return item;
  }

  /** Item ids for refs that are item ids or keys. @throws {PlanError} 422 on `field` for an unknown one. */
  #resolveRefs(items: readonly PlanItemRecord[], refs: readonly string[], field: string): string[] {
    return refs.map((ref) => {
      const value = ref.trim();
      const found = items.find((item) => item.id === value) ?? items.find((item) => item.key !== null && item.key === value.toUpperCase());
      if (!found) throw invalid(field, `no item ${value} in the plan`);
      return found.id;
    });
  }

  async #checkSolutions(plan: PlanRecord, value: unknown): Promise<string[]> {
    if (value === undefined || value === null) return [];
    const names = checkNames(value, 'solutions');
    const problems = await this.#nameProblems(plan, names);
    if (problems.length > 0) throw invalid('solutions', problems.join('; '));
    return names;
  }

  /**
   * Why names are not solutions an item of `plan` may work in: a plan's own repos (a subset of
   * them), or D115 (repos picked per item) the writable solutions of the source's workspace.
   */
  async #nameProblems(plan: PlanRecord, names: readonly string[]): Promise<string[]> {
    if (names.length === 0) return [];
    if (!reposPerItem(plan)) {
      const unknown = names.filter((name) => !plan.repos.includes(name));
      return unknown.length > 0 ? [`not a repo of the plan: ${unknown.join(', ')} (the plan's: ${plan.repos.join(', ')})`] : [];
    }
    const choices = this.#env.workspaceSolutions ? await this.#env.workspaceSolutions(plan.sourceSessionId) : null;
    const problems: string[] = [];
    if (choices) {
      const readOnly = names.filter((name) => choices.readOnly.includes(name));
      const unknown = names.filter((name) => !choices.readOnly.includes(name) && !choices.writable.includes(name));
      if (readOnly.length > 0) problems.push(`read-only, not a write target: ${readOnly.join(', ')}`);
      if (unknown.length > 0) problems.push(`not a solution of this workspace: ${unknown.join(', ')} (its solutions: ${choices.writable.join(', ') || 'none'})`);
      if (problems.length > 0) return problems;
    }
    // Each name must resolve to a solution repository of the workspace (the worktree manager's rule).
    try {
      await this.#env.repos(plan.sourceSessionId, names);
    } catch (error) {
      if (error instanceof PlanError) return [error.message];
      throw error;
    }
    return problems;
  }

  /**
   * D115 · a repository that joins a started plan whose repos are picked per item: the protected
   * target rule (agent modes without the acknowledgement, 422 `target-forbidden`) and the target
   * branch made from the base there (409 `no-target`), as `start` does for the plan's repos. A
   * draft's repos are checked at its start; a plan with repos of its own gets none new.
   */
  async #joinRepos(plan: PlanRecord, items: readonly PlanItemRecord[], names: readonly string[]): Promise<void> {
    if (!reposPerItem(plan) || (plan.state !== 'running' && plan.state !== 'paused')) return;
    const known = new Set(planRepoNames(plan, items));
    const fresh = names.filter((name) => !known.has(name));
    if (fresh.length === 0) return;
    const repos = (await this.#env.repos(plan.sourceSessionId, fresh)).repos;
    if (agentsMerge(plan.mergeMode) && !plan.allowProtectedTarget) await this.#checkTarget(plan.targetBranch as string, repos);
    for (const repo of repos) {
      const prepared = await this.#git.prepareTarget(repo.repoPath, plan.targetBranch as string, plan.baseBranch);
      if (!prepared.ok) throw new PlanError(409, 'no-target', `${repo.name}: ${prepared.message}`);
    }
  }

  /** D115: the solutions an item of plan `planId` may work in (the ask's list): a workspace's writable solutions, or the plan's own repos. */
  async solutionChoices(planId: string): Promise<string[]> {
    const plan = await this.#plan(planId);
    if (!reposPerItem(plan)) return [...plan.repos];
    const choices = this.#env.workspaceSolutions ? await this.#env.workspaceSolutions(plan.sourceSessionId) : null;
    return choices ? [...choices.writable] : [];
  }

  /**
   * D115 · `POST /agent/v1/plans/{planId}/solutions` (the `plan_set_solutions` tool; the plan's
   * source session only) `{ items: [{ item, solutions }] }`: sets each item's solutions, applied at
   * once (the developer asked the agent to pick them, not to propose). Every entry is checked
   * before anything changes: an unknown item, one that started, one listed twice, no solutions, a
   * name that is not a writable solution of the workspace (or, for a plan with repos of its own,
   * not one of them) refuse the whole call (422 on `items`, the reasons in the message). A
   * repository that joins a started plan gets its target branch first (its refusal refuses the
   * call). The plan's repos are then the union of its items' solutions; the scheduler starts the
   * items that became ready.
   */
  async setSolutions(planId: string, body: unknown): Promise<{ readonly plan: Plan; readonly set: ReadonlyArray<{ readonly itemId: string; readonly label: string; readonly solutions: readonly string[] }> }> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const input = isRecord(body) ? body : {};
    const list = Array.isArray(input['items']) ? (input['items'] as unknown[]) : null;
    if (!list || list.length === 0) throw invalid('items', 'give items: [{ item, solutions }] (the key or id of each item and the solutions it works in)');
    if (list.length > PLAN_ITEMS_MAX) throw invalid('items', `at most ${PLAN_ITEMS_MAX} items at once`);
    const items = await this.#repo().items(planId);
    const problems: string[] = [];
    const chosen = new Map<string, string[]>();
    for (const raw of list) {
      const entry = isRecord(raw) ? raw : {};
      const ref = typeof entry['item'] === 'string' ? entry['item'].trim().replace(/^\[|\]$/g, '') : '';
      const found = items.find((item) => item.id === ref) ?? items.find((item) => item.key !== null && item.key === ref.toUpperCase());
      if (!found) {
        problems.push(`no item ${ref === '' ? '(none given)' : ref} in the plan`);
        continue;
      }
      const label = itemLabel(found);
      if (chosen.has(found.id)) problems.push(`${label} is listed twice`);
      else if (found.state !== 'pending') problems.push(`${label} has started: its repositories stay as they are`);
      else if (!Array.isArray(entry['solutions']) || entry['solutions'].length === 0 || entry['solutions'].some((name) => typeof name !== 'string' || name.trim() === '')) problems.push(`${label}: give the names of the solutions it works in`);
      else chosen.set(found.id, [...new Set((entry['solutions'] as string[]).map((name) => name.trim()))]);
    }
    problems.push(...(await this.#nameProblems(plan, [...new Set([...chosen.values()].flat())])));
    if (problems.length > 0) throw invalid('items', `nothing was changed: ${problems.join('; ')}`);
    await this.#joinRepos(plan, items, [...new Set([...chosen.values()].flat())]);
    const set: Array<{ itemId: string; label: string; solutions: string[] }> = [];
    for (const [itemId, solutions] of chosen) {
      await this.#repo().updateItem(itemId, { solutions });
      set.push({ itemId, label: itemLabel(items.find((item) => item.id === itemId) as PlanItemRecord), solutions });
    }
    await this.#repo().touch(planId);
    await this.#publish(planId);
    this.kick();
    return { plan: await this.get(planId), set };
  }

  // ── the repositories ask (D115 follow-ups 2026-10-20) ────────────────────

  /** D118: registers the external list's context for the runs' first messages and the asks (the Jira lane); answers the unregister. */
  setContextSource(source: PlanContextSource): () => void {
    this.#contextSource = source;
    return () => {
      if (this.#contextSource === source) this.#contextSource = null;
    };
  }

  /** D118: the plans' item that run session `sessionId` works on (its newest), or `null`. */
  async runItem(sessionId: string): Promise<{ readonly planId: string; readonly itemId: string } | null> {
    const items = await this.#repo().itemsByRunSession(sessionId);
    const item = items[items.length - 1];
    return item ? { planId: item.planId, itemId: item.id } : null;
  }

  /** D118: the external list's block for an ask to the plan's agent ("" when there is none or it failed). */
  async askContext(planId: string): Promise<string> {
    if (!this.#contextSource) return '';
    try {
      return (await this.#contextSource.askContext(planId)) ?? '';
    } catch (error) {
      this.#onError(error);
      return '';
    }
  }

  /** Follows the repositories ask (the Jira lane's activity lines); answers the unsubscribe. */
  onReposAsk(listener: (event: ReposAskEvent) => Promise<void> | void): () => void {
    this.#askListeners.add(listener);
    return () => {
      this.#askListeners.delete(listener);
    };
  }

  /** D121: listens to reopened items (the Jira lane); answers the unsubscribe. */
  onItemReopened(listener: (event: PlanReopenEvent) => Promise<PlanReopenAnswer | null | void> | PlanReopenAnswer | null | void): () => void {
    this.#reopenListeners.add(listener);
    return () => {
      this.#reopenListeners.delete(listener);
    };
  }

  /** Tells the listeners (awaited: a Jira plan's activity line is there when the call answers). */
  async #emitAsk(event: ReposAskEvent): Promise<void> {
    for (const listener of this.#askListeners) {
      try {
        await listener(event);
      } catch (error) {
        this.#onError(error);
      }
    }
  }

  /**
   * The ask to the plan's agent ({@link pickReposMessage}) for the items still waiting for their
   * repositories, `null` when none waits. `also` = it follows the ask for the missing order.
   */
  async reposAskText(planId: string, also = false): Promise<{ readonly text: string; readonly items: number } | null> {
    const plan = await this.#plan(planId);
    const waiting = waitingForRepos(plan, await this.#repo().items(planId));
    if (waiting.length === 0) return null;
    const items = [];
    for (const item of waiting) {
      const todo = await this.#store.todos.get(item.todoId);
      items.push({ label: itemLabel(item), id: item.id, todoId: item.todoId, title: todo?.title ?? item.title, description: todo?.description ?? null });
    }
    return { text: pickReposMessage({ planId: plan.id, planTitle: plan.title, solutions: await this.solutionChoices(planId), items, also }), items: waiting.length };
  }

  /**
   * D115 · `POST /api/plans/{id}/solutions/ask` (**Ask again**, on the plan page and in the Inbox)
   * and (`auto`) the ask after items without repositories were added: sends the plan's source
   * session {@link reposAskText} and arms the "not picked in time" check. Refused: 409 `finished`,
   * 409 `nothing-to-pick` (no item waits), 409 `not-sent` (the message could not be sent: the
   * Inbox says so too).
   */
  async askForRepos(planId: string, via: 'again' | 'auto' = 'again'): Promise<{ readonly asked: true; readonly sessionId: string; readonly items: number }> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const ask = await this.reposAskText(planId);
    if (!ask) throw new PlanError(409, 'nothing-to-pick', 'no item of the plan waits for its repositories');
    // D118: a Jira plan's ask ends with the full epic, read now.
    const context = await this.askContext(planId);
    try {
      await this.#env.send(plan.sourceSessionId, context ? `${ask.text}\n\n${context}` : ask.text);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'failed';
      await this.reposAskFailed(planId, message, via);
      throw new PlanError(409, 'not-sent', `the plan's session could not be asked: ${message}`);
    }
    await this.reposAsked(planId, via);
    return { asked: true, sessionId: plan.sourceSessionId, items: ask.items };
  }

  /**
   * The ask was sent (or, `agent`, the tool's answer told the agent): its time is stored
   * (`plans.repos_asked_at`, so the check survives a restart) and the check armed. Any other way
   * also closes the plan's open "wait for repositories" Inbox item (a fresh ask waits now).
   */
  async reposAsked(planId: string, via: ReposAskVia): Promise<void> {
    const repo = this.#repo();
    const plan = await this.#plan(planId);
    const waiting = waitingForRepos(plan, await repo.items(planId));
    if (waiting.length === 0) return;
    await repo.setReposAsk(planId, { askedAt: this.#nowIso() });
    this.#armAskCheck(planId, this.#pickReposTimeoutMs);
    if (via !== 'agent' && plan.reposAskRaised) {
      await repo.setReposAsk(planId, { raised: false });
      await this.#env.closePickReposNotices?.(planId, 'asked-again');
    }
    await this.#emitAsk({ kind: 'asked', planId, via, items: waiting.length, labels: waiting.map((item) => itemLabel(item)), message: null });
  }

  /** The ask could not be sent (`message`): no check waits; the Inbox says so (with Ask again). */
  async reposAskFailed(planId: string, message: string, via: ReposAskVia): Promise<void> {
    const repo = this.#repo();
    const plan = await this.#plan(planId);
    this.#clearAskCheck(planId);
    await repo.setReposAsk(planId, { askedAt: null });
    const waiting = waitingForRepos(plan, await repo.items(planId));
    if (waiting.length === 0) return;
    await this.#raisePickRepos(plan, waiting, `The plan's agent could not be asked to pick the repositories of ${waiting.map((item) => itemLabel(item)).join(', ')}: ${message}. Use Ask again, or set them yourself on the plan.`);
    await this.#emitAsk({ kind: 'failed', planId, via, items: waiting.length, labels: waiting.map((item) => itemLabel(item)), message });
  }

  /**
   * The "not picked in time" check (its timer; tests call it): once the ask is due (`force`: now),
   * a plan whose items still wait raises the Inbox item. Answers how many wait (0 = nothing raised).
   */
  async checkReposAsk(planId: string, force = false): Promise<number> {
    if (!this.#db) return 0;
    const repo = this.#repo();
    const plan = await repo.get(planId);
    if (!plan || plan.reposAskedAt === null) return 0;
    const dueIn = this.#askDueIn(plan.reposAskedAt);
    if (!force && dueIn > 0) {
      this.#armAskCheck(planId, dueIn);
      return 0;
    }
    this.#clearAskCheck(planId);
    await repo.setReposAsk(planId, { askedAt: null });
    if (plan.state === 'done' || plan.state === 'cancelled') return 0;
    const waiting = waitingForRepos(plan, await repo.items(planId));
    if (waiting.length === 0) return 0;
    const labels = waiting.map((item) => itemLabel(item));
    await this.#raisePickRepos(plan, waiting, `The plan's agent has not picked the repositories of ${labels.join(', ')} ${waitText(this.#pickReposTimeoutMs)} after the ask. Use Ask again, or set them yourself on the plan.`);
    await this.#emitAsk({ kind: 'late', planId, via: null, items: waiting.length, labels, message: null });
    return waiting.length;
  }

  /** How long the "not picked in time" wait has (from the stored ask time), never below 0. */
  #askDueIn(askedAt: string): number {
    const at = Date.parse(askedAt);
    return Number.isFinite(at) ? Math.max(0, at + this.#pickReposTimeoutMs - this.#clock.now().getTime()) : 0;
  }

  async #raisePickRepos(plan: PlanRecord, waiting: readonly PlanItemRecord[], detail: string): Promise<void> {
    if (!this.#env.pickReposNotice) return;
    const n = waiting.length;
    await this.#env.pickReposNotice({
      sessionId: plan.sourceSessionId,
      planId: plan.id,
      title: `${n} item${n === 1 ? '' : 's'} of "${plan.title}" wait${n === 1 ? 's' : ''} for repositories`,
      detail,
      dedupe: `plan-pick-repos:${plan.id}:${this.#nowIso()}`,
    });
    await this.#repo().setReposAsk(plan.id, { raised: true });
  }

  #armAskCheck(planId: string, ms: number): void {
    this.#clearAskCheck(planId);
    if (this.#closed || !this.#db) return;
    const timer = this.#clock.setTimeout(() => {
      if (this.#askChecks.get(planId) === timer) this.#askChecks.delete(planId);
      this.#inBackground(() => this.checkReposAsk(planId));
    }, ms);
    this.#askChecks.set(planId, timer);
  }

  #clearAskCheck(planId: string): void {
    const timer = this.#askChecks.get(planId);
    if (timer !== undefined) this.#clock.clearTimeout(timer);
    this.#askChecks.delete(planId);
  }

  /** The automatic ask, once no item has been added for {@link PICK_REPOS_DEBOUNCE_MS}: one message for a burst. */
  #askSoonFor(planId: string): void {
    if (this.#closed || !this.#db) return;
    const before = this.#askSoon.get(planId);
    if (before !== undefined) this.#clock.clearTimeout(before);
    const timer = this.#clock.setTimeout(() => {
      if (this.#askSoon.get(planId) === timer) this.#askSoon.delete(planId);
      this.#inBackground(() => this.#autoAsk(planId));
    }, this.#pickReposDebounceMs);
    this.#askSoon.set(planId, timer);
  }

  /** Runs `work` (a timer's) unless the service is closing; {@link close} waits for what is still running. */
  #inBackground(work: () => Promise<unknown>): void {
    if (this.#closed) return;
    const run: Promise<unknown> = work()
      .catch((error: unknown) => this.#onError(error))
      .finally(() => this.#background.delete(run));
    this.#background.add(run);
  }

  /** Runs the automatic asks waiting for their burst to end now (tests). */
  async flushReposAsks(): Promise<void> {
    const planIds = [...this.#askSoon.keys()];
    for (const planId of planIds) {
      this.#clock.clearTimeout(this.#askSoon.get(planId));
      this.#askSoon.delete(planId);
      await this.#autoAsk(planId);
    }
  }

  async #autoAsk(planId: string): Promise<void> {
    if (!this.#db) return;
    const plan = await this.#repo().get(planId);
    if (!plan || plan.state === 'done' || plan.state === 'cancelled') return;
    if (waitingForRepos(plan, await this.#repo().items(planId)).length === 0) return;
    try {
      await this.askForRepos(planId, 'auto');
    } catch (error) {
      // A refusal is already in the Inbox (not sent) or means nothing waits any more.
      if (!(error instanceof PlanError)) throw error;
    }
  }

  /** Every item has its repositories, or the plan ended: no check waits and its Inbox item goes. */
  async #settleReposAsk(plan: PlanRecord): Promise<void> {
    if (plan.reposAskedAt === null && !plan.reposAskRaised) return;
    const finished = plan.state === 'done' || plan.state === 'cancelled';
    if (!finished && waitingForRepos(plan, await this.#repo().items(plan.id)).length > 0) return;
    await this.#dropReposAsk(plan, finished ? plan.state : 'picked');
  }

  async #dropReposAsk(plan: PlanRecord, outcome: string): Promise<void> {
    this.#clearAskCheck(plan.id);
    const soon = this.#askSoon.get(plan.id);
    if (soon !== undefined) this.#clock.clearTimeout(soon);
    this.#askSoon.delete(plan.id);
    if (plan.reposAskedAt === null && !plan.reposAskRaised) return;
    await this.#repo().setReposAsk(plan.id, { askedAt: null, raised: false });
    if (plan.reposAskRaised) await this.#env.closePickReposNotices?.(plan.id, outcome);
  }

  // ── control ─────────────────────────────────────────────────────────────

  /**
   * `POST /api/plans/{id}/start` `{ mergeMode, allowProtectedTarget? }`: **requires** the merge
   * mode when the plan has a target branch (422 `merge-mode-required`: there is no default, the
   * developer chooses); a plan without a target is `none` (any other mode: 422 `target-required`).
   * Refused: a plan without items, one that is not a draft, an agent mode whose target is `dev` /
   * `develop` / `master` / `main` / the default or a protected branch without
   * `allowProtectedTarget: true` (422 `target-forbidden`; D99 follow-up 2026-10-15: the
   * developer's acknowledgement, stored on the plan), a target branch that cannot be found or made
   * from the base (409 `no-target`). D130 `sidebarFolder` (the runs' subfolder's name) and D150
   * `sidebarParent` (the folder it goes into; `null` / `'root'` = the top level; absent = the source's
   * folder): 422 `invalid` on the field at fault, before anything changes.
   */
  async startPlan(planId: string, body: unknown): Promise<Plan> {
    const plan = await this.#plan(planId);
    const input = isRecord(body) ? body : {};
    const mode = checkMergeMode(input['mergeMode'], plan.targetBranch);
    const ack = input['allowProtectedTarget'] === undefined || input['allowProtectedTarget'] === null ? plan.allowProtectedTarget : checkBool(input['allowProtectedTarget'], 'allowProtectedTarget');
    const folderName = checkSidebarFolderName(input['sidebarFolder']);
    const parent = checkSidebarParent(input['sidebarParent']);
    // D138: the Start dialog's account per CLI (checked before anything changes).
    const accounts = input['accounts'] === undefined || input['accounts'] === null ? null : await this.#mergedAccounts(plan.accounts, input['accounts']);
    if (plan.state !== 'draft') throw new PlanError(409, plan.state === 'paused' ? 'paused' : 'started', plan.state === 'paused' ? 'the plan is paused: resume it' : `the plan is ${plan.state}`);
    const items = await this.#repo().items(planId);
    if (items.length === 0) throw new PlanError(422, 'empty', 'add items to the plan before starting it');
    // D130: refused before anything changes (a folder five levels deep cannot hold the subfolder; D150: an unknown parent).
    if (folderName !== null || parent !== undefined) {
      const layout = await this.#store.sidebar.read();
      const dry = folderName !== null ? runSubfolder(layout, { sourceId: plan.sourceSessionId, name: folderName, newId: randomUUID(), ...(parent !== undefined ? { parentId: parent } : {}) }) : runParentFolder(layout, { sourceId: plan.sourceSessionId, ...(parent !== undefined ? { parentId: parent } : {}) });
      if (!dry.ok) throw invalid(dry.field, dry.message);
    }
    if (plan.targetBranch !== null) {
      // D115: a plan whose repos are picked per item checks the ones picked so far (the others when they join).
      const names = planRepoNames(plan, items);
      const repos = reposPerItem(plan) && names.length === 0 ? [] : (await this.#env.repos(plan.sourceSessionId, names)).repos;
      if (agentsMerge(mode) && !ack) await this.#checkTarget(plan.targetBranch, repos);
      for (const repo of repos) {
        const prepared = await this.#git.prepareTarget(repo.repoPath, plan.targetBranch, plan.baseBranch);
        if (!prepared.ok) throw new PlanError(409, 'no-target', prepared.message);
      }
    }
    const folderChosen = folderName !== null || parent !== undefined;
    const sidebarFolder = folderName !== null ? await this.#runsSubfolder(plan.sourceSessionId, folderName, parent) : parent !== undefined ? await this.#runsParent(plan.sourceSessionId, parent) : null;
    await this.#repo().update(planId, { mergeMode: mode, allowProtectedTarget: ack, state: 'running', startedAt: plan.startedAt ?? this.#nowIso(), ...(folderChosen ? { sidebarFolder } : {}), ...(accounts !== null ? { accounts } : {}) });
    // D216: the head dev, started before the folder was chosen, goes there too.
    if (sidebarFolder) await this.#moveAgents({ ...plan, sidebarFolder }, null);
    await this.#publish(planId);
    // D138: the plan's own session moves to its account before the first step starts on it.
    if (accounts !== null && JSON.stringify(accounts) !== JSON.stringify(plan.accounts)) await this.#accountsChanged(planId);
    this.kick();
    return this.get(planId);
  }

  /**
   * D216 · `PUT /api/plans/{id}/folder` `{ sidebarFolder?, sidebarParent? }`: the plan's folder in the
   * sidebar, any time before it is over: a folder (`sidebarParent` alone), a new or existing one named
   * `sidebarFolder` inside it, or none (neither: next to the plan's session). The head dev moves there,
   * and so do the steps' agents still in the plan's former place; later ones start there.
   */
  async setFolder(planId: string, body: unknown): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const input = isRecord(body) ? body : {};
    const name = checkSidebarFolderName(input['sidebarFolder']);
    const parent = checkSidebarParent(input['sidebarParent']);
    const before = await this.#store.sidebar.read();
    const former = before.folders.find((folder) => folder.id === plan.sidebarFolder?.id)?.id ?? folderOfSession(before, plan.sourceSessionId);
    let sidebarFolder: PlanSidebarFolderRef | null = null;
    if (name !== null) sidebarFolder = await this.#runsSubfolder(plan.sourceSessionId, name, parent);
    else if (parent !== undefined) {
      // The source's own folder is a choice here, not "next to the source".
      const own = before.folders.find((folder) => folder.id === parent);
      sidebarFolder = own ? { id: own.id, name: own.name } : await this.#runsParent(plan.sourceSessionId, parent);
    }
    if (sidebarFolder?.id === plan.sidebarFolder?.id) return this.get(planId);
    await this.#repo().update(planId, { sidebarFolder });
    await this.#moveAgents({ ...plan, sidebarFolder }, { former });
    const text = sidebarFolder ? `Agents’ folder set to ${folderPathLabel(await this.#store.sidebar.read(), sidebarFolder.id)}` : 'Agents’ folder cleared: they go next to the project’s agent';
    await this.#repo().addActivity(planId, { kind: 'runs-folder', text }, PLAN_ACTIVITY_MAX);
    await this.#publish(planId);
    return this.get(planId);
  }

  /**
   * D216: puts the plan's head dev, and with `steps` its steps' open agents that still sit in the
   * `former` folder (`null` = the top level; one the developer moved stays), into the plan's folder
   * (none = the source session's), at its end.
   */
  async #moveAgents(plan: PlanRecord, steps: { readonly former: string | null } | null): Promise<void> {
    const headDev = this.#db?.headDevs.get(plan.id)?.sessionId ?? null;
    const runs = steps === null ? [] : (await this.#repo().items(plan.id)).flatMap((item) => (item.runSessionId === null ? [] : [item.runSessionId]));
    const open: string[] = [];
    for (const id of new Set([...(headDev === null ? [] : [headDev]), ...runs])) {
      const session = await this.#store.sessions.get(id);
      if (session && session.closedAt === null && id !== plan.sourceSessionId) open.push(id);
    }
    const write = await this.#store.sidebar.change((layout) => {
      const folderId = plan.sidebarFolder?.id ?? folderOfSession(layout, plan.sourceSessionId);
      let next = layout;
      for (const id of open) {
        const at = folderOfSession(next, id);
        if (at === folderId || (id !== headDev && at !== steps?.former)) continue;
        next = placeSession(next, folderId === null ? { sessionId: id, place: 'loose' } : { sessionId: id, place: 'folder', folderId }) ?? next;
      }
      return next === layout ? null : next;
    });
    if (!write) return;
    this.#bus.publish('sidebarLayoutChanged', write.layout);
    this.#sidebarSynced(write.changes);
  }

  /**
   * D130 (`docs/plans.md` → *The runs' sidebar subfolder*): finds or makes the runs' subfolder `name`
   * inside the source session's sidebar folder ({@link runSubfolder}), one write through the D71
   * layout store, published as `sidebarLayoutChanged` and handed to the shared-layout sync like a
   * manual move. The source session stays where it is. 422 `sidebarFolder` when it cannot be made
   * (D150: `parent` = the chosen folder it goes into, `null` = the top level; 422 `sidebarParent`).
   */
  async #runsSubfolder(sourceSessionId: string, name: string, parent: string | null | undefined): Promise<PlanSidebarFolderRef> {
    let made: PlanSidebarFolderRef | null = null;
    const refusal: { value: { readonly field: string; readonly message: string } | null } = { value: null };
    const write = await this.#store.sidebar.change((layout) => {
      const sub = runSubfolder(layout, { sourceId: sourceSessionId, name, newId: randomUUID(), ...(parent !== undefined ? { parentId: parent } : {}) });
      if (!sub.ok) {
        refusal.value = { field: sub.field, message: sub.message };
        return null;
      }
      made = { id: sub.folderId, name: sub.name };
      return sub.layout;
    });
    if (refusal.value !== null) throw invalid(refusal.value.field, refusal.value.message);
    if (write) {
      this.#bus.publish('sidebarLayoutChanged', write.layout);
      this.#sidebarSynced(write.changes);
    }
    return made as unknown as PlanSidebarFolderRef;
  }

  /**
   * D150 (`docs/plans.md` → *The runs' sidebar subfolder*): a Start without a subfolder name but with
   * a chosen parent ({@link runParentFolder}): the parent itself is where the runs go (`null` = the
   * source's own folder: next to the source, as before). Nothing is written. 422 `sidebarParent`.
   */
  async #runsParent(sourceSessionId: string, parent: string | null): Promise<PlanSidebarFolderRef | null> {
    const answer = runParentFolder(await this.#store.sidebar.read(), { sourceId: sourceSessionId, parentId: parent });
    if (!answer.ok) throw invalid(answer.field, answer.message);
    return answer.folder;
  }

  /** Refuses (422 `target-forbidden`) an agent mode on a protected target: the developer's acknowledgement (`allowProtectedTarget`) is missing. */
  async #checkTarget(target: string, repos: readonly PlanRepoRef[]): Promise<void> {
    const plain = forbiddenTargetReason(target);
    if (plain) throw new PlanError(422, 'target-forbidden', protectedTargetRefusal(plain), 'allowProtectedTarget');
    for (const repo of repos) {
      const reason = forbiddenTargetReason(target, await this.#git.targetFacts(repo.repoPath, target));
      if (reason) throw new PlanError(422, 'target-forbidden', protectedTargetRefusal(`${reason} (${repo.name})`), 'allowProtectedTarget');
    }
  }

  /**
   * `POST /api/plans/{id}/pause`: no new item starts; the running ones go on. `by` (2026-12-09,
   * `plan_pause`): the agent that paused it, written to the plan's activity ("Paused by <agent>").
   */
  async pause(planId: string, by?: string): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state !== 'running') throw new PlanError(409, 'not-running', plan.state === 'paused' ? 'the plan is already paused' : `the plan is ${plan.state}`);
    await this.#repo().update(planId, { state: 'paused', pausedReason: null });
    if (by !== undefined) await this.#repo().addActivity(planId, { kind: 'settings', text: pausedByText('pause', by) }, PLAN_ACTIVITY_MAX);
    await this.#publish(planId);
    return this.get(planId);
  }

  /**
   * `POST /api/plans/{id}/resume`: ready items start again (also a plan paused because Plans was
   * switched off). D139: and its **stopped** items (a failed run session) start again
   * ({@link restartStopped}); a running plan with stopped items is resumed that way too (not 409).
   */
  async resume(planId: string, by?: string): Promise<Plan> {
    const plan = await this.#plan(planId);
    const stopped = plan.state === 'running' || plan.state === 'paused' ? await this.#stoppedItems(plan) : [];
    if (plan.state !== 'paused' && stopped.length === 0) throw new PlanError(409, 'not-paused', plan.state === 'running' ? 'the plan is not paused (it is running)' : `the plan is ${plan.state}`);
    if (plan.state === 'paused') await this.#repo().update(planId, { state: 'running', pausedReason: null });
    // 2026-12-09 (`plan_resume`): an agent's resume is a line of the plan's activity.
    if (by !== undefined) await this.#repo().addActivity(planId, { kind: 'settings', text: pausedByText('resume', by) }, PLAN_ACTIVITY_MAX);
    for (const item of stopped) await this.#restart(item);
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  /** D139: the plan's items whose run session failed (stored `running`, the session `fail` and not closed). */
  async #stoppedItems(plan: PlanRecord): Promise<PlanItemRecord[]> {
    const out: PlanItemRecord[] = [];
    for (const item of await this.#repo().items(plan.id)) {
      if (item.state !== 'running' || item.runSessionId === null) continue;
      const session = await this.#store.sessions.get(item.runSessionId);
      if (session && session.status === 'fail' && session.closedAt === null) out.push(item);
    }
    return out;
  }

  /**
   * D139: starts a stopped item again: its run session, the same session (the conversation kept,
   * its lost messages sent again); a session that cannot start again → a fresh run of the item
   * (back to `pending`, the scheduler starts it as usual). While its account needs the developer it
   * waits (the item keeps "Stopped (account needs you)"). Answers what happened.
   */
  async #restart(item: PlanItemRecord): Promise<'restarted' | 'fresh' | 'waiting'> {
    const sessionId = item.runSessionId as string;
    if ((await this.#env.accountBlockOf?.(sessionId)) != null) return 'waiting';
    const outcome = this.#env.restartSession ? await this.#env.restartSession(sessionId) : { ok: false as const, message: 'no restart' };
    if (outcome.ok) {
      this.#dirty.set(item.id, this.#dirty.get(item.id) === true);
      return 'restarted';
    }
    this.#runs.delete(sessionId);
    await this.#repo().updateItem(item.id, { state: 'pending', reason: null, note: `restarted in a new session (${outcome.message})`, waitingOn: null, waitingSince: null, runSessionId: null, branch: null, cut: {}, prUrl: null, checks: null, conflicts: 0, startedAt: null });
    return 'fresh';
  }

  /** D139 · `POST /api/plans/{id}/restart-stopped`: every stopped item starts again ({@link #restart}); 409 when there is none. */
  async restartStopped(planId: string): Promise<{ readonly plan: Plan; readonly restarted: number; readonly waiting: number }> {
    const plan = await this.#plan(planId);
    if (plan.state !== 'running' && plan.state !== 'paused') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const stopped = await this.#stoppedItems(plan);
    if (stopped.length === 0) throw new PlanError(409, 'not-stopped', 'no step of this plan is stopped');
    let restarted = 0;
    let waiting = 0;
    for (const item of stopped) {
      if ((await this.#restart(item)) === 'waiting') waiting += 1;
      else restarted += 1;
    }
    await this.#publish(planId);
    this.kick();
    return { plan: await this.get(planId), restarted, waiting };
  }

  /** D139 · `POST /api/plans/{id}/items/{itemId}/restart`: a stopped item starts again; 409 when it is not stopped, or (`account`) its account needs the developer. */
  async restartItem(planId: string, itemId: string): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state !== 'running' && plan.state !== 'paused') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const item = await this.#item(planId, itemId);
    if (!(await this.#stoppedItems(plan)).some((candidate) => candidate.id === item.id)) throw new PlanError(409, 'not-stopped', `${itemLabel(item)} is not stopped: only a step whose session failed is restarted`);
    const block = await this.#env.accountBlockOf?.(item.runSessionId as string);
    if (block != null) throw new PlanError(409, 'account', `${block}: do that first (the Inbox item has the command), then Retry stopped agents there`);
    await this.#restart(item);
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  /** `POST /api/plans/{id}/cancel`: no item starts again; the running sessions are left as they are (not stopped). */
  async cancel(planId: string): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    await this.#repo().update(planId, { state: 'cancelled', finishedAt: this.#nowIso(), heldReason: null, pausedReason: null });
    await this.#publish(planId);
    return this.get(planId);
  }

  /**
   * `PUT /api/plans/{id}/mode` `{ mergeMode }`: changes the merge mode while the plan is a draft,
   * runs or is paused; it applies to the items not merged yet, and their running sessions are told
   * their new rule. An agent mode checks the target branch like `start`.
   */
  async setMode(planId: string, body: unknown): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const input = isRecord(body) ? body : {};
    const mode = checkMergeMode(input['mergeMode'], plan.targetBranch);
    const ack = input['allowProtectedTarget'] === undefined || input['allowProtectedTarget'] === null ? plan.allowProtectedTarget : checkBool(input['allowProtectedTarget'], 'allowProtectedTarget');
    // D99 follow-up 2026-10-15: the briefs of a started plan say whether there is a merge step; it does not change afterwards.
    if (plan.state !== 'draft' && plan.mergeMode !== null && (plan.mergeMode === 'none') !== (mode === 'none')) {
      throw new PlanError(409, 'started', mode === 'none' ? 'the plan started with a merge step: it keeps one (choose agents, agents-with-holds or developer)' : 'the plan started without a merge step: it keeps none');
    }
    const items = await this.#repo().items(planId);
    if (plan.targetBranch !== null && agentsMerge(mode) && !ack) {
      const names = planRepoNames(plan, items);
      await this.#checkTarget(plan.targetBranch, reposPerItem(plan) && names.length === 0 ? [] : (await this.#env.repos(plan.sourceSessionId, names)).repos);
    }
    await this.#repo().update(planId, { mergeMode: mode, allowProtectedTarget: ack });
    if (plan.state !== 'draft') await this.#tellChangedRules(plan, plan.mergeMode, mode, items, items);
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  /**
   * `PUT /api/plans/{id}/tests` `{ tests: 'actions' | 'local' }`: where the plan's tests run. Stores the
   * value and when it changed (`testsReason` null = the developer did); the same value again writes nothing.
   */
  async setTests(planId: string, body: unknown): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    const tests = isRecord(body) ? body['tests'] : undefined;
    if (tests !== 'actions' && tests !== 'local') throw invalid('tests', "the tests setting is 'actions' or 'local'");
    if (tests === plan.tests) return this.get(planId);
    await this.#repo().update(planId, { tests, testsSwitchedAt: this.#nowIso(), testsReason: null });
    if (tests === 'local') await this.#tellLocalTests(plan, null);
    await this.#publish(planId);
    return this.get(planId);
  }

  /**
   * D199 · the plan switched to local tests (`reason` null = the developer switched it): each
   * running item with an open session gets the local-test rule, its activity says so and its head
   * dev hears it.
   */
  async #tellLocalTests(plan: PlanRecord, reason: string | null, skipItemId: string | null = null): Promise<void> {
    for (const item of await this.#repo().items(plan.id)) {
      if (item.state !== 'running' || item.runSessionId === null || item.id === skipItemId) continue;
      const session = await this.#store.sessions.get(item.runSessionId);
      if (!session || session.closedAt !== null) continue;
      const targetBranch = plan.mergeMode === 'none' ? null : plan.targetBranch;
      await this.#env.send(item.runSessionId, planLocalTestsMessage({ reason, targetBranch, branch: item.branch ?? '(your branch)', developerMerges: developerMerges(plan.mergeMode, item) })).catch((error: unknown) => this.#onError(error));
      this.#dirty.set(item.id, this.#dirty.get(item.id) === true);
    }
    const text = `Tests switched to local: ${reason ?? 'by the developer'}`;
    await this.#repo().addActivity(plan.id, { kind: 'settings', text }, PLAN_ACTIVITY_MAX);
    await this.#headDevs.planEvent(plan, text);
  }

  /**
   * D199 · a PR whose checks GitHub Actions never started (billing) switches its plan to local tests: once
   * per head, never a plan that is local already. A merged item (`merged`) is not told: its work is in.
   */
  async #checksNotStarted(plan: PlanRecord, item: PlanItemRecord, reading: PlanChecks, merged: boolean): Promise<void> {
    if (item.checks?.state === 'not-started' && item.checks.sha === reading.sha) return;
    const head = `${item.id}:${reading.sha ?? ''}`;
    if (this.#notStartedHeads.has(head)) return;
    if (this.#notStartedHeads.size >= 1000) this.#notStartedHeads.delete(this.#notStartedHeads.values().next().value as string);
    this.#notStartedHeads.add(head);
    const current = await this.#repo().get(plan.id);
    if (!current || current.tests === 'local') return;
    const reason = PLAN_TESTS_NOT_STARTED_REASON(reading.summary?.replace(/^not started: /, '') ?? 'its checks');
    await this.#repo().update(plan.id, { tests: 'local', testsSwitchedAt: this.#nowIso(), testsReason: reason });
    await this.#tellLocalTests(current, reason, merged ? item.id : null);
    await this.#publish(plan.id);
  }

  /** `PUT /api/plans/{id}/holds` `{ holds: { <itemId or key>: boolean } }`: changes the holds of items not merged yet. */
  async setHolds(planId: string, body: unknown): Promise<Plan> {
    const plan = await this.#plan(planId);
    const holds = isRecord(body) && isRecord(body['holds']) ? body['holds'] : null;
    if (!holds) throw invalid('holds', 'give holds: { <item id or key>: true | false }');
    const items = await this.#repo().items(planId);
    const resolved: Record<string, boolean> = {};
    for (const [ref, value] of Object.entries(holds)) {
      const [id] = this.#resolveRefs(items, [ref], 'holds');
      resolved[id as string] = checkBool(value, 'holds');
    }
    await this.#setHolds(plan, resolved);
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  async #setHolds(plan: PlanRecord, holds: Readonly<Record<string, boolean>>): Promise<void> {
    const before = await this.#repo().items(plan.id);
    for (const [itemId, hold] of Object.entries(holds)) {
      const item = before.find((candidate) => candidate.id === itemId);
      if (!item) continue;
      if (item.state === 'done' && item.hold !== hold) throw new PlanError(409, 'merged', `${itemLabel(item)} is merged already`);
      await this.#repo().updateItem(itemId, { hold });
    }
    if (plan.state === 'running' || plan.state === 'paused') await this.#tellChangedRules(plan, plan.mergeMode, plan.mergeMode, before, await this.#repo().items(plan.id));
  }

  /** Tells each running item whose merge rule changed (the mode, or its hold) its new rule. */
  async #tellChangedRules(plan: PlanRecord, fromMode: PlanMergeMode | null, toMode: PlanMergeMode | null, before: readonly PlanItemRecord[], after: readonly PlanItemRecord[]): Promise<void> {
    for (const item of after) {
      if (item.state !== 'running' || item.runSessionId === null) continue;
      const old = before.find((candidate) => candidate.id === item.id) ?? item;
      const was = developerMerges(fromMode, old);
      const now = developerMerges(toMode, item);
      if (was === now) continue;
      if (plan.targetBranch === null || toMode === 'none') continue;
      await this.#env.send(item.runSessionId, planRuleChangedMessage({ targetBranch: plan.targetBranch, branch: item.branch ?? '(your branch)', developerMerges: now, localTests: plan.tests === 'local' })).catch((error: unknown) => this.#onError(error));
      this.#dirty.set(item.id, this.#dirty.get(item.id) === true);
    }
  }

  /** `POST /api/plans/{id}/items/{itemId}/retry`: a failed item goes back to waiting (it runs again in a new session when ready). */
  async retryItem(planId: string, itemId: string): Promise<Plan> {
    await this.#plan(planId);
    const item = await this.#item(planId, itemId);
    if (item.state !== 'failed') throw new PlanError(409, 'not-failed', `the item is ${item.state}: only a failed item is retried`);
    if (item.runSessionId) this.#runs.delete(item.runSessionId);
    await this.#repo().updateItem(itemId, { state: 'pending', reason: null, note: null, waitingOn: null, waitingSince: null, runSessionId: null, branch: null, cut: {}, prUrl: null, checks: null, conflicts: 0, startedAt: null });
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  /**
   * D185 · an imported item's Jira status, applied while it has not started: a Done-category issue
   * makes the item done (never run; its dependents count it; nothing is told to Jira), an In
   * Progress one notes "In progress in Jira" (it still runs here). Other items are left as they are.
   */
  async applyImportedStatus(planId: string, itemId: string, statusCategory: string | null): Promise<void> {
    const plan = await this.#plan(planId);
    const item = await this.#item(planId, itemId);
    if (item.state !== 'pending') return;
    const start = importedItemStart(statusCategory);
    if (start.done) await this.#done(plan, item, start.note, null, null, false);
    else if (start.note !== null && item.note !== start.note) {
      await this.#repo().updateItem(itemId, { note: start.note });
      await this.#publish(planId);
    }
  }

  /** `POST /api/plans/{id}/items/{itemId}/done`: the developer counts the item as done (its dependents may start). */
  async markItemDone(planId: string, itemId: string): Promise<Plan> {
    const plan = await this.#plan(planId);
    const item = await this.#item(planId, itemId);
    if (item.state === 'done') return this.get(planId);
    await this.#done(plan, item, PLAN_MARKED_DONE_NOTE);
    this.kick();
    return this.get(planId);
  }

  /**
   * D121 · `POST /api/plans/{id}/items/{itemId}/reopen`: a done item of a running or paused plan
   * runs again, the way the auto-repair reopens a falsely merged one (`#reopen`): back to
   * `running` (D120's `stopped` when its run session is closed or gone), its todo open, its
   * merged / done times cleared, the dependents that started after it was done flagged, the
   * Jira lane told. 409 `not-running` (the plan), `not-done` (the item).
   */
  async reopenItem(planId: string, itemId: string): Promise<Plan> {
    const plan = await this.#plan(planId);
    if (plan.state !== 'running' && plan.state !== 'paused') throw new PlanError(409, 'not-running', `the plan is ${plan.state}: only an item of a running or paused plan is reopened`);
    await this.#item(planId, itemId);
    // Between scheduling cycles, so the scheduler never reads the item half-reopened.
    const work = this.#tail.then(async () => {
      const item = await this.#item(planId, itemId);
      if (item.state !== 'done') throw new PlanError(409, 'not-done', `${itemLabel(item)} is ${item.state}: only a done item is reopened`);
      await this.#reopen((await this.#plan(planId)) as PlanRecord, item, 'developer');
    });
    this.#tail = work.then(
      () => undefined,
      () => undefined,
    );
    await work;
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  // ── the Merge step (D102) ───────────────────────────────────────────────

  /**
   * D102 · `POST /api/plans/{id}/items/{itemId}/merge`: the developer's Merge of a
   * `ready-to-merge` item. Every repo of the item's branch is checked before any is merged
   * (`BranchMergeGit.check`: refused 409 `uncommitted`, `target-dirty`, `target-missing`,
   * `no-branch` or `conflicts` with the files), then merged into the plan's target locally,
   * never pushed, never forced. The item is done and its dependents may start.
   */
  async mergeItem(planId: string, itemId: string): Promise<Plan> {
    await this.#refuseWithoutMergeStep(planId);
    return this.#act(planId, itemId, async (plan, item, inputs) => {
      const checked: BranchMergePlan[] = [];
      for (const input of inputs) checked.push(await this.#merger.check(input));
      const notes: string[] = [];
      for (const ready of checked) notes.push(await this.#merger.merge(ready));
      await this.#done(plan, item, planMergedByYouNote(plan.targetBranch ?? ''));
      return notes;
    });
  }

  /**
   * D102 · `POST /api/plans/{id}/items/{itemId}/open-pr`: pushes the item's branch (never
   * forced) and opens (or reuses) its pull request into the target; the item stays ready to merge.
   */
  async openItemPullRequest(planId: string, itemId: string): Promise<Plan> {
    await this.#refuseWithoutMergeStep(planId);
    return this.#act(planId, itemId, async (plan, item, inputs) => {
      const todo = await this.#store.todos.get(item.todoId);
      const title = todo?.title ?? item.title;
      let url: string | null = null;
      // D122: the PR's title and description name only the item's own key (not the plan's title: it may carry the epic's).
      const own = withoutOtherKeys(title, item.key);
      const prTitle = item.key && !own.startsWith(item.key) ? `${item.key}: ${own}` : own;
      for (const input of inputs) url = await this.#merger.openPullRequest(input, prTitle, `${prTitle}\n\nAn item of a Switchboard plan. Opened from Switchboard's Plans page.`);
      if (url !== null) await this.#repo().updateItem(item.id, { prUrl: url });
      // D109: the shared PR watcher follows it from now (its checks, review, merged).
      if (url !== null && item.runSessionId) await this.#env.prOpened?.(item.runSessionId).catch((error: unknown) => this.#onError(error));
      return [];
    });
  }

  /**
   * D102 · `POST /api/plans/{id}/items/{itemId}/send-back` `{ comment }` (1–4,000 characters):
   * the comment goes to the item's session as the developer's message, its todo goes back in
   * progress and the item runs again (it is ready to merge again once its run finishes).
   */
  async sendBackItem(planId: string, itemId: string, body: Readonly<Record<string, unknown>>): Promise<Plan> {
    const comment = typeof body['comment'] === 'string' ? body['comment'].trim() : '';
    if (comment === '' || comment.length > 4_000) throw invalid('comment', 'give a comment of 1 to 4,000 characters');
    return this.#act(planId, itemId, async (_plan, item) => {
      const todo = await this.#store.todos.get(item.todoId);
      if (todo && todo.state === 'done') await this.#todos.update(todo.sessionId, todo.id, { state: 'in_progress' }, 'developer').catch((error: unknown) => this.#onError(error));
      try {
        await this.#env.send(item.runSessionId as string, `Plans: your work on "${todo?.title ?? item.title}" was sent back with this comment:\n\n${comment}`);
      } catch (error) {
        throw new PlanError(409, 'send-failed', `the comment could not be sent: ${error instanceof Error ? error.message : String(error)}`);
      }
      await this.#repo().updateItem(item.id, { waitingOn: null, waitingSince: null });
      await this.#env.closeMergeNotice(item.id, 'sent-back').catch((error: unknown) => this.#onError(error));
      return [];
    }, false);
  }

  /** D99 follow-up 2026-10-15: Merge and Open PR need a merge step (409 `no-merge-step`; a plan without one confirms an item with Mark done). */
  async #refuseWithoutMergeStep(planId: string): Promise<void> {
    const plan = await this.#plan(planId);
    if (plan.mergeMode === 'none' || plan.targetBranch === null) throw new PlanError(409, 'no-merge-step', 'the plan has no merge step: confirm the item with Mark done');
  }

  /**
   * The shared frame of the Merge step's actions: one action per item at a time, run between
   * scheduling cycles; the item must be ready to merge (409 `not-ready`); a git refusal is a 409
   * with its code (and `conflicts`). Publishes and answers the plan.
   */
  async #act(planId: string, itemId: string, run: (plan: PlanRecord, item: PlanItemRecord, inputs: BranchMergeInput[]) => Promise<readonly string[]>, needsBranch = true): Promise<Plan> {
    const plan = await this.#plan(planId);
    const item = await this.#item(planId, itemId);
    if (plan.state === 'done' || plan.state === 'cancelled') throw new PlanError(409, 'finished', `the plan is ${plan.state}`);
    if (item.state !== 'running' || item.waitingOn !== 'merge' || item.runSessionId === null) throw new PlanError(409, 'not-ready', `${itemLabel(item)} is not waiting for your ${plan.mergeMode === 'none' ? 'confirmation' : 'merge'}`);
    if (this.#acting.has(item.id)) throw new PlanError(409, 'busy', 'an action on this item is still running');
    const session = await this.#store.sessions.get(item.runSessionId);
    if (session?.status === 'run') throw new PlanError(409, 'busy', "the item's session is working: wait for its turn to end");
    this.#acting.add(item.id);
    try {
      const inputs: BranchMergeInput[] = [];
      if (item.branch !== null && plan.targetBranch !== null) {
        for (const record of await this.#store.worktrees.list({ sessionId: item.runSessionId })) {
          if (record.branch !== item.branch) continue;
          // D122: the merge commit names only the item's own key (the target's name may carry the epic's).
          inputs.push({ repo: record.repo, dir: record.path, repoPath: record.repoPath, branch: record.branch, target: plan.targetBranch, message: planMergeMessage(item.key) });
        }
      }
      if (needsBranch && inputs.length === 0) throw new PlanError(409, 'no-branch', `${itemLabel(item)} has no worktree branch to merge (it ran in the source folder): merge it yourself, then Mark done`);
      // Run between scheduling cycles, so the scheduler never reads the item half-merged.
      const work = this.#tail.then(() => run(plan, item, inputs));
      this.#tail = work.then(
        () => undefined,
        () => undefined,
      );
      try {
        await work;
      } catch (error) {
        if (error instanceof BranchMergeError) throw new PlanError(409, error.code, error.message, null, error.conflicts);
        throw error;
      }
    } finally {
      this.#acting.delete(item.id);
    }
    await this.#publish(planId);
    this.kick();
    return this.get(planId);
  }

  // ── the Jira seam ───────────────────────────────────────────────────────

  /**
   * D99 seam for the Jira lane (`docs/plans.md` → *Seam for an external list*): one draft plan
   * from an external list of items and their dependencies. Every item becomes a new todo in the
   * source session's list (`addedBy` developer) and a plan item; `edges` name items by `ref`.
   * Everything is checked before anything is written (an unknown `ref` or a cycle is refused as
   * {@link PlanError}); the rows go in one transaction. Answers the plan and the item id of each `ref`.
   */
  async createFromExternal(input: ExternalPlanInput): Promise<{ readonly plan: Plan; readonly itemIds: Readonly<Record<string, string>> }> {
    this.#repo();
    const refs = new Set<string>();
    for (const item of input.items) {
      if (typeof item.ref !== 'string' || item.ref === '' || refs.has(item.ref)) throw invalid('items', `every item needs its own ref (${String(item.ref)})`);
      refs.add(item.ref);
    }
    if (input.items.length > PLAN_ITEMS_MAX) throw new PlanError(409, 'too-many', `a plan holds at most ${PLAN_ITEMS_MAX} items`);
    const edges: PlanEdge[] = [];
    for (const edge of input.edges) {
      if (!refs.has(edge.from) || !refs.has(edge.to)) throw invalid('edges', `a dependency names an unknown item: ${edge.from} → ${edge.to}`);
      const cycle = findCycle(edges, edge.from, edge.to);
      if (cycle) throw new PlanError(409, 'cycle', `the dependencies make a cycle: ${cycle.join(' → ')}`);
      edges.push({ from: edge.from, to: edge.to });
    }
    const keys = new Map<string, string | null>();
    for (const item of input.items) {
      const key = normalizeItemKey(item.key ?? null);
      if (key === undefined) throw invalid('items', `not a ticket key: ${String(item.key)}`);
      keys.set(item.ref, key);
    }
    const record = await this.#createRecord(input.sourceSessionId, {
      title: input.title,
      targetBranch: input.targetBranch,
      ...(input.baseBranch !== undefined ? { baseBranch: input.baseBranch } : {}),
      ...(input.repos !== undefined ? { repos: input.repos } : {}),
      ...(input.maxConcurrency !== undefined ? { maxConcurrency: input.maxConcurrency } : {}),
      ...(input.usageThreshold !== undefined ? { usageThreshold: input.usageThreshold } : {}),
      ...(input.answers !== undefined ? { answers: input.answers } : {}),
      external: input.external,
    });
    const itemIds: Record<string, string> = {};
    try {
      for (const item of input.items) {
        const solutions = await this.#checkSolutions(record, item.solutions);
        const added = await this.#todos.add(record.sourceSessionId, { title: item.title, description: item.description ?? null, plan: item.plan ?? undefined, priority: item.priority, estimateMinutes: item.estimateMinutes ?? null }, 'developer');
        const stored = await this.#repo().addItem({ id: newId(), planId: record.id, todoId: added.todo.id, key: keys.get(item.ref) ?? null, title: added.todo.title, estimateMinutes: added.todo.estimateMinutes, hold: item.hold === true, solutions });
        itemIds[item.ref] = stored.id;
        input.onItem?.(Object.keys(itemIds).length);
      }
      for (const edge of edges) await this.#repo().addEdge(record.id, itemIds[edge.from] as string, itemIds[edge.to] as string);
    } catch (error) {
      // Nothing half-made stays: the plan goes (the todos added stay in the list, like any added todo).
      await this.#repo().delete(record.id);
      if (error instanceof TodoError) throw new PlanError(error.status, error.code, error.message, error.status === 422 ? 'items' : null);
      throw error;
    }
    // D195: the imported plan's head dev (its interview record comes later: plan_record_interview after the import's interview).
    this.#headDevs.planCreated(record.id, null, input.headDevLater !== true);
    await this.#publish(record.id);
    return { plan: await this.get(record.id), itemIds };
  }

  /** D195: starts plan `planId`'s head dev in the background (after {@link createFromExternal} with `headDevLater`). */
  startHeadDev(planId: string): void {
    void this.#headDevs.ensureStarted(planId);
  }

  // ── the scheduler ───────────────────────────────────────────────────────

  async #cycle(): Promise<void> {
    if (this.#closed || !this.#db) return;
    await this.#prune();
    for (const plan of await this.#repo().list({ states: ['running', 'paused'] })) {
      try {
        await this.#schedule(plan);
      } catch (error) {
        this.#onError(error);
      }
    }
  }

  async #schedule(planAtStart: PlanRecord): Promise<void> {
    let changed = false;
    // D121: a done item whose done came from git is re-checked (once proven merged, never again); not merged → reopened.
    if (await this.#repairFalseMerges(planAtStart)) changed = true;
    // 1. Running items: their session's status, then (when asked) git and gh.
    for (const item of await this.#repo().items(planAtStart.id)) {
      if (item.state !== 'running') {
        this.#dirty.delete(item.id);
        continue;
      }
      if (await this.#refresh(planAtStart, item)) changed = true;
    }
    // D120: an item whose agent ended its turn without finishing shows `stopped` once its grace period is over.
    if (await this.#watchStopped(planAtStart)) changed = true;
    const plan = (await this.#repo().get(planAtStart.id)) as PlanRecord;
    let items = await this.#repo().items(plan.id);
    const edges = await this.#repo().edges(plan.id);
    // 2. Start the ready items (running plans only), as long as a slot is free and usage allows.
    let held: string | null = null;
    if (plan.state === 'running') {
      // D139: an item whose run session failed holds no slot (it is stopped until Restart): the pending steps may start.
      const running = (await Promise.all(items.filter((item) => item.state === 'running').map(async (item) => (item.runSessionId ? (await this.#store.sessions.get(item.runSessionId))?.status : null) !== 'fail'))).filter(Boolean).length;
      // D115: an item whose repositories the plan's agent has not picked yet waits.
      const perItem = reposPerItem(plan);
      const startable = readyItems(items, edges, items.length).filter((item) => !perItem || item.solutions.length > 0);
      for (const item of startable.slice(0, Math.max(0, plan.maxConcurrency - running))) {
        const todo = await this.#store.todos.get(item.todoId);
        if (!todo || todo.sessionId !== plan.sourceSessionId) {
          await this.#fail(item, 'could not start: its todo was removed');
          changed = true;
          continue;
        }
        held = await this.#env.usageHeld(plan, todo);
        if (held !== null) break;
        await this.#startItem(plan, item, todo);
        changed = true;
      }
      if (held !== plan.heldReason) {
        await this.#repo().update(plan.id, { heldReason: held });
        changed = true;
      }
      items = await this.#repo().items(plan.id);
      // 3. Every item done: the plan is done; the developer merges the epic.
      if (items.length > 0 && items.every((item) => item.state === 'done')) {
        await this.#repo().update(plan.id, { state: 'done', finishedAt: this.#nowIso(), heldReason: null });
        await this.#env
          .notice({ kind: 'plan-ready', sessionId: plan.sourceSessionId, ...planDoneNotice(plan), dedupe: `plan-ready:${plan.id}` })
          .catch((error: unknown) => this.#onError(error));
        changed = true;
      }
    }
    // D149: a view change nothing above stored (needs-you or a question answered, back to running) still moves the Timeline's spans, and is published.
    if (!changed && plan.state !== 'done' && (await this.#syncSpans(this.#repo(), plan))) changed = true;
    if (changed) await this.#publish(plan.id);
  }

  /** D118: the external list's block of an item's first message (never throws: a failure is logged and the run starts without it). */
  async #itemContext(plan: PlanRecord, item: PlanItemRecord, todo: TodoRecord, briefLength: number): Promise<{ readonly text: string; readonly omitDescription: boolean } | null> {
    if (!this.#contextSource) return null;
    try {
      // The brief keeps the todo's description unless the block replaces it; the rest of the cap is the block's (a branch name's slack kept).
      // 2026-12-01: the brief is never cut (its limits are 1,000,000 characters each); a long brief no longer starves the block: it keeps at least half the cap.
      return await this.#contextSource.itemContext({ planId: plan.id, itemId: item.id, todoDescription: todo.description, budget: PLAN_RUN_MESSAGE_MAX - Math.min(briefLength, PLAN_RUN_MESSAGE_MAX / 2) - 200 });
    } catch (error) {
      this.#onError(error);
      return null;
    }
  }

  async #startItem(plan: PlanRecord, item: PlanItemRecord, todo: TodoRecord): Promise<void> {
    // D115: a plan whose repos are picked per item resolves the item's own.
    const resolved = await this.#env.repos(plan.sourceSessionId, reposPerItem(plan) ? item.solutions : plan.repos).catch((error: unknown) => error);
    if (resolved instanceof Error) {
      await this.#fail(item, `could not start: ${resolved.message}`);
      return;
    }
    const { kind, repos } = resolved as Awaited<ReturnType<PlanEnvironment['repos']>>;
    const mine = item.solutions.length > 0 ? repos.filter((repo) => item.solutions.includes(repo.name)) : repos;
    const target = plan.targetBranch;
    // D99 follow-up 2026-10-15: without a target branch the run is D76's own (cut from the source's branch, or the source folder).
    const cutFrom: Record<string, string> = {};
    const cut: Record<string, string> = {};
    for (const repo of target === null ? [] : mine) {
      const prepared = await this.#git.prepareTarget(repo.repoPath, target as string, plan.baseBranch);
      if (!prepared.ok) {
        await this.#fail(item, `could not start: ${prepared.message}`);
        return;
      }
      cutFrom[repo.name] = prepared.ref;
      const tip = await this.#git.tip(repo.repoPath, prepared.ref);
      if (tip) cut[repo.name] = tip;
    }
    const from = target === null ? null : cutFrom;
    // D122: the branch names only the item's own key (another key in its title is left out of the slug).
    const branch = planItemBranch(item.key, shortNameFromTitle(withoutOtherKeys(todo.title, item.key) || todo.title, []));
    const developer = developerMerges(plan.mergeMode, item);
    const answers = plan.answers;
    const full = kind === 'workspace' && answers !== null && answers.workType !== null && answers.mode !== null && answers.phase !== null;
    const brief = (final: string | null, context: { readonly text: string; readonly omitDescription: boolean } | null): string =>
      planItemBrief({
        planTitle: plan.title,
        targetBranch: plan.targetBranch,
        noMerge: plan.mergeMode === 'none',
        developerConfirms: developerConfirms(plan.mergeMode, item),
        notes: answers?.notes ?? null,
        key: item.key,
        branch: final ?? (from === null ? null : branch),
        developerMerges: developer,
        todo: { id: todo.id, title: todo.title, description: todo.description, plan: todo.plan },
        context: context?.text ?? null,
        omitDescription: context?.omitDescription === true,
        localTests: plan.tests === 'local',
      });
    // D118: the external list's context (a Jira plan's), read from it now, within the first message's cap.
    const context = await this.#itemContext(plan, item, todo, brief(branch, null).length);
    const outcome = await this.#env.run({
      plan,
      item,
      todo,
      branch,
      from,
      repoPaths: from === null ? [] : mine.map((repo) => repo.repoPath),
      task: (final) => brief(final, context),
      answers: full ? { workType: answers.workType as NonNullable<PlanAnswers['workType']>, mode: answers.mode as NonNullable<PlanAnswers['mode']>, phase: answers.phase as NonNullable<PlanAnswers['phase']>, coordination: answers.coordination } : null,
    });
    if (!outcome.ok) {
      await this.#fail(item, `could not start: ${outcome.message}`);
      return;
    }
    await this.#repo().updateItem(item.id, {
      state: 'running',
      runSessionId: outcome.sessionId,
      branch: outcome.branch,
      cut,
      title: todo.title,
      estimateMinutes: todo.estimateMinutes,
      startedAt: this.#nowIso(),
      reason: null,
      note: outcome.branch === null ? 'no worktree: the run works in the source folder' : null,
      waitingOn: null,
      waitingSince: null,
    });
    this.#runs.set(outcome.sessionId, { itemId: item.id, status: (await this.#store.sessions.get(outcome.sessionId))?.status ?? null });
  }

  /**
   * Brings a running item up to date: its session's status (a question), and, when the item is
   * dirty (its session's status changed, its checks are polled, D102: its todo was marked done
   * while the developer merges it), what git and gh say: merged, the checks, a conflict, and
   * (D102) whether it is ready for the developer's Merge. Answers whether anything changed.
   */
  async #refresh(plan: PlanRecord, item: PlanItemRecord): Promise<boolean> {
    const session = item.runSessionId ? await this.#store.sessions.get(item.runSessionId) : null;
    // D121: a reopened item whose run session is gone stays (D120's stopped) until it is marked done.
    if (!session && reopenedWithoutSession(item)) return false;
    if (!session) {
      await this.#fail(item, 'lost its run session');
      return true;
    }
    if (item.runSessionId && !this.#runs.has(item.runSessionId)) this.#runs.set(item.runSessionId, { itemId: item.id, status: session.status });
    // D121: a reopened item whose run session is closed stays (D120's stopped) until its session works again or it is marked done.
    if (session.closedAt !== null && reopenedWithoutSession(item)) return false;
    if (plan.mergeMode === 'none' || plan.targetBranch === null) return this.#refreshWithoutMerge(plan, item, session);
    const developer = developerMerges(plan.mergeMode, item);
    const todo = await this.#store.todos.get(item.todoId);
    // D102: a run finished (its todo done, its turn over) while the developer merges: ready to merge.
    const finished = developer && todo?.state === 'done' && session.status !== 'run' && session.status !== 'need';
    // The rule changed (agents merge now) while it waited for the developer's Merge.
    const ruleChanged = !developer && item.waitingOn === 'merge';
    // D149: an agents-mode run finished (its todo done, its turn over, not waiting for the developer): looked at once per idle episode.
    const effective = effectiveSessionStatus(session.status, session.turnWait, session.closedAt !== null);
    const agentsFinished = !developer && todo?.state === 'done' && effective !== 'run' && effective !== 'need';
    const finishedSince = agentsFinished ? (session.lastActivityAt ?? item.startedAt ?? this.#nowIso()) : null;
    if (!agentsFinished) this.#clearUnmerged(item.id);
    const unmergedLook = finishedSince !== null && this.#unmerged.get(item.id)?.since !== finishedSince;
    // A closed run session is looked at again (closed without work: the item fails).
    const dirty = this.#dirty.has(item.id) || (finished && item.waitingOn !== 'merge') || ruleChanged || unmergedLook || (session.closedAt !== null && item.waitingOn !== 'merge');
    const conflicts = this.#dirty.get(item.id) === true;
    this.#dirty.delete(item.id);
    if (!dirty) return this.#setWaiting(plan, item, session.status === 'need' ? 'question' : item.waitingOn === 'question' ? null : item.waitingOn);
    const repos = await this.#inspect(plan, item, conflicts);
    const worked = repos.filter((repo) => repo.hasWork);
    const merged = worked.length > 0 && worked.every((repo) => repo.merged);
    let note: string | null = item.note;
    let waiting: PlanWaitingOn | null = session.status === 'need' ? 'question' : null;
    let checks: PlanChecks | null = item.checks;
    const prUrl = repos.find((repo) => repo.pr?.url)?.pr?.url ?? item.prUrl;
    const notStarted = worked.find((repo) => repo.pr?.checks.state === 'not-started')?.pr?.checks;
    if (notStarted) await this.#checksNotStarted(plan, item, notStarted, merged);

    if (developer) {
      // D102: merged without the developer's Merge (the agent merged it, or someone else did): done.
      if (merged) {
        this.#provenMerged.add(item.id);
        return this.#done(plan, item, `merged into ${plan.targetBranch} without your Merge`, prUrl);
      }
      const withPr = worked.filter((repo) => repo.pr !== null);
      if (withPr.length > 0) checks = withPr.find((repo) => repo.pr?.checks.state === 'red')?.pr?.checks ?? withPr[0]?.pr?.checks ?? null;
      // D102: ready for the developer's Merge once its run finished: its todo is done, or every PR is open with green checks; it stays ready until merged or sent back.
      // D199: checks GitHub Actions never started count as absent.
      const greenPrs = withPr.length > 0 && withPr.every((repo) => repo.pr?.state === 'OPEN' && (repo.pr.checks.state === 'green' || repo.pr.checks.state === 'none' || repo.pr.checks.state === 'not-started'));
      const idle = session.status !== 'run' && session.status !== 'need';
      if (waiting === null && (item.waitingOn === 'merge' || (idle && (finished || greenPrs)))) waiting = 'merge';
    } else {
      const withPr = worked.filter((repo) => repo.pr !== null);
      const offline = worked.some((repo) => !repo.ghAvailable);
      const red = withPr.find((repo) => repo.pr?.checks.state === 'red');
      const pending = withPr.find((repo) => repo.pr?.checks.state === 'pending');
      if (red?.pr) {
        const reading = red.pr.checks;
        const already = item.checks?.state === 'red' && item.checks.sha === reading.sha && item.checks.summary === reading.summary;
        checks = reading;
        note = `checks ${reading.summary ?? 'failed'}`;
        if (waiting === null) waiting = 'checks';
        // D109: the shared PR watcher sends the failure itself (with the failing job's log) unless switched off.
        const watcherSends = (await this.#env.ciSendsFailures?.().catch(() => false)) === true;
        if (!already && !watcherSends) await this.#env.send(session.id, planChecksMessage(plan.targetBranch, reading.summary ?? 'failed')).catch((error: unknown) => this.#onError(error));
      } else if (pending?.pr) {
        checks = pending.pr.checks;
        if (waiting === null) waiting = 'checks';
      } else if (withPr.length > 0) {
        // D199: not started (billing) counts as absent checks.
        checks = withPr.find((repo) => repo.pr?.checks.state === 'not-started')?.pr?.checks ?? withPr[0]?.pr?.checks ?? null;
      }
      if (merged && !red && !pending) {
        this.#provenMerged.add(item.id);
        const remark = offline ? `no remote or gh: counted as merged into ${plan.targetBranch} without reading checks` : withPr.length === 0 ? `merged into ${plan.targetBranch} without a pull request: no checks read` : null;
        return this.#done(plan, item, remark, prUrl, checks);
      }
      if (merged && red) note = `merged into ${plan.targetBranch}, but ${note ?? 'its checks failed'}`;
    }

    // A conflict with the target (read when a turn ended and the work is not merged yet).
    let conflictCount = item.conflicts;
    if (conflicts && !merged) {
      const conflicting = repos.some((repo) => repo.conflict);
      if (conflicting) {
        conflictCount += 1;
        if (conflictCount === 1) {
          await this.#env.send(session.id, planConflictMessage(item.branch ?? '(your branch)', plan.targetBranch)).catch((error: unknown) => this.#onError(error));
        } else if (conflictCount === 2) {
          await this.#env
            .notice({
              kind: 'plan-conflict',
              sessionId: session.id,
              title: `Plan "${plan.title}": ${itemLabel(item)} conflicts with ${plan.targetBranch} again`,
              detail: `${item.branch ?? 'The item\'s branch'} still conflicts with ${plan.targetBranch} after its agent was asked to rebase. Resolve it with the agent in its session, or retry the item.`,
              dedupe: `plan-conflict:${item.id}:${item.runSessionId ?? ''}`,
            })
            .catch((error: unknown) => this.#onError(error));
        }
        if (waiting === null || waiting === 'checks') waiting = 'conflict';
      } else if (item.waitingOn === 'conflict' && waiting === null) {
        waiting = null;
      }
    } else if (item.waitingOn === 'conflict' && waiting === null && !merged) {
      waiting = 'conflict';
    }
    if (finishedSince !== null) {
      // D149: its todo done and its turn over with nothing merged and nothing to wait for (no checks
      // pending or red, no conflict, no question): done once the grace period is over (a merge
      // still under way is not cut short), with a note saying what was not merged.
      const due = Date.parse(finishedSince) + this.#stoppedGraceMs;
      const now = this.#clock.now().getTime();
      if (!merged && waiting === null && due <= now) return this.#doneUnmerged(plan, item, repos, prUrl, checks);
      this.#armUnmerged(item.id, finishedSince, !merged && waiting === null ? due - now : null);
    }
    if (session.closedAt !== null && worked.length === 0 && finishedSince === null) {
      // Closed with nothing to merge (D149: with its todo done it is done after the grace period instead); closed with work, it may still be merged (the developer's Merge, its PR).
      await this.#fail(item, 'was closed without any work to merge');
      return true;
    }
    const patch: PlanItemPatch = {};
    if (note !== item.note) Object.assign(patch, { note });
    if (JSON.stringify(checks) !== JSON.stringify(item.checks)) Object.assign(patch, { checks });
    if (prUrl !== item.prUrl) Object.assign(patch, { prUrl });
    if (conflictCount !== item.conflicts) Object.assign(patch, { conflicts: conflictCount });
    let changed = false;
    if (Object.keys(patch).length > 0) {
      await this.#repo().updateItem(item.id, patch);
      changed = true;
    }
    if (await this.#setWaiting(plan, { ...item, ...patch } as PlanItemRecord, waiting)) changed = true;
    return changed;
  }

  /**
   * D99 follow-up 2026-10-15 · a plan without a merge step (`none`): no git, no PR, no checks. The
   * item is done once its todo is done and its session's turn is over; a held item then waits for
   * the developer to confirm it (Mark done; stored like the Merge, `waitingOn` `merge`, answered
   * `confirm`). A session closed before its todo is done fails the item.
   */
  async #refreshWithoutMerge(plan: PlanRecord, item: PlanItemRecord, session: { readonly id: string; readonly status: SessionStatus; readonly closedAt: string | null }): Promise<boolean> {
    this.#dirty.delete(item.id);
    const todo = await this.#store.todos.get(item.todoId);
    const idle = session.status !== 'run' && session.status !== 'need';
    const finished = todo?.state === 'done' && idle;
    if (finished && !developerConfirms(plan.mergeMode, item)) return this.#done(plan, item, null);
    if (session.closedAt !== null && todo?.state !== 'done') {
      await this.#fail(item, 'its session was closed before its todo was done');
      return true;
    }
    const waiting: PlanWaitingOn | null = session.status === 'need' ? 'question' : finished || (item.waitingOn === 'merge' && todo?.state === 'done') ? 'merge' : null;
    return this.#setWaiting(plan, item, waiting);
  }

  async #inspect(plan: PlanRecord, item: PlanItemRecord, conflicts: boolean): Promise<PlanRepoState[]> {
    if (item.branch === null || plan.targetBranch === null) return [];
    // D148: a removed worktree counts too (its branch is kept: a worktree removed once its PR was
    // merged still holds the item's work); one record per repo, a live one before a removed one.
    const records = item.runSessionId ? await this.#store.worktrees.list({ sessionId: item.runSessionId, includeRemoved: true }) : [];
    const byRepo = new Map<string, (typeof records)[number]>();
    for (const record of records) {
      if (record.branch !== item.branch) continue;
      const seen = byRepo.get(record.repo);
      if (!seen || seen.removedAt !== null) byRepo.set(record.repo, record);
    }
    const out: PlanRepoState[] = [];
    for (const record of byRepo.values()) {
      out.push(await this.#git.inspect({ repo: record.repo, repoPath: record.repoPath, branch: record.branch, target: plan.targetBranch, cut: item.cut[record.repo] ?? null, owner: item.runSessionId ?? null }, { conflicts }));
    }
    // D121 / D148: the repos it was cut in that no worktree record covers (its run session, and with it its records, is gone), by name.
    const missing = Object.keys(item.cut).filter((name) => !byRepo.has(name));
    if (missing.length === 0) return out;
    const resolved = await this.#env.repos(plan.sourceSessionId, missing).catch(() => null);
    for (const repo of resolved?.repos ?? []) {
      if (!missing.includes(repo.name)) continue;
      out.push(await this.#git.inspect({ repo: repo.name, repoPath: repo.repoPath, branch: item.branch, target: plan.targetBranch, cut: item.cut[repo.name] ?? null, owner: item.runSessionId ?? null }, { conflicts }));
    }
    return out;
  }

  /**
   * Sets what the item waits on (and since when); answers whether it changed. D102: entering
   * `merge` raises the Inbox's "Ready to merge" item; leaving it closes it.
   */
  async #setWaiting(plan: PlanRecord, item: PlanItemRecord, on: PlanWaitingOn | null): Promise<boolean> {
    if (item.waitingOn === on) return false;
    const since = on === null ? null : this.#nowIso();
    await this.#repo().updateItem(item.id, { waitingOn: on, waitingSince: since });
    if (on === 'merge' && item.runSessionId && plan.mergeMode === 'none') {
      // D99 follow-up 2026-10-15: a held item of a plan without a merge step waits for the developer's confirmation.
      const todo = await this.#store.todos.get(item.todoId);
      await this.#env
        .notice({
          kind: 'plan-confirm',
          sessionId: item.runSessionId,
          title: `Confirm done: ${todo?.title ?? item.title} (${plan.title})`,
          detail: `Its agent marked the todo done. Open the plan and tick Done on the item to confirm it; the items that wait on it start then.`,
          dedupe: `plan-confirm:${item.id}:${since ?? ''}`,
        })
        .catch((error: unknown) => this.#onError(error));
    } else if (on === 'merge' && item.runSessionId) {
      const todo = await this.#store.todos.get(item.todoId);
      const title = todo?.title ?? item.title;
      await this.#env
        .mergeNotice({
          sessionId: item.runSessionId,
          planId: plan.id,
          itemId: item.id,
          title: `Ready to merge: ${title} (${plan.title})`,
          detail: `${item.branch ?? 'Its branch'} → ${plan.targetBranch ?? ''}. Merge it into ${plan.targetBranch ?? ''}, or open the plan to send it back.`,
          dedupe: `plan-merge:${item.id}:${since ?? ''}`,
        })
        .catch((error: unknown) => this.#onError(error));
    } else if (item.waitingOn === 'merge') {
      await this.#env.closeMergeNotice(item.id, on === 'question' ? 'question' : 'not-ready').catch((error: unknown) => this.#onError(error));
    }
    return true;
  }

  /**
   * D149 (`docs/plans.md` → *Merge modes*): an agents-mode item whose todo is done and turn over,
   * with nothing merged into the target, is done. No work of its own anywhere: "done: nothing to
   * merge (no commits of its own in …)". Work not merged: "done without merging into <target>:
   * <repo> <branch> (PR <url>); …" and the Inbox's "Done without merging" item (Open session, Open
   * PR, Dismiss), so a forgotten merge is seen. Never `mergedAt`; D121 never re-checks it.
   */
  async #doneUnmerged(plan: PlanRecord, item: PlanItemRecord, repos: readonly PlanRepoState[], prUrl: string | null, checks: PlanChecks | null): Promise<true> {
    const open = repos.filter((repo) => repo.hasWork && !repo.merged);
    if (open.length === 0) {
      const names = repos.map((repo) => repo.repo);
      return this.#done(plan, item, names.length > 0 ? `${PLAN_NOTHING_TO_MERGE} (no commits of its own in ${names.join(', ')})` : PLAN_NOTHING_TO_MERGE, prUrl, checks, false);
    }
    const target = plan.targetBranch ?? '';
    const parts = open.map((repo) => `${repo.repo} ${item.branch ?? '(its branch)'}${repo.pr?.url ? ` (PR ${repo.pr.url})` : ''}`);
    const doneAt = this.#nowIso();
    await this.#done(plan, item, `${PLAN_DONE_UNMERGED} into ${target}: ${parts.join('; ')}`, prUrl, checks, false);
    if (item.runSessionId && this.#env.unmergedNotice) {
      const todo = await this.#store.todos.get(item.todoId);
      const title = todo?.title ?? item.title;
      const label = item.key !== null && !title.startsWith(item.key) ? `${item.key} ${title}` : title;
      await this.#env
        .unmergedNotice({
          sessionId: item.runSessionId,
          planId: plan.id,
          itemId: item.id,
          title: `Done without merging: ${label} (${plan.title})`,
          detail: `Its agent marked its todo done, but its work is not merged into ${target}: ${parts.join('; ')}. Plans counted it as done, and the items after it may start. Merge it yourself if it belongs in ${target}, or reopen the item.`,
          url: open.find((repo) => repo.pr?.url)?.pr?.url ?? null,
          dedupe: `plan-unmerged:${item.id}:${doneAt}`,
        })
        .catch((error: unknown) => this.#onError(error));
    }
    return true;
  }

  /** D149: records that item `itemId`'s idle episode `since` was looked at; `inMs` (≥ 0) arms the look once its grace period is over. */
  #armUnmerged(itemId: string, since: string, inMs: number | null): void {
    const seen = this.#unmerged.get(itemId);
    if (seen?.since === since && (seen.handle !== null || inMs === null)) return;
    this.#clearUnmerged(itemId);
    const handle =
      inMs === null
        ? null
        : this.#clock.setTimeout(() => {
            const entry = this.#unmerged.get(itemId);
            if (entry !== undefined && entry.handle === handle) this.#unmerged.set(itemId, { since: entry.since, handle: null });
            this.#dirty.set(itemId, this.#dirty.get(itemId) === true);
            this.kick();
          }, Math.max(0, inMs));
    this.#unmerged.set(itemId, { since, handle });
  }

  #clearUnmerged(itemId: string): void {
    const entry = this.#unmerged.get(itemId);
    if (entry === undefined) return;
    if (entry.handle !== null) this.#clock.clearTimeout(entry.handle);
    this.#unmerged.delete(itemId);
  }

  async #done(plan: PlanRecord, item: PlanItemRecord, note: string | null, prUrl: string | null = item.prUrl, checks: PlanChecks | null = item.checks, merged = true): Promise<true> {
    const now = this.#nowIso();
    this.#clearUnmerged(item.id);
    await this.#repo().updateItem(item.id, { state: 'done', note, prUrl, checks, waitingOn: null, waitingSince: null, mergedAt: plan.mergeMode === 'none' || !merged ? null : (item.mergedAt ?? now), doneAt: now, reason: null });
    // D102: its "Ready to merge" Inbox item (if any) is closed.
    if (item.waitingOn === 'merge') await this.#env.closeMergeNotice(item.id, 'merged').catch((error: unknown) => this.#onError(error));
    // The todo is done too.
    const todo = await this.#store.todos.get(item.todoId);
    if (todo && todo.state !== 'done') await this.#todos.update(todo.sessionId, todo.id, { state: 'done' }, 'developer').catch((error: unknown) => this.#onError(error));
    if (item.runSessionId) this.#runs.delete(item.runSessionId);
    // D145: the run's worktrees go once merged (the same automatic clean-up as a turn's end).
    if (plan.mergeMode !== 'none' && merged && item.runSessionId) await this.#env.itemMerged?.(item.runSessionId).catch((error: unknown) => this.#onError(error));
    await this.#publish(plan.id);
    this.kick();
    return true;
  }

  /**
   * D121 (`docs/plans.md` → *Merge step*): the auto-repair of a running or paused plan, at
   * activation and once per scheduling cycle. Every item done by the git detection (not the
   * developer's Merge, not Mark done) is read again with the corrected rule (`PlanGit.inspect`:
   * merged only with commits of its own in the local target or `origin/<target>`, or its PR
   * merged); proven → never read again; not merged → reopened ({@link #reopen}); a reading that
   * cannot tell (its PR unreadable, its branch gone) is read again later and never reopens.
   * Idempotent: a reopened item is no longer done. Answers whether anything changed.
   */
  async #repairFalseMerges(plan: PlanRecord): Promise<boolean> {
    if (plan.targetBranch === null || plan.mergeMode === null || plan.mergeMode === 'none') return false;
    let changed = false;
    const now = this.#clock.now().getTime();
    for (const item of await this.#repo().items(plan.id)) {
      if (!doneByGitDetection(item) || this.#provenMerged.has(item.id)) continue;
      // Ran in the source folder (no branch): nothing git could have read wrong.
      if (item.branch === null) {
        this.#provenMerged.add(item.id);
        continue;
      }
      const looked = this.#repairLooked.get(item.id);
      if (looked !== undefined && now - looked < REPAIR_RELOOK_MS) continue;
      const repos = await this.#inspect(plan, item, false);
      const worked = repos.filter((repo) => repo.hasWork);
      if (worked.length > 0 && worked.every((repo) => repo.merged)) {
        this.#provenMerged.add(item.id);
        this.#repairLooked.delete(item.id);
        continue;
      }
      if (repos.length === 0 || repos.some((repo) => repo.unknown === true)) {
        this.#repairLooked.set(item.id, now);
        continue;
      }
      await this.#reopen(plan, item, 'auto');
      changed = true;
    }
    return changed;
  }

  /**
   * D121: reopens done item `item`: `running` again (its run session goes on; a closed or gone one
   * shows D120's `stopped`), its todo open, `mergedAt` / `doneAt` cleared, a note saying why. The
   * dependents that started after it was done get a warning (they are neither stopped nor
   * restarted; pending ones simply wait again), the Jira lane is told (it retires its false
   * "merged" / Done write records and answers whether Jira was told), and an Inbox item lists both
   * (the developer's own Reopen raises one only when there is something to list).
   */
  async #reopen(plan: PlanRecord, item: PlanItemRecord, how: 'auto' | 'developer'): Promise<void> {
    const repo = this.#repo();
    const label = itemLabel(item);
    const why = planReopenedWhy(how, plan.targetBranch);
    const session = item.runSessionId ? await this.#store.sessions.get(item.runSessionId) : null;
    const live = session !== null && session !== undefined && session.closedAt === null;
    // The dependents that started while it was (falsely) done.
    const items = await repo.items(plan.id);
    const edges = await repo.edges(plan.id);
    const doneAt = item.doneAt;
    const early = doneAt === null ? [] : items.filter((other) => other.id !== item.id && other.startedAt !== null && other.startedAt >= doneAt && edges.some((edge) => edge.from === item.id && edge.to === other.id));
    let jiraTold: string | null = null;
    for (const listener of this.#reopenListeners) {
      try {
        const answer = await listener({ planId: plan.id, itemId: item.id, key: item.key, target: plan.targetBranch, how });
        if (answer && answer.jiraTold) jiraTold = answer.jiraTold;
      } catch (error) {
        this.#onError(error);
      }
    }
    const note = [`${PLAN_REOPENED_PREFIX}: ${why}`, jiraTold !== null ? planJiraToldNote(jiraTold) : null].filter((part): part is string => part !== null).join('; ');
    await repo.updateItem(item.id, { state: 'running', mergedAt: null, doneAt: null, note, reason: live ? null : REOPENED_STOPPED, waitingOn: null, waitingSince: null });
    const todo = await this.#store.todos.get(item.todoId);
    if (todo && todo.state === 'done') await this.#todos.update(todo.sessionId, todo.id, { state: 'in_progress' }, 'developer').catch((error: unknown) => this.#onError(error));
    if (live && item.runSessionId) this.#runs.set(item.runSessionId, { itemId: item.id, status: (session as { status: SessionStatus }).status });
    this.#provenMerged.delete(item.id);
    this.#repairLooked.delete(item.id);
    const warning = planEarlyStartWarning(label);
    for (const dependent of early) {
      // A done dependent keeps its note (it says how it was done); the Inbox item lists it.
      if (dependent.state === 'done' || dependent.state === 'pending' || (dependent.note ?? '').includes(warning)) continue;
      await repo.updateItem(dependent.id, { note: dependent.note ? `${warning}; ${dependent.note}` : warning });
    }
    if (how === 'developer' && early.length === 0 && jiraTold === null) return;
    const detail = [
      `Plan "${plan.title}". ${live ? 'Its todo is open again and it goes on in its run session.' : 'Its todo is open again; its run session is closed: reopen it to go on, or Mark done.'}`,
      early.length > 0 ? `Started before ${label} was merged (their branches may lack its work; they were not stopped): ${early.map((other) => itemLabel(other)).join(', ')}.` : null,
      jiraTold !== null ? `Jira was told ${jiraTold} was merged/Done: check ${jiraTold} (Switchboard corrects nothing in Jira).` : null,
    ]
      .filter((line): line is string => line !== null)
      .join('\n\n');
    await this.#env
      .notice({ kind: 'plan-reopened', sessionId: plan.sourceSessionId, title: how === 'auto' ? `Reopened ${label}: ${why}` : `Reopened ${label} (${plan.title})`, detail, dedupe: `plan-reopened:${item.id}:${doneAt ?? ''}` })
      .catch((error: unknown) => this.#onError(error));
  }

  async #fail(item: PlanItemRecord, reason: string): Promise<void> {
    await this.#repo().updateItem(item.id, { state: 'failed', reason, waitingOn: null, waitingSince: null });
    if (item.waitingOn === 'merge') await this.#env.closeMergeNotice(item.id, 'failed').catch((error: unknown) => this.#onError(error));
    if (item.runSessionId) this.#runs.delete(item.runSessionId);
  }

  /**
   * D120: looks at the plan's running items for a turn that is over with the todo open: past its
   * grace period it is `stopped` (answers `true` when that changed, so the plan is published and
   * {@link #syncStopped} raises the Inbox item); within it, a timer looks again when it is over.
   */
  async #watchStopped(plan: PlanRecord): Promise<boolean> {
    let changed = false;
    const now = this.#clock.now().getTime();
    for (const item of await this.#repo().items(plan.id)) {
      const session = item.state === 'running' && item.runSessionId ? await this.#store.sessions.get(item.runSessionId) : null;
      const todo = session ? await this.#store.todos.get(item.todoId) : null;
      const background = this.#backgroundFacts(item.id, session && session.closedAt === null ? session.id : null, now);
      const since = session ? stoppedSince({ ...item, sessionStatus: session.status, todoDone: todo ? todo.state === 'done' : undefined, idleSince: session.lastActivityAt, ...background }, plan.mergeMode, now) : null;
      // D160: while a background command holds it, look again shortly (its end changes no session status) and at the hold's limit.
      const held = since === null ? backgroundHold(background, now) : null;
      if (held !== null) {
        const at = Math.min(now + PLAN_BACKGROUND_RECHECK_MS, Date.parse(held.since) + PLAN_BACKGROUND_HOLD_MS);
        const armed = this.#stoppedTimers.get(item.id);
        if (armed === undefined || armed.at > at || armed.at <= now) {
          this.#clearStoppedTimer(item.id);
          const handle = this.#clock.setTimeout(() => {
            this.#stoppedTimers.delete(item.id);
            this.kick();
          }, Math.max(0, at - now));
          this.#stoppedTimers.set(item.id, { at, handle });
        }
        if (this.#stopped.has(item.id)) changed = true;
        continue;
      }
      const due = since === null ? null : Date.parse(since) + this.#stoppedGraceMs;
      if (due === null || due <= now) this.#clearStoppedTimer(item.id);
      if (since === null || due === null) {
        if (this.#stopped.has(item.id)) changed = true;
        continue;
      }
      if (due <= now) {
        if (this.#stopped.get(item.id) !== since) changed = true;
        continue;
      }
      // A new episode within its grace period (it worked and went idle again between two looks): it runs now.
      if (this.#stopped.has(item.id) && this.#stopped.get(item.id) !== since) changed = true;
      const armed = this.#stoppedTimers.get(item.id);
      if (armed?.at === due) continue;
      this.#clearStoppedTimer(item.id);
      const handle = this.#clock.setTimeout(() => {
        this.#stoppedTimers.delete(item.id);
        this.kick();
      }, due - now);
      this.#stoppedTimers.set(item.id, { at: due, handle });
    }
    return changed;
  }

  /**
   * D160: the background facts of item `itemId` (its run session `sessionId`, `null` = none or
   * closed): the command its agent waits on, and when its last hold was seen ended (remembered here,
   * in memory: after a restart a hold that ended meanwhile counts from the session's idle time).
   */
  #backgroundFacts(itemId: string, sessionId: string | null, now: number): { readonly backgroundWait: PlanBackgroundWait | null; readonly backgroundEndedAt: string | null } {
    const wait = sessionId !== null && this.#env.backgroundWaitOf ? this.#env.backgroundWaitOf(sessionId) : null;
    if (backgroundHold({ backgroundWait: wait }, now) !== null) this.#backgroundHeld.add(itemId);
    else if (this.#backgroundHeld.delete(itemId)) this.#backgroundEnded.set(itemId, new Date(now).toISOString());
    return { backgroundWait: wait, backgroundEndedAt: this.#backgroundEnded.get(itemId) ?? null };
  }

  #clearStoppedTimer(itemId: string): void {
    const timer = this.#stoppedTimers.get(itemId);
    if (timer === undefined) return;
    this.#clock.clearTimeout(timer.handle);
    this.#stoppedTimers.delete(itemId);
  }

  /**
   * D120: the Inbox follows the items' `stopped` state: an item that became stopped (a new episode:
   * since when its session is idle) raises "Stopped: <item> (<plan>)" once; one that left it (it works
   * again, it is done or failed, the plan ended) has its item closed. After a restart the open
   * items of the items that are not stopped are closed once.
   */
  async #syncStopped(plan: PlanRecord, view: Plan): Promise<void> {
    const active = plan.state === 'running' || plan.state === 'paused';
    for (const item of view.items) {
      const since = active && item.state === 'stopped' ? (item.stoppedSince ?? null) : null;
      if (since !== null) {
        if (this.#stopped.get(item.id) === since) continue;
        // A new episode: the previous one's item goes first.
        if (this.#stopped.has(item.id)) await this.#env.closeStoppedNotices?.(item.id, 'running').catch((error: unknown) => this.#onError(error));
        this.#stopped.set(item.id, since);
        this.#stoppedSwept.add(item.id);
        if (!item.runSessionId || !this.#env.stoppedNotice) continue;
        const todo = await this.#store.todos.get(item.todoId);
        const title = todo?.title ?? item.title;
        const label = item.key !== null && !title.startsWith(item.key) ? `${item.key} ${title}` : title;
        await this.#env
          .stoppedNotice({
            sessionId: item.runSessionId,
            planId: plan.id,
            itemId: item.id,
            title: `Stopped: ${label} (${plan.title})`,
            detail: `${item.reason ?? ''}\n\nIts agent ended its turn without marking its todo done. Open the session to read it all and reply; the item runs again once its agent works.`,
            dedupe: `plan-stopped:${item.id}:${since}`,
          })
          .catch((error: unknown) => this.#onError(error));
        continue;
      }
      // Not stopped: close its item once it was (or, after a restart, once per started item: a pending one never had any).
      if (!this.#stopped.has(item.id) && (this.#stoppedSwept.has(item.id) || item.storedState === 'pending')) continue;
      this.#stopped.delete(item.id);
      this.#stoppedSwept.add(item.id);
      await this.#env.closeStoppedNotices?.(item.id, item.state === 'stopped' ? 'plan-ended' : item.state).catch((error: unknown) => this.#onError(error));
    }
  }

  /** D120: the newest text of a run session's agent (not a progress note), `null` when there is none. */
  async #lastAgentMessage(sessionId: string): Promise<string | null> {
    const events = await this.#store.events.assistantTextsNewestFirst(sessionId, { agentId: null, words: [], limit: 20 });
    for (const event of events) {
      const payload = event.payload as { readonly text?: unknown; readonly note?: unknown } | null;
      if (payload && payload.note !== true && typeof payload.text === 'string' && payload.text.trim() !== '') return payload.text;
    }
    return null;
  }

  async #publish(planId: string): Promise<void> {
    const plan = await this.#repo().get(planId);
    if (plan) await this.#syncSpans(this.#repo(), plan);
    // D120: the "Stopped" Inbox items follow the items.
    // D197: and the head dev hears of each step event (done, stopped, failed, red checks, ready to merge) once.
    if (plan) {
      await this.#view(plan)
        .then(async (view) => {
          await this.#syncStopped(plan, view).catch((error: unknown) => this.#onError(error));
          await this.#headDevs.stepEvents(plan, view.items);
        })
        .catch((error: unknown) => this.#onError(error));
    }
    // D115 follow-ups: every item has its repositories (or the plan ended): the ask is settled and its Inbox item goes.
    if (plan) await this.#settleReposAsk(plan).catch((error: unknown) => this.#onError(error));
    this.#bus.publish('planChanged', { planId, state: plan?.state ?? null });
  }

  /**
   * Brings the plan's item spans (the Timeline's history, `plan_item_spans`) up to date with the
   * items' states now: an item whose kind changed has its open span closed and a new one opened;
   * a finished or cancelled plan has none open. Every change publishes, so every change lands here;
   * at activation every plan is brought up to date (a restart keeps one open span per item).
   */
  async #syncSpans(repo: PlanRepository, plan: PlanRecord): Promise<boolean> {
    const view = await this.#view(plan, repo);
    const now = this.#nowIso();
    const open = await repo.openSpans(plan.id);
    let changed = false;
    for (const item of view.items) {
      const want = planItemSpanKind(plan, item);
      const mine = open.filter((span) => span.itemId === item.id);
      const keep = want === null ? undefined : mine.find((span) => span.kind === want);
      for (const span of mine) {
        if (span === keep) continue;
        await repo.closeSpan(span.id, now);
        changed = true;
      }
      if (want !== null && !keep) {
        await repo.openSpan(plan.id, item.id, want, now);
        changed = true;
      }
    }
    return changed;
  }

  #nowIso(): string {
    return this.#clock.now().toISOString();
  }
}

// ── input checks ──────────────────────────────────────────────────────────

/** D121: a reopened item whose run session was closed or gone when it was reopened (its stored reason says so). */
function reopenedWithoutSession(item: Pick<PlanItemRecord, 'state' | 'reason'>): boolean {
  return item.state === 'running' && item.reason === REOPENED_STOPPED;
}

/**
 * D115: the plan's agent picks each item's repositories. Stored as a plan with a target branch and
 * no repos of its own (a workspace import without repos); before D115 such a plan was refused
 * (422 `repos`), so the empty set cannot mean anything else and needs no migration.
 */
function reposPerItem(plan: Pick<PlanRecord, 'targetBranch' | 'repos'>): boolean {
  return plan.targetBranch !== null && plan.repos.length === 0;
}

/** D115: the items whose repositories the plan's agent still has to pick (pending, none yet; a plan that picks them per item). */
function waitingForRepos(plan: Pick<PlanRecord, 'targetBranch' | 'repos'>, items: readonly PlanItemRecord[]): PlanItemRecord[] {
  return reposPerItem(plan) ? [...items].sort((a, b) => a.position - b.position).filter((item) => item.state === 'pending' && item.solutions.length === 0) : [];
}

/** The plan's repos: its own, or (D115, picked per item) the union of its items' solutions, in item order. */
function planRepoNames(plan: Pick<PlanRecord, 'targetBranch' | 'repos'>, items: readonly Pick<PlanItemRecord, 'solutions' | 'position'>[]): string[] {
  if (!reposPerItem(plan)) return [...plan.repos];
  return [...new Set([...items].sort((a, b) => a.position - b.position).flatMap((item) => item.solutions))];
}

function checkTitle(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid('title', 'give the plan a title');
  const title = value.trim();
  if (title.length > PLAN_TITLE_MAX) throw invalid('title', `the title is at most ${PLAN_TITLE_MAX} characters`);
  return title;
}

function checkBranch(value: unknown, field: string, fallback: string | null): string {
  if ((value === undefined || value === null || value === '') && fallback !== null) return fallback;
  if (typeof value !== 'string' || value.trim() === '') throw invalid(field, `give the ${field === 'targetBranch' ? 'target branch (the epic feature branch, e.g. feature/PROJ-100-acme-epic)' : 'base branch'}`);
  const name = value.trim().replace(/^refs\/heads\//, '');
  if (!isBranchName(name)) throw invalid(field, `${name} is not a branch name`);
  return name;
}

/**
 * D99 follow-up 2026-10-15: a plan's target branch: any branch name (also `dev`, `main`, …), or
 * `null` (no target branch: a plan without a merge step) for a missing, `null`, empty or `none` value.
 */
function checkTarget(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && (value.trim() === '' || value.trim().toLowerCase() === PLAN_NO_TARGET)) return null;
  return checkBranch(value, 'targetBranch', null);
}

/** The Inbox's "every item is done" notice of a plan: with a merge step "Plan ready: <target> → <base>", else "Plan done". */
function planDoneNotice(plan: PlanRecord): { readonly title: string; readonly detail: string } {
  if (plan.targetBranch === null || plan.mergeMode === 'none') return { title: `Plan done: ${plan.title}`, detail: `Every item of the plan "${plan.title}" is done.` };
  if (plan.targetBranch === plan.baseBranch) return { title: `Plan ready: ${plan.targetBranch}`, detail: `Every item of the plan "${plan.title}" is merged into ${plan.targetBranch}.` };
  return { title: `Plan ready: ${plan.targetBranch} → ${plan.baseBranch}`, detail: `Every item of the plan "${plan.title}" is merged into ${plan.targetBranch}. Merge ${plan.targetBranch} into ${plan.baseBranch} when you are ready.` };
}

function checkNames(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.trim() === '')) throw invalid(field, `${field} must be a list of names`);
  return [...new Set((value as string[]).map((entry) => entry.trim()))];
}

function checkInt(value: unknown, field: string, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw invalid(field, `${field} must be a whole number from ${min} to ${max}`);
  return value;
}

function checkBool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw invalid(field, `${field} must be true or false`);
  return value;
}

/** The merge mode of `start` / `mode`: required with a target branch; a plan without one is `none` (D99 follow-up 2026-10-15). */
function checkMergeMode(value: unknown, targetBranch: string | null): PlanMergeMode {
  if (value === undefined || value === null || value === '') {
    if (targetBranch === null) return 'none';
    throw new PlanError(422, 'merge-mode-required', `choose the merge mode: ${PLAN_MERGE_MODES.join(', ')} (there is no default: ask the developer)`, 'mergeMode');
  }
  if (typeof value !== 'string' || !(PLAN_MERGE_MODES as readonly string[]).includes(value)) throw invalid('mergeMode', `the merge mode is one of ${PLAN_MERGE_MODES.join(', ')}`);
  if (targetBranch === null && value !== 'none') throw new PlanError(422, 'target-required', 'the plan has no target branch: nothing can be merged, so its merge mode is none', 'mergeMode');
  return value as PlanMergeMode;
}

function checkExternal(value: unknown): PlanExternalRef | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || value['system'] !== 'jira' || typeof value['key'] !== 'string' || value['key'].trim() === '') throw invalid('external', "external is { system: 'jira', key }");
  return { system: 'jira', key: value['key'].trim() };
}

function pick<T extends string>(value: unknown, allowed: readonly T[], field: string, fallback: T | null): T | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw invalid(`answers.${field}`, `${field} is one of ${allowed.join(', ')}`);
  return value as T;
}

function checkAnswers(value: unknown, fallback: PlanAnswers): PlanAnswers {
  if (value === undefined || value === null) return fallback;
  if (!isRecord(value)) throw invalid('answers', 'answers is { workType, mode, phase, coordination, notes }');
  const notes = value['notes'] === undefined ? fallback.notes : value['notes'] === null || value['notes'] === '' ? null : value['notes'];
  if (notes !== null && (typeof notes !== 'string' || notes.length > PLAN_NOTES_MAX)) throw invalid('answers.notes', `notes is text of at most ${PLAN_NOTES_MAX} characters`);
  return {
    workType: pick(value['workType'], WORK_TYPES, 'workType', fallback.workType),
    mode: pick(value['mode'], SESSION_MODES, 'mode', fallback.mode),
    phase: pick(value['phase'], PHASES, 'phase', fallback.phase),
    coordination: pick(value['coordination'], COORDINATIONS, 'coordination', fallback.coordination),
    notes: typeof notes === 'string' ? notes.trim() : null,
  };
}
