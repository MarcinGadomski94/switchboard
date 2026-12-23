import type { MoveCarried, SourceCleanupRecord } from '../../../core/source-cleanup.ts';
import { randomUUID } from 'node:crypto';
import type { SessionModelOption, TodoLink } from '../../../core/api.ts';
import type { SessionBranching } from '../../../core/branching.ts';
import type { CliProviderId } from '../../../core/cli-providers.ts';
import type { ContextState } from '../../../core/context-meter.ts';
import type { TurnWait } from '../../../core/derive/turn-status.ts';
import type { SessionReview } from '../../../core/review.ts';
import type { SessionKind } from '../../../core/chats.ts';
import type { Coordination, FolderKind, Phase, QaStack, SessionMode, SessionOrigin, SessionStatus, WorkType } from '../../../core/model.ts';
import { type CreateInput, type Patch, type RepoContext } from '../context.ts';
import { SessionMemo } from './session-memo.ts';
import { Table, type TableSpec, defined } from '../table.ts';
import { DEFAULT_USER_PROFILE_ID } from '../../../core/user-profiles.ts';
import { currentProfileForCreate } from '../../user-profiles/context.ts';

/** A stored session (ARCHITECTURE data model + the M0 stored fields). */
export interface SessionRecord {
  /** Switchboard's id (the `{id}` of `/api/sessions/{id}`). */
  readonly id: string;
  /** Unique, kebab-case (the API validates the format); the worktree and branch are built from it, so it never changes. */
  readonly name: string;
  /** D22 (0006): the free-text title the UI shows (trimmed, 1–80 characters); `null` = show {@link name}. */
  readonly title: string | null;
  /** The task text the developer typed in the New-session modal. */
  readonly task: string;
  /** The CLI's session id (`--session-id` / `--resume`); never changes. */
  readonly claudeSessionId: string;
  readonly status: SessionStatus;
  readonly workType: WorkType | null;
  readonly mode: SessionMode | null;
  readonly phase: Phase | null;
  readonly coordination: Coordination | null;
  readonly qaStack: QaStack | null;
  readonly qaConfluenceUrl: string | null;
  readonly qaFigmaUrls: string[];
  /** Solutions in scope, in the chosen order. */
  readonly solutions: string[];
  /** NewSession `worktrees` toggle. */
  readonly worktrees: boolean;
  readonly ultracode: boolean;
  /** `false` after "Continue in terminal" until "Attach here". */
  readonly attached: boolean;
  /**
   * Working folder of the claude process (D14): the workspace root for a
   * workspace folder; the repo, or its worktree when the session has one, for a
   * repo folder. Canonical (realpath).
   */
  readonly cwd: string | null;
  /** The saved folder the session started in (D14); `null` once that folder is removed from the list (or before D14 without a saved root). */
  readonly folderId: string | null;
  /** The session's folder, canonical: the workspace root or the repo (D14). Kept when the folder leaves the saved list. */
  readonly root: string | null;
  /**
   * What {@link root} is (D14). D59: `plain` is stored as `root_kind` NULL next to
   * a `root` (0003's CHECK allows only workspace / repo, and `sessions` is not
   * rebuilt; `docs/database.md` → 0022): {@link SessionRepository} maps it both ways.
   */
  readonly rootKind: FolderKind | null;
  /** Where the session came from (0004, D16): started in Switchboard, or moved in from a terminal. */
  readonly origin: SessionOrigin;
  /** D25 (0008): the remote session (`session_<X>`) this one is a local copy of (`--teleport`); `null` otherwise. */
  readonly remoteSource: string | null;
  /** Pid of the live claude process, `null` when none. */
  readonly pid: number | null;
  readonly requestedPermissionMode: string | null;
  /** `system/init.permissionMode` last seen. */
  readonly observedPermissionMode: string | null;
  /** `claude_code_version` from `system/init`. */
  readonly cliVersion: string | null;
  /** Last transcript entry Switchboard has (the Attach sync point). */
  readonly lastTranscriptUuid: string | null;
  /** Set while a Switchboard-initiated stop runs (e.g. `pause`, `detach`, `restart`). */
  readonly stopReason: string | null;
  /** The schedule that started it, if any. */
  readonly scheduleId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastActivityAt: string | null;
  readonly detachedAt: string | null;
  readonly endedAt: string | null;
  /**
   * D24 (0007): what the live process's `initialize` reported as
   * `remote_control_available` (`false` from each spawn until the reply); `null`
   * for a session Switchboard never ran a process for (the demo seed).
   */
  readonly remoteAvailable: boolean | null;
  /** D24: Remote Control is on (a new process reattaches it). */
  readonly remoteEnabled: boolean;
  /** D24: the claude.ai link of the last bridge; kept when Remote is turned off. */
  readonly remoteSessionUrl: string | null;
  /** D24: the last bridge's `cse_…` id (the next `reattach_session_id`); kept when Remote is turned off. */
  readonly remoteBridgeId: string | null;
  /** D31 (0009): the chosen model, `--model` on every spawn; `null` = the CLI's default. */
  readonly model: string | null;
  /** D31: the chosen effort level, `--effort` on every spawn; `null` = the CLI's default. */
  readonly effort: string | null;
  /** D31: the models the session's last claude process reported in its `initialize` reply; `null` until one did. */
  readonly modelOptions: SessionModelOption[] | null;
  /**
   * D33 (0010): when the developer closed the session (ISO); `null` = open. A
   * closed session leaves the sidebar's list and is never resumed by restart
   * recovery; History lists it and Reopen clears this.
   */
  readonly closedAt: string | null;
  /**
   * D38 (0011): the branch the session's worktrees are on (the D32 ticket branch,
   * or `session/{name}` for a scheduled run), stored when it starts with Worktrees
   * on; `null` without worktrees (and before 0011). Worktrees its agent creates on
   * this branch are adopted as the session's (`docs/worktrees.md` → *Adopted worktrees*).
   */
  readonly branch: string | null;
  /**
   * D40 (0012): how the session's task worktrees are branched (the epic, its base,
   * per-repo base overrides, dropped repos), stored when it starts with Worktrees
   * on under the ticket rule; `null` otherwise (and before 0012). Adoption (D38)
   * reads it for the base an agent-created worktree was cut from.
   */
  readonly branching: SessionBranching | null;
  /**
   * D49 (0015): the context window meter's state (`src/core/context-meter.ts`),
   * written by the stream recorder and by terminal-turn imports; `null` until the
   * first reading (and for every session before 0015). Read with `readContextState`.
   */
  readonly context: ContextState | null;
  /**
   * D48 P4 (migration 0017): a hand-started terminal session Switchboard hooked
   * into (`docs/peers.md` → *Hooked terminal sessions*); Switchboard never runs a
   * process for it. `false` for every other session.
   */
  readonly hooked: boolean;
  /** D48 P4: the transcript its hooks reported; `null` when unknown. */
  readonly transcriptPath: string | null;
  /**
   * D62 (0023): the CLI the session's process runs (`claude` for every session
   * from before D62); a mid-session switch changes it (`docs/providers.md`).
   */
  readonly provider: CliProviderId;
  /**
   * D63 (0024): the account profile the session's process runs on (`cli_profiles.id`);
   * `null` = the Default of its CLI. A switch changes it.
   */
  readonly profileId: string | null;
  /** D63: automatic account switching leaves the session on its profile. */
  readonly profilePinned: boolean;
  /**
   * D65 (0025): set on the **source** session once it was taken over to another
   * machine (it is closed and read-only; `docs/peers.md` → *Taking a session over*).
   */
  readonly movedTo: SessionMove | null;
  /** D65 (0025): set on the **new** session: the machine and session it was taken over from. */
  readonly movedFrom: SessionMove | null;
  /** D76 (0032): set on a todo's run session: the source session and the item it works on. */
  readonly todoLink: TodoLink | null;
  /**
   * D83 (0036): set on the **old** session once it was continued in a fresh one (the
   * id of the new session; the old one is closed): "Continued in <new session>".
   */
  readonly continuedTo: string | null;
  /** D83 (0036): set on the **new** session: the session it continues ("Continued from <old session>"). D106: or the chat it continues. */
  readonly continuedFrom: string | null;
  /**
   * D106 (0044): a development session (`session`, every row before 0044) or a chat
   * (`chat`: its own scratch folder, the CLI's read-only / plan mode, listed under CHATS).
   */
  readonly kind: SessionKind;
  /** D106 (0044): the folders a chat may read (canonical, absolute; extra read-only directories of its CLI); `[]` for a session. */
  readonly lookAt: string[];
  /**
   * D152 follow-up (0053): folders outside the session's folder its CLI may work in (canonical,
   * absolute): the repos outside the workspace root a move carried here (`docs/peers.md` →
   * *Repos outside the workspace*). Claude Code gets one `--add-dir` per folder on every spawn.
   * `[]` (or absent in an older literal) = none.
   */
  readonly extraDirs?: string[];
  /**
   * D124 (0047): how its last turn ended when that matters to the developer: the agent's
   * `turn_status` declaration or the text check's detected wait (`src/core/derive/turn-status.ts`);
   * `null` = nothing (cleared when a new turn starts). Read through `effectiveSessionStatus`.
   */
  readonly turnWait: TurnWait | null;
  /**
   * D165 (0055): the user profile the agent belongs to (`docs/profiles.md`). Always set on a record
   * read from the store (`'default'` for every session before 0055); optional only for literals.
   * Not D63's {@link profileId} (the CLI account).
   */
  readonly userProfileId?: string;
  /**
   * D166 (0056): the turns since the last review that changed files, and the event the next turn's
   * edits are read after (`docs/inbox.md` → *To review*); `null` / absent = nothing yet.
   */
  readonly review?: SessionReview | null;
  /**
   * D171 (0058): the D170 terminal running this agent's interactive `claude` while it is in CLI mode
   * (`docs/terminals.md` → *CLI mode*); `null` / absent = chat mode.
   */
  readonly cliTerminalId?: string | null;
}

