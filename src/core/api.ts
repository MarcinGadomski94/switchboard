import type { UserProfile } from './user-profiles.ts';
/**
 * Wire types of the local API (`docs/handoff/contracts/local-api.md`), shared by
 * the server (route modules, providers) and the UI (`src/web/api/client.ts`).
 * JSON, camelCase.
 *
 * The contract names most response types without spelling out their fields. The
 * fields below come from the contract where it has them (`NewSession`, the
 * `/api/system` shape, the hub payloads), otherwise from the ARCHITECTURE data
 * model, otherwise from what the prototype shows. Types marked **provisional**
 * belong to the backlog item named on them (`docs/lanes.md`): that item may
 * refine them, additively where it can, and must keep the server and the UI in
 * step because both import this file.
 */
import type { FreshStep } from './fresh-session.ts';
import type { ArchiveKeptReason } from './session-archive.ts';
import type { SessionKind } from './chats.ts';
import type { CliProviderId, HandoverSource } from './cli-providers.ts';
import type { Attachment } from './attachments.ts';
import type { AccountChoiceSource, AccountProfile, AccountSettings } from './accounts.ts';
import type { PeerOnlyAccount } from './shared-accounts.ts';
import type { AccountHintView } from './account-hint.ts';
import type { AccountCredits } from './credits.ts';
import type { SessionChip } from './derive/chips.ts';
import type { TurnWait } from './derive/turn-status.ts';
import type { McpSignInNeed } from './mcp-sign-in.ts';
import type { ReviewPending } from './review.ts';
import type { StatusTableFormat } from './derive/status-table.ts';
import type { MachineUpdate, UpdateStatus } from './updates.ts';
import type { AnsweredOn } from './remote-control.ts';
import type { ResolvedContext } from './context-meter.ts';
import type { QueuedReason } from './event-payload.ts';
import type { MachineStateEvent, SessionMachine } from './peers.ts';
import type { PowerStatus } from './power.ts';
import type { MachineStats } from './machine-stats.ts';
import type { SidebarLayout } from './sidebar-layout.ts';
import type { DeviceNotice } from './devices.ts';
import type { DraftChanged } from './drafts.ts';
// Team (D100) hook: the `teamChanged` payload (docs/team-removal.md).
import type { TeamChanged } from './team.ts';
// Project memory (D107) hook: the `memoryChanged` payload (docs/memory-removal.md).
import type { MemoryChanged } from './memory.ts';
import type { CiChanged } from './ci.ts';
import type { MoveRecord, MovesChanged } from './moves.ts';
export type { CiChanged, ImportableIssue, IssueImportInput, IssueImportPreview, IssueImportQuery, IssueImportSources, SessionCi, SessionPr } from './ci.ts';
import type {
  AgentKind,
  Coordination,
  EventKind,
  FolderKind,
  Phase,
  QaStack,
  QuestionState,
  ScheduleRunResult,
  ScheduleRunTrigger,
  SessionMode,
  SessionOrigin,
  SessionStatus,
  WorkType,
} from './model.ts';

export type { Attachment, AttachmentDelivery, AttachmentKind } from './attachments.ts';
// Plans (D99) hook (docs/plans-removal.md).
import type { PlanChanged } from './plans.ts';
export type { Plan, PlanAnswers, PlanChanged, PlanChecks, PlanEdge, PlanExternalRef, PlanItem, PlanItemState, PlanMergeMode, PlanState, PlansState } from './plans.ts';
export type { SessionChip } from './derive/chips.ts';
export type { TurnStatus, TurnWait } from './derive/turn-status.ts';
export type { StatusTableFormat } from './derive/status-table.ts';
export type { SidebarFolder, SidebarFolderCreate, SidebarFolderMove, SidebarFolderPatch, SidebarLayout, SidebarPlace, SidebarPlaceInput } from './sidebar-layout.ts';

/**
 * `POST /api/sessions` body (contract, locked; `folder` additive, D14).
 * `coordination` is `null` when not applicable.
 *
 * **Repo folder (D14):** the router-only fields (`workType`, `mode`, `phase`,
 * `coordination`, `qa`) do not apply: the server ignores them (they may be
 * omitted) and stores `null`. `solutions` may be empty or omitted; the repo is
 * the one solution (`[<repo name>]`), and any other name is refused (422).
 */
export interface NewSession {
  /** Additive (D193, `docs/profiles.md` → *Everyone*): `"everyone"` starts it for every profile (shared); absent = the request's profile. No other value is taken. */
  readonly userProfileId?: 'everyone';
  readonly name: string;
  readonly task: string;
  readonly workType: WorkType;
  readonly mode: SessionMode;
  readonly solutions: readonly string[];
  readonly phase: Phase;
  readonly coordination: Coordination | null;
  /** Required when `workType` is `qa`. */
  readonly qa?: { readonly stack: QaStack; readonly confluenceUrl: string; readonly figmaUrls: readonly string[] } | null;
  readonly worktrees: boolean;
  readonly ultracode: boolean;
  /**
   * Additive (D14): the id of the saved folder ({@link Folder}) the session starts
   * in. Omitted or `null` = the default folder (409 `no-folder` when none is
   * saved); an unknown id is refused (422, field `folder`).
   */
  readonly folder?: string | null;
  /**
   * Additive (D22): the session's free-text title, shown wherever the session is
   * named (`name` stays the kebab-case short name its worktree and branch use).
   * Trimmed, 1–80 characters, else 422 on field `title`; omitted or `null` = no
   * title (the name is shown).
   */
  readonly title?: string | null;
  /**
   * Additive (D32): the branch of the session's worktree(s), named after its
   * ticket (`PROJ-0001-short-description`, `TICKET_BRANCH` in
   * `src/core/ticket-branch.ts`). **Required** with `worktrees: true` (422 on
   * field `branch` when it is missing or not a ticket branch); a workspace
   * session uses it in every solution's repo; 409 `branch-exists` when a repo has
   * it already. Not read without a worktree. Scheduled runs keep
   * `session/{name}`.
   */
  readonly branch?: string | null;
  /**
   * Additive (D42): the model the session starts with, passed as `--model` on
   * its first spawn (and every later one, D31). Omitted, `null`, blank or
   * `"default"` = the CLI's default (no `--model`). Checked like D31's
   * `PUT /api/sessions/{id}/model`: against the latest model list any claude
   * process reported (`GET /api/models`) when there is one, else any model name
   * (422 on field `model`). A start that names `model` or `effort` becomes the
   * service's last choice ({@link ModelSettings.last}).
   */
  readonly model?: string | null;
  /**
   * Additive (D42): the effort level the session starts with (`--effort`);
   * omitted, `null` or blank = the CLI's default. One of the chosen model's levels
   * while the list is known (a model without levels takes none), else one of
   * `low, medium, high, xhigh, max` (422 on field `effort`).
   */
  readonly effort?: string | null;
  /**
   * Additive (D40): the epic/task branching of the worktrees, read only with
   * `worktrees: true` (never for a schedule's runs). Omitted or `null` = a task
   * without an epic and no per-repo choices ({@link NewSessionBranching}).
   */
  readonly branching?: NewSessionBranching | null;
  /**
   * Additive (D57): ids of files uploaded with `POST /api/attachments` (the
   * staged uploads of the New-session form) that the first message carries: images
   * and PDFs inline, other files as paths (`docs/chat.md` → *Attachments*). They
   * move into the new session's attachments. 422 on field `attachments` for an
   * unknown or already used id, more than 20 files, more than 50 MiB together, or
   * an empty `task`.
   */
  readonly attachments?: readonly string[];
  /**
   * Additive (D62, `docs/providers.md`): the CLI the session runs on. Omitted or
   * `null` = the default CLI (`GET /api/clis` → `default`; a schedule saved
   * before D62 runs on Claude Code). 422 on field `provider` for an unknown CLI or
   * one that cannot be chosen now (not installed, signed out), with the reason.
   */
  readonly provider?: CliProviderId | null;
  /**
   * Additive (D63, `docs/accounts.md`): the account profile the session starts on
   * (`GET /api/accounts`). Omitted / `null` = the rule of Settings → Accounts (the
   * first profile with allowance). 422 on field `profileId` for a profile that is
   * not the chosen CLI's, or is disabled.
   */
  readonly profileId?: string | null;
  /**
   * Additive (D106, `docs/chats.md` → *Continue as session*): the chat this session
   * continues (an id of this machine's chat). Its conversation (Switchboard's history
   * export) starts the first message, before the task; the two are linked both ways
   * (`continuedFrom` / the chat's `continuedTo`). 422 on field `fromChat` when it names
   * no chat.
   */
  readonly fromChat?: string | null;
}

/**
 * Additive (D40, `docs/new-session.md` → *Branching (D40)*): how the session's
 * task worktrees are branched (lazy: Switchboard never creates the epic branch
 * and never pushes). Each worktree is cut, after a `git fetch origin`, from
 * `origin/<epic>` when the epic is on origin, else from `origin/<base>` (the
 * repo's override when set); without an epic from the repo's origin default
 * branch (`origin/HEAD`). An existing task branch is reused (tracking
 * `origin/<task>` when it is there, else the local branch).
 */
export interface NewSessionBranching {
  /**
   * The epic: its ticket key (`PROJ-3010`), summary (free text, may be empty) and
   * branch (`feature/<KEY>-<Summary>`, `epicBranchName`; a valid git branch
   * name; omitted or blank = derived from the key and summary). Omitted or `null`
   * = a task without an epic.
   */
  readonly epic?: { readonly key: string; readonly summary?: string; readonly branch?: string | null } | null;
  /** The epic's base branch on origin; omitted or blank = `dev`. Not read without an epic. */
  readonly base?: string | null;
  /** Per solution (as in `solutions`): the base branch used instead in that repo (the preflight's "Use other base"). */
  readonly bases?: Readonly<Record<string, string>> | null;
  /** Solutions dropped from the task (the preflight's "Drop from task"): no worktree, and they leave the session's solutions. */
  readonly dropped?: readonly string[] | null;
  /**
   * Additive (D47): the parent the task is **stacked** on, typed by the developer:
   * a task key (`PROJ-3013`: per repo the one origin branch whose name starts with
   * `PROJ-3013-`) or a full branch name (a valid git branch name; a leading
   * `origin/` is dropped). Omitted, `null` or blank = the epic branch (not
   * stacked). Per repo the worktree is cut from `origin/<parent>` when the parent
   * is on origin there (its PR targets the parent), else by the D40 rule (PR into
   * the epic, or without an epic into the origin default branch). Also read
   * without an epic. 422 on field `branching.parent`.
   */
  readonly parent?: string | null;
}

/** Additive (D40): `POST /api/branching/preflight` body. */
export interface BranchingPreflightRequest {
  /** A saved folder's id; omitted or `null` = the default folder. */
  readonly folder?: string | null;
  /** The solutions to check (a repo folder checks its repo whatever is sent). Empty = no rows. */
  readonly solutions: readonly string[];
  /** The epic branch; omitted, `null` or blank = a task without an epic (the rows check the origin default branch). */
  readonly epicBranch?: string | null;
  /** The epic's base; omitted or blank = `dev`. */
  readonly base?: string | null;
  /** The task branch to look for on origin; omitted, blank or not a valid branch name = not checked. */
  readonly taskBranch?: string | null;
  /** Per-solution base overrides (as in {@link NewSessionBranching.bases}). */
  readonly bases?: Readonly<Record<string, string>> | null;
  /** Additive (D47): the typed parent (as in {@link NewSessionBranching.parent}); omitted, `null` or blank = not stacked. */
  readonly parent?: string | null;
}

/** Additive (D47): the parent's pull request in one repo (`gh pr view <parent> --json number,state,url,baseRefName`). */
export interface BranchingParentPullRequest {
  readonly number: number;
  /** Verbatim: `OPEN`, `CLOSED`, `MERGED`. */
  readonly state: string;
  readonly url: string | null;
  /** The branch the parent's PR goes into. */
  readonly baseRefName: string | null;
}

/** Additive (D47): the typed parent in one repo of a preflight. */
export interface BranchingPreflightParent {
  /** As typed, normalized (a key upper-cased, `origin/` dropped). */
  readonly typed: string;
  /** The origin branch it resolves to in this repo; `null` when it is not there (or several match). */
  readonly branch: string | null;
  /** The origin branches it names here (a key can name several). */
  readonly matches: readonly string[];
  /** Why it cannot be used here (several branches match a key); `null` otherwise. */
  readonly error: string | null;
  /** The parent's PR here; `null` when there is none, the parent is not here, or gh failed ({@link prError}). */
  readonly pr: BranchingParentPullRequest | null;
  /** `true` when gh answered "no pull requests found". */
  readonly noPr: boolean;
  /** Why gh could not tell; `null` otherwise. */
  readonly prError: string | null;
}

/** Additive (D40): one repo of a preflight. `null` values are unknown (the repo could not be read or fetched). */
export interface BranchingPreflightRow {
  /** The solution as sent (a repo folder: the repo's name). */
  readonly solution: string;
  /** Its main checkout; `null` when it does not resolve to a git repository. */
  readonly repoPath: string | null;
  /**
   * Why the refs could not be checked, e.g. `no origin remote: the worktree starts
   * from the repo's current HEAD`, `git fetch origin failed: …`; `null` when they were.
   */
  readonly error: string | null;
  /** The base checked (without `origin/`): the override, the epic's base, or the origin default branch; `null` when unknown. */
  readonly base: string | null;
  /** Where {@link base} comes from. */
  readonly baseSource: 'epic' | 'override' | 'default';
  /** `origin/<base>` exists after the fetch. */
  readonly baseExists: boolean | null;
  /** The epic on origin (`null` without an epic). `behind` = commits of `origin/<base>` it lacks (`null` when either is missing). */
  readonly epic: { readonly branch: string; readonly exists: boolean | null; readonly behind: number | null } | null;
  /** The task branch on origin and locally (`null` when no valid task branch was sent). */
  readonly task: { readonly branch: string; readonly exists: boolean | null; readonly local: boolean | null } | null;
  /**
   * The branch the task worktree would be cut from (`origin/<x>`), `null` when
   * there is none yet. D47: `origin/<parent>` when the typed parent is on origin
   * in this repo.
   */
  readonly cutFrom: string | null;
  /** Additive (D47): the typed parent in this repo; `null` when not stacked (or the row has an `error`). */
  readonly parent?: BranchingPreflightParent | null;
  /**
   * Additive (D47): where this repo's PR would go: the parent (on origin here),
   * else the epic branch (even while it is not on origin), else the branch cut
   * from; `null` when unknown or the row has an `error`.
   */
  readonly prTarget?: string | null;
}

/** Additive (D40): `POST /api/branching/preflight` answer. */
export interface BranchingPreflight {
  readonly rows: readonly BranchingPreflightRow[];
}

/**
 * Additive (D14): the `POST /api/sessions` body for a **repo** folder: only the
 * fields that apply there (the repo is the one solution; the router-only fields
 * are left out). The server also accepts a full {@link NewSession} for a repo
 * folder and ignores its router fields.
 */
export interface NewRepoSession {
  /** Additive (D193, `docs/profiles.md` → *Everyone*): `"everyone"` starts it for every profile (shared); absent = the request's profile. No other value is taken. */
  readonly userProfileId?: 'everyone';
  readonly name: string;
  readonly task: string;
  /** The saved repo folder's id (`Folder.kind` = `repo`). */
  readonly folder: string;
  /** Empty, omitted, or `[<repo name>]` (`Folder.name`); anything else is 422. */
  readonly solutions?: readonly string[];
  readonly worktrees: boolean;
  readonly ultracode: boolean;
  /** Additive (D22): as {@link NewSession.title}. */
  readonly title?: string | null;
  /** Additive (D32): as {@link NewSession.branch} (required with `worktrees: true`). */
  readonly branch?: string | null;
  /** Additive (D40): as {@link NewSession.branching} (a repo folder's one repo cannot be dropped). */
  readonly branching?: NewSessionBranching | null;
  /** Additive (D42): as {@link NewSession.model}. */
  readonly model?: string | null;
  /** Additive (D42): as {@link NewSession.effort}. */
  readonly effort?: string | null;
  /** Additive (D57): as {@link NewSession.attachments}. */
  readonly attachments?: readonly string[];
  /** Additive (D62): as {@link NewSession.provider}. */
  readonly provider?: CliProviderId | null;
  /** Additive (D63): as {@link NewSession.profileId}. */
  readonly profileId?: string | null;
  /** Additive (D106): as {@link NewSession.fromChat}. */
  readonly fromChat?: string | null;
}

/**
 * Additive (D56): the `POST /api/sessions` body of the **simple** New-session form
 * (`simple: true`), in any folder kind. No router fields, no solutions, no
 * branching: the first message is the task alone (a repo folder's session in its
 * worktree also gets the worktree note). The name, title, task and D42 model
 * rules are {@link NewSession}'s. `worktrees: true` only for a **repo** folder
 * (422 on field `worktrees` for a workspace); `branch` is then any valid git
 * branch name (no D32 ticket rule), omitted = `sb/<name>`; the worktree follows
 * D40's task-only rule (cut from the origin default branch after a fetch, a
 * repo without `origin` from its HEAD; an existing branch reused).
 */
export interface NewSimpleSession {
  /** Additive (D193, `docs/profiles.md` → *Everyone*): `"everyone"` starts it for every profile (shared); absent = the request's profile. No other value is taken. */
  readonly userProfileId?: 'everyone';
  readonly simple: true;
  readonly name: string;
  readonly task: string;
  /** The saved folder's id; omitted or `null` = the default folder. */
  readonly folder?: string | null;
  /** Omitted or empty (a repo folder may name its one repo). */
  readonly solutions?: readonly string[];
  /** Omitted = `false`. A workspace folder takes only `false`. */
  readonly worktrees?: boolean;
  /** Omitted = `false`. */
  readonly ultracode?: boolean;
  /** As {@link NewSession.title}. */
  readonly title?: string | null;
  /** With `worktrees: true`: any valid git branch name; omitted = `sb/<name>`. Not read otherwise. */
  readonly branch?: string | null;
  /** As {@link NewSession.model}. */
  readonly model?: string | null;
  /** As {@link NewSession.effort}. */
  readonly effort?: string | null;
  /** Additive (D57): as {@link NewSession.attachments}. */
  readonly attachments?: readonly string[];
  /** Additive (D62): as {@link NewSession.provider}. */
  readonly provider?: CliProviderId | null;
  /** Additive (D63): as {@link NewSession.profileId}. */
  readonly profileId?: string | null;
  /** Additive (D106): as {@link NewSession.fromChat}. */
  readonly fromChat?: string | null;
}

/**
 * Additive (D106, `docs/chats.md`): the `POST /api/chats` body (the New-chat form). A
 * chat runs in its own scratch folder in its CLI's read-only / plan mode; its title
 * comes from `message`. `provider` / `profileId` / `model` / `effort` / `attachments`
 * as {@link NewSession}'s; `lookAt` = folders it may read (absolute paths of existing
 * folders, at most 10; 422 on field `lookAt` otherwise).
 */
export interface NewChat {
  /** Additive (D193, `docs/profiles.md` → *Everyone*): `"everyone"` starts it for every profile (shared); absent = the request's profile. No other value is taken. */
  readonly userProfileId?: 'everyone';
  readonly message: string;
  readonly attachments?: readonly string[];
  readonly provider?: CliProviderId | null;
  readonly profileId?: string | null;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly lookAt?: readonly string[];
}

/**
 * Additive (M3.3): values the New-session modal opens with instead of its defaults,
 * e.g. from an Inbox item's "Open fix session" action. Any field may be missing.
 */
export type NewSessionPrefill = { readonly [K in keyof NewSession]?: NewSession[K] } & {
  /** Additive (D106): the title of the chat {@link NewSession.fromChat} names (the form's note). */
  readonly fromChatTitle?: string | null;
};

/** An agent of a session (data model; gap #8). Provisional: M2.1 / M4.3. */
export interface Agent {
  readonly id: string;
  readonly kind: AgentKind;
  readonly name: string;
  readonly description: string | null;
  readonly solutionPath: string | null;
  readonly branch: string | null;
  readonly status: SessionStatus;
  /** Short status copy ("asked 1", "Tier A green"). */
  readonly statusText: string | null;
  /**
   * Additive (D36): the id of the Agent / Task `tool_use` that started this
   * subagent (the main agent's call event has it as `payload.toolUseId`; the
   * subagent's own lines carry it as `parent_tool_use_id`), so the chat can open
   * the subagent's own conversation from that call. `null` for the main agent and
   * for agents no call was seen for (the demo's). Optional so older fixtures
   * type-check; the server always sends it.
   */
  readonly toolUseId?: string | null;
  /**
   * Additive (D51): what a Workflow's agent is (`kind: 'workflow'`), `null` / absent
   * for every other agent. `docs/derivations.md` → *Workflow agents*.
   */
  readonly workflow?: AgentWorkflow | null;
  /**
   * Additive (2026-10-27, the helpers fold): when the agent was recorded, last
   * changed and ended (ISO), from its row (`created_at` / `updated_at` /
   * `ended_at`). The v2 agent view folds helpers that finished more than ten
   * minutes ago (`docs/v2.md` → *Helpers fold*). `null` / absent when unknown (a
   * Workflow's agents have theirs in {@link AgentWorkflow}; older payloads).
   */
  readonly startedAt?: string | null;
  readonly updatedAt?: string | null;
  readonly endedAt?: string | null;
}

/**
 * Additive (D51): a Workflow agent's own facts, from the CLI's live `task_progress`
 * snapshot and its files (`workflows/<runId>.json`, `subagents/workflows/<runId>/`).
 */
export interface AgentWorkflow {
  /** The run it belongs to (`WorkflowRun.runId`, `wf_…`). */
  readonly runId: string;
  /** The script's agent number (1-based, `workflow_agent.index`); `null` when only the files know the agent. */
  readonly index: number | null;
  /** The CLI's agent id (`agent-<id>.jsonl`); `null` while it is queued (no transcript yet). */
  readonly agentId: string | null;
  /** The phase it runs in (`phaseTitle`, the meta's `workflowPhase`); `null` without one. */
  readonly phase: string | null;
  readonly model: string | null;
  /** When it started / ended (ISO); `null` when unknown or not yet. */
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  /** Its current action while it runs (the last tool it called); `null` otherwise. */
  readonly action: WorkflowAgentAction | null;
  /** The working folder its transcript names (`cwd`); `null` when unknown. */
  readonly cwd: string | null;
  /** Grows while its transcript grows (bytes read): its open chat reloads when it changes. */
  readonly version: number;
}

/** Additive (D51): what a running Workflow agent does now. */
export interface WorkflowAgentAction {
  /** The tool it called last (`lastToolName`, the transcript's last `tool_use`). */
  readonly tool: string;
  /** Short literal summary (D19's rules), `null` when none. */
  readonly summary: string | null;
  /** Since when (ISO): that call's time, else the agent's start. */
  readonly since: string;
}

/**
 * Additive (D51): one Workflow run of a session, the group its agents belong to
 * (`Session.workflows`, oldest first).
 */
export interface WorkflowRun {
  /** `wf_…`: the run folder's name. */
  readonly runId: string;
  /** The CLI's task id (`w…`, the background task); `null` when unknown (after a restart, before the run file). */
  readonly taskId: string | null;
  /** The script's `meta.name`, else the run id. */
  readonly name: string;
  /** The script's `meta.description`; `null` when unknown. */
  readonly summary: string | null;
  /** `run` while it runs, then `done` / `fail`; `idle` when it stopped (killed, or its process ended first). */
  readonly status: SessionStatus;
  /** The phase it is in (the newest phase an agent started in; the last one once it ended); `null` without phases. */
  readonly phase: string | null;
  /** Every phase title of the script, in order (as far as known). */
  readonly phases: readonly string[];
  /** Its agents (queued ones included) and how many are done / failed. */
  readonly agentCount: number;
  readonly doneCount: number;
  readonly failedCount: number;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  /**
   * Additive (D51 ruling D51-resume): what "Resume run" asks the session's agent to
   * call (`Workflow({ scriptPath, resumeFromRunId: runId, args })`); set only for a
   * run that stopped or failed and whose script Switchboard found, else `null`.
   * Optional so older payloads type-check.
   */
  readonly resume?: WorkflowResume | null;
}

/** Additive (D51 ruling D51-resume): the `Workflow` call that resumes a run. */
export interface WorkflowResume {
  /** The run's script file (under the CLI's projects folder, `<name>-<runId>.js`). */
  readonly scriptPath: string;
  /** The run's `args` from its run file, when it had any; else `null`. */
  readonly args: unknown;
}

/**
 * Additive (Fix · long messages): `GET /api/sessions/{id}/events/{eventId}/full`:
 * a cut event with its whole text from the session's CLI transcript.
 */
export interface FullEventAnswer {
  /**
   * The event with the whole text: assistant text or a subagent's prompt (`text`,
   * `truncated: false`; `true` only past the safety cap), or a tool call's whole
   * `input` / `result` (their `…Truncated` flags dropped).
   */
  readonly event: SessionEvent;
  /** `true` when the whole text was written back into the stored event (message text); `false` for a tool call's output (shown, not stored). */
  readonly saved: boolean;
}

/** Additive (D51): `GET /api/sessions/{id}/workflow-agents/{agentId}/chat`: a Workflow agent's conversation from its transcript. */
export interface WorkflowAgentChat {
  /** Its conversation in the event shapes the stream produces (`agentId` = the agent's id; ids are local to this answer). */
  readonly events: readonly SessionEvent[];
  /** Its return value (the journal's `result`, as JSON) or its error; `null` while it runs. */
  readonly result: { readonly text: string; readonly isError: boolean } | null;
  /** `AgentWorkflow.version` at read time. */
  readonly version: number;
}

/**
 * Additive (D19): what a session's running turn (or one of its agents) is doing
 * now: `thinking` (the model is working, `system/thinking_tokens` ticks), `tool` (a
 * `tool_use` waits for its `tool_result`), `writing` (after a text block), `waiting`
 * (a question or permission request is open). Additive (D30): `background` (no turn
 * runs, but the main agent waits for background work it started,
 * {@link SessionActivity.background}). `docs/derivations.md` → *Live activity*.
 */
export type ActivityState = 'thinking' | 'tool' | 'writing' | 'waiting' | 'background';

/**
 * Additive (D30): what a pending background task is: a `Bash` run in the background,
 * an async `Agent` / `Task`, a `Monitor`, or a `ScheduleWakeup`. Additive (D43): a
 * `Workflow` run in the background (`workflow`), and `task` for any other task the
 * CLI reports (a `system/task_started` of a type Switchboard does not know).
 */
export type BackgroundTaskKind = 'bash' | 'agent' | 'monitor' | 'wakeup' | 'workflow' | 'task';

/**
 * Additive (D30): background work the main agent started and whose end the CLI has
 * not reported yet (`docs/derivations.md` → *Background work*). Derived in memory
 * from the stream-json, never stored. D43: also every other background task the CLI
 * reports (`system/task_started`).
 */
export interface BackgroundTask {
  /** The CLI's task id (the background command's, the async agent's, the monitor's, the workflow's); the `tool_use` id when the CLI gave none (a wake-up). */
  readonly id: string;
  /** The `tool_use` that started it; D43: the task id for a task the CLI reported without one (a `system/task_started` with no `tool_use_id`). */
  readonly toolUseId: string;
  readonly kind: BackgroundTaskKind;
  /**
   * Short literal text (D19's summaries; for a GitHub wait the `gh …` command, for a
   * wake-up its reason; D43: a workflow's `Summary:`, any other CLI-reported task's
   * description); at most 80 characters.
   */
  readonly summary: string;
  /** When it started (ISO): its tool call; D43: for a task known only from its `system/task_started`, that line's arrival. */
  readonly startedAt: string;
  /** `wakeup` only: when the CLI wakes the session (ISO): the call's time + `delaySeconds`. */
  readonly wakeAt?: string;
  /** The command runs `gh run`, `gh pr checks` or `gh workflow`: a wait for GitHub Actions. */
  readonly github: boolean;
  /**
   * Additive (D51): a `workflow` task's run, when Switchboard knows it: its agents
   * done out of all and its phase ("3/7 agents done · phase Review"). Absent / `null`
   * otherwise.
   */
  readonly workflow?: { readonly runId: string; readonly doneCount: number; readonly agentCount: number; readonly phase: string | null } | null;
  /**
   * Additive (2026-10-16, `docs/derivations.md` → *Session status* → *Waiting on
   * background work*): the agent waits on it, so it keeps the session `run`: a subagent;
   * a wake-up (until the 2 h stale guard); D164: a background shell or monitor (a build, a
   * device run, a GitHub wait) for 2 h after its start, never a dev server or watcher; any
   * other CLI-reported task for at most 30 minutes without a sign of life.
   * Absent from an older machine (`isWaitTask` then falls back by kind).
   */
  readonly waiting?: boolean;
}

/** Additive (D19): one agent's current action while the session's turn runs. */
export interface AgentActivity {
  readonly state: ActivityState;
  /** When this state began (ISO); for `tool`, when that tool call started. */
  readonly since: string;
  /** When the agent became active in this turn (ISO): the turn's start for the main agent, the subagent's own start otherwise. */
  readonly startedAt: string;
  /** `tool`: the tool's name; otherwise `null`. */
  readonly tool: string | null;
  /** `tool`: the short literal summary (D19: Bash → the command's first line, Read / Edit / Write → the file name, …); otherwise `null`. */
  readonly summary: string | null;
}

/**
 * Additive (D19): the live activity of a session while a turn runs, derived in
 * memory from the process's stream-json (never stored, never guessed). The
 * top-level state is `waiting` while any request is open, else the main agent's.
 * D30: also while no turn runs but background tasks are pending (state
 * `background`); `null` only when neither.
 */
export interface SessionActivity {
  /**
   * When the running turn started (ISO): the user message was taken up, or the CLI
   * started a turn by itself. D30, state `background` (no turn runs): the oldest
   * pending task's start, like `since`.
   */
  readonly turnStartedAt: string;
  readonly state: ActivityState;
  /** When the top-level state began (ISO); for `tool`, when that tool call started; for `background`, when the oldest pending task started. */
  readonly since: string;
  /** `tool`: the main agent's running tool; `background`: the tool that started the oldest pending task (D43: `null` for a `task`, which no known tool started); otherwise `null`. */
  readonly tool: string | null;
  /** `tool` / `background`: that call's short summary; otherwise `null`. */
  readonly summary: string | null;
  /** Estimated thinking tokens so far this turn (the sum of the `system/thinking_tokens` deltas); `null` before the first tick (and in `background`). */
  readonly thinkingTokens: number | null;
  /** Each active agent's own action, keyed by agent id (`Agent.id`): the main agent and the subagents working now (in `background`: the main agent, state `background`). */
  readonly agents: Readonly<Record<string, AgentActivity>>;
  /** Additive (D30): the main agent's pending background tasks, oldest first; empty when none (also while a turn runs). */
  readonly background: readonly BackgroundTask[];
  /**
   * Additive (D53): a hooked session's newest sign of life (a transcript change or
   * a hook call, ISO): a running turn quiet for 3 minutes reads "· no activity for
   * 3m". Absent for a supervised session (its stream-json is live).
   */
  readonly quietSince?: string | null;
}

/** D95: what a `sessionUpdated` with only the changed agents adds (`Session.agentsDelta`). */
export interface AgentsDelta {
  /** Ids of agents that are gone since the stream's previous update of the session. */
  readonly removed: readonly string[];
  /** Every agent id in the list's order, sent only when the ids or their order changed (an agent added or removed). */
  readonly order?: readonly string[];
}

/**
 * D95 follow-up 2: a `GET /api/sessions` item: a {@link Session} without its agents
 * (the list leaves them out; `?include=agents` asks for them, and a paired machine
 * reading this one's list always gets them). `GET /api/sessions/{id}` keeps them.
 */
export type SessionListItem = Omit<Session, 'agents' | 'agentsDelta' | 'unchanged'> & { readonly agents?: readonly Agent[] };

/** D95-q3: a heavy session field a delta stream sends only when it changed (`Session.unchanged`). */
export type UnchangedSessionField = 'loops' | 'model';