/** D65: the other end of a take-over (`sessions.moved_to` / `moved_from`). */
export interface SessionMove {
  /** The other machine's own id (the namespace of its remote ids). */
  readonly machineId: string;
  readonly machineName: string;
  /** The session's id on that machine (raw, not a remote id). */
  readonly sessionId: string;
  /** ISO time of the take-over. */
  readonly at: string;
  /** D156: on the source, what the move carried (absent: an older move); never sent to the UI. */
  readonly carried?: MoveCarried;
  /** D156: on the source, the last clean-up after the move (Clean up on this computer…). */
  readonly cleanup?: SourceCleanupRecord;
}

/** Input of {@link SessionRepository.create}; `id` defaults to a random UUID, `status` to `idle`. */
export type SessionCreate = CreateInput<SessionRecord, 'name' | 'claudeSessionId', 'createdAt' | 'updatedAt'>;

/** Input of {@link SessionRepository.update}. */
export type SessionPatch = Patch<SessionRecord, 'id' | 'createdAt' | 'updatedAt'>;

/** Filter of {@link SessionRepository.list}. */
export interface SessionFilter {
  readonly statuses?: readonly SessionStatus[];
  /** D33: `false` = only open sessions (`closed_at` NULL), `true` = only closed ones; omitted = both. */
  readonly closed?: boolean;
  /** 1.24 perf: `true` = only hooked terminal sessions (D48 P4), `false` = only the others; omitted = both. */
  readonly hooked?: boolean;
}

const SPEC: TableSpec<SessionRecord> = {
  table: 'sessions',
  key: 'id',
  fields: {
    id: ['id', 'text'],
    name: ['name', 'text'],
    title: ['title', 'text'],
    task: ['task', 'text'],
    claudeSessionId: ['claude_session_id', 'text'],
    status: ['status', 'text'],
    workType: ['work_type', 'text'],
    mode: ['mode', 'text'],
    phase: ['phase', 'text'],
    coordination: ['coordination', 'text'],
    qaStack: ['qa_stack', 'text'],
    qaConfluenceUrl: ['qa_confluence_url', 'text'],
    qaFigmaUrls: ['qa_figma_urls', 'json'],
    solutions: ['solutions', 'json'],
    worktrees: ['worktrees', 'bool'],
    ultracode: ['ultracode', 'bool'],
    attached: ['attached', 'bool'],
    cwd: ['cwd', 'text'],
    folderId: ['folder_id', 'text'],
    root: ['root', 'text'],
    rootKind: ['root_kind', 'text'],
    origin: ['origin', 'text'],
    remoteSource: ['remote_source', 'text'],
    pid: ['pid', 'int'],
    requestedPermissionMode: ['requested_permission_mode', 'text'],
    observedPermissionMode: ['observed_permission_mode', 'text'],
    cliVersion: ['cli_version', 'text'],
    lastTranscriptUuid: ['last_transcript_uuid', 'text'],
    stopReason: ['stop_reason', 'text'],
    scheduleId: ['schedule_id', 'text'],
    createdAt: ['created_at', 'text'],
    updatedAt: ['updated_at', 'text'],
    lastActivityAt: ['last_activity_at', 'text'],
    detachedAt: ['detached_at', 'text'],
    endedAt: ['ended_at', 'text'],
    remoteAvailable: ['remote_available', 'bool'],
    remoteEnabled: ['remote_enabled', 'bool'],
    remoteSessionUrl: ['remote_session_url', 'text'],
    remoteBridgeId: ['remote_bridge_id', 'text'],
    model: ['model', 'text'],
    effort: ['effort', 'text'],
    modelOptions: ['model_options', 'json'],
    closedAt: ['closed_at', 'text'],
    branch: ['branch', 'text'],
    branching: ['branching', 'json'],
    context: ['context', 'json'],
    hooked: ['hooked', 'bool'],
    transcriptPath: ['transcript_path', 'text'],
    provider: ['provider', 'text'],
    profileId: ['profile_id', 'text'],
    profilePinned: ['profile_pinned', 'bool'],
    movedTo: ['moved_to', 'json'],
    movedFrom: ['moved_from', 'json'],
    todoLink: ['todo_link', 'json'],
    continuedTo: ['continued_to', 'text'],
    continuedFrom: ['continued_from', 'text'],
    kind: ['kind', 'text'],
    lookAt: ['look_at', 'json'],
    extraDirs: ['extra_dirs', 'json'],
    turnWait: ['turn_wait', 'json'],
    userProfileId: ['user_profile_id', 'text'],
    review: ['review', 'json'],
    cliTerminalId: ['cli_terminal_id', 'text'],
  },
};