/** `GET /api/sessions` item: a session with its agents and open question count. Provisional: M4.1. */
export interface Session {
  readonly id: string;
  readonly name: string;
  readonly claudeSessionId: string;
  readonly status: SessionStatus;
  readonly workType: WorkType | null;
  readonly mode: SessionMode | null;
  readonly phase: Phase | null;
  readonly coordination: Coordination | null;
  readonly qaStack: QaStack | null;
  readonly ultracode: boolean;
  readonly worktrees: boolean;
  readonly solutions: readonly string[];
  readonly attached: boolean;
  readonly createdAt: string;
  /** Last activity (drives the sidebar age); `null` before the first event. */
  readonly lastActivityAt: string | null;
  /** The session's agents; D95: in a `sessionUpdated` with {@link agentsDelta}, only the ones added or changed. */
  readonly agents: readonly Agent[];
  /**
   * Additive (D95, `docs/performance.md` → *Agent deltas*): present only on a
   * `sessionUpdated` sent to a stream that asked for deltas (`/hub?delta=1`,
   * `/peer/v1/events?delta=1`), after that stream already had the session's
   * whole list: then {@link agents} holds only the agents added or changed since the
   * stream's previous update of the session. Absent = `agents` is the whole list.
   */
  readonly agentsDelta?: AgentsDelta;
  /**
   * Additive (D95-q3): on a delta stream's `sessionUpdated` only, the fields left out
   * because they equal the stream's previous update of the session (the reader keeps
   * its previous value). Absent = every field is present.
   */
  readonly unchanged?: readonly UnchangedSessionField[];
  /**
   * Additive (D51): the session's Workflow runs, oldest first; their agents are in
   * {@link agents} (`kind: 'workflow'`, `Agent.workflow.runId`). Empty when none.
   */
  readonly workflows?: readonly WorkflowRun[];
  readonly openQuestionCount: number;
  /**
   * Additive (M4.1; D14): the folder the session's process runs in: the workspace
   * root (workspace folder), the repo or its worktree (repo folder). `null` only
   * for a session that never started.
   */
  readonly cwd: string | null;
  /** Additive (D14): the id of the saved folder the session started in; `null` once that folder was removed from the list. */
  readonly folder: string | null;
  /** Additive (D14): the session's folder (canonical path), kept when the folder leaves the saved list; tags the session in lists. */
  readonly folderPath: string | null;
  /** Additive (D14): what {@link folderPath} is. */
  readonly folderKind: FolderKind | null;
  /** Additive (D16, migration 0004): `terminal` when the session was moved in from a terminal ("Continue in Switchboard"), else `switchboard`. */
  readonly origin: SessionOrigin;
  /** Additive (M4.1): the session has a live supervised `claude` process (Pause applies; else Resume). */
  readonly live: boolean;
  /** Additive (D19): what the running turn is doing now; `null` when no turn runs (always for a session without a live process). D30: also set (state `background`) while no turn runs but background tasks are pending. */
  readonly activity: SessionActivity | null;
  /** Additive (M4.1): `claude --resume <claudeSessionId>`, the handoff card's command (prototype copy, M0.4). */
  readonly resumeCommand: string;
  /** Additive (M4.1): the header chips (`src/core/derive/chips.ts`). */
  readonly chips: readonly SessionChip[];
  /** Additive (M7.2, D9): the loops observed in the session, oldest first (the Schedules & loops cards). */
  readonly loops: readonly Loop[];
  /**
   * Additive (D94, migration 0041): the loops Switchboard itself runs in this session
   * (created by its agent with the `loop_create` tool or by the developer), oldest
   * first, ended ones included (the cards show the active and paused ones). Absent
   * from a Switchboard before D94.
   */
  readonly ownedLoops?: readonly OwnedLoop[];
  /**
   * Additive (D22, migration 0006): the session's free-text title (trimmed, 1–80
   * characters); `null` when it has none. The server always sends it; optional
   * here so older payloads and fixtures still type-check.
   */
  readonly title?: string | null;
  /** Additive (D22): what the UI shows for the session: {@link title}, else {@link name}. Always sent by the server. */
  readonly displayTitle?: string;
  /**
   * Additive (D24, migration 0007): Remote Control on the session's process
   * (`docs/remote-control.md`); `null` for a session Switchboard never ran a
   * process for (the demo's seeded sessions: the header shows no Remote toggle).
   * The server always sends it; optional here so older payloads and fixtures
   * still type-check.
   */
  readonly remote?: SessionRemote | null;
  /**
   * Additive (D25, migration 0008): the remote session this one is a local copy of
   * (`session_<X>`, "From a remote session" / `POST /api/sessions/teleport`);
   * `null` for every other session. The server always sends it; optional here so
   * older payloads and fixtures still type-check.
   */
  readonly remoteSource?: string | null;
  /**
   * Additive (D31, migration 0009): the session's model and effort choice and the
   * models its claude process offers (`docs/model-effort.md`); `null` for a session
   * with no model information at all (Switchboard never ran a process for it and
   * nothing is stored: the demo's seeded sessions show no pickers). The server
   * always sends it; optional here so older payloads and fixtures still type-check.
   */
  readonly model?: SessionModel | null;
  /**
   * Additive (D33, migration 0010): when the developer closed the session (ISO);
   * `null` while it is open. `GET /api/sessions` leaves closed sessions out unless
   * `?closed=include`; History lists them with a "Closed" tag and Reopen. The
   * server always sends it; optional here so older payloads and fixtures still
   * type-check.
   */
  readonly closedAt?: string | null;
  /**
   * Additive (D137, the archive): on a closed (archived) session, when the server deletes it by
   * itself (ISO; the period from `sessions.archiveDays`, counted from `closedAt` or the upgrade
   * grace); `null` while it is kept ({@link keptReason}) or the period is Never. Absent on an
   * open session (and from a server before D137).
   */
  readonly deletesAt?: string | null;
  /** Additive (D137): why an archived session is kept past its period (re-checked every sweep); `null` when not kept. Absent on an open session. */
  readonly keptReason?: ArchiveKeptReason | null;
  /**
   * Additive (D49, migration 0015): how full the main agent's context window is
   * and when the CLI last compacted it (`docs/chat.md` → *Context bar*). `null`
   * for a session Switchboard never ran a process for and has no reading of (the
   * demo seed: no bar). A session with a process but no reading yet has
   * `tokens: null` ("Context —"). The window follows the session's model choice.
   * The server always sends it; optional here so older payloads and fixtures
   * still type-check.
   */
  readonly context?: SessionContext | null;
  /**
   * Additive (D48, `docs/peers.md`): the paired machine the session runs on, only
   * on a peer's session (its `id` is then a remote id, `r~<machine>~<id>`); absent
   * for this machine's own sessions. `state` other than `online` = unreachable now
   * (the session is shown, not deleted; the peer keeps running it).
   */
  readonly machine?: SessionMachine | null;
  /**
   * Additive (D48 P4, migration 0017, `docs/peers.md` → *Hooked terminal
   * sessions*): a hand-started terminal session Switchboard hooked into. Its chat
   * comes from the transcript; messages wake it through its hooks (held until its
   * turn ends); interrupt, slash commands, model changes, pause / resume and the
   * terminal handoff stay in the terminal. `false` for every other session. The
   * server always sends it; optional so older payloads and fixtures type-check.
   */
  readonly hooked?: boolean;
  /**
   * Additive (D53): a hooked session's delivery state (`docs/chat.md` → *Queued
   * messages* → *Hooked sessions*): whether a wake-up waiter is armed and what an
   * undelivered message waits on. Absent / `null` for every other session.
   */
  readonly hookStatus?: HookStatus | null;
  /**
   * Additive (D62, migration 0023, `docs/providers.md`): the CLI the session runs
   * on. `claude` for every session from before D62. The server always sends it;
   * optional so older payloads (a peer on an older version) and fixtures
   * type-check: absent = `claude`.
   */
  readonly provider?: CliProviderId;
  /**
   * Additive (D62 P5): a mid-session switch in progress (the header's and the
   * sidebar's "Switching to Codex…"); `null` / absent when none runs.
   */
  readonly providerSwitch?: SessionProviderSwitch | null;
  /**
   * Additive (D63, migration 0024, `docs/accounts.md`): the account profile the
   * session runs on (its name for the header), whether automatic switching is
   * pinned off for it, and a profile switch in progress. Absent = the CLI's Default.
   */
  readonly profileId?: string;
  readonly profileName?: string;
  readonly profilePinned?: boolean;
  readonly accountSwitching?: boolean;
  /**
   * Additive (D138, `docs/accounts.md` → *Choosing the account*): where the session's account
   * comes from (pin > its Project's account > the overall choice > automatic) and that account;
   * the header's "Account: B (from project)". Absent (an older Switchboard, a closed session) = automatic.
   */
  readonly accountChoice?: SessionAccountChoice;
  /**
   * Additive (D65, migration 0025, `docs/peers.md` → *Taking a session over*): set
   * once the session was taken over to another machine (it is closed and read-only:
   * the header says "Moved to <machine>" and links to the new session). Absent /
   * `null` otherwise.
   */
  readonly movedTo?: SessionMoveInfo | null;
  /** Additive (D65): set on a session taken over from another machine ("Taken over from <machine>"). */
  readonly movedFrom?: SessionMoveInfo | null;
  /**
   * Additive (D165, `docs/profiles.md`): the user profile the agent belongs to (not D63's CLI account,
   * {@link Session.profileId}). Absent (an older paired computer) = Default's.
   */
  readonly userProfileId?: string;
  /**
   * Additive (D68, migration 0026, `docs/todos.md`): how many of the session's
   * todos are open (the sidebar row's badge, the Todos nav count). Absent (an
   * older peer) = 0.
   */
  readonly openTodoCount?: number;
  /** Additive (D76, migration 0032): set on a todo's run session: the item it works on (its agent may mark that one item). */
  readonly todoLink?: TodoLink | null;
  /**
   * Additive (D83, migration 0036, `docs/fresh-session.md`): the session this one was
   * continued in (set on the old, closed session: "Continued in <title>") and the one it
   * continues (on the new session: "Continued from <title>"). A paired machine's ids are
   * namespaced like the session's. `title` is `null` when that session is gone. Absent /
   * `null` otherwise.
   */
  readonly continuedTo?: SessionLink | null;
  readonly continuedFrom?: SessionLink | null;
  /**
   * Additive (D106): `chat` for a chat (a conversation to think and plan in: its own
   * scratch folder, its CLI's read-only / plan mode, listed under CHATS); absent for a
   * development session (and from a machine before D106).
   */
  readonly kind?: SessionKind;
  /** Additive (D106): the folders a chat may read (canonical absolute paths); absent for a session. */
  readonly lookAt?: readonly string[];
  /** Additive (D83): a continuation in a fresh session in progress (the offer bar's progress); `null` / absent when none runs. */
  readonly freshContinue?: SessionFreshContinue | null;
  /**
   * Additive (D91, `docs/settings.md` → *Apply to open sessions*): the session's running
   * process was started with another standing instruction than the current setting
   * (Settings' count, the ⋯ menu's Reload instruction). `false` / absent without a
   * running process (its next start gets the current one).
   */
  readonly instructionOutdated?: boolean;
  /** Additive (D91): a reload waits for the running turn (or the developer's answer) to end. */
  readonly instructionPending?: boolean;
  /**
   * Additive (D124, `docs/derivations.md` → *Session status* → *Waiting for you at a turn's end*):
   * how its last turn ended when that matters to the developer: the agent's `turn_status`
   * (`source: declared`) or the text check (`source: detected`); `null` / absent = nothing. With
   * `waiting_for_you` / `blocked` and the turn over and not working, {@link status} reads `need`
   * and `ask` is its status line.
   */
  readonly turnWait?: TurnWait | null;
  /**
   * Additive (D166, `docs/inbox.md` → *To review*): the file-changing turns since the developer
   * last reviewed this agent (Mark reviewed, or their next message); `null` / absent = nothing to
   * review. With the turn over (idle / done) the agent reads **To review**, not Done.
   */
  readonly review?: ReviewPending | null;
  /**
   * Additive (D171, `docs/terminals.md` → *CLI mode*): the agent runs its conversation as the
   * interactive `claude` in a D170 terminal of its computer (`terminalId`; a paired computer's agent:
   * that computer's terminal, reached through `session.machine`), followed through its hooks like a
   * hooked session; absent / `null` = chat mode (headless, as before).
   */
  readonly cliMode?: { readonly terminalId: string } | null;
  /**
   * Additive (D163, `docs/mcp.md` → *Sign-in where it happens*): the MCP servers its running
   * CLI reported as needing a sign-in at its latest turn start (`system/init` → `needs-auth`);
   * absent when none (and for a session with no running process).
   */
  readonly mcpSignIn?: readonly McpSignInNeed[];
}

/** Additive (D83): the other session of a continuation. */
export interface SessionLink {
  readonly sessionId: string;
  /** Its display title, `null` when it no longer exists. */
  readonly title: string | null;
}

/** Additive (D83): a continuation in progress: the agent writes the handover, then the fresh session starts. */
export interface SessionFreshContinue {
  readonly step: FreshStep;
}

/**
 * Additive (D83): `POST /api/sessions/{id}/fresh` → 202 once the continuation started
 * (the handover turn runs on; the new session's id arrives as `continuedTo` on `sessionUpdated`).
 */
export interface FreshContinueResult {
  readonly session: Session;
}

/** Additive (D65): the other end of a take-over. `sessionId` is raw (on `machineId`); a link to it is `r~<machineId>~<sessionId>` unless `machineId` is this machine. */
export interface SessionMoveInfo {
  readonly machineId: string;
  readonly machineName: string;
  readonly sessionId: string;
  readonly at: string;
  /** Additive (D156, `movedTo` only): when the source was last cleaned up after the move (Clean up on this computer…); `null` / absent = never. */
  readonly cleanedAt?: string | null;
}

/** Additive (D62 P5): a running switch of a session to another CLI. */
export interface SessionProviderSwitch {
  readonly id: string;
  readonly from: CliProviderId;
  readonly to: CliProviderId;
  /** What it is doing now: asking the outgoing agent, exporting the history, stopping the outgoing CLI, starting the incoming one. */
  readonly step: 'handover' | 'export' | 'stopping' | 'starting';
  /** Who writes the handover, once decided. */
  readonly handoverBy: HandoverSource | null;
}

/** Additive (D53): what a message to a hooked terminal session waits on (`src/core/derive/hooked-activity.ts`). */
export interface HookStatus {
  /** A wake-up waiter (the SessionStart / Stop `asyncRewake` hook) is held for the session now. */
  readonly waiter: boolean;
  /** Switchboard's hooks reported from the session since Switchboard started. */
  readonly hookSeen: boolean;
  /**
   * What an undelivered message waits on (`HOOK_DELIVERY_TEXT` has the words):
   * `handed` (released to the waiter, not taken up yet), `turn` (the next turn
   * boundary), `no-waiter` (no hook listening yet), `waiter-stopped` (it was
   * listening and stopped: expired or Switchboard restarted; re-armed at the next
   * turn), `ended` (the terminal session is gone); `null` when nothing waits and a
   * waiter is armed.
   */
  readonly delivery: 'handed' | 'turn' | 'no-waiter' | 'waiter-stopped' | 'ended' | null;
  /** Additive (fix · hook waiter expiring): Switchboard's hooks on this machine are older than the current entries (Settings → Machines → Update hooks). Absent = up to date / unknown. */
  readonly hooksOutdated?: boolean;
}

/**
 * Additive (D49): `Session.context` (`resolveContext` in `src/core/context-meter.ts`):
 * `tokens` (`null` = unknown), `window`, `windowSource` (`reported` by the CLI's
 * `modelUsage` or derived from the `model` name), `model`, `percent`, `band`
 * (`ok` < 60 % ≤ `warn` < 80 % ≤ `high`, `unknown`), `updatedAt`, `compaction`
 * (`{at, trigger, preTokens, postTokens}` of the last one, or `null`) and
 * `compactedRecently` (from a compaction until the next turn starts).
 */
export type SessionContext = ResolvedContext;

/**
 * Additive (D31): a session's model and effort (`Session.model`).
 * - `current`: the stored model, passed as `--model` on every spawn; `null` = the
 *   CLI's default (no `--model`);
 * - `effort`: the stored effort level, passed as `--effort`; `null` = the CLI's default;
 * - `available`: the models the session's last claude process reported in its
 *   `initialize` reply (kept after it ends); `null` until a process reported them
 *   (the pickers are disabled then).
 */
export interface SessionModel {
  readonly current: string | null;
  readonly effort: string | null;
  readonly available: readonly SessionModelOption[] | null;
}

/** Additive (D31): one model the CLI offers (an `initialize` reply's `models[]` entry, read). */
export interface SessionModelOption {
  /** What `set_model` / `--model` take (`default`, `opus`, `claude-opus-4-7`, …). `default` is the CLI's default model. */
  readonly value: string;
  /** The CLI's `displayName` (`Opus 5.5`, `Default (recommended)`), else the value. */
  readonly label: string;
  /** The CLI's `description`, when it gave one. */
  readonly description?: string;
  /** The effort levels the model supports (`supportedEffortLevels`, in the CLI's order); absent when it has none. */
  readonly efforts?: readonly string[];
}

/**
 * Additive (D31): body of `PUT /api/sessions/{id}/model`. A field left out keeps
 * its stored value; `null` (or `default` for the model) goes back to the CLI's default.
 */
export interface SessionModelInput {
  readonly model?: string | null;
  readonly effort?: string | null;
}

/** Additive (D42): a model and effort as stored (`null` = the CLI's default: no `--model` / `--effort`). */
export interface SessionModelChoice {
  readonly model: string | null;
  readonly effort: string | null;
}

/**
 * Additive (D42): `GET /api/models`, what the New-session form's Model row
 * offers and starts on (`docs/model-effort.md` → *At session start (D42)*).
 * - `options`: the latest model list any claude process reported in its
 *   `initialize` reply (the service's `models.options`); `null` until one did
 *   (the form offers the CLI's aliases then);
 * - `last`: the last model and effort the developer chose, at a start
 *   (`POST /api/sessions` with `model` / `effort`) or in a session header's
 *   picker (`PUT /api/sessions/{id}/model`); `null` until one was chosen (the
 *   form starts on the CLI's default then).
 */
export interface ModelSettings {
  readonly options: readonly SessionModelOption[] | null;
  readonly last: SessionModelChoice | null;
}


/**
 * Additive (D33): body of `POST /api/sessions/{id}/close`. `confirm: true` is
 * needed when the session's process is live or the session runs or waits
 * (`run` / `need`): the close stops it the way Pause does.
 */
export interface SessionCloseInput {
  readonly confirm?: boolean;
}

/**
 * Additive (D24): a session's Remote Control state (`Session.remote`).
 * - `available`: the session has a live process whose `initialize` reported
 *   `remote_control_available: true` (the toggle is enabled only then);
 * - `enabled`: Remote is on for the session: its live process has (or is
 *   reconnecting) the bridge, and a paused session reconnects on resume (D7);
 * - `url`: the claude.ai link (`https://claude.ai/code/session_…`) of the last
 *   bridge, kept after Remote is turned off (for a later reattach); `null` before
 *   the first one.
 */
export interface SessionRemote {
  readonly available: boolean;
  readonly enabled: boolean;
  readonly url: string | null;
}

/** Additive (D24): body of `PUT /api/sessions/{id}/remote`. */
export interface SessionRemoteInput {
  readonly enabled: boolean;
}

/** Additive (D22): body of `PUT /api/sessions/{id}/title`; `null` or an empty title clears it (the name is shown again). */
export interface SessionTitleInput {
  readonly title: string | null;
}

/** Result of one loop iteration (a strip cell): `none` = not finished / not run. M7.2. */
export type LoopIterationResult = 'ok' | 'fail' | 'run' | 'need' | 'none';

/** One iteration of a loop, oldest first. M7.2. */
export interface LoopIteration {
  readonly result: LoopIterationResult;
  readonly ts: string | null;
  /** The label of the result that ended it, `null` while open or unknown. */
  readonly label: string | null;
}

/**
 * A loop of a session (data model *Loop*; D9, M7.2, `docs/derivations.md` →
 * *Loop cards*). Iteration, next firing and expiry come from observed `/loop`,
 * ScheduleWakeup, CronCreate and Workflow events; cap and breaker from a
 * `.loop/progress.md` in the session's working folders. Unknown values are `null`.
 */