/**
 * D59: a plain-folder session is stored with `root_kind` NULL (0003's CHECK is
 * workspace / repo only): a record read with a `root` and no kind is `plain`.
 * No earlier version writes a root without its kind (0003 and every start set
 * both), so the state is unambiguous.
 */
function fromStored(record: SessionRecord): SessionRecord {
  return record.root !== null && record.rootKind === null ? { ...record, rootKind: 'plain' } : record;
}

/** D59: `rootKind: 'plain'` is written as `root_kind` NULL ({@link fromStored}). */
function toStored<T extends { readonly rootKind?: FolderKind | null }>(values: T): T {
  return values.rootKind === 'plain' ? { ...values, rootKind: null } : values;
}

function mapped(record: SessionRecord | null): SessionRecord | null {
  return record === null ? null : fromStored(record);
}

/** Sessions. */
export class SessionRepository {
  readonly #ctx: RepoContext;
  readonly #table: Table<SessionRecord>;

  constructor(ctx: RepoContext) {
    this.#ctx = ctx;
    this.#table = new Table(ctx.db, SPEC);
  }

  /**
   * Stores a new session. The name and the claude session id must be unique.
   * D165: without an explicit `userProfileId` it takes its source's (the session it continues,
   * the session whose todo or plan item it runs), else the current request's profile, else Default.
   */
  async create(input: SessionCreate): Promise<SessionRecord> {
    const ts = this.#ctx.now();
    // D179 follow-up (2026-11-23): a deleted profile is never written: its live successor is (UserProfileService).
    const userProfileId = this.#resolveProfile(input.userProfileId ?? this.#sourceProfile(input) ?? currentProfileForCreate() ?? DEFAULT_USER_PROFILE_ID);
    // Default is the column's own default: not written (a database before 0055, in the migration tests, has no column).
    const { userProfileId: _asked, ...rest } = defined(input);
    const profile = userProfileId === DEFAULT_USER_PROFILE_ID ? {} : { userProfileId };
    return fromStored(this.#table.insert(toStored({ ...rest, ...profile, id: input.id ?? randomUUID(), createdAt: ts, updatedAt: ts })));
  }

  /**
   * D192: the profile a session created now with `input` would take ({@link create}'s rule), so the
   * account it starts on can be one that profile may use.
   */
  profileFor(input: Pick<SessionCreate, 'userProfileId' | 'continuedFrom' | 'todoLink'> = {}): string {
    return this.#resolveProfile(input.userProfileId ?? this.#sourceProfile(input as SessionCreate) ?? currentProfileForCreate() ?? DEFAULT_USER_PROFILE_ID);
  }

  #resolveProfile: (id: string) => string = (id) => id;

  /** D179 follow-up: how a new session's profile is resolved (the profiles service maps a deleted one to its live successor). */
  useProfileResolver(resolve: (id: string) => string): void {
    this.#resolveProfile = resolve;
  }

  /** D165: the profile of the session a new one comes from (`continuedFrom`, a todo's / plan item's source), when stored here. */
  #sourceProfile(input: SessionCreate): string | null {
    for (const sourceId of [input.continuedFrom ?? null, input.todoLink?.sourceSessionId ?? null]) {
      if (!sourceId) continue;
      const source = this.#table.get(sourceId);
      if (source?.userProfileId) return source.userProfileId;
    }
    return null;
  }

  async get(id: string): Promise<SessionRecord | null> {
    return mapped(this.#table.get(id));
  }

  async getByName(name: string): Promise<SessionRecord | null> {
    return mapped(this.#table.first('name = ?', [name]));
  }

  async getByClaudeSessionId(claudeSessionId: string): Promise<SessionRecord | null> {
    return mapped(this.#table.first('claude_session_id = ?', [claudeSessionId]));
  }

  /** Sessions, newest first. */
  async list(filter: SessionFilter = {}): Promise<SessionRecord[]> {
    // At first use: a database being migrated has no complete table yet.
    this.#memo ??= new SessionMemo(
      this.#ctx.db,
      () => this.#table.select('').map(fromStored),
      (id) => mapped(this.#table.get(id)),
    );
    const { statuses, closed, hooked } = filter;
    return this.#memo.list().filter(
      (record) => (statuses === undefined || statuses.includes(record.status)) && (closed === undefined || (record.closedAt !== null) === closed) && (hooked === undefined || record.hooked === hooked),
    );
  }

  #memo: SessionMemo<SessionRecord> | null = null;

  /** Updates the given fields (and `updatedAt`); `null` if there is no such session. */
  async update(id: string, patch: SessionPatch): Promise<SessionRecord | null> {
    return mapped(this.#table.update(id, toStored({ ...patch, updatedAt: this.#ctx.now() })));
  }

  /** Deletes a session with its agents, events, questions, requests, loops and pending messages. */
  async delete(id: string): Promise<boolean> {
    return this.#table.delete(id);
  }
}