export interface Loop {
  readonly id: string;
  readonly sessionId: string;
  /** Observed source: `/loop`, `CronCreate`, `ScheduleWakeup` or `Workflow`. */
  readonly kind: string;
  /** Card subtitle (`/loop 1h`); `null` = show the kind. */
  readonly label: string | null;
  readonly iteration: number | null;
  readonly cap: number | null;
  readonly breakerCount: number | null;
  /** `tripped` / `reset` when known; `null` otherwise. */
  readonly breakerState: string | null;
  readonly nextFireAt: string | null;
  readonly expiresAt: string | null;
  readonly iterations: readonly LoopIteration[];
  /** The `.loop/progress.md` cap and breaker were read from (as shown: relative to the session's folder when inside it, D14). */
  readonly progressPath: string | null;
  readonly note: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** D94: how a Switchboard loop is scheduled: a cron expression (machine-local time), an interval in minutes, or one time. */
export type OwnedLoopSchedule =
  | { readonly kind: 'cron'; readonly cron: string }
  | { readonly kind: 'every'; readonly minutes: number }
  | { readonly kind: 'at'; readonly at: string };

/** D94: a Switchboard loop's state (`ended` carries `endedReason`). */
export type OwnedLoopState = 'active' | 'paused' | 'ended';

/** D94: who made the loop. */
export type OwnedLoopAuthor = 'agent' | 'developer';

/**
 * D94 (`docs/loops.md`): a loop Switchboard owns and fires: at each due time it
 * sends `prompt` into the session as a message (origin `service`, marked with the
 * loop's label and run number). Survives restarts; never caught up after downtime.
 */
export interface OwnedLoop {
  readonly id: string;
  readonly sessionId: string;
  /** The name it is shown by; `null` = derived from the prompt ({@link OwnedLoop.title}). */
  readonly label: string | null;
  /** What the card and the chip show: the label, else the prompt's first line (cut). */
  readonly title: string;
  readonly prompt: string;
  readonly schedule: OwnedLoopSchedule;
  /** The schedule in words: `every 30 min`, `02:00 daily`, `once at 10-12 15:00`. */
  readonly scheduleText: string;
  /** No firing at or after it; `null` = no expiry (until cancelled). */
  readonly expiresAt: string | null;
  /** It ends after this many firings; `null` = no limit. */
  readonly maxRuns: number | null;
  readonly state: OwnedLoopState;
  /** Why it ended (`expired`, `session closed`, …); `null` unless ended. */
  readonly endedReason: string | null;
  /** Firings sent. */
  readonly runs: number;
  /** Due times not sent (the previous firing still waiting, Switchboard not running, …). */
  readonly skipped: number;
  readonly lastFiredAt: string | null;
  /** Why the last due time was skipped; `null` when it was sent. */
  readonly lastError: string | null;
  /** The next due time; `null` while paused or ended. */
  readonly nextFireAt: string | null;
  readonly createdBy: OwnedLoopAuthor;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * D94: body of `POST /api/sessions/{id}/loops` (create: `prompt` and exactly one of
 * `cron` / `everyMinutes` / `at`) and `PUT /api/sessions/{id}/loops/{loopId}` (update:
 * only the fields given; one schedule field replaces the schedule). `expiresAt` /
 * `maxRuns` `null` remove the limit; `label` `null` or `''` derives it from the prompt.
 */
export interface OwnedLoopInput {
  readonly prompt?: string;
  readonly cron?: string;
  readonly everyMinutes?: number;
  readonly at?: string;
  readonly expiresAt?: string | null;
  readonly maxRuns?: number | null;
  readonly label?: string | null;
}

/** A session event (data model). Drives the chat, the timeline and the terminal tail. Provisional: M2.1. */
export interface SessionEvent {
  readonly id: number;
  readonly sessionId: string;
  /** The agent's id, `null` for session-level events. */
  readonly agentId: string | null;
  readonly ts: string;
  readonly endTs: string | null;
  readonly kind: EventKind;
  readonly label: string;
  /** One of the `EventPayload` shapes in `event-payload.ts` (`payload.type`; `docs/derivations.md`). */
  readonly payload: unknown;
}

/** One changed file (gap #10; M4.5, `docs/worktrees.md` → *Diff*). */
export interface FileDiff {
  /** Solution name (e.g. `billing-front`), or `root` for workspace-root files. */
  readonly solution: string;
  /** Path inside the solution. */
  readonly path: string;
  readonly branch: string | null;
  readonly added: number;
  readonly removed: number;
  /**
   * Unified diff lines: hunk body lines, each starting with `+`, `-` or a space,
   * and (D90, additive) each hunk's `@@ -a,b +c,d @@` header line before its body,
   * so a reader can tell the hunks apart. A reader that only knows the three
   * markers may treat an `@@` line as context.
   */
  readonly lines: readonly string[];
  /**
   * `true` while the working tree holds changes to this file that are not
   * committed (staged, unstaged or untracked); `false` once all of the file's
   * changes are in commits of the session's branch. The Diff tab shows "Not
   * committed. Commit only when you approve." while it is `true`.
   */
  readonly uncommitted: boolean;
}

/**
 * D90: which changes `GET /api/sessions/{id}/diff?scope=` shows
 * (`docs/worktrees.md` → *Diff*):
 * - `head` (the default): uncommitted changes against HEAD (staged, unstaged,
 *   untracked) in the session's working trees; in a solution the session works on
 *   in place, only the files this session touched;
 * - `repo`: uncommitted changes against HEAD, every file (in place: other people's
 *   and sessions' edits too);
 * - `branch`: the whole branch (a worktree against the merge-base of its base
 *   branch; in place against HEAD, every file): the behavior before D90.
 * - `review` (D174, offered while the session has a pending D166 review:
 *   `DiffTargets.review`): everything the review's turns changed, committed or not:
 *   each working tree from where the review's first turn started (its D80
 *   checkpoint; else the last commit before that turn) to the files now; in place
 *   only the files this session touched. Without a pending review it is `head`.
 */
export type DiffScope = 'head' | 'branch' | 'repo' | 'review';

/** The {@link DiffScope} values. */
export const DIFF_SCOPES: readonly DiffScope[] = ['head', 'branch', 'repo', 'review'];

/** D90: one worktree of a session as the Diff tab names it (`DiffTargets.worktrees`). */
export interface DiffWorktreeTarget {
  readonly solution: string;
  readonly branch: string;
  /** The branch it is compared with in the `branch` scope (`origin/dev`), `null` when unknown. */
  readonly base: string | null;
  /** Commits on the branch since the merge-base with {@link base} (0 when the base does not resolve). */
  readonly commits: number;
}

/** D90: one solution the session works on in place (`DiffTargets.inPlace`). */
export interface DiffInPlaceTarget {
  readonly solution: string;
  /** The checked-out branch, `null` when detached. */
  readonly branch: string | null;
}

/**
 * D90: `GET /api/sessions/{id}/diff/targets`: the working trees the session's diff
 * reads, so the Diff tab knows which views to offer (Whole branch with a worktree,
 * All uncommitted changes with an in-place solution) and what the header names.
 */
export interface DiffTargets {
  readonly worktrees: readonly DiffWorktreeTarget[];
  readonly inPlace: readonly DiffInPlaceTarget[];
  /**
   * Additive (D174): the session has a pending D166 review (the "For review" view is offered
   * and shown first): when its first file-changing turn ended (`ReviewPending.since`).
   * Absent without one (or from a computer before D174).
   */
  readonly review?: { readonly since: string };
}

/**
 * D90 (ruling 2026-10-09): `GET /api/sessions/{id}/diff/count?scope=`: how many files
 * the Diff tab's view shows, for the session tab's "Diff · n" count, without the
 * patches. `scope` is the view actually counted: the asked one when the session
 * offers it (Whole branch with a worktree, All uncommitted changes with an in-place
 * solution), else `head` (the tab shows Since last commit then too).
 */
export interface DiffCount {
  readonly scope: DiffScope;
  readonly files: number;
  /**
   * Additive (D144): the number is the last one counted, not yet of the session's
   * latest change (a count runs in the background), or none was counted yet
   * (`files` 0, `at` `null`). Ask again for the fresh number. Absent = fresh.
   */
  readonly stale?: true;
  /** Additive (D144), with `stale`: when the number shown was counted (ISO 8601), `null` when none was yet. */
  readonly at?: string | null;
}

/** D90: the view the Diff tab shows for a remembered `scope` once the targets are known (the server's and the tab's rule). */
export function offeredDiffScope(scope: DiffScope, targets: { readonly worktrees: readonly unknown[]; readonly inPlace: readonly unknown[]; readonly review?: unknown }): DiffScope {
  if (scope === 'branch') return targets.worktrees.length > 0 ? 'branch' : 'head';
  if (scope === 'repo') return targets.inPlace.length > 0 ? 'repo' : 'head';
  if (scope === 'review') return targets.review ? 'review' : 'head';
  return 'head';
}

/** D89: what an artifact is (`docs/artifacts.md`). */
export type ArtifactKind = 'markdown' | 'code' | 'html' | 'mermaid' | 'svg' | 'image' | 'pdf' | 'csv';

/** D89: who saved an artifact (or one of its versions): the session's agent (`artifact_save`) or the developer (Save as artifact). */
export type ArtifactAuthor = 'agent' | 'developer';

/**
 * D89 (replaces gap #9's derived rows): an artifact saved on purpose, as lists
 * show it: its latest version's number and size, no content.
 */
export interface Artifact {
  /** Short and stable; the agent passes it to `artifact_save` to add a version. */
  readonly id: string;
  /** The session it was saved in (`null` once that session is gone). */
  readonly sessionId: string | null;
  readonly title: string;
  readonly kind: ArtifactKind;
  /** For `code`: its language (`ts`, `python`); else `null`. */
  readonly language: string | null;
  /** Who created it (its first version). */
  readonly createdBy: ArtifactAuthor;
  /** How many versions it has (the latest is number `versions`). */
  readonly versions: number;
  /** The latest version's size in bytes. */
  readonly size: number;
  readonly createdAt: string;
  /** When its latest version was saved. */
  readonly updatedAt: string;
  /** D200: when the developer last opened or downloaded it (`null`: not yet; absent: a paired machine too old to say). */
  readonly openedAt?: string | null;
  /** D200: when an agent last read it (`null` / absent as {@link openedAt}). */
  readonly agentReadAt?: string | null;
  /** D209: an artifact older than these two dates: since when they are noted, so an empty one reads "not since …" (`null` / absent: always noted). */
  readonly accessSince?: string | null;
  /** D211: only on what the agent's own tools answer: the developer has not said Keep yet. */
  readonly draft?: true;
}

/** D89: one version of an artifact (`n` from 1). */
export interface ArtifactVersionInfo {
  readonly n: number;
  readonly size: number;
  readonly createdBy: ArtifactAuthor;
  readonly createdAt: string;
}

/**
 * D89: `GET /api/sessions/{id}/artifacts/{artifactId}[?version=n]`: the artifact,
 * its versions (oldest first) and one version (the latest unless `version` is
 * given) with its text; `content` is `null` for an image (its bytes come from the
 * `raw` route).
 */
export interface ArtifactDetail extends Artifact {
  readonly versionList: readonly ArtifactVersionInfo[];
  readonly version: ArtifactVersionInfo & { readonly content: string | null };
}

/**
 * D89: a row of `GET /api/artifacts` (the global Artifacts page): an
 * {@link Artifact} plus its session's name and display title and its folder (D14);
 * a paired machine's (D48) carries `machine` and remote ids.
 */
export interface ArtifactListItem extends Artifact {
  readonly sessionName: string | null;
  readonly sessionTitle: string | null;
  /** The session's saved folder (`null` without a session, or once the folder left the list). */
  readonly folder: string | null;
  /** The session's folder path (`null` without a session); tags the row with its folder. */
  readonly folderPath: string | null;
  /** D48: a paired machine's artifact (its session lives there). */
  readonly machine?: SessionMachine;
}

/**
 * D89: body of `POST /api/sessions/{id}/artifacts` (the developer's Save as
 * artifact) and the agent's `POST /agent/v1/artifacts` (`artifact_save`). `id`
 * names an existing artifact of the session: the save adds a version to it.
 * `content` or (agent only) `path`, a file in the session's working folders.
 */
export interface ArtifactSaveInput {
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly content?: string;
  readonly path?: string;
  readonly language?: string | null;
  readonly id?: string;
}

/** D89: the answer of a save: the artifact, the version just saved, and whether the save created it. */
export interface ArtifactSaveResult {
  readonly artifact: Artifact;
  readonly version: number;
  readonly created: boolean;
}

/** D89: the `artifactsChanged` payload (an artifact saved, a version added, one deleted, or D200: one opened or read). */
export interface ArtifactsChanged {
  /** The artifact's session; `null` for one deleted after its session was gone (`DELETE /api/artifacts/{artifactId}`). */
  readonly sessionId: string | null;
  readonly artifactId: string;
  readonly change: 'saved' | 'deleted' | 'accessed';
}

/** `GET /api/sessions/{id}`. Provisional: M4.1. */
export interface SessionDetail extends Session {
  readonly task: string;
  readonly events: readonly SessionEvent[];
  readonly files: readonly FileDiff[];
  /**
   * Additive (D144): `files` is the last list read (or empty when none was read yet),
   * not yet of the session's latest change: the detail never waits for git on a large
   * working tree; the list is read in the background. Absent = fresh.
   */
  readonly filesStale?: true;
  /** D89: the session's saved artifacts, newest first (no content). */
  readonly artifacts: readonly Artifact[];
  /**
   * Additive (M4.2): the questions of every batch the session asked, batches oldest
   * first and each batch's questions in order. The chat shows a batch that still
   * waits (open, or stale and unanswered) as the inline question card and an
   * answered one as the answers bubble (`docs/chat.md`).
   */
  readonly questions: readonly Question[];
  /**
   * Additive (D21): the newest status table the agent printed in the chat (the main
   * conversation's agent messages), which the right panel's agent overview repeats
   * under its derived table; `null` when it printed none. Found anywhere in the
   * session's messages, not only in the recent {@link events}.
   */
  readonly reportedTable: ReportedTable | null;
}

/**
 * Additive (D21): a status table the agent printed, as printed (`docs/derivations.md`
 * → *Agent overview*): a box-drawing or GitHub-flavored pipe table whose header has
 * an Agent and a Status column.
 */
export interface ReportedTable {
  /** The table's lines as printed (common indentation removed; a fenced box table without its fence lines). */
  readonly text: string;
  /** `box`: shown in monospace like a chat code block; `gfm`: shown through the chat's Markdown renderer. */
  readonly format: StatusTableFormat;
  /** When the message that holds it arrived (ISO, the message event's `ts`). */
  readonly at: string;
}

/** `{ resumeCommand }` of `/detach` and `/attach` (contract). */
export interface ResumeCommand {
  readonly resumeCommand: string;
}

/**
 * D50: how a Stop (`POST /api/sessions/{id}/interrupt`) ended:
 * - `stopped`: the CLI acknowledged the interrupt and the running turn ended (or had just ended);
 * - `idle`: no turn ran (nothing to stop; nothing was sent);
 * - `timeout`: the CLI did not acknowledge in time (or the interrupted turn did not end):
 *   an error line is recorded and nothing is killed; Pause ends the process.
 */
export type InterruptOutcome = 'stopped' | 'idle' | 'timeout';

/** Additive (D50): the reply of `POST /api/sessions/{id}/interrupt`. */
export interface InterruptResult {
  /** The session after the Stop (status `idle` once the turn stopped, unless background work keeps it working). */
  readonly session: Session;
  readonly outcome: InterruptOutcome;
  /**
   * The texts of the messages the Stop took back (queued while the turn ran and not
   * taken up by the agent), oldest first: the composer puts them back for editing.
   * Empty for a second Stop while the first one is still waiting.
   */
  readonly withdrawn: readonly string[];
  /**
   * Additive (D57): the attachments of those messages, in the same order
   * (flattened): the composer puts them back as chips (they stay uploaded, so the
   * next message can carry them again). Empty when none had any.
   */
  readonly withdrawnAttachments?: readonly Attachment[];
}

/** Additive (D57): the body of `POST /api/sessions/{id}/attachments` and `POST /api/attachments`: one file, as base64. */
export interface AttachmentUpload {
  /** The file's name (only its last segment is kept, sanitized). */
  readonly name: string;
  /** The file's bytes, base64 (standard alphabet, padding optional). */
  readonly data: string;
}

/**
 * The body of `POST /api/sessions/{id}/messages`: the text and, additive (D57),
 * the ids of attachments uploaded to this session. With attachments the text may be empty.
 */
export interface SendMessageBody {
  readonly text: string;
  readonly attachments?: readonly string[];
}

/** Additive (D50 background): optional body of `POST /api/sessions/{id}/background/stop`. */
export interface StopBackgroundRequest {
  /** The background tasks to stop (`BackgroundTask.id`); absent = every stoppable one. */
  readonly taskIds?: readonly string[];
}

/** Additive (D50 background): the reply of `POST /api/sessions/{id}/background/stop`. */
export interface StopBackgroundResult {
  readonly session: Session;
  /** The tasks the CLI stopped. */
  readonly stopped: readonly string[];
  /** The tasks it refused or did not answer for, with the CLI's text (or `no reply`). */
  readonly failed: ReadonlyArray<{ readonly id: string; readonly error: string }>;
}

/** Additive (M4.1): optional body of `POST /api/sessions/{id}/attach`. */
export interface AttachRequest {
  /** Attach even though the warning below applies (the developer confirmed it). */
  readonly confirm?: boolean;
}

/**
 * Why "Attach here" asks first (M4.1, gap #5, M0.4): attaching while a terminal
 * still holds the session forks the conversation.
 */
export type AttachWarningReason =
  /** The transcript changed less than 2 minutes ago. */
  | { readonly kind: 'transcript-recent'; readonly modifiedAt: string }
  /** `claude agents --json` lists the session id as live. */
  | { readonly kind: 'terminal-live'; readonly pid: number }
  /** `claude agents --json` could not be read, so liveness is unknown. */
  | { readonly kind: 'liveness-unknown' };

/** Additive (M4.1): the `409` body of `POST /attach` without `confirm` while a warning applies. Nothing was spawned. */
export interface AttachWarning {
  readonly error: 'attach-warning';
  readonly message: string;
  readonly reasons: readonly AttachWarningReason[];
}

/** An answer option, verbatim from `AskUserQuestion`. */
export interface QuestionOption {
  readonly label: string;
  readonly description?: string;
}

/** One question of a batch (data model + M0 stored fields). Provisional: M3.1. */
export interface Question {
  readonly id: string;
  readonly batchId: string;
  readonly sessionId: string;
  readonly source: string;
  readonly text: string;
  readonly header: string | null;
  readonly options: readonly QuestionOption[];
  readonly multiSelect: boolean;
  readonly state: QuestionState;
  /**
   * The picked option's index; `null` until answered, and for an own answer (D39).
   * D128: for a multi-select answer, the first picked index (every pick is in
   * `answerIndexes`), so older clients still show one.
   */
  readonly answerIndex: number | null;
  readonly answeredAt: string | null;
  /**
   * Additive (D128): a multi-select answer's picked option indexes, ascending (`[]`
   * when the answer is only own words, in `answerText`). `null` for a single-select
   * question, while unanswered, and for answers stored before D128. Optional here
   * so older payloads and fixtures still type-check; the server always sends it.
   */
  readonly answerIndexes?: readonly number[] | null;
  /**
   * Additive (D39): the developer's own answer ("Other…"), verbatim as it went to
   * the CLI (trimmed); `answerIndex` is then `null`. D128: for a multi-select answer,
   * the own words given alongside the picks in `answerIndexes` (if any). `null` for an option answer
   * and while unanswered. Optional here so older payloads and fixtures still
   * type-check; the server always sends it.
   */
  readonly answerText?: string | null;
  /**
   * Additive (D24): where the batch was answered when that was not Switchboard:
   * `claude.ai` when the phone (Remote Control) answered first and the CLI withdrew
   * the request (`control_cancel_request`); the batch is then closed (`answered`,
   * no `answerIndex`). `null` / absent otherwise.
   */
  readonly answeredOn?: AnsweredOn | null;
  /**
   * Additive (D33): why the batch was closed without answers while it still
   * waited (`session closed`: its session was closed); it then waits no more and
   * answering it is 409 `not-open`. `null` otherwise; optional here so older
   * payloads and fixtures still type-check.
   */
  readonly closedReason?: string | null;
  /**
   * Additive (D44): `resume` while the batch's answers wait in the session's
   * outbox (a stale batch answered while the session had no live process; they go
   * out with the session's next message, e.g. "Continue." on Resume); `null` once
   * they were written and for every other batch. Optional here so older payloads
   * and fixtures still type-check; the server always sends it.
   */
  readonly queued?: QueuedReason | null;
}

/** A solution + branch pair (branch chips). */
export interface BranchRef {
  readonly solution: string;
  readonly branch: string;
}

/** An Inbox action button (the first one is primary). */
export interface InboxAction {
  readonly id: string;
  readonly label: string;
}

/** `GET /api/inbox` item. Provisional: M3.1 / M3.2 / M3.3. */
export interface InboxItem {
  readonly id: string;
  /** A question batch, a permission request (D6) or a system item (M3.3). */
  readonly kind: 'questions' | 'permission' | 'system';
  readonly sessionId: string | null;
  /** Session name, schedule name or `worktrees`. */
  readonly source: string;
  /**
   * Additive (D22): how the UI shows {@link source}: a session's display title
   * (its title, else its name) for a question or permission item; absent for a
   * system item (its `source` is shown as it is).
   */
  readonly sourceTitle?: string;
  readonly status: SessionStatus;
  readonly title: string;
  /** Kind label ("3 questions", "Scheduled run failed"). */
  readonly label: string;
  readonly detail: string;
  readonly createdAt: string;
  readonly branches: readonly BranchRef[];
  readonly questions?: readonly Question[];
  readonly actions?: readonly InboxAction[];
  /** Additive (M3.1): a permission item's request, verbatim (D6). */
  readonly permission?: PermissionRequest;
  /**
   * Additive (D96-q1): a permission item's context: the agent's message right above
   * the call it asks about (a progress note or ordinary text, ≤ 2,000 characters),
   * shown above {@link detail} (the model's description). Absent when there is none.
   * A question item carries its context in {@link detail} (D96).
   */
  readonly context?: string;
  /** Additive (M3.3): what "Open fix session" (action `open-fix-session`) opens the New-session modal with. */
  readonly prefill?: NewSessionPrefill;
  /** Additive (D48): the paired machine the item comes from (a peer's item; its ids are remote ids); absent for this machine's own. */
  readonly machine?: SessionMachine | null;
  /**
   * Additive (D102): the page a system item's "open" action goes to (`/plans/<id>` for a plan's
   * "Ready to merge" item's **Open plan**); the action navigates there and leaves the item open.
   */
  readonly route?: string;
  /** Additive (D109): the external page an item's **Open PR** opens (the PR on GitHub, `https://` only); the item stays open. */
  readonly url?: string;
  /** Additive, Team (D100) hook: the role name when the item's session is a team member's (then also its {@link sourceTitle}). */
  readonly teamRole?: string;
  /** Additive (D124): `turn-waiting` on a session's "Waiting for you" system item (D139: `account-needs-you` on an account's; D166: `review` on an agent's "To review"); absent on every other item. */
  readonly systemKind?: string;
  /** Additive (D184): the server an MCP sign-in item asks about (a paired computer leaves the item out when that server is muted). */
  readonly mcpServer?: string;
  /** Additive (D139): the terminal command an account's "needs you" item shows, copyable (`CLAUDE_CONFIG_DIR="<dir>" claude`). */
  readonly command?: string;
  /**
   * Additive (D142): an `account-hint` item's "Add it there" (action `add-account`, a link): the
   * account to add on the item's machine (its Settings › Accounts with that machine picked and the
   * Add form of `cli` prefilled with `name`). Absent on every other item.
   */
  readonly addAccount?: { readonly cli: CliProviderId; readonly name: string };
  /**
   * Additive (D154): a `move-failed` item's move (`docs/peers.md` → *Following a move (D154)*):
   * the agent, both machines (their raw session ids) and the last choices, so **Try again**
   * (action `move-try-again`, a link) reopens the move dialog pre-filled. A paired machine's
   * item names the move by its remote id. Absent on every other item.
   */
  readonly move?: Pick<MoveRecord, 'id' | 'kind' | 'title' | 'member' | 'source' | 'target' | 'choices'>;
  /**
   * Additive (D178): the user profile of the item's agent ({@link sessionId}'s), as the computer that
   * serves the item names it (its own Default is `default`); absent for an item of no agent. A
   * paired computer uses it when it does not know that agent's session yet (`docs/profiles.md`).
   */
  readonly userProfileId?: string;
}

/**
 * Additive (D48 P4): a terminal `claude` session running on this machine
 * (`GET /api/terminal-sessions`): `claude agents --json` plus what the hooks
 * reported. Sessions Switchboard itself runs are not listed.
 */
export interface TerminalSession {
  /** The claude session id. */
  readonly id: string;
  readonly pid: number | null;
  readonly cwd: string | null;
  /** The CLI's session name. */
  readonly name: string | null;
  /** The CLI's words: `idle`, `busy`, `waiting`. */
  readonly status: string | null;
  /** E.g. `permission prompt`. */
  readonly waitingFor: string | null;
  readonly startedAt: string | null;
  /** Switchboard follows it (an open hooked session). */
  readonly hooked: boolean;
  /** That Switchboard session's id, `null` while not hooked. */
  readonly sessionId: string | null;
  /** Switchboard's hooks have reported from it (so messages can wake it after its next turn end, or now when a waiter is armed). */
  readonly hookSeen: boolean;
  /** A wake-up waiter is armed (a message would go out now, once the session is idle). */
  readonly waiter: boolean;
}

/** Additive (D48 P4): Switchboard's hooks in this machine's user Claude settings (`GET /api/hooks`). */
export interface HooksStatus {
  /** `installed`: exactly the current entries; `outdated`: Switchboard's entries, but not the current ones (Update hooks); `unreadable`: the file is not valid JSON (nothing is changed). */
  readonly state: 'installed' | 'outdated' | 'none' | 'unreadable';
  readonly settingsPath: string;
  /** `claude --version`, `null` when it could not be read. */
  readonly cliVersion: string | null;
  /** `internal`: the tested `rewakeMessage` / `rewakeSummary` fields are used; `fallback`: the documented `asyncRewake` only. */
  readonly rewake: 'internal' | 'fallback';
  /** The backup the last Install / Remove made (absolute path), `null` when none. */
  readonly lastBackup: string | null;
  readonly error: string | null;
}

/** A permission request as the Inbox shows it (D6: tool + input verbatim). Provisional: M3.1 / M3.2. */
export interface PermissionRequest {
  /** The CLI's control `request_id`. */
  readonly requestId: string;
  readonly toolName: string;
  /** The tool input, verbatim. */
  readonly input: unknown;
  /** The model's own description of the call. */
  readonly description: string | null;
  /** The CLI's reason ("This command requires approval"). */
  readonly decisionReason: string | null;
  /** The subagent's task id when a subagent asks. */
  readonly agentId: string | null;
  /** The asking agent's name (the subagent through `task_started`, else the main agent). */
  readonly agent: string | null;
  /**
   * Additive (D48 P4): a hooked terminal session's request: Deny takes an
   * optional message (`POST /api/inbox/{id}/actions/deny` with `{ message }`), and
   * "Always allow" (`always-allow`) is offered when the CLI suggested rules.
   * Absent for a supervised process's request (D6).
   */
  readonly hook?: { readonly denyMessage: true; readonly alwaysAllow: boolean } | null;
}

/**
 * One answer of {@link AnswerBatch}: exactly one of `answerIndex` (a picked option)
 * and, additive (D39), `text` (the developer's own words, 1–2000 characters once
 * trimmed; `src/core/own-answer.ts`). Additive (D128), a multi-select question
 * only: `answerIndexes` (one or more picked options, unique) with `text` optional
 * alongside; `[]` with a `text` is the own words alone.
 */
export interface BatchAnswer {
  readonly questionId: string;
  readonly answerIndex?: number;
  readonly text?: string;
  readonly answerIndexes?: readonly number[];
}

/** `POST /api/questions/batch/{batchId}/answers` body (contract; D39 adds `text`, D128 `answerIndexes`). */
export interface AnswerBatch {
  readonly answers: readonly BatchAnswer[];
}

/** A git worktree (data model). Provisional: M2.2. */
export interface Worktree {
  readonly id: string;
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly sessionId: string | null;
  readonly prNumber: number | null;
  readonly prState: string | null;
  readonly removable: boolean;
}

/** How the router AGENTS.md lets sessions use a folder (M6.1). */
export type FolderRule = 'editable' | 'on-request' | 'read-only';

/** One branch of a solution (branch chips, branch cards). Provisional: M6.2. */
export interface SolutionBranch {
  readonly branch: string;
  /** Worktree path, `null` when the session works in place. */
  readonly worktree: string | null;
  readonly sessionId: string | null;
  /** Session name, or a note such as "idle". */
  readonly owner: string;
  /**
   * Additive (D22, developer ruling 2026-09-28): the owner session's display title
   * (its title, else its name), `null` when no session owns the branch ({@link owner}
   * is then a note such as `idle`). The branch chips and cards name the owner by
   * this, else by {@link owner}, with the short name ({@link owner}) as the tooltip;
   * the branch and worktree names are still the short name's. Always sent by the
   * server; optional here like `ConflictSession.title`.
   */
  readonly ownerTitle?: string | null;
  readonly status: SessionStatus;
}

/** One interface of a solution's `phase-ledger.md` (gap #12; the detail panel's phase ledger). */
export interface PhaseLedgerEntry {
  readonly interface: string;
  /** `UI-first` or `integration`. */
  readonly phase: string;
  /** Where the seam is (`seam TODO · CheckoutViewModel.cs:41`); empty when the ledger names none. */
  readonly seam: string;
}

/** An artifact or follow-up of a solution (the detail panel's "Artifacts & follow-ups"). */
export interface SolutionArtifact {
  /** Artifact type tag (`CONTRACT`, `QA`, `FOLLOWUP`, …). */
  readonly type: string;
  /** Path inside the solution (`contracts/checkout.md`) or the artifact's name. */
  readonly name: string;
  /** Short state (`locked`, `2 pending`); empty when none. */
  readonly meta: string;
  /** The session that produced it, `null` for a file found in the solution. */
  readonly sessionId: string | null;
  /** Additive (D89): a saved artifact's id (the row opens the session's Artifacts tab on it); absent for a follow-up file. */
  readonly artifactId?: string;
}

/**
 * A session in a solution's conflict (M6.3, `docs/solutions.md` → *Conflicts*):
 * one of the open sessions writing the repo while at least one of them has no
 * worktree of its own.
 */
export interface ConflictSession {
  readonly sessionId: string;
  readonly name: string;
  /**
   * Additive (D22, developer ruling 2026-09-28): the session's title, `null` when it
   * has none. The card and its "Move … to worktree" button name the session by its
   * display title (this, else {@link name}); the worktree and branch it gets are
   * still built from {@link name}. Always sent by the server; optional here like
   * `Session.title`.
   */
  readonly title?: string | null;
  /** `true` when it writes in its own worktree; `false` = in the main checkout (the card offers "Move … to worktree"). */
  readonly isolated: boolean;
  /** The `{repo}` of `POST /api/solutions/{repo}/isolate`: the solution as the session lists it (or its worktree's repo). */
  readonly repo: string;
  /** `false` while it continues in a terminal: isolating it is refused (409 `detached`) until it is attached again. */
  readonly attached: boolean;
}

/**
 * `POST /api/solutions/{repo}/isolate` body ("Move … to worktree", gap #2 / M6.3):
 * the contract's `{ sessionId }`, plus D32's `branch` (a new branch) or, D60,
 * `existingBranch` (one of the repo's branches): exactly one of the two.
 */
export type IsolateRequest = IsolateNewBranchRequest | IsolateExistingBranchRequest;

/** {@link IsolateRequest} on a new branch (D32). */
export interface IsolateNewBranchRequest {
  readonly sessionId: string;
  /**
   * Additive, required without `existingBranch` (D32): the new worktree's branch,
   * named after the ticket (`PROJ-0001-short-description`); missing or not a
   * ticket branch is 422 on field `branch`, a branch the repo has already is 409
   * `branch-exists`.
   */
  readonly branch: string;
  readonly existingBranch?: undefined;
}

/**
 * {@link IsolateRequest} on an existing branch (D60, additive): `existingBranch`
 * is a {@link RepoBranch.name} of `GET /api/solutions/{repo}/branches`: a local
 * branch (`PROJ-7-login`) or a remote one (`origin/PROJ-7-login`). The D32 ticket
 * rule does not apply. A remote-only branch gets a local branch of the same
 * name tracking it; when a local branch of that name exists, the worktree is on
 * the local one. Refusals: 409 `branch-not-found`, 409 `branch-checked-out`
 * (checked out in the main checkout or another worktree); 422 on field
 * `existingBranch` when it is not a branch name or `branch` is sent too.
 */
export interface IsolateExistingBranchRequest {
  readonly sessionId: string;
  readonly existingBranch: string;
  readonly branch?: undefined;
}

/**
 * One branch of a repository for the "Existing branch" picker (D60,
 * `GET /api/solutions/{repo}/branches`).
 */
export interface RepoBranch {
  /** What the picker shows and `IsolateRequest.existingBranch` takes: `PROJ-7-login` (local) or `origin/PROJ-7-login` (remote). */
  readonly name: string;
  readonly kind: 'local' | 'remote';
  /** The remote of a remote branch (`origin`); `null` for a local one. */
  readonly remote: string | null;
  /** The local branch the worktree would be on: the name itself, or a remote branch's name without its remote. */
  readonly localName: string;
  /** A local branch's upstream (`origin/PROJ-7-login`), a remote branch's own name; `null` when a local branch tracks nothing. */
  readonly upstream: string | null;
  /** A remote branch whose {@link localName} exists locally: the worktree uses that local branch. */
  readonly localExists: boolean;
  /** The tip commit's subject; `null` when git gave none. */
  readonly subject: string | null;
  /** The tip commit's committer date (ISO 8601); `null` when git gave none. */
  readonly committedAt: string | null;
  /**
   * Where the branch the worktree would be on ({@link localName}) is checked out
   * (the main checkout or another worktree); `null` when nowhere. git checks a
   * branch out in one worktree at a time, so the picker disables it.
   */
  readonly checkedOutAt: string | null;
}

/** `GET /api/solutions/{repo}/branches?session=&fetch=` (D60). */
export interface RepoBranches {
  readonly repo: string;
  /** The repository's main checkout. */
  readonly repoPath: string;
  /** Local branches first, then remote ones, each newest commit first. */
  readonly branches: readonly RepoBranch[];
  /** `true` when `git fetch --all --prune` ran and succeeded, `false` when it failed, `null` when not asked (or the repo has no remote). */
  readonly fetched: boolean | null;
  /** Why the fetch failed (the list is then what was known before); `null` otherwise. */
  readonly fetchError: string | null;
}

/** codebase-memory freshness of a solution (`.claude/.codebase-memory-dirty`, M6.2 / M6.4). */
export type CodebaseMemoryFreshness = 'fresh' | 'dirty' | 'unknown';

/** A solution row. Provisional: M6.2. */
export interface Solution {
  readonly name: string;
  readonly path: string;
  /** Path from the workspace root, `/`-separated (`microfrontends/acme-web-front`, `mobile`). M6.2. */
  readonly relativePath: string;
  /** Filter pill: Web, Mobile, NuGet, Backend, Read-only (or Other for `other/`). */
  readonly type: string;
  readonly status: SessionStatus;
  readonly rule: FolderRule;
  readonly phase: string;
  readonly changes: string;
  /** Second-line flag ("⚠ shared working tree", "contract source"); empty when none. */
  readonly flag: string;
  /** Two or more open sessions write the repo and at least one has no worktree of its own (M6.3). */
  readonly conflict: boolean;
  /** The sessions in the conflict, oldest first; empty without one (M6.3). */
  readonly conflictSessions: readonly ConflictSession[];
  readonly branches: readonly SolutionBranch[];
  /** The solution's `phase-ledger.md` entries (gap #12); `null` when it has no such file. M6.2. */
  readonly ledger: readonly PhaseLedgerEntry[] | null;
  /** Artifacts of its sessions + its `mobile-followups/*.md` files, newest first. M6.2. */
  readonly artifacts: readonly SolutionArtifact[];
  /** Whether agents edited it since codebase-memory last indexed it. M6.2 (M6.4 refines). */
  readonly codebaseMemory: CodebaseMemoryFreshness;
}

/** `GET /api/solutions` item: one folder group. Provisional: M6.2. */
export interface SolutionGroup {
  readonly folder: string;
  readonly note: string;
  readonly rule: FolderRule;
  readonly solutions: readonly Solution[];
}

/** One run of a schedule (the 14-run strip). */
export interface ScheduleRun {
  readonly ts: string;
  readonly result: ScheduleRunResult;
  readonly summary: string | null;
  /** Additive (M7.1): when it got its final result (`ok` / `fail` / `skipped`); `null` while `running` or `need`. */
  readonly finishedAt?: string | null;
  /** Additive (M7.1): the session the run started; `null` when none started (refused, skipped) or it was deleted. */
  readonly sessionId?: string | null;
  /** Additive (M7.1): `cron` (the schedule fired) or `manual` (Run now, Retry run). */
  readonly triggeredBy?: ScheduleRunTrigger;
}

/** `GET /api/schedules` item (data model; D8). Provisional: M7.1. */
export interface Schedule {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly cron: string;
  readonly paused: boolean;
  /** Session config (NewSession) + prompt (D8): the `task` is the prompt each run starts with. */
  readonly template: unknown;
  /** Oldest first, at most 14. */
  readonly runs: readonly ScheduleRun[];
  /** The next time the cron fires; `null` while paused or when the expression never fires again. */
  readonly nextRunAt: string | null;
  /** Additive (M7.1): a run is in progress (its session runs or waits for the developer); Run now is refused (409) and a cron firing is `skipped`. */
  readonly running?: boolean;
  /**
   * Additive (D14): the saved folder the runs start in (also `template.folder`);
   * `null` = the default folder at run time (a schedule saved before any folder
   * existed) or the folder was removed.
   */
  readonly folder?: string | null;
  /**
   * Additive (D52, `docs/peers.md` → *A peer's schedules and loops*): the paired
   * machine the schedule lives and runs on, only on a peer's schedule (its `id`
   * and its runs' `sessionId` are then remote ids); absent for this machine's own.
   * `state` other than `online` = its last known state (actions are refused).
   */
  readonly machine?: SessionMachine | null;
}

/**
 * Additive (D52): a loop observed in a terminal `claude` session Switchboard does
 * not follow (neither its own nor hooked), derived read-only from that session's
 * transcript on its machine (`GET /api/terminal-loops`). It cannot be opened
 * until the session is hooked (D48 P4: "Hook into…").
 */
export interface TerminalLoop {
  /**
   * The loop as a session's loop reads (`Session.loops`): `id` = `term:<claude
   * session id>:<key>` (a remote id on a peer's), `sessionId` = the terminal's
   * claude session id (not a Switchboard session), cap + breaker from a
   * `.loop/progress.md` in its cwd.
   */
  readonly loop: Loop;
  /** The terminal session (its claude session id, name, cwd, the CLI's status words, pid, start). */
  readonly terminal: {
    readonly id: string;
    readonly name: string | null;
    readonly cwd: string | null;
    readonly status: string | null;
    readonly pid: number | null;
    readonly startedAt: string | null;
  };
  /** The paired machine it runs on (a peer's); absent for this machine's own. */
  readonly machine?: SessionMachine | null;
}

/**
 * Additive (M7.1, D8): the `POST /api/schedules` body the New-session modal's
 * "Save schedule" sends. Without `id` it creates a schedule; with the `id` of an
 * existing one it replaces its cron and template (Edit). The schedule's name is
 * `template.name`, its description the first line of `template.task` (the prompt).
 * D14: `template.folder` picks the folder (default folder when omitted); the
 * stored template always carries the folder's id.
 */
export interface ScheduleInput {
  readonly id?: string;
  readonly cron: string;
  /** The NewSession each run starts (D14: a {@link NewRepoSession} for a repo folder). */
  readonly template: NewSession | NewRepoSession;
}

/**
 * `GET /api/history` item (M7.4, docs/spike-m0.md → What History needs;
 * `docs/derivations.md` → *History*, rules in `src/core/history.ts`).
 */
export interface HistoryItem {
  readonly claudeSessionId: string;
  /** Switchboard's id when the session is in the DB; `null` for a terminal-started session. */
  readonly sessionId: string | null;
  /** DB `createdAt`, else the transcript's first timestamp. */
  readonly startedAt: string;
  readonly name: string;
  /**
   * Additive (D22): what a stored session's row shows: its title, else its name
   * ({@link name}). Absent on a terminal conversation's row, which shows {@link name}.
   */
  readonly displayTitle?: string;
  /** `orch · feature · UI-first` for a stored session; `terminal` (+ ` · /loop 1h` when it started with a command) otherwise. */
  readonly mode: string;
  /** The last main-chain assistant text (collapsed, at most 240 characters). */
  readonly summary: string;
  readonly branches: readonly BranchRef[];
  /** Additive (M7.4): solutions in the session without a branch in {@link branches} (in-place sessions, terminal folders). */
  readonly solutions: readonly string[];
  /** `PR #n merged`, a status word (`running`, `done`, …), or `active` / `ended` for a terminal session. */
  readonly outcome: string;
  /** The outcome's color (terminal sessions: `run` while active, else `idle`). */
  readonly status: SessionStatus;
  /** Additive (D14): the saved folder the session belongs to (a stored session's folder, else the saved folder its transcript started in); `null` when none. */
  readonly folder: string | null;
  /** Additive (D14): that folder's path (a stored session's root, else the folder the transcript started in); `null` when unknown. */
  readonly folderPath: string | null;
  /**
   * Additive (D16): `true` for a conversation started in a terminal that is not in
   * Switchboard yet: it can continue there as the same conversation
   * (`POST /api/history/{claudeSessionId}/continue`). Absent otherwise.
   */
  readonly terminal?: boolean;
  /** Additive (D16): a terminal conversation's first prompt (else its first command), collapsed and cut at 240 characters. */
  readonly firstPrompt?: string | null;
  /** Additive (D16): the folder a terminal conversation started in (where it continues). */
  readonly cwd?: string | null;
  /**
   * Additive (D24): `true` on a terminal conversation whose transcript has a
   * `bridge-session` line (it had Remote Control on): the row's "Remote Control"
   * badge. Absent otherwise.
   */
  readonly remoteControl?: boolean;
  /**
   * Additive (D33): on a stored session's row, when the session was closed (the
   * row's "Closed" tag and Reopen, `POST /api/sessions/{id}/reopen`); `null` while
   * it is open. Absent on a terminal conversation's row.
   */
  readonly closedAt?: string | null;
  /** Additive (D137): on a closed (archived) session's row, the {@link Session.deletesAt} of the archive. Absent otherwise. */
  readonly deletesAt?: string | null;
  /** Additive (D137): on a closed session's row, the {@link Session.keptReason}. Absent otherwise. */
  readonly keptReason?: ArchiveKeptReason | null;
  /**
   * Additive (D62 P7): a Codex CLI / OpenCode terminal conversation's row (with
   * `?cli=1`): its CLI and its own id (`claudeSessionId` is then `<cli>:<id>`);
   * it moves into Switchboard with `POST /api/history/cli/{provider}/{nativeId}/continue`.
   * Absent on Claude Code's rows.
   */
  readonly provider?: CliProviderId;
  readonly nativeId?: string;
  /**
   * Additive (D72): `true` on a hooked terminal session's row (open or closed): it
   * offers **Continue in Switchboard** (`POST /api/sessions/{id}/continue-in-switchboard`;
   * a closed one is reopened first).
   * Absent otherwise.
   */
  readonly hooked?: boolean;
  /**
   * Additive (D83): on a stored session's row, the session it was continued in (the
   * closed old session's "Continued in …" link) and the one it continues ("Continued
   * from …"). Absent otherwise.
   */
  readonly continuedTo?: SessionLink | null;
  readonly continuedFrom?: SessionLink | null;
  /**
   * Additive (D137 follow-up 2026-10-26): on a paired computer's archived session's row, that
   * computer (the row's tag; its `sessionId` is the remote id, so Restore goes through the peer
   * proxy, and its `deletesAt` / `keptReason` are that computer's). Absent / `null` on this
   * computer's rows.
   */
  readonly machine?: SessionMachine | null;
}

/**
 * Additive (D16): body of `POST /api/history/{claudeSessionId}/continue`, which
 * moves a terminal conversation into Switchboard as the same conversation
 * (`docs/derivations.md` → *History*, `docs/supervisor.md` → *Continue in Switchboard*).
 * Every field is optional; the answer is `201 Session`.
 */
export interface ContinueConversation {
  /**
   * The session's name (kebab-case, unique); omitted = derived from {@link title}
   * when one is given (D22), else from the conversation's title, else its first prompt.
   */
  readonly name?: string;
  /**
   * Additive (D22, developer ruling 2026-09-28): the moved session's title (trimmed,
   * 1–80 characters, else 422 on field `title`); omitted or `null` = the
   * conversation's own title (custom, else AI), none without one.
   */
  readonly title?: string | null;
  /** Add the workspace or repo the conversation sits in to the saved folders (after `409 folder-not-saved`). */
  readonly addFolder?: boolean;
  /** Move it although a terminal may still have it open (after `409 terminal-open`). */
  readonly confirm?: boolean;
}

/**
 * Additive (D25): body of `POST /api/sessions/teleport`, which continues a remote
 * session (claude.ai/code, or Remote Control on another machine) locally: a new
 * worktree of a **repo** folder, `claude -p --teleport <session_X>` there, then a
 * normal supervised session (`docs/supervisor.md` → *Teleport*). The answer is
 * `201 Session` with {@link Session.remoteSource} set.
 */
export interface TeleportSession {
  /** A claude.ai/code session URL (query string ignored), `session_<X>` or `cse_<X>`; else 422 on field `remote`. */
  readonly remote: string;
  /** The saved **repo** folder's id; a workspace folder or an unknown id is 422 on field `folder`. */
  readonly folder: string;
  /**
   * The session's title (D22: trimmed, 1–80 characters, else 422 on field `title`);
   * its short name is derived from it (`-2`, `-3`, … when taken). Omitted, `null`
   * or blank = title `Remote <first 8 characters of X>`, name `remote-<the same, lower-cased>`.
   */
  readonly title?: string | null;
  /**
   * Optional first message, written to the local copy right after the spawn (the
   * CLI may report its session only once it takes a message, `docs/supervisor.md`
   * → *Teleport*). Omitted or blank = none: the local copy stays idle.
   */
  readonly task?: string;
}

/**
 * Additive (D25): a teleport the CLI refused or never finished. Nothing is left
 * behind: the worktree and branch Switchboard created are removed and no session
 * is stored. `message` is the CLI's own text, verbatim (its stderr, else what it
 * printed on stdout) when it has one.
 * - 502 `teleport-failed`: `claude` exited before it reported the local session (`system/init`);
 * - 504 `teleport-timeout`: it did not report the local session in time and was stopped.
 */
export interface TeleportRefusal {
  readonly error: 'teleport-failed' | 'teleport-timeout';
  readonly message: string;
}

/**
 * Additive (D16): the refusals of `POST /api/history/{claudeSessionId}/continue`
 * that the UI acts on. Others are `{ error, message }` (404 `not-found`, 409
 * `folder-missing`, 422 `not-a-terminal-conversation`, 422 `invalid` with `errors`).
 */
export type ContinueRefusal =
  /** 409: a Switchboard session already has this conversation. */
  | { readonly error: 'already-in-switchboard'; readonly message: string; readonly sessionId: string }
  /** 409: no saved folder holds the conversation; `check` is the workspace or repo it sits in (send `addFolder: true`). */
  | { readonly error: 'folder-not-saved'; readonly message: string; readonly check: FolderCheck }
  /** 409: a terminal may still have it open (the Attach-here reasons; send `confirm: true`). */
  | { readonly error: 'terminal-open'; readonly message: string; readonly reasons: readonly AttachWarningReason[] }
  /** 422: it started outside every workspace and git repository. */
  | { readonly error: 'not-in-a-folder'; readonly message: string; readonly cwd: string };

/** `GET/PUT /api/settings`: key → JSON value. Provisional: M8.2. */
export type Settings = Readonly<Record<string, unknown>>;

/** `GET/PUT /api/tools` item (data model; gaps #13, #14). Provisional: M8.1. */
export interface Tool {
  readonly id: string;
  readonly name: string;
  /** `null` = not configured. */
  readonly url: string | null;
  readonly description: string | null;
  readonly showInSidebar: boolean;
  /**
   * Additive (D15): the tool's loopback framing proxy, which the Tool view's iframe
   * loads (`docs/tools.md` → *Framing proxy*); `null` when the tool has no URL or no
   * proxy runs for it (demo mode). Ignored in a `PUT /api/tools` body.
   */
  readonly frameUrl: string | null;
}

/** `POST /api/tools/{id}/probe` (contract). */
export interface ToolProbe {
  readonly state: 'up' | 'down';
  /**
   * Additive (D15): present only when the tool is up, refuses to be framed by this
   * page (`X-Frame-Options` / CSP `frame-ancestors`) and no framing proxy runs for
   * it, so the Tool view offers New tab instead of a blank frame.
   */
  readonly framing?: 'refused';
}

/**
 * Additive (D35, `docs/frame-helper.md` → *Guided setup*): `GET /api/frame-helper`,
 * the frame helper's folder and version in the checkout the service runs from.
 */
export interface FrameHelperInfo {
  /** Absolute path of `tools/frame-helper` (the folder Chrome's "Load unpacked" takes), in the service's OS form. */
  readonly path: string;
  /** The `version` of its `manifest.json`. */
  readonly version: string;
}

/** Additive (D35): the 502 of `POST /api/frame-helper/reveal` and `/open-extensions` when the OS opener failed. */
export interface FrameHelperOpenError {
  readonly error: 'open-failed';
  /** The opener's own error (its stderr, or how it ended), e.g. `open -a Google Chrome chrome://extensions: Unable to find application named 'Google Chrome'`. */
  readonly message: string;
}

/**
 * One project listed in the workspace's `.claude/.codebase-memory-dirty` (M8.1
 * strip, gap #4; the file M6.4 reads for freshness). Additive, not in the contract.
 */
export interface CodebaseMemoryProject {
  /** The line of the file verbatim: codebase-memory's project id. */
  readonly id: string;
  /** The repo folder name (`acme-web-front`, `mobile`), else the id. */
  readonly name: string;
  /** Absolute repo path when the id belongs to the workspace root, else `null`. */
  readonly path: string | null;
  /** When the project was marked dirty; `null` when unknown (the file keeps no times). */
  readonly markedAt: string | null;
}

/** `GET /api/codebase-memory` (additive, M8.1): the Codebase Memory tool's strip. */
export interface CodebaseMemoryStatus {
  readonly projects: readonly CodebaseMemoryProject[];
  /** Indexed-project count and index mode; `null` when unknown (never invented). */
  readonly indexed: { readonly projects: number; readonly mode: string } | null;
}

/**
 * `GET /api/system` (contract fields) and the `system` hub event. Units, which the
 * contract leaves open: `cpu` and `usagePct` are percentages 0–100, `ramUsed` and
 * `ramTotal` are bytes, `processes` = live supervised `claude` processes (gap #11).
 * CLI/gh fields and metrics since M5.3 (`docs/setup.md` → *System*); usage: M9.2.
 */
export interface SystemInfo {
  /** CLI path or command when found (`<cli> --version` exits 0), `null` when not found. */
  readonly cli: string | null;
  readonly cliVersion: string | null;
  readonly signedIn: boolean;
  readonly ghSignedIn: boolean;
  readonly cpu: number;
  readonly ramUsed: number;
  readonly ramTotal: number;
  readonly processes: number;
  /**
   * Additive (D125, `docs/power.md`): this machine's power as last sampled (at
   * most every 30 s): a laptop's battery, or an estimated total on a machine
   * without one. Omitted before the first sample and where nothing reads it (demo).
   */
  readonly power?: PowerStatus;
  /** Omitted when unknown (never invented, ARCHITECTURE → Usage meter). */
  readonly usagePct?: number;
  /** Additive: when the window behind `usagePct` resets (the footer's "40% · 2h05"). */
  readonly usageResetsAt?: string;
  /** Additive (M9.2, `docs/usage.md`): the usage warnings in force (fired, window not reset yet); omitted when none. */
  readonly usageWarnings?: readonly UsageWarning[];
  /**
   * Additive (D17, `docs/usage.md`): each usage window known now, for the footer's
   * rows: `session` (5-hour), `week` (weekly, all models), then a `model` window per
   * model-scoped weekly limit while it is in use. A window that is unknown is left
   * out (never guessed); the field is omitted when none is known.
   */
  readonly usageWindows?: readonly UsageWindow[];
  /**
   * Additive (D62 P7, `docs/providers.md` → *Usage*): another CLI's own usage
   * windows, as its sessions reported them (Codex's rate limits: the primary
   * 5-hour and the secondary weekly window); D66: the footer grid's Codex line
   * while that CLI has a single account. Omitted when none is.
   */
  readonly cliUsage?: readonly CliUsageWindow[];
  /**
   * Additive (D63, `docs/accounts.md` → *Usage per account*): each account profile's
   * usage while a CLI has more than one enabled profile (D66: a line each in the
   * footer's usage grid).
   */
  readonly accountUsage?: readonly AccountUsageRow[];
  /**
   * Additive (D66, `docs/accounts.md` → *Usage per account*): the account new
   * sessions start on, per CLI (Claude Code, Codex) that has an enabled one, also
   * while it has only one (the footer grid's line label then). Omitted when none is.
   */
  readonly activeAccounts?: readonly ActiveAccount[];
  /** Additive (D127, `docs/processes.md`): the processes sessions left running on this machine (count, memory); omitted before the first sample. */
  readonly trackedProcesses?: TrackedProcessTotals;
}

/** Additive (D66): one CLI's active account in `SystemInfo.activeAccounts`. */
export interface ActiveAccount {
  readonly cli: CliProviderId;
  readonly profileId: string;
  /** The profile's name (`Default`, `Work`). */
  readonly name: string;
  /** Additive (D103): its credit state (the footer grid's single line), omitted while nothing is known. */
  readonly credits?: AccountCredits;
  /** Additive (D192): the Switchboard profile the account is bound to (only it, and an admin, gets this entry); omitted = Everyone. */
  readonly boundTo?: string;
}

/** Additive (D63): one profile's usage in `SystemInfo.accountUsage`. */
export interface AccountUsageRow {
  /** Additive (D192): the Switchboard profile the account is bound to (only it, and an admin, gets this row); omitted = Everyone. */
  readonly boundTo?: string;
  readonly profileId: string;
  readonly cli: CliProviderId;
  readonly name: string;
  /** The profile new sessions start on (its bars are the footer's). */
  readonly active: boolean;
  /** The higher of its windows (0-100), `null` when unknown. */
  readonly pct: number | null;
  /** Set while the profile is spent: when it is usable again (ISO). */
  readonly exhaustedUntil: string | null;
  /**
   * Additive (D66, `docs/accounts.md` → *Usage per account*): the profile's own
   * windows known now (the footer grid's two bars and its line's tooltip): `session`
   * (5 hours), `week`, and for a Claude Code profile each model's weekly limit in use.
   * A window that is unknown is left out (never guessed).
   */
  readonly windows?: readonly AccountUsageWindow[];
  /**
   * Additive (D98, `docs/accounts.md` → *Shared across paired machines*): the
   * machines the account is on (this machine's name first when it is here), set
   * on every row while a paired machine's accounts are shown; omitted otherwise.
   */
  readonly machines?: readonly string[];
  /** Additive (D98): `windows` are a paired machine's newer reading (its name): the footer shows them, not `usageWindows`. */
  readonly windowsFrom?: string;
  /**
   * Additive (D103, `docs/usage.md` → *Credits*): the account's credit state (on
   * credits, limit / used / left in its currency, the period's reset); omitted
   * while nothing is known about its credits.
   */
  readonly credits?: AccountCredits;
}

/** Additive (D66): one usage window of a profile in {@link AccountUsageRow.windows}. */
export interface AccountUsageWindow {
  /** `session` (the 5-hour window), `week` (all models), or `model` (one model's weekly limit). */
  readonly key: UsageWindowKey;
  /** `Session`, `Week`, or the model's name (`Fable`). */
  readonly label: string;
  /** Utilization 0–100. */
  readonly pct: number;
  /** When it resets (ISO), `null` when the CLI did not say. */
  readonly resetsAt: string | null;
  /** `key: 'model'` only: the model's display name. */
  readonly model?: string;
  /** `key: 'model'` only: the time of an older `get_usage` reading the value comes from (as `UsageWindow.asOf`). */
  readonly asOf?: string;
}

/** Additive (D62 P7): one usage window of another CLI (`SystemInfo.cliUsage`). */
export interface CliUsageWindow {
  readonly provider: CliProviderId;
  /** The footer row's label: `Codex 5h`, `Codex week`. */
  readonly label: string;
  /** Utilization 0–100. */
  readonly pct: number;
  /** When it resets (ISO), `null` when the CLI did not say. */
  readonly resetsAt: string | null;
  /**
   * Additive (D66): which window it is: `session` (5 hours or less), `week` (longer),
   * `model` when the CLI did not say how long it is. The footer grid's bars.
   */
  readonly key?: UsageWindowKey;
}

/** A Max usage window (M9.2): `get_usage` `rate_limits.five_hour` / `seven_day`. */
export type UsageWindowName = 'five_hour' | 'seven_day';

/** Additive (D17): what a {@link UsageWindow} is: the 5-hour session, the weekly limit (all models), or one model's weekly limit. */
export type UsageWindowKey = 'session' | 'week' | 'model';

/** Additive (D17, `docs/usage.md`): one usage window known now (`SystemInfo.usageWindows`). */
export interface UsageWindow {
  readonly key: UsageWindowKey;
  /** The footer row's label: `Session`, `Week`, or the model's name (`Fable`). */
  readonly label: string;
  /** Utilization 0–100. */
  readonly pct: number;
  /** When the window resets (ISO 8601 UTC). */
  readonly resetsAt: string;
  /** `key: 'model'` only: the model's display name as the CLI sends it. */
  readonly model?: string;
  /**
   * `key: 'model'` only, additive: when the value comes from a `get_usage` reading
   * older than `MODEL_WINDOW_MAX_AGE_MS`, that reading's time (ISO 8601); the footer
   * shows `as of <age>` instead of the reset (developer ruling 2026-09-28: keep the
   * last value, marked old). Absent while the reading is fresh.
   */
  readonly asOf?: string;
}

/** Additive (D17): the window a {@link UsageWarning} is about; `model` = a model-scoped weekly limit named by `UsageWarning.model`. */
export type UsageWarningWindow = UsageWindowName | 'model';

/**
 * Additive (M9.2): a usage warning. It fires once when a window reaches the
 * Settings threshold and stays in force until that window resets ("just warn":
 * nothing is paused). The UI shows it as a toast once per window and reset.
 */
export interface UsageWarning {
  readonly window: UsageWarningWindow;
  /** Additive (D17): `window: 'model'` only, the model's display name (`Fable`). */
  readonly model?: string;
  /** The window's utilization when the warning fired (0–100). */
  readonly pct: number;
  /** The threshold it reached (Settings `usage.warnAtPct`, default 90). */
  readonly threshold: number;
  /** When the window resets (ISO); the warning is in force until then. */
  readonly resetsAt: string;
  readonly firedAt: string;
}

/**
 * Additive (D14): why a path cannot be a saved folder (`docs/folders.md` → *Kinds*).
 * - `not-absolute`: the path is not absolute (`~` counts as the home folder);
 * - `missing`: nothing is there;
 * - `not-a-folder`: a file;
 * - `git-worktree`: `.git` is a file (a linked worktree or a submodule): add its main checkout instead;
 * - `unsupported`: neither a git main checkout nor a folder with an `AGENTS.md` (before D59; since D59
 *   such a folder is a `plain` folder and this is no longer answered).
 */
export type FolderProblem = 'not-absolute' | 'missing' | 'not-a-folder' | 'git-worktree' | 'unsupported';

/**
 * Additive (D14): what a folder is, checked live on disk (`GET /api/folders/check`,
 * and each saved {@link Folder}'s `check`). The UI builds the check line from it:
 * `✓ AGENTS.md (Workspace Router) · 38 solutions`, `✓ git repo · single solution`,
 * or the problem.
 */
export interface FolderCheck {
  /** The path checked: absolute with `~` expanded (as typed when it is not absolute). */
  readonly path: string;
  /** The folder resolved on disk (realpath); `null` when there is nothing there. */
  readonly canonicalPath: string | null;
  /** A folder exists at {@link path}. */
  readonly exists: boolean;
  /** `repo` = a git main checkout; `workspace` = a folder with a router `AGENTS.md` that is not a main checkout; D59: `plain` = any other folder (Simple sessions only); `null` = refused ({@link problem}). */
  readonly kind: FolderKind | null;
  /** Workspace: `<path>/AGENTS.md`'s first `# ` heading and its line count; `null` otherwise. */
  readonly router: { readonly title: string | null; readonly lines: number } | null;
  /** Workspace: how many solutions its scan lists (every group of `GET /api/solutions`); repo: 1; D59 plain: 0; `null` when refused or the scan failed. */
  readonly solutionCount: number | null;
  /** Repo: its name (the folder name), which is its one solution; `null` otherwise. */
  readonly repoName: string | null;
  /** Why it cannot be a folder; `null` for a workspace, a repo or (D59) a plain folder. */
  readonly problem: FolderProblem | null;
  /** The problem in words (`no AGENTS.md here and not a git repository`); empty when there is none. */
  readonly message: string;
}

/**
 * Additive (D14): a saved folder (`GET /api/folders`, Settings → Folders, the
 * New-session form's Folder row): a workspace or a git repo sessions start in;
 * D59: or a plain folder (neither), which only Simple sessions start in.
 */
export interface Folder {
  readonly id: string;
  /** Absolute path as it was added (`~` expanded). */
  readonly path: string;
  /** The folder resolved on disk when it was added or last used (realpath); unique among saved folders. */
  readonly canonicalPath: string;
  /**
   * Its last path segment (for a repo: the repo's name, its one solution). D18: the
   * folder's own name, unchanged by a custom name; worktrees are named after it
   * (`<repo>-wt-<session>`).
   */
  readonly name: string;
  /**
   * Additive (D18): the folder's custom name (trimmed, at most 40 characters,
   * unique among saved folders ignoring case); `null` when it has none.
   */
  readonly label: string | null;
  /** Additive (D18): what the UI shows for the folder: {@link label}, else {@link name}. */
  readonly displayName: string;
  /** What it was when added (sessions use this); {@link check} says what it is now. */
  readonly kind: FolderKind;
  /** Sessions, scans and schedules use it when no folder is named. Exactly one saved folder is the default. */
  readonly isDefault: boolean;
  readonly addedAt: string;
  /** When a session last started in it; `null` before the first. */
  readonly lastUsedAt: string | null;
  /** The live check of {@link path}. */
  readonly check: FolderCheck;
  /**
   * Additive (D169): the profile (D165) the folder is bound to, `null` = shared. Only its own
   * profile ever gets a bound folder (the others do not see it); absent from an older server.
   */
  readonly userProfileId?: string | null;
}

/**
 * D169 · `GET /api/folders/{id}/user-profile/preview?to=<profile>`: the agents of other profiles
 * that work in the folder and move to `to` when it is bound (open and archived).
 */
export interface FolderBindPreview {
  readonly folderId: string;
  readonly to: string;
  readonly agents: ReadonlyArray<{ readonly sessionId: string; readonly title: string; readonly userProfileId: string; readonly closed: boolean }>;
  /** Schedules of other profiles that start their runs in the folder (they move to `to` too). */
  readonly schedules: ReadonlyArray<{ readonly id: string; readonly name: string; readonly userProfileId: string }>;
}

/** Additive (D14): `POST /api/folders` body. `path` is absolute, or `~/…`. */
export interface AddFolderRequest {
  readonly path: string;
  /**
   * Additive (D18): an optional custom name (trimmed; empty or omitted = none).
   * For a folder saved already, a non-empty name renames it.
   */
  readonly label?: string | null;
}

/**
 * Additive (D18): `PUT /api/folders/{id}/label` body (Rename in Settings →
 * Folders). `null` or an empty string removes the custom name.
 */
export interface RenameFolderRequest {
  readonly label: string | null;
}

/** Additive (D14): the `409` body of `DELETE /api/folders/{id}` while schedules still start their runs in the folder. */
export interface FolderInUse {
  readonly error: 'folder-in-use';
  readonly message: string;
  /** The schedules' names. */
  readonly schedules: readonly string[];
}

/** Additive (M5.3; D14): `GET /api/setup`, the first-run wizard's state (`docs/setup.md`). */
export interface SetupState {
  /** When the wizard was finished; `null` = setup not done. */
  readonly completedAt: string | null;
  /** Open the wizard when the UI loads: setup not done and `SWITCHBOARD_SETUP_WIZARD` is not `off`. */
  readonly autoOpen: boolean;
  /**
   * D14: the saved folders (as `GET /api/folders`, the default first). Empty = the
   * wizard's "Add your first folder" step has nothing yet; the step is skippable.
   */
  readonly folders: readonly Folder[];
  /** The usage warning threshold (M8.2's `usage.warnAtPct`, default 90). */
  readonly warnAtPct: number;
}

/** Additive (M5.3): `GET /api/setup/folders`, one folder's subfolders for Browse… (the wizard, Settings → Folders → Add…, the New-session form). */
export interface FolderListing {
  readonly path: string;
  /** `null` at the top of the file system. */
  readonly parent: string | null;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
}

/** `/hub` event names and payloads (contract, locked). */
export interface HubEvents {
  readonly sessionUpdated: Session;
  readonly event: { readonly sessionId: string; readonly event: SessionEvent };
  readonly questionBatch: { readonly sessionId: string; readonly batchId: string; readonly questions: readonly Question[] };
  readonly inboxChanged: { readonly count: number };
  readonly worktreeRemovable: Worktree;
  readonly scheduleRun: { readonly scheduleId: string; readonly result: ScheduleRunResult };
  readonly system: SystemInfo;
  /** Additive (D19): a session's live activity changed (at most one per second per session; `null` = the turn ended; D30: and no background task is pending). */
  readonly activity: { readonly sessionId: string; readonly activity: SessionActivity | null };
  /**
   * Additive (D52 ruling D52-peer-edits-live): a schedule changed: saved (created or
   * edited), paused, resumed, deleted, or its run state changed (with every
   * `scheduleRun`). Forwarded between peers (a peer's with its remote id), so a
   * schedule edited on one machine shows on the other at once.
   */
  readonly schedulesChanged: { readonly scheduleId: string; readonly change: ScheduleChange };
  /**
   * Additive (D54): the sidebar's pins and folders changed (any `/api/sidebar*`
   * write, in any tab); the payload is the whole new layout. This machine's
   * only: never forwarded between peers.
   */
  readonly sidebarLayoutChanged: SidebarLayout;
  /**
   * Additive (D55): the updater's state changed (a check started or ended, an
   * update's progress, a dismissed banner); the payload is the whole
   * `GET /api/updates` answer. This machine's only: never forwarded between peers.
   */
  readonly updateChanged: UpdateStatus;
  /**
   * Additive (fix · peer reconnects): a paired machine's connection changed
   * (state, an attempt started or failed, the next try scheduled), or it was
   * paired, renamed or removed; the payload is that machine as `GET
   * /api/machines` lists it (`removed: true` once removed). This machine's only:
   * never forwarded between peers.
   */
  readonly machineState: MachineStateEvent;
  /**
   * Additive (D68): a session's todo list changed (added, edited, ticked,
   * reordered, removed, done items cleared or removed an hour after done), by
   * the developer or the agent. The UI reloads the list. Forwarded between peers
   * (a peer's with its remote session id).
   */
  readonly todosChanged: TodosChanged;
  /**
   * Additive (D89): a session's artifact was saved (created or a new version) or
   * deleted, by its agent or the developer. The Artifacts tab, the Artifacts page
   * and the sidebar count reload. Forwarded between peers (a peer's with its remote
   * session id).
   */
  readonly artifactsChanged: ArtifactsChanged;
  /**
   * Additive (D87, `docs/devices.md`): a push-worthy happening (a permission
   * request, a question batch, a finished turn, a session error,
   * another Inbox item; this machine's and the paired machines'), the same one the
   * devices' web push carries. A paired device's open pages show it as a toast
   * (a device with Switchboard open in front gets no system notification). This
   * machine's only: never forwarded between peers.
   */
  readonly notice: DeviceNotice;
  /**
   * Additive (D88, `docs/chat.md` → *Drafts*): a session's draft was saved or
   * cleared (any device, any page); other pages showing that field read the
   * session's drafts again (a field being typed in waits until it loses focus).
   * Forwarded between peers (a peer's with its remote session id).
   */
  readonly draftChanged: DraftChanged;
  /**
   * Plans (D99) hook. Additive (`docs/plans.md`): a plan changed (created, edited, an item added or removed,
   * an edge, started / paused / resumed / cancelled, an item's state, done; deleted: `state`
   * `null`). The Plans page reloads that plan. Forwarded between peers (a peer's with its remote
   * plan id).
   */
  readonly planChanged: PlanChanged;
  /** Team (D100) hook: something of the team changed (`docs/team.md`; the page reads `GET /api/team` again). */
  readonly teamChanged: TeamChanged;
  /** Project memory (D107) hook: a folder's memory changed (`scope`), or the switch / the settings (`null`); the Memory page reads again. */
  readonly memoryChanged: MemoryChanged;
  /**
   * Additive (D109, `docs/ci.md`): a session's pull-request status changed (checks, review,
   * ready to merge, merged, the failure attempts); the session header's PR chip reads
   * `GET /api/sessions/{id}/ci` again. Forwarded between peers (a peer's with its remote session id).
   */
  readonly ciChanged: CiChanged;
  /**
   * Additive (D125, `docs/power.md`): this machine's power reading changed (a
   * sample said something new; at most every 30 s while someone listens).
   * Forwarded between peers: the receiving machine keeps it as that machine's
   * `Machine.power` (published with `machineState`) and never republishes it.
   */
  readonly machinePower: PowerStatus;
  /**
   * Additive (D140, `docs/updates.md` → *Remote updates*): this machine's update
   * state in short (version, the newest release, the progress), published with
   * every `updateChanged`. Forwarded between peers: the receiving machine keeps it
   * as that machine's `Machine.update` (published with `machineState`) and never
   * republishes it. The local UI uses `updateChanged`.
   */
  readonly machineUpdate: MachineUpdate;
  /**
   * Additive (D162, `docs/peers.md` → *A paired computer's CPU and RAM*): this machine's
   * CPU and memory, written on each peer stream when it opens and at every keepalive
   * (~10 s); never published on the local bus. The receiving machine keeps it as that
   * machine's `Machine.stats` (published with `machineState`) and never republishes it.
   */
  readonly machineStats: MachineStats;
  /**
   * Additive (D138, `docs/accounts.md` → *Choosing the account*): the overall account choice
   * or a Project's accounts changed (the pill's picker, Settings and the Projects page read
   * again). This machine's only: never forwarded between peers.
   */
  readonly accountChoiceChanged: AccountChoiceChanged;
  /**
   * Additive (D154, `docs/peers.md` → *Following a move (D154)*): a move (a take-over this
   * machine's runner drives) started, changed step, ended, or was dismissed / dropped after
   * the retention (`removed`). Forwarded between peers: the receiving machine reads the
   * peer's moves again and republishes it with the move's remote id.
   */
  readonly movesChanged: MovesChanged;
  /**
   * Additive (D165, `docs/profiles.md`): the profiles changed (added, renamed, recoloured, a password set or
   * removed, deleted; here or by a paired computer's sync). The switcher and Settings → Profiles read again.
   * Never a hash. This machine's only: never forwarded between peers.
   */
  readonly userProfilesChanged: { readonly profiles: readonly UserProfile[] };
  /**
   * Additive (D185, `docs/plans.md` → *Jira import and status sync*): a Jira import's progress, for
   * the form that asked with its `progressId` (reading, creating step N of M, the statuses, finishing,
   * done or failed). This machine's only: never forwarded between peers.
   */
  readonly planImportProgress: JiraImportProgress;
}

/** D185: one step of a Jira import's progress (`planImportProgress`). */
export interface JiraImportProgress {
  /** The `progressId` the import form sent. */
  readonly id: string;
  readonly step: 'reading' | 'creating' | 'statuses' | 'finishing' | 'done' | 'failed';
  /** Items made so far (`creating`), else the count the step covers. */
  readonly done: number;
  readonly total: number;
  /** Why it failed (`failed`). */
  readonly message?: string;
}

/** D68: the `todosChanged` payload. */
export interface TodosChanged {
  readonly sessionId: string;
  readonly openCount: number;
  readonly doneCount: number;
}

/** D52: what happened to a schedule (`schedulesChanged`). */
export type ScheduleChange = 'saved' | 'paused' | 'resumed' | 'deleted' | 'run';

/** A `/hub` event name. */
export type HubEventName = keyof HubEvents;

/** Every `/hub` event name (contract). */
export const HUB_EVENT_NAMES: readonly HubEventName[] = [
  'sessionUpdated',
  'event',
  'questionBatch',
  'inboxChanged',
  'worktreeRemovable',
  'scheduleRun',
  'system',
  'activity',
  'schedulesChanged',
  'sidebarLayoutChanged',
  'updateChanged',
  'machineState',
  'todosChanged',
  'artifactsChanged',
  'notice',
  'draftChanged',
  // Plans (D99) hook.
  'planChanged',
  // Team (D100) hook.
  'teamChanged',
  // Project memory (D107) hook.
  'memoryChanged',
  // D109.
  'ciChanged',
  // D125.
  'machinePower',
  // D140.
  'machineUpdate',
  // D162.
  'machineStats',
  // D138.
  'accountChoiceChanged',
  // D154.
  'movesChanged',
  // D165.
  'userProfilesChanged',
  // D185.
  'planImportProgress',
];

/** Body of a route that exists but whose backlog item has not landed yet (HTTP 501). */
export interface NotImplementedBody {
  readonly error: 'not-implemented';
  /** The backlog item that implements the route (`docs/lanes.md`). */
  readonly item: string;
}

/**
 * Additive (D62, `docs/providers.md`): one CLI in Settings → CLIs, the
 * New-session forms' CLI row and the sidebar's CLI switcher
 * (`GET /api/clis`).
 */
export interface CliInfo {
  readonly provider: CliProviderId;
  /** `Claude Code`, `Codex CLI`, `OpenCode`. */
  readonly label: string;
  /** The argv prefix sessions spawn (masked nothing: a path or a command name). */
  readonly command: readonly string[];
  /** Where {@link command} comes from: Settings → CLIs, the environment (`SWITCHBOARD_<X>_BIN`), or the bare default name. */
  readonly commandSource: 'settings' | 'env' | 'default';
  /** The environment variable that sets it. */
  readonly envVar: string;
  /** The resolved executable (the PATH lookup of a bare name), when found. */
  readonly path: string | null;
  /** `<cli> --version` exited 0. */
  readonly installed: boolean;
  /** Its first line, as printed (`codex-cli 0.159.3`, `1.18.34`, `2.1.285 (Claude Code)`). */
  readonly version: string | null;
  /** The CLI's own sign-in check: `true` / `false`, `null` when it cannot tell (OpenCode with no stored credentials may use a local model). */
  readonly signedIn: boolean | null;
  /** What the sign-in check said, in one line (`Logged in using ChatGPT`, `2 credentials`). */
  readonly account: string | null;
  /** This Switchboard can start sessions on it (it has an adapter). */
  readonly supported: boolean;
  /** It can be chosen for a session now. */
  readonly available: boolean;
  /** Why not, when {@link available} is `false` (shown next to the disabled choice). */
  readonly reason: string | null;
  /** The models its CLI reported last (a session's `initialize`, a Settings check), `null` while unknown. */
  readonly models: readonly SessionModelOption[] | null;
  /** When it was checked (ISO). */
  readonly checkedAt: string;
  /** Install and sign-in help (links and commands; Switchboard never installs a CLI). */
  readonly install: { readonly docs: string; readonly commands: readonly string[]; readonly signIn: string };
}

/** Additive (D62): `GET /api/clis`. */
export interface CliOverview {
  /** The CLI new sessions start on (the sidebar's switcher; settings row `cli.default`). */
  readonly default: CliProviderId;
  readonly clis: readonly CliInfo[];
}

/** Additive (D62 P5): body of `POST /api/sessions/{id}/provider`. */
export interface ProviderSwitchInput {
  readonly provider: CliProviderId;
}

/** Additive (D62 P5): the answer of `POST /api/sessions/{id}/provider`: the session with its switch started. */
export interface ProviderSwitchResult {
  readonly session: Session;
  readonly switchId: string;
}

/** Additive (D62 P7, `docs/providers.md` → *MCP*): one MCP server of Codex CLI or OpenCode (`GET /api/mcp/cli/{provider}`). */
export interface CliMcpServer {
  readonly name: string;
  /** `stdio` (a command) or `http` (a URL). */
  readonly transport: 'stdio' | 'http';
  /** The command and its arguments, or the URL, secrets masked. */
  readonly target: string;
  /** Environment variable names (never their values). */
  readonly envNames: readonly string[];
  /** `false` when the CLI's config disables it. */
  readonly enabled: boolean;
  /** What the CLI said about it (`connected`, `auth: …`), when it says something. */
  readonly status: string | null;
}

/** Additive (D62 P7): `GET /api/mcp/cli/{provider}`. */
export interface CliMcpView {
  readonly provider: CliProviderId;
  /** The CLI can be asked (installed and supported); else {@link reason}. */
  readonly available: boolean;
  readonly reason: string | null;
  readonly servers: readonly CliMcpServer[];
  /** Add / Remove work through the CLI (Codex: `codex mcp add|remove`); else {@link editReason}. */
  readonly canEdit: boolean;
  readonly editReason: string | null;
  /** The command that listed them (shown on the page). */
  readonly command: string;
}

/** Additive (D62 P7): body of `POST /api/mcp/cli/{provider}/servers` (Codex): a stdio command or a URL. */
export interface CliMcpServerInput {
  readonly name: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly url?: string;
}


/** Additive (D63): `GET /api/accounts` (`?refresh=1` runs each CLI's status command again). */
export interface AccountsOverview {
  readonly profiles: readonly AccountProfile[];
  readonly settings: AccountSettings;
  /**
   * Additive (D98, `docs/accounts.md` → *Shared across paired machines*): the
   * accounts of the connected paired machines that are not on this machine (the
   * same identity on several of them merged), with the machines they are on.
   * Omitted when there are none, and in the answer to a paired machine.
   */
  readonly others?: readonly PeerOnlyAccount[];  /**
   * Additive (D142, `docs/accounts.md` → *One account here, more on a paired machine*): per CLI
   * where this machine has a single usable account and a paired machine has more (Settings ›
   * Accounts' line under the CLI, with "Add it here"). Omitted when there are none. Also in the
   * answer to a paired machine (it is this machine's own fact).
   */
  readonly hints?: readonly AccountHintView[];
}

/** Additive (D138): `Session.accountChoice`. */
export interface SessionAccountChoice {
  readonly source: AccountChoiceSource;
  /** The preferred account (`pinned`: the one it is pinned to); absent = automatic. */
  readonly profileId?: string;
  /** The Project whose account it is (`source: project`). */
  readonly project?: { readonly id: string; readonly title: string };
}

/**
 * Additive (D138): `POST /api/accounts/choice/preview` → what choosing an account would move
 * (the confirm: "Move 5 agents to B? 1 running turn will be interrupted.").
 */
export interface AccountChoicePreview {
  readonly cli: CliProviderId;
  /** The account the sessions would move to (`null` = Automatic: nothing moves). */
  readonly profileId: string | null;
  readonly profileName: string | null;
  /** Live sessions that would move, and how many of them have a running turn. */
  readonly move: number;
  readonly running: number;
  /** Left where they are: pinned, on a Project with its own account (overall only), already on it. */
  readonly skipped: { readonly pinned: number; readonly project: number; readonly already: number };
  readonly sessionIds: readonly string[];
  /** The confirm's text, `null` when nothing moves. */
  readonly confirm: string | null;
}

/** Additive (D138): `PUT /api/accounts/choice` → the settings and how many sessions are being moved. */
export interface AccountChoiceResult {
  readonly settings: AccountSettings;
  readonly moving: number;
  readonly running: number;
}

/** Additive (D138): the `accountChoiceChanged` hub event: the overall choice of a CLI, or a Project's accounts, changed. */
export interface AccountChoiceChanged {
  /** The CLI of an overall choice; `null` for a Project's. */
  readonly cli: CliProviderId | null;
  readonly profileId: string | null;
  readonly planId: string | null;
  /** Sessions being moved. */
  readonly moving: number;
}

/** Additive (D63): body of `POST /api/accounts/profiles`. */
export interface NewProfileInput {
  readonly cli: CliProviderId;
  readonly name: string;
  /** Use the Default's settings / instructions / MCP config (default `true`). */
  readonly shareSettings?: boolean;
  /** D192 (`docs/accounts.md` → *Accounts bound to a profile*): bind the new account to this Switchboard profile (absent/`null` = Everyone); admins only (403 `admin-only`). */
  readonly userProfileId?: string | null;
}

/** Additive (D63): body of `POST /api/sessions/{id}/account`: switch the session to another profile of its CLI. */
export interface AccountSwitchInput {
  readonly profileId: string;
}

/** Additive (D63): body of `PUT /api/sessions/{id}/profile-pin`. */
export interface ProfilePinInput {
  readonly pinned: boolean;
}

/**
 * D68 (`docs/todos.md`): an item's state. D75: `in_progress` between open and done
 * (several items may be in progress at once; they keep their place in the priority order).
 * D102: D76's `review` state is gone (review cards were removed): an item run in its own session
 * goes straight to done; a stored `review` (an older install, a peer) reads as done.
 */
export type TodoState = 'open' | 'in_progress' | 'done';

/**
 * D75: how an item went in progress: `start` = the developer's ▶ Start (which sends the
 * start message), `agent` = the agent's `todo_start`, `developer` = ⋯ → Mark in progress.
 * Only `start` and `agent` arm the finish reminder. D76: `run` = ▸ Run in new session (the run
 * session's agent is the one reminded).
 */
export type TodoStartSource = 'start' | 'agent' | 'developer' | 'run';

/** D68: who added an item: the developer (the UI) or the session's agent (the `switchboard` MCP tools). */
export type TodoAuthor = 'developer' | 'agent';

/**
 * D81: how a quickly captured item came in: `palette` = ⌘K `todo <text>` / Add todo…,
 * `selection` = a chat selection's "Add to todo", `share` = the phone's share sheet (D73's
 * app as a Web Share Target).
 */
export type TodoCaptureSource = 'palette' | 'selection' | 'share';

/**
 * D70 (`docs/todos.md` → *Priority and estimate*): an item's priority. Open items
 * sort by it (urgent first), their manual order within a level.
 */
export type TodoPriority = 'urgent' | 'high' | 'medium' | 'low';

/** D68: one item of a session's todo list. */
export interface SessionTodo {
  readonly id: string;
  /** The session it belongs to (a peer's carries its remote id). */
  readonly sessionId: string;
  /** D69: one short line, 1–120 characters. */
  readonly title: string;
  /** D69: for the developer: plain, brief Markdown; `null` when there is none. */
  readonly description: string | null;
  /**
   * D69: the handover plan for an AI agent (context, files, steps, acceptance criteria), Markdown.
   * D70: never empty: `No plan` (or `No plan: <reason>`) when there is nothing to plan; an
   * older peer's item without one reads as `No plan`.
   */
  readonly plan: string;
  /** D70: urgent / high / medium / low (an older peer's item reads as `medium`). */
  readonly priority: TodoPriority;
  /** D70: how long an AI agent would take to do it (development time), whole minutes 1–10,080; `null` = not estimated. */
  readonly estimateMinutes: number | null;
  /** D68 name of {@link title}, kept for a peer still on 1.7.0 (D48): always equal to `title`. */
  readonly text: string;
  readonly state: TodoState;
  readonly addedBy: TodoAuthor;
  /** Order within the session, 0 first (open and done items share one order). */
  readonly position: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** When it was marked done; `null` while open. */
  readonly doneAt: string | null;
  /** When a done item is removed by itself (`doneAt` + 1 hour); `null` while open. */
  readonly removeAt: string | null;
  /** D75: when it went in progress (kept while done; `null` while open, and from an older peer). */
  readonly startedAt?: string | null;
  /** D75: how it went in progress ({@link TodoStartSource}); `null` like {@link startedAt}. */
  readonly startedBy?: TodoStartSource | null;
  /**
   * D76 (additive): the session ▸ Run in new session started for it (on the same machine: a
   * peer's carries its remote id); kept after the run, `null` = never run.
   */
  readonly runSessionId?: string | null;
  /** D76: `active` (its run session works on it) or `discarded` (an older install's discarded review; the link is history); `null` = never run. */
  readonly runState?: TodoRunState | null;
  /** D78 (additive): when it first went in progress; `null` = never. */
  readonly startedFirstAt?: string | null;
  /** D78: the time it spent in progress (ms; time back in open does not count); `null` = never started. */
  readonly actualMs?: number | null;
  /** D78: the tokens of the turns that worked on it (approximate, `docs/todos.md` → *Actual vs. estimate*); `null` = none known. */
  readonly actualTokens?: number | null;
  /**
   * D147 (additive): its working time so far (ms): the time its agent's session was working while
   * it was in progress, split equally among that session's items in progress (`docs/todos.md` →
   * *Actual vs. estimate*). What its "took" shows and calibration uses; {@link actualMs} is its
   * open time. `null` = no working clock (finished before D147: open time only); absent from an older peer.
   */
  readonly workingMs?: number | null;
  /**
   * D147 (additive): while its clock runs (in progress, its working session working), when the
   * current span began; `null` otherwise. Its live working time is {@link workingMs} + (now −
   * `workingSince`) ÷ {@link workingShare}.
   */
  readonly workingSince?: string | null;
  /** D147 (additive): how many items share the running span (the session's items in progress); `null` with no span. */
  readonly workingShare?: number | null;
  /** D81 (additive): a captured item still waits for its agent to fill in its description, plan, priority and estimate; absent from an older peer. */
  readonly needsEnrichment?: boolean;
  /** D81 (additive): how it was captured ({@link TodoCaptureSource}); `null` for an item added any other way. */
  readonly capturedFrom?: TodoCaptureSource | null;
  /**
   * D167 (additive, `docs/todos.md` → *Self-correcting estimates*): the item's estimate as this
   * computer's learned history corrects it (a not-done item with an estimate); `null` / absent =
   * none (no estimate, done, or an older peer). `basis: 'none'` = not enough history yet: the estimate stands.
   */
  readonly likely?: { readonly minutes: number; readonly factor: number; readonly basis: 'folder' | 'global' | 'model' | 'none'; readonly sampleSize: number } | null;
}

/** D76: an item's run ({@link SessionTodo.runState}). */
export type TodoRunState = 'active' | 'discarded';

/** D76: a run session's link to the item it works on (`Session.todoLink`). */
export interface TodoLink {
  /** The session whose list holds the item (a peer's carries its remote id). */
  readonly sourceSessionId: string;
  readonly todoId: string;
  /**
   * Additive (D130): the sidebar subfolder the run goes into instead of next to its source (a plan's
   * runs' subfolder, chosen at its Start): the folder's id in the layout of the machine that owns the
   * run, and its name (a paired machine without that folder finds or makes one so named next to the
   * source). Absent / `null` = next to the source (`docs/sidebar.md` → *Where runs appear*).
   */
  readonly sidebarFolder?: { readonly id: string; readonly name: string } | null;
}

/** D76: the answer of `POST /api/sessions/{id}/todos/{todoId}/run` (201). */
export interface TodoRunResult {
  /** The new run session. */
  readonly session: Session;
  /** The source session's list (the item in progress, with its `runSessionId`). */
  readonly list: SessionTodoList;
  /** Why the run has no worktree (the source is not in a git repository), `null` when it has one. */
  readonly note: string | null;
  /**
   * Additive (D82 wired into D76): the *Model by task* rule that routed the run
   * (`Routed by rule: low ≤30 min → Sonnet`), `null` = the source's settings; absent from an older peer.
   */
  readonly routing?: string | null;
}

/** D78: one session's actual vs. estimate of its completed items (`TodoGroup.actuals`). */
export interface TodoActualsTotal {
  /** Completed (done) items with recorded actuals. */
  readonly count: number;
  /** How many of them had an estimate (the comparison uses only those). */
  readonly estimated: number;
  /** Their estimates (minutes). */
  readonly estimateMinutes: number;
  /** The actual time of the estimated ones (ms): D147, their open time. */
  readonly estimatedActualMs: number;
  /** The actual time of all of them (ms): D147, their open time. */
  readonly actualMs: number;
  /** Their tokens (approximate). */
  readonly tokens: number;
  /**
   * D147 (additive): the items with a working time (the rest finished before D147: open time
   * only); absent from an older peer.
   */
  readonly working?: TodoWorkingTotal;
}

/** D147: the working-time part of {@link TodoActualsTotal}. */
export interface TodoWorkingTotal {
  /** Completed items with a working time. */
  readonly count: number;
  /** Their working time (ms). */
  readonly ms: number;
  /** Their open time (ms). */
  readonly openMs: number;
  /** How many of them had an estimate. */
  readonly estimated: number;
  /** Those estimates (minutes). */
  readonly estimateMinutes: number;
  /** The working time of the estimated ones (ms). */
  readonly estimatedMs: number;
  /** The open time of the estimated ones (ms). */
  readonly estimatedOpenMs: number;
}

/** D68: `GET /api/sessions/{id}/todos` and the answer of every write under it: the whole list in order. */
export interface SessionTodoList {
  readonly sessionId: string;
  readonly todos: readonly SessionTodo[];
  /** Items not done yet: D75, open and in progress together (the sidebar's ☐ count). */
  readonly openCount: number;
  readonly doneCount: number;
  /** D75 (additive): the items in progress (part of {@link openCount}); absent from an older peer. */
  readonly inProgressCount?: number;
}

/** D68: one session's group on the Todos page (`GET /api/todos`): its open items, and its done ones (still shown until removed). */
export interface TodoGroup {
  readonly sessionId: string;
  /** The session's display title (its title, else its name). */
  readonly title: string;
  readonly solutions: readonly string[];
  readonly folderPath: string | null;
  /** `null` = this machine's session; a peer's carries its machine (D48). */
  readonly machine: SessionMachine | null;
  readonly lastActivityAt: string | null;
  readonly todos: readonly SessionTodo[];
  /** D78 (additive): the session's completed items' actual vs. estimate (also the ones removed after their done hour); absent from an older peer. */
  readonly actuals?: TodoActualsTotal | null;
}

/**
 * D68 / D69 / D70: body of `POST /api/sessions/{id}/todos` (and the agent's `POST /agent/v1/todos`):
 * `title` (or its D68 alias `text`), optional `description`, the `plan` (D70: an absent or
 * blank one is stored as `No plan`, so an older client still adds), `priority` (absent =
 * `medium`) and `estimateMinutes` (absent = not estimated).
 */
export interface NewTodoInput {
  readonly title?: string;
  /** D68 alias of `title` (a 1.7.0 client); `title` wins when both are given. */
  readonly text?: string;
  readonly description?: string | null;
  readonly plan?: string | null;
  readonly priority?: TodoPriority;
  readonly estimateMinutes?: number | null;
}

/**
 * D68 / D69 / D70: body of `PUT /api/sessions/{id}/todos/{todoId}`: a new title (or `text`),
 * description (`''` or `null` removes it), plan, priority, estimate, and / or tick (`done`) / untick (`open`).
 */
export interface TodoPatchInput {
  readonly title?: string;
  /** D68 alias of `title`. */
  readonly text?: string;
  readonly description?: string | null;
  /** D70: a new plan; it cannot be emptied (422): write `No plan: <reason>` instead. */
  readonly plan?: string;
  readonly priority?: TodoPriority;
  /** D70: `null` removes the estimate. */
  readonly estimateMinutes?: number | null;
  /**
   * Tick (`done`), untick (`open`); D75: `in_progress` (⋯ → Mark in progress; the agent's `todo_start`).
   */
  readonly state?: TodoState;
}

/** D69 / D70: an item's fields as the UI's form gives them (`null` = none). */
export interface TodoFieldsInput {
  readonly title: string;
  readonly description: string | null;
  readonly plan: string;
  readonly priority: TodoPriority;
  readonly estimateMinutes: number | null;
}

/**
 * D81: body of `POST /api/sessions/{id}/todos/capture`: a quick capture. `title` (1–120
 * characters, one line), an optional `note` (the item's description, Markdown, at most
 * 4,000 characters) and `from` (how it was captured). The item is stored with plan `No plan`,
 * priority medium and no estimate, and (Settings → Sessions → *Let the agent fill in captured
 * todos*, default on) marked as waiting for its agent to fill it in.
 */
export interface CaptureTodoInput {
  readonly title: string;
  readonly note?: string | null;
  readonly from: TodoCaptureSource;
}

/** D68: body of `PUT /api/sessions/{id}/todos/order`: every item id of the session, in the new order. */
export interface TodoOrderInput {
  readonly ids: readonly string[];
}

// ── D127: the processes a session leaves running (docs/processes.md) ──────

/** D127: what a session's process is (`classifyProcess`). */
export type SessionProcessKind = 'build-server' | 'test-host' | 'dev-server' | 'other';

/** D127: one process a session's agent started that still runs (not the CLI itself, not its own helpers). */
export interface SessionProcess {
  readonly pid: number;
  readonly ppid: number;
  /** A short name: `MSBuild node`, `VBCSCompiler`, `testhost`, `node vite`, `dotnet App.dll`. */
  readonly name: string;
  readonly kind: SessionProcessKind;
  /** Resident memory (bytes; the working set on Windows). */
  readonly rssBytes: number;
  /** When it started (ISO). */
  readonly startedAt: string;
  /** CPU % as `ps` reports it (macOS / Linux); `null` on Windows. */
  readonly cpuPct: number | null;
  /** Its command line for display (the home folder as `~`, at most 300 characters). */
  readonly command: string;
  /** Marked Keep: never stopped automatically. */
  readonly keep: boolean;
  /** Who marked it Keep (`null` when not kept). */
  readonly keptBy: 'developer' | 'agent' | null;
  /** The agent's (or the developer's) one-line reason, `null` without one. */
  readonly keepReason: string | null;
}

/** D127: how a session's processes are found: its marker in their environment, its CLI's process tree, or not at all. */
export type ProcessTracking = 'marker' | 'tree' | 'none';

/** D127: `GET /api/sessions/{id}/processes`: a session's leftover processes and when they stop by themselves. */
export interface SessionProcesses {
  readonly sessionId: string;
  /** The session's title (else its name), for the Processes page. */
  readonly title: string;
  readonly processes: readonly SessionProcess[];
  /** The sum of their memory (bytes). */
  readonly rssBytes: number;
  readonly tracking: ProcessTracking;
  /** The session works now (a turn, subagents, a waited-on background task): nothing is stopped automatically. */
  readonly working: boolean;
  readonly closed: boolean;
  /** When the idle stop takes the processes not kept (ISO), `null` when it will not (working, delay off, nothing to stop). */
  readonly stopsAt: string | null;
  /** When they were last sampled (ISO), `null` before the first sample. */
  readonly sampledAt: string | null;
  /** Additive: the paired machine the session runs on (the Processes page, namespaced ids). */
  readonly machine?: SessionMachine;
}

/** D127: `GET /api/processes`: every session's processes (this machine's and, from the UI, each paired machine's). */
export interface ProcessesOverview {
  /** Sessions with at least one process, the most memory first. */
  readonly sessions: readonly SessionProcesses[];
  readonly count: number;
  readonly rssBytes: number;
  /** The idle delay in minutes (Settings → Processes; 0 = off). */
  readonly idleStopMinutes: number;
  readonly sampledAt: string | null;
  /** Paired machines that could not be asked, and why. */
  readonly unavailable?: readonly { readonly machine: SessionMachine; readonly reason: string }[];
}

/** D127: body of `PUT /api/sessions/{id}/processes/{pid}/keep`. */
export interface ProcessKeepInput {
  readonly keep: boolean;
  readonly reason?: string | null;
}

/** D127: `SystemInfo.trackedProcesses`: this machine's tracked processes, for the sidebar footer. */
export interface TrackedProcessTotals {
  readonly count: number;
  readonly rssBytes: number;
}
