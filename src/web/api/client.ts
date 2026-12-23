import type { StrayCleanRequest, StrayCleanResult, StrayRestorable, StrayRestoreRequest, StrayScan } from '../../core/strays.ts';
import type { SessionWorksIn, WorkspaceFileChoice } from '../../core/workspace-move.ts';
import type { AgentDirListing, AgentFileList, AgentFileMeta, AgentFileOpenHow, AgentFileRoots, AgentFileText, AgentPageInfo } from '../../core/agent-files.ts';
import type { TurnChanges } from '../../core/turn-changes.ts';
import type { ProcessKeepInput, ProcessesOverview, SessionProcesses } from '../../core/api.ts';
import type { UserProfile, UserProfilesView } from '../../core/user-profiles.ts';
import type { GitHubBindingView } from '../../core/github-binding.ts';
import type { TerminalInfo, TerminalsView } from '../../core/terminals.ts';
import type { BackupInspection, BackupLastRun, BackupStatus } from '../../core/backup.ts';
import type { PluginCatalog, PluginPreview, PluginsView, SharedPlugin } from '../../core/plugins.ts';
import type { CheckpointPlan, SessionCheckpoints } from '../../core/checkpoints.ts';
import type { SearchAnswer } from '../../core/search.ts';
import type { SidebarFolderArchiveResult } from '../../core/sidebar-folder-archive.ts';
import type { InsightsAnswer } from '../../core/insights.ts';
import type { UsageAnswer } from '../../core/usage-breakdown.ts';
import type { CliProviderId } from '../../core/cli-providers.ts';
import type { TakeoverPreview, TakeoverRun, TargetDirListing, TargetPlacement } from '../../core/takeover.ts';
import type { SourceCleanupReport } from '../../core/source-cleanup.ts';
import type { MoveDetail, MoveRecord } from '../../core/moves.ts';
import type { ChatMovePreview, ChatMoveRun } from '../../core/chat-move.ts';
import type { InstructionApplyResult, InstructionReloadResult } from '../../core/standing-instruction.ts';
import type { AccountProfile, AccountSettings } from '../../core/accounts.ts';
import type { IssueImportInput, IssueImportPreview, IssueImportQuery, IssueImportSources, SessionCi } from '../../core/ci.ts';
import type {
  DiffScope,
  DiffCount,
  DiffTargets,
  AccountsOverview,
  AccountChoicePreview,
  AccountChoiceResult,
  FreshContinueResult,
  NewProfileInput,
  CliMcpServerInput,
  CliMcpView,
  CliInfo,
  CliOverview,
  ProviderSwitchResult,
  Attachment,
  AttachmentUpload,
  InterruptResult,
  StopBackgroundRequest,
  StopBackgroundResult,
  BranchingPreflight,
  BranchingPreflightRequest,
  AnswerBatch,
  AttachRequest,
  Artifact,
  ArtifactDetail,
  ArtifactListItem,
  ArtifactSaveInput,
  ArtifactSaveResult,
  CodebaseMemoryStatus,
  ContinueConversation,
  FileDiff,
  Folder,
  FolderBindPreview,
  FolderCheck,
  FolderListing,
  FrameHelperInfo,
  HistoryItem,
  HooksStatus,
  InboxItem,
  IsolateRequest,
  RepoBranches,
  ModelSettings,
  NewRepoSession,
  NewSimpleSession,
  NewChat,
  NewSession,
  ResumeCommand,
  Schedule,
  TerminalLoop,
  Session,
  SessionListItem,
  SessionTitleInput,
  SessionCloseInput,
  SessionDetail,
  SessionModelInput,
  SessionRemoteInput,
  SessionEvent,
  SetupState,
  Settings,
  SidebarFolderPatch,
  SidebarLayout,
  SidebarPlaceInput,
  SolutionGroup,
  SystemInfo,
  TeleportSession,
  TerminalSession,
  Tool,
  ToolProbe,
  Worktree,
  WorkflowAgentChat,
  OwnedLoop,
  OwnedLoopInput,
  FullEventAnswer,
  NewTodoInput,
  CaptureTodoInput,
  SessionTodoList,
  TodoGroup,
  TodoOrderInput,
  TodoFieldsInput,
  TodoPatchInput,
  TodoRunResult,
} from '../../core/api.ts';
import type { LoginServiceRequest, LoginServiceStatus } from '../../core/login-service.ts';
import type { UpdateStatus, UpdateVersionInput } from '../../core/updates.ts';
import type { McpActionResult, McpAuthState, McpServerDefinition, McpServerInput, McpView } from '../../core/mcp.ts';
import type { McpSignInSettings } from '../../core/mcp-sign-in.ts';
import type { CleanupRun, CleanupRunRequest, CleanupScan, CleanupSettings } from '../../core/cleanup.ts';
import type { TourOutcome, TutorialState } from '../../core/tutorial.ts';
import type { DraftPutInput, SessionDraft } from '../../core/drafts.ts';
import type { Device, DeviceAccessInput, DeviceAccessState, DevicePairingCode, DevicePushInput, DeviceSelfView, DevicesView } from '../../core/devices.ts';
import type { DeviceComputer } from '../../core/devices-sync.ts';
import type { AddMachineInput, Machine, MachinesView, PairingCode, PeerListenerInput, PeerListenerState, ReconnectResult } from '../../core/peers.ts';
import { Lane, SLOW_READS_MAX, isSlowRead } from './lane.ts';

/**
 * Typed client for the local API (`docs/handoff/contracts/local-api.md`). Every
 * call is same-origin, so the browser sends the HttpOnly `sb_token` cookie
 * (gap #20); nothing here reads or stores the token. One function per contract
 * row; wire types come from `src/core/api.ts`, shared with the server.
 */

/** A non-2xx answer (or a network failure: `status` 0). */
export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  /** The parsed JSON body, when there is one. */
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown = null) {
    super(message);
    this.status = status;
    this.body = body;
  }

  /** The route exists but its backlog item has not landed yet (HTTP 501). */
  get notImplemented(): boolean {
    return this.status === 501;
  }

  /** The service could not be reached at all. */
  get unreachable(): boolean {
    return this.status === 0;
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * D73: `true` when the page runs on the devices' origin (a paired phone or tablet,
 * through `tailscale serve`), not on this machine's own UI, which is always
 * `http://127.0.0.1:<port>` (a `localhost` page load is redirected there).
 */
export function onDeviceOrigin(): boolean {
  const where = pageLocation();
  return where !== null && where.hostname !== '127.0.0.1';
}

/** The page's location (`null` outside a browser: tests of this module run in Node). */
function pageLocation(): { readonly hostname: string; replace(url: string): void } | null {
  return (globalThis as { location?: { readonly hostname: string; replace(url: string): void } }).location ?? null;
}

let keepaliveDepth = 0;

/**
 * Runs `send` so that every request it starts synchronously goes out with
 * `keepalive` (it survives the page hiding or unloading): the v2 Undo windows
 * (an answer, a deleted result or task) are flushed this way on `pagehide`.
 * Only the first request of a chain is covered: one started after an `await`
 * runs outside the scope.
 */
export function withKeepalive<T>(send: () => T): T {
  keepaliveDepth += 1;
  try {
    return send();
  } finally {
    keepaliveDepth -= 1;
  }
}

/** Whether a request started now should use `keepalive` (inside {@link withKeepalive}). */
export function keepaliveNow(): boolean {
  return keepaliveDepth > 0;
}

const slowReads = new Lane(SLOW_READS_MAX);

function request<T>(method: Method, path: string, body?: unknown, options: { readonly keepalive?: boolean } = {}): Promise<T> {
  const run = (): Promise<T> => send<T>(method, path, body, options);
  return method === 'GET' && isSlowRead(path) ? slowReads.run(run) : run();
}

async function send<T>(method: Method, path: string, body: unknown, options: { readonly keepalive?: boolean }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      // D88: a draft saved while the page hides or unloads still goes out.
      ...(options.keepalive || keepaliveNow() ? { keepalive: true } : {}),
      headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiError(0, `${method} ${path}: ${error instanceof Error ? error.message : 'network error'}`);
  }
  // D73: a paired device whose credential was revoked (or expired) goes back to the pairing page.
  if (response.status === 401 && onDeviceOrigin()) pageLocation()?.replace('/pair');
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = text;
    }
  }
  if (!response.ok) throw new ApiError(response.status, `${method} ${path}: HTTP ${response.status}`, parsed);
  return parsed as T;
}

function query(params: Readonly<Record<string, string | undefined>>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** D180: how an HTML file is asked for as a page (`src/core/agent-files.ts` → "A page"). */
export interface AgentPageAsk {
  /** The file looks like it holds secrets and the developer asked for it anyway. */
  readonly confirm: boolean;
  /** Let the page's own scripts run. */
  readonly scripts: boolean;
  /** New when the page is asked for anew (Reload). */
  readonly version: string;
}

function pageQuery(path: string, how: AgentPageAsk): string {
  return query({ path, scripts: how.scripts ? '1' : undefined, confirm: how.confirm ? '1' : undefined, v: how.version });
}

const enc = encodeURIComponent;

/** The contract's REST calls. */
export const api = {
  /** D33: open sessions only (the sidebar, the palette); `{ closed: 'include' }` lists closed ones too. */
  /** D95 follow-up 2: the items carry no agents (`docs/performance.md` → *Session list in memory*). */
  listSessions: (options: { readonly closed?: 'include' } = {}) => request<SessionListItem[]>('GET', `/api/sessions${query({ closed: options.closed })}`),
  /** D14: `folder` picks the saved folder (the default when omitted); a repo folder takes a `NewRepoSession`; D56: the simple form a `NewSimpleSession`. */
  createSession: (body: NewSession | NewRepoSession | NewSimpleSession) => request<Session>('POST', '/api/sessions', body),
  /** D25, additive: continue a remote session locally (201 Session; 422 / 409, or 502 `teleport-failed` / 504 `teleport-timeout` with the CLI's text). */
  teleportSession: (body: TeleportSession) => request<Session>('POST', '/api/sessions/teleport', body),
  /** D40, additive: the New-session form's branching preflight (each repo fetched, then read; nothing created). */
  branchingPreflight: (body: BranchingPreflightRequest) => request<BranchingPreflight>('POST', '/api/branching/preflight', body),
  getSession: (id: string) => request<SessionDetail>('GET', `/api/sessions/${enc(id)}`),
  /** D57: `attachments` = ids uploaded to this session (`uploadAttachment`); with some, `text` may be empty. */
  sendMessage: (id: string, text: string, attachments: readonly string[] = []) =>
    request<null>('POST', `/api/sessions/${enc(id)}/messages`, attachments.length > 0 ? { text, attachments } : { text }),
  /** D57: one file (base64) for this session's next message → 201 Attachment; 413 over 20 MiB. */
  uploadAttachment: (id: string, body: AttachmentUpload) => request<Attachment>('POST', `/api/sessions/${enc(id)}/attachments`, body),
  /** D22, additive: rename (`null` or an empty title clears it; 422 on field `title` beyond 80 characters). */
  renameSession: (id: string, title: string | null) => request<Session>('PUT', `/api/sessions/${enc(id)}/title`, { title } satisfies SessionTitleInput),
  /** D24: Remote Control on / off for the session's live process. */
  setRemote: (id: string, enabled: boolean) => request<Session>('PUT', `/api/sessions/${enc(id)}/remote`, { enabled } satisfies SessionRemoteInput),
  /** D31: the session's model and / or effort (a field left out keeps its value; `null` = the CLI's default). */
  setModel: (id: string, input: SessionModelInput) => request<Session>('PUT', `/api/sessions/${enc(id)}/model`, input),
  pauseSession: (id: string) => request<Session>('POST', `/api/sessions/${enc(id)}/pause`),
  /** D50: Stop the current turn (the process stays alive); the reply carries the messages taken back for the composer. */
  interruptSession: (id: string) => request<InterruptResult>('POST', `/api/sessions/${enc(id)}/interrupt`),
  /** D50 ruling: stop the session's background tasks (`stop_task` each); `taskIds` absent = every stoppable one. */
  stopBackground: (id: string, body: StopBackgroundRequest = {}) => request<StopBackgroundResult>('POST', `/api/sessions/${enc(id)}/background/stop`, body),
  /** D163: Sign in to an MCP server the agent's CLI needs (the D61 sign-in in its folder; poll with {@link api.mcpAuthState}). */
  mcpSignIn: (id: string, server: string) => request<McpAuthState>('POST', `/api/sessions/${enc(id)}/mcp-sign-in/${enc(server)}`),
  /** D163: tell the running agents that need `server` to reconnect it (after signing in, e.g. a claude.ai connector on claude.ai). */
  mcpSignInReconnect: (id: string, server: string) => request<{ readonly server: string; readonly reconnected: readonly string[]; readonly failed: readonly string[] }>('POST', `/api/sessions/${enc(id)}/mcp-sign-in/${enc(server)}/reconnect`),
  /** D183: the servers whose sign-in is not asked for, and the claude.ai connectors this computer's agents reported. */
  mcpSignInSettings: () => request<McpSignInSettings>('GET', '/api/mcp/sign-in'),
  /** D183: "Don't ask again" (`muted: true`) for `server`'s sign-in, or ask again (`false`). */
  setMcpSignInMuted: (server: string, muted: boolean) => request<McpSignInSettings>('PUT', `/api/mcp/sign-in/muted/${enc(server)}`, { muted }),
  /** D61 / D163: a sign-in's state. */
  mcpAuthState: (authId: string) => request<McpAuthState>('GET', `/api/mcp/auth/${enc(authId)}`),
  /** D83: continue the session in a fresh one (202 once the handover turn started; a peer's session id is forwarded). */
  freshSession: (id: string) => request<FreshContinueResult>('POST', `/api/sessions/${enc(id)}/fresh`, {}),
  /** D91: give the session's process the current standing instruction (idle → restarted, busy → after its turn). */
  reloadInstruction: (id: string) => request<InstructionReloadResult<Session>>('POST', `/api/sessions/${enc(id)}/reload-instruction`, {}),
  /** D127: the processes the session left running (`fresh` samples first); a peer's session id is forwarded (listed there). */
  sessionProcesses: (id: string, fresh = false) => request<SessionProcesses>('GET', `/api/sessions/${enc(id)}/processes${fresh ? '?fresh=1' : ''}`),
  /** D127: Stop: the process and what runs under it. */
  stopProcess: (id: string, pid: number) => request<SessionProcesses>('POST', `/api/sessions/${enc(id)}/processes/${pid}/stop`, {}),
  /** D127: Keep (never stopped automatically) or hand back. */
  keepProcess: (id: string, pid: number, keep: boolean) => request<SessionProcesses>('PUT', `/api/sessions/${enc(id)}/processes/${pid}/keep`, { keep } satisfies ProcessKeepInput),
  /** D127: every session's processes, this machine's and each paired machine's (Settings → Processes). */
  processes: (fresh = false) => request<ProcessesOverview>('GET', `/api/processes${fresh ? '?fresh=1' : ''}`),
  /** D124: the session's needs-you line → Not waiting (clears a false "needs you" for that turn: `at` = its episode). */
  /** D166: Mark reviewed (the agent's file-changing turns are read; its To review item closes). */
  markReviewed: (id: string) => request<Session>('POST', `/api/sessions/${enc(id)}/reviewed`),
  notWaiting: (id: string, at: string | null) => request<Session>('POST', `/api/sessions/${enc(id)}/not-waiting`, at ? { at } : {}),
  /** D91: Settings → Apply to open sessions (this machine's). */
  applyInstruction: () => request<InstructionApplyResult>('POST', '/api/settings/standing-instruction/apply', {}),
  /** D33: close; `confirm` is needed for a live, running or waiting session (409 `close-needs-confirm` otherwise). */
  closeSession: (id: string, confirm = false) =>
    request<Session>('POST', `/api/sessions/${enc(id)}/close`, confirm ? ({ confirm: true } satisfies SessionCloseInput) : undefined),
  /** D88: the session's drafts (`docs/chat.md` → *Drafts*); a peer's session id is forwarded (its drafts live there). */
  sessionDrafts: (id: string) => request<SessionDraft[]>('GET', `/api/sessions/${enc(id)}/drafts`),
  /** D88: saves a draft (an empty value clears it: 204 → `null`); `keepalive` while the page hides or unloads. */
  putDraft: (id: string, field: string, body: DraftPutInput, keepalive = false) =>
    request<SessionDraft | null>('PUT', `/api/sessions/${enc(id)}/drafts/${enc(field)}`, body, { keepalive }),
  /** D88: clears a draft (sent, saved, cancelled). */
  deleteDraft: (id: string, field: string, client?: string, keepalive = false) =>
    request<null>('DELETE', `/api/sessions/${enc(id)}/drafts/${enc(field)}${query({ client })}`, undefined, { keepalive }),
  /** D88 ruling 2026-10-09: this machine's own drafts (no session: the New-session form). */
  machineDrafts: () => request<SessionDraft[]>('GET', '/api/drafts'),
  putMachineDraft: (field: string, body: DraftPutInput, keepalive = false) => request<SessionDraft | null>('PUT', `/api/drafts/${enc(field)}`, body, { keepalive }),
  deleteMachineDraft: (field: string, client?: string, keepalive = false) => request<null>('DELETE', `/api/drafts/${enc(field)}${query({ client })}`, undefined, { keepalive }),
  /** D68, additive: the session's todo list (`docs/todos.md`); every write answers the whole list. A peer's session id is forwarded. */
  sessionTodos: (id: string) => request<SessionTodoList>('GET', `/api/sessions/${enc(id)}/todos`),
  // D69: title, description, plan; `text` (= title) too, so a paired machine still on 1.7.0 adds the item (without the notes).
  addTodo: (id: string, fields: TodoFieldsInput) =>
    request<SessionTodoList>('POST', `/api/sessions/${enc(id)}/todos`, {
      title: fields.title,
      text: fields.title,
      description: fields.description,
      plan: fields.plan,
      // D70: an older peer ignores them (its item is medium, not estimated).
      priority: fields.priority,
      estimateMinutes: fields.estimateMinutes,
    } satisfies NewTodoInput),
  updateTodo: (id: string, todoId: string, patch: TodoPatchInput) =>
    request<SessionTodoList>('PUT', `/api/sessions/${enc(id)}/todos/${enc(todoId)}`, patch.title === undefined ? patch : { ...patch, text: patch.title }),
  /** D81 · quick capture: the item saved bare, marked for its agent to fill in (`docs/todos.md` → *Quick capture (D81)*). */
  captureTodo: (id: string, input: CaptureTodoInput) => request<SessionTodoList>('POST', `/api/sessions/${enc(id)}/todos/capture`, input),
  /** D75 · ▶ Start: the item goes in progress and its start message is sent to the session (queued while busy); answers the list. */
  startTodo: (id: string, todoId: string) => request<SessionTodoList>('POST', `/api/sessions/${enc(id)}/todos/${enc(todoId)}/start`),
  /** D76: ▸ Run in new session: a new session works on the item (201 `{ session, list, note }`). */
  runTodo: (id: string, todoId: string) => request<TodoRunResult>('POST', `/api/sessions/${enc(id)}/todos/${enc(todoId)}/run`),
  deleteTodo: (id: string, todoId: string) => request<SessionTodoList>('DELETE', `/api/sessions/${enc(id)}/todos/${enc(todoId)}`),
  /** D94: the session's Switchboard loops (a peer's session id is forwarded: they fire on that machine). */
  sessionLoops: (id: string) => request<OwnedLoop[]>('GET', `/api/sessions/${enc(id)}/loops`),
  createLoop: (id: string, input: OwnedLoopInput) => request<OwnedLoop>('POST', `/api/sessions/${enc(id)}/loops`, input),
  updateLoop: (id: string, loopId: string, input: OwnedLoopInput) => request<OwnedLoop>('PUT', `/api/sessions/${enc(id)}/loops/${enc(loopId)}`, input),
  loopAction: (id: string, loopId: string, action: 'pause' | 'resume' | 'run') => request<OwnedLoop>('POST', `/api/sessions/${enc(id)}/loops/${enc(loopId)}/${action}`),
  cancelLoop: (id: string, loopId: string) => request<void>('DELETE', `/api/sessions/${enc(id)}/loops/${enc(loopId)}`),
  clearDoneTodos: (id: string) => request<SessionTodoList>('POST', `/api/sessions/${enc(id)}/todos/clear-done`),
  reorderTodos: (id: string, ids: readonly string[]) => request<SessionTodoList>('PUT', `/api/sessions/${enc(id)}/todos/order`, { ids } satisfies TodoOrderInput),
  /** D68: every open session's items, grouped (this machine's, then the paired machines' as last known). */
  todos: () => request<TodoGroup[]>('GET', '/api/todos'),
  /** D109: the session's watched pull requests (the header's PR chip; `docs/ci.md`). A peer's session id is forwarded. */
  sessionCi: (id: string) => request<SessionCi>('GET', `/api/sessions/${enc(id)}/ci`),
  /** D109 · Import issues…: the session's `owner/repo`s and whether Jira is connected. */
  importSources: (id: string) => request<IssueImportSources>('GET', `/api/sessions/${enc(id)}/todos/import/sources`),
  /** D109: the matching issues (already imported ones marked). */
  previewImport: (id: string, query: IssueImportQuery) => request<IssueImportPreview>('POST', `/api/sessions/${enc(id)}/todos/import/preview`, query),
  /** D109: imports the ticked issues as todos (201: the session's list). */
  importIssues: (id: string, input: IssueImportInput) => request<SessionTodoList>('POST', `/api/sessions/${enc(id)}/todos/import`, input),
  /** D54, additive: the sidebar's pins and folders (this machine's; `docs/sidebar.md`). Every write answers the new layout. */
  sidebarLayout: () => request<SidebarLayout>('GET', '/api/sidebar'),
  // D165: the profiles (docs/profiles.md).
  userProfiles: () => request<UserProfilesView>('GET', '/api/user-profiles'),
  createUserProfile: (input: { readonly name: string; readonly color?: string; readonly password?: string }) => request<UserProfile>('POST', '/api/user-profiles', input),
  updateUserProfile: (id: string, patch: { readonly name?: string; readonly color?: string; readonly password?: string | null; readonly currentPassword?: string; readonly defaultAccounts?: Readonly<Record<string, string | null>> }) =>
    request<UserProfile>('PUT', `/api/user-profiles/${encodeURIComponent(id)}`, patch),
  deleteUserProfile: (id: string, password?: string) => request<{ readonly archived: number }>('DELETE', `/api/user-profiles/${encodeURIComponent(id)}`, password ? { password } : {}),
  // D194: Settings › Plugins (docs/plugins.md).
  plugins: () => request<PluginsView>('GET', '/api/plugins'),
  pluginCatalog: (source: string) => request<PluginCatalog>('POST', '/api/plugins/catalog', { source }),
  pluginPreview: (id: string, source: string | null) => request<PluginPreview>('POST', '/api/plugins/preview', { id, source }),
  addPlugin: (input: { readonly id: string; readonly source?: string | null; readonly approvedSha?: string | null; readonly approvedCommand?: string | null }) => request<SharedPlugin>('POST', '/api/plugins', input),
  removePlugin: (id: string) => request<void>('DELETE', `/api/plugins/${enc(id)}`),
  approvePlugin: (id: string, sha256: string, command: string) => request<SharedPlugin>('POST', `/api/plugins/${enc(id)}/approve`, { sha256, command }),
  retryPlugins: () => request<void>('POST', '/api/plugins/retry', {}),
  // D168: Settings → Backup (docs/backup.md).
  backupStatus: () => request<BackupStatus>('GET', '/api/backup'),
  backupNow: (passphrase: string) => request<BackupLastRun>('POST', '/api/backup', { passphrase }),
  setBackupAuto: (patch: { readonly enabled?: boolean; readonly folder?: string | null; readonly keep?: number; readonly passphrase?: string }) => request<BackupStatus>('PUT', '/api/backup/auto', patch),
  inspectBackup: (file: string, passphrase: string, map: Readonly<Record<string, string>>) => request<BackupInspection>('POST', '/api/backup/inspect', { file, passphrase, map }),
  restoreBackup: (input: { readonly file: string; readonly passphrase: string; readonly map: Readonly<Record<string, string>>; readonly identity: 'keep' | 'new'; readonly replace: boolean; readonly allowMissing: boolean }) =>
    request<{ readonly restart: 'restarting' | 'manual' }>('POST', '/api/backup/restore', input),
  cancelRestore: () => request<void>('DELETE', '/api/backup/restore'),
  mergeUserProfiles: (input: { readonly a: string; readonly b: string; readonly passwordA?: string; readonly passwordB?: string; readonly keep: { readonly name: 'a' | 'b'; readonly color: 'a' | 'b'; readonly password: 'a' | 'b' } }) =>
    request<{ readonly survivor: UserProfile; readonly mergedAway: string }>('POST', '/api/user-profiles/merge', input),
  // D173: admins and the computers a profile may use (an admin's password; the bootstrap: a profile making itself the first admin).
  setUserProfileAdmin: (id: string, admin: boolean, adminPassword: string) => request<UserProfile>('PUT', `/api/user-profiles/${encodeURIComponent(id)}/admin`, { admin, adminPassword }),
  /** D173; D176: `decidedFor` = the computers the checklist showed (a computer outside it stays allowed). */
  setUserProfileAccess: (id: string, computers: 'all' | readonly string[], adminPassword: string, decidedFor?: readonly string[]) =>
    request<UserProfile>('PUT', `/api/user-profiles/${encodeURIComponent(id)}/access`, { computers, adminPassword, ...(computers !== 'all' && decidedFor ? { decidedFor } : {}) }),
  setStartUserProfile: (id: string) => request<{ readonly startId: string }>('PUT', '/api/user-profiles/start', { id }),
  /** D179 follow-up: a removed profile's agents (no live successor) moved to profile `to` (its password when it has one). */
  moveOrphanProfile: (id: string, to: string, password?: string) =>
    request<{ readonly moved: number; readonly to: string }>('POST', `/api/user-profiles/orphans/${encodeURIComponent(id)}/move`, { to, ...(password ? { password } : {}) }),
  /** D190: a profile's GitHub account (`docs/profiles.md`): the binding, a sign-in in progress. */
  profileGitHub: (id: string) => request<GitHubBindingView>('GET', `/api/user-profiles/${encodeURIComponent(id)}/github`),
  /** D190: starts gh's device-code sign-in for the profile (the code comes back in {@link profileGitHub}). */
  connectProfileGitHub: (id: string, input: { readonly password?: string; readonly email?: string }) => request<GitHubBindingView>('POST', `/api/user-profiles/${encodeURIComponent(id)}/github/connect`, input),
  cancelProfileGitHub: (id: string, password?: string) => request<GitHubBindingView>('POST', `/api/user-profiles/${encodeURIComponent(id)}/github/cancel`, password ? { password } : {}),
  setProfileGitHubEmail: (id: string, email: string | null, password?: string) =>
    request<GitHubBindingView>('PUT', `/api/user-profiles/${encodeURIComponent(id)}/github/email`, { email, ...(password ? { password } : {}) }),
  /** D190: signs the profile out of GitHub on every paired computer and unbinds it. */
  disconnectProfileGitHub: (id: string, password?: string) => request<GitHubBindingView>('POST', `/api/user-profiles/${encodeURIComponent(id)}/github/disconnect`, password ? { password } : {}),
  switchUserProfile: (id: string, password?: string) => request<UserProfile>('POST', '/api/user-profiles/switch', { id, ...(password ? { password } : {}) }),
  moveToUserProfile: (sessionId: string, userProfileId: string, password?: string) =>
    request<{ readonly sessionId: string; readonly userProfileId: string }>('PUT', `/api/sessions/${encodeURIComponent(sessionId)}/user-profile`, { userProfileId, ...(password ? { password } : {}) }),
  setDeviceUserProfile: (deviceId: string, userProfileId: string) => request<Device>('PUT', `/api/devices/${encodeURIComponent(deviceId)}`, { userProfileId }),
  /** D54: a new folder, at the end of the folders (201); D58: `parentId` = at the end of that folder's subfolders. */
  createSidebarFolder: (name: string, parentId: string | null = null) => request<SidebarLayout>('POST', '/api/sidebar/folders', parentId === null ? { name } : { name, parentId }),
  /** D54: rename and / or collapse / expand a folder. */
  updateSidebarFolder: (id: string, patch: SidebarFolderPatch) => request<SidebarLayout>('PUT', `/api/sidebar/folders/${enc(id)}`, patch),
  /** D54: a folder's final position among the folders of its level; D58: `parentId` moves it into that folder (`null` = the top level). */
  moveSidebarFolder: (id: string, index: number, parentId?: string | null) =>
    request<SidebarLayout>('PUT', `/api/sidebar/folders/${enc(id)}/position`, parentId === undefined ? { index } : { index, parentId }),
  /** D54: delete a folder (its sessions become loose; D58: in a subfolder they go to its parent, and its subfolders move up a level). */
  deleteSidebarFolder: (id: string) => request<SidebarLayout>('DELETE', `/api/sidebar/folders/${enc(id)}`),
  /** D141: delete a folder with its subfolders and archive the agents in them (the held-back ones move out; `docs/sidebar.md`). */
  deleteSidebarFolderArchiving: (id: string) => request<SidebarFolderArchiveResult>('DELETE', `/api/sidebar/folders/${enc(id)}?archive=1`),
  /** D54: pin, unpin, put into / take out of a folder, or re-order a session. */
  placeSidebarSession: (input: SidebarPlaceInput) => request<SidebarLayout>('POST', '/api/sidebar/place', input),
  /** D55, additive: the updater (`docs/updates.md`); 501 when it is off (the demo, `SWITCHBOARD_UPDATES=off`). */
  updates: () => request<UpdateStatus>('GET', '/api/updates'),
  /** D55: check GitHub releases now; D140: on a paired computer (`machine`) through its peer API. */
  checkUpdates: (machine: string | null = null) => request<UpdateStatus>('POST', onMachine(machine, '/api/updates/check')),
  /**
   * D55: start the update to `version` (202; the progress comes as `updateChanged`). D140: on a paired
   * computer (`machine`): refused where it cannot restart itself (409 `git-checkout` / `manual-restart`),
   * one per 10 minutes (429 `rate-limited`); its progress comes as that machine's `Machine.update`.
   */
  installUpdate: (version: string, machine: string | null = null) => request<UpdateStatus>('POST', onMachine(machine, '/api/updates/install'), { version } satisfies UpdateVersionInput),
  /** D55: hide the banner of `version`. */
  dismissUpdate: (version: string) => request<UpdateStatus>('POST', '/api/updates/dismiss', { version } satisfies UpdateVersionInput),
  /** D33: reopen a closed session (no process starts). */
  reopenSession: (id: string) => request<Session>('POST', `/api/sessions/${enc(id)}/reopen`),
  /** D106: start a chat (this machine's); its folders to look at (a peer's chat id is forwarded); delete one (closed first, `confirm` while it runs). */
  createChat: (body: NewChat) => request<Session>('POST', '/api/chats', body),
  setChatLookAt: (id: string, lookAt: readonly string[]) => request<Session>('PUT', `/api/chats/${enc(id)}/look-at`, { lookAt }),
  deleteChat: (id: string, confirm = false) => request<null>('DELETE', `/api/chats/${enc(id)}`, { confirm }),
  /** D72: Continue in Switchboard of a hooked terminal session; 409 `terminal-running` until called with the stop confirmed. */
  continueHookedSession: (id: string, confirmStopTerminal = false) =>
    request<Session>('POST', `/api/sessions/${enc(id)}/continue-in-switchboard`, confirmStopTerminal ? { confirmStopTerminal: true } : {}),
  /** D171: the agent switches to CLI mode (its conversation as the interactive claude in a terminal); `stopTurn` stops a running turn first. */
  enterCliMode: (id: string, body: { readonly stopTurn?: boolean; readonly cols?: number; readonly rows?: number } = {}) => request<Session>('POST', `/api/sessions/${enc(id)}/cli-mode`, body),
  /** D171: Back to chat mode (the CLI ends; D72's continue resumes it headless). */
  leaveCliMode: (id: string) => request<Session>('DELETE', `/api/sessions/${enc(id)}/cli-mode`),
  /** D182: a terminal at the bottom of the agent's conversation, in its folder (closed with `machineApi(null).closeTerminal`). */
  openAgentTerminal: (id: string, body: { readonly cols?: number; readonly rows?: number } = {}) => request<TerminalInfo>('POST', `/api/sessions/${enc(id)}/terminal`, body),
  /** D72: Resend of a message marked not sent (its terminal ended before taking it up). */
  resendMessage: (id: string, eventId: number) => request<void>('POST', `/api/sessions/${enc(id)}/events/${eventId}/resend`, {}),
  /** D103: Edit / Remove of a message held for an account with allowance: it never goes out; answers its text and attachments. */
  withdrawHeld: (id: string, eventId: number) => request<{ text: string; attachments: Attachment[] }>('POST', `/api/sessions/${enc(id)}/events/${eventId}/withdraw`, {}),
  /** D80: the session's turns with a checkpoint, why there are none, Redo (docs/undo.md). */
  checkpoints: (id: string) => request<SessionCheckpoints>('GET', `/api/sessions/${enc(id)}/checkpoints`),
  /** D80: what a revert to before turn `turn` changes (the confirm dialog). */
  checkpointPlan: (id: string, turn: number) => request<CheckpointPlan>('GET', `/api/sessions/${enc(id)}/checkpoints/${turn}`),
  /** D80: revert to before turn `turn` (409 `files-only-needed` with `plan` when the branch cannot go back). */
  revertTurn: (id: string, turn: number, filesOnly = false) => request<CheckpointPlan>('POST', `/api/sessions/${enc(id)}/checkpoints/${turn}/revert`, { filesOnly }),
  /** D80: undo the newest revert. */
  redoRevert: (id: string) => request<CheckpointPlan>('POST', `/api/sessions/${enc(id)}/checkpoints/redo`, {}),
  resumeSession: (id: string) => request<Session>('POST', `/api/sessions/${enc(id)}/resume`),
  detachSession: (id: string) => request<ResumeCommand>('POST', `/api/sessions/${enc(id)}/detach`),
  /** M4.1: a warning answers 409 `attach-warning` (`AttachWarning` body) until called again with `confirm`. */
  attachSession: (id: string, confirm = false) =>
    request<ResumeCommand>('POST', `/api/sessions/${enc(id)}/attach`, confirm ? ({ confirm: true } satisfies AttachRequest) : undefined),
  sessionEvents: (id: string, since?: string) => request<SessionEvent[]>('GET', `/api/sessions/${enc(id)}/events${query({ since })}`),
  /**
   * D95: a page of the session's events, oldest first: the newest `limit` (older than event `before` when given), or
   * (`agent`) every event of that subagent plus the call that started it. A machine without paging answers every event.
   */
  sessionEventsPage: (id: string, page: { readonly limit?: number; readonly before?: number; readonly agent?: string; readonly around?: number; readonly after?: number }) =>
    request<SessionEvent[]>(
      'GET',
      `/api/sessions/${enc(id)}/events${query({
        limit: page.limit === undefined ? undefined : String(page.limit),
        before: page.before === undefined ? undefined : String(page.before),
        agent: page.agent,
        // D97: a page centred on an event (a search result), and the pages after it.
        around: page.around === undefined ? undefined : String(page.around),
        after: page.after === undefined ? undefined : String(page.after),
      })}`,
    ),
  /** D97: search across everything (`docs/search.md`): this machine's index and the paired machines'. */
  search: (params: { readonly q: string; readonly scope?: string; readonly session?: string; readonly limit?: number; readonly cursor?: string }) =>
    request<SearchAnswer>('GET', `/api/search${query({ q: params.q, scope: params.scope, session: params.session, limit: params.limit === undefined ? undefined : String(params.limit), cursor: params.cursor })}`),
  /** Fix · long messages: a cut event's whole text from the session's CLI transcript (message text is written back). */
  fullEvent: (id: string, eventId: number) => request<FullEventAnswer>('GET', `/api/sessions/${enc(id)}/events/${eventId}/full`),
  /** D51: a Workflow agent's conversation (from its transcript). */
  workflowAgentChat: (id: string, agentId: string) => request<WorkflowAgentChat>('GET', `/api/sessions/${enc(id)}/workflow-agents/${enc(agentId)}/chat`),
  /** D90: `scope` = since the last commit (`head`, the server's default), the whole branch, or every uncommitted change in the repo. */
  sessionDiff: (id: string, file?: string, scope?: DiffScope) => request<FileDiff[]>('GET', `/api/sessions/${enc(id)}/diff${query({ file, scope })}`),
  /** D90: the working trees the session's diff reads (which views the Diff tab offers). */
  sessionDiffTargets: (id: string) => request<DiffTargets>('GET', `/api/sessions/${enc(id)}/diff/targets`),
  /** D152: which repos the session works in (its history), with their paths. */
  sessionWorksIn: (id: string) => request<SessionWorksIn>('GET', `/api/sessions/${enc(id)}/works-in`),
  // D180: the side panel's Files (`src/core/agent-files.ts`).
  agentFiles: (id: string) => request<AgentFileList>('GET', `/api/sessions/${enc(id)}/files`),
  agentFileRoots: (id: string) => request<AgentFileRoots>('GET', `/api/sessions/${enc(id)}/files/roots`),
  agentDir: (id: string, path?: string) => request<AgentDirListing>('GET', `/api/sessions/${enc(id)}/files/dir${query({ path })}`),
  agentFileMeta: (id: string, path: string) => request<AgentFileMeta>('GET', `/api/sessions/${enc(id)}/files/meta${query({ path })}`),
  agentFileText: (id: string, path: string, offset: number, confirm: boolean) =>
    request<AgentFileText>('GET', `/api/sessions/${enc(id)}/files/text${query({ path, offset: String(offset), confirm: confirm ? '1' : undefined })}`),
  /** The address of a file's bytes (an image, a PDF, a sound, a film), for `src=`. */
  agentFileRawUrl: (id: string, path: string, confirm: boolean): string => `/api/sessions/${enc(id)}/files/raw${query({ path, confirm: confirm ? '1' : undefined })}`,
  /** What an HTML file is shown with as a page, and what was left out. `how` is the same for the page itself ({@link api.agentPageUrl}): the server builds it once for both. */
  agentPageInfo: (id: string, path: string, how: AgentPageAsk) => request<AgentPageInfo>('GET', `/api/sessions/${enc(id)}/files/page/info${pageQuery(path, how)}`),
  /** The address of an HTML file as a closed-off page, for a sandboxed frame's `src=`. */
  agentPageUrl: (id: string, path: string, how: AgentPageAsk): string => `/api/sessions/${enc(id)}/files/page${pageQuery(path, how)}`,
  openAgentFile: (id: string, path: string, how: AgentFileOpenHow) => request<null>('POST', `/api/sessions/${enc(id)}/files/open`, { path, how }),
  // D180: what each turn changed (`src/core/turn-changes.ts`).
  turnChanges: (id: string) => request<TurnChanges>('GET', `/api/sessions/${enc(id)}/turn-changes`),
  /** From before turn `from` until after turn `to`; `to` = `null`: until now. */
  turnChangesDiff: (id: string, from: number, to: number | null) => request<FileDiff[]>('GET', `/api/sessions/${enc(id)}/turn-changes/diff${query({ from: String(from), to: to === null ? undefined : String(to) })}`),
  /** D90 ruling: the file count of the Diff tab's view (the session tab's "Diff · n"). */
  sessionDiffCount: (id: string, scope: DiffScope) => request<DiffCount>('GET', `/api/sessions/${enc(id)}/diff/count${query({ scope })}`),

  inbox: () => request<InboxItem[]>('GET', '/api/inbox'),
  answerBatch: (batchId: string, body: AnswerBatch) => request<null>('POST', `/api/questions/batch/${enc(batchId)}/answers`, body),
  /** D48 P4: a hooked session's Deny takes `{ message }`. */
  inboxAction: (id: string, action: string, body?: { readonly message: string }) => request<null>('POST', `/api/inbox/${enc(id)}/actions/${enc(action)}`, body),

  /** D14: one folder's solutions (`folder` = a saved folder's id or a session's folder path; the default folder when omitted). */
  solutions: (folder?: string) => request<SolutionGroup[]>('GET', `/api/solutions${query({ folder })}`),
  /** "Move … to worktree" (gap #2); D32: `{ sessionId, branch }` names a new branch after the ticket; D60: `{ sessionId, existingBranch }` uses an existing one. */
  isolate: (repo: string, body: IsolateRequest) => request<Worktree>('POST', `/api/solutions/${enc(repo)}/isolate`, body),
  /** D60: the repo's local and remote branches for the "Existing branch" picker; `fetch` runs `git fetch --all --prune` first. */
  repoBranches: (repo: string, sessionId: string, fetch: boolean) =>
    request<RepoBranches>('GET', `/api/solutions/${enc(repo)}/branches${query({ session: sessionId, fetch: fetch ? '1' : undefined })}`),

  schedules: () => request<Schedule[]>('GET', '/api/schedules'),
  createSchedule: (body: unknown) => request<Schedule>('POST', '/api/schedules', body),
  runSchedule: (id: string) => request<Schedule>('POST', `/api/schedules/${enc(id)}/run`),
  pauseSchedule: (id: string) => request<Schedule>('POST', `/api/schedules/${enc(id)}/pause`),
  resumeSchedule: (id: string) => request<Schedule>('POST', `/api/schedules/${enc(id)}/resume`),
  /** D52: 204; 409 `running` while a run is in progress; a peer's schedule (remote id) is deleted there. */
  deleteSchedule: (id: string) => request<void>('DELETE', `/api/schedules/${enc(id)}`),
  /** D52: the loops of terminal sessions Switchboard does not follow, this machine's and the paired machines' (last known). */
  terminalLoops: () => request<TerminalLoop[]>('GET', '/api/terminal-loops'),

  /** D89: every saved artifact (this machine's and the paired machines'), newest first; `kind` = kinds separated by commas. */
  artifacts: (params: { readonly kind?: string; readonly q?: string; readonly session?: string } = {}) => request<ArtifactListItem[]>('GET', `/api/artifacts${query(params)}`),
  /** D89: a session's saved artifacts, newest first. */
  sessionArtifacts: (sessionId: string) => request<Artifact[]>('GET', `/api/sessions/${enc(sessionId)}/artifacts`),
  /** D89: one artifact with its versions and one version's text (the latest unless `version`). */
  artifact: (sessionId: string, artifactId: string, version?: number) =>
    request<ArtifactDetail>('GET', `/api/sessions/${enc(sessionId)}/artifacts/${enc(artifactId)}${query({ version: version === undefined ? undefined : String(version) })}`),
  /** D200: tells the artifact's machine the developer opened it (a lost note, or a paired machine too old to know, changes nothing here). */
  artifactOpened: (sessionId: string, artifactId: string) => request<void>('POST', `/api/sessions/${enc(sessionId)}/artifacts/${enc(artifactId)}/opened`).catch(() => undefined),
  /** D89: Save as artifact (201); with `id`, a new version of that artifact. */
  saveArtifact: (sessionId: string, body: ArtifactSaveInput) => request<ArtifactSaveResult>('POST', `/api/sessions/${enc(sessionId)}/artifacts`, body),
  /** D89: 204. */
  deleteArtifact: (sessionId: string, artifactId: string) => request<void>('DELETE', `/api/sessions/${enc(sessionId)}/artifacts/${enc(artifactId)}`),
  /** D89 follow-up: an artifact whose session is gone (204; 409 `has-session` while it has one); `machineId` = the paired machine it lives on. */
  deleteOrphanArtifact: (artifactId: string, machineId?: string) =>
    request<void>('DELETE', machineId ? `/api/machines/${enc(machineId)}/api/artifacts/${enc(artifactId)}` : `/api/artifacts/${enc(artifactId)}`),
  /** D62 P7: `cli` adds the Codex / OpenCode terminal conversations. */
  history: (q?: string, cli = false) => request<HistoryItem[]>('GET', `/api/history${query({ q, cli: cli ? '1' : undefined })}`),
  /** D16, additive: a terminal conversation continues in Switchboard as the same conversation (201 Session; 409 `ContinueRefusal`s, docs/derivations.md → History). */
  continueConversation: (claudeSessionId: string, body: ContinueConversation = {}) => {
    // D62 P7: a Codex / OpenCode row's id is `<cli>:<its own id>` and moves through its own route.
    const cli = /^(codex|opencode):(.+)$/.exec(claudeSessionId);
    return cli
      ? request<Session>('POST', `/api/history/cli/${enc(cli[1] as string)}/${enc(cli[2] as string)}/continue`, body)
      : request<Session>('POST', `/api/history/${enc(claudeSessionId)}/continue`, body);
  },

  /** D108: the Insights page's answer (`query` = `period=…&folder=…`); `machine` = a paired machine's own Insights through its peer API. */
  insights: (queryString: string, machine: string | null = null) => request<InsightsAnswer>('GET', onMachine(machine, `/api/insights?${queryString}`)),
  /** D134: Insights → Usage breakdown (`query` = `period=5h&account=…`); `machine` = a paired machine's own breakdown through its peer API. */
  insightsUsage: (queryString: string, machine: string | null = null) => request<UsageAnswer>('GET', onMachine(machine, `/api/insights/usage?${queryString}`)),
  settings: () => request<Settings>('GET', '/api/settings'),
  saveSettings: (body: Settings) => request<Settings>('PUT', '/api/settings', body),
  /** D42, additive: the latest reported model list and the last model choice (the New-session form's Model row). D62: of a CLI. */
  models: (provider?: CliProviderId) => request<ModelSettings>('GET', `/api/models${query({ provider })}`),
  /** D62, additive: the CLIs (Settings → CLIs, the forms' CLI row, the sidebar's switcher); `refresh` checks them again. */
  clis: (refresh = false) => request<CliOverview>('GET', `/api/clis${refresh ? '?refresh=1' : ''}`),
  /** D62: the CLI new sessions start on (422 for one that cannot be chosen). */
  setDefaultCli: (provider: CliProviderId) => request<CliOverview>('PUT', '/api/clis/default', { provider }),
  /** D62: a Codex / OpenCode command override (`null` = the environment's). */
  setCliCommand: (provider: CliProviderId, command: readonly string[] | null) => request<CliInfo>('PUT', `/api/clis/${enc(provider)}/command`, { command }),
  /** D62: checks a CLI again (version, sign-in, models). */
  checkCli: (provider: CliProviderId) => request<CliInfo>('POST', `/api/clis/${enc(provider)}/check`),
  /** D62 P5: switches a session to another CLI with a handover (202 once it started; progress on `sessionUpdated`). */
  switchProvider: (id: string, provider: CliProviderId) => request<ProviderSwitchResult>('POST', `/api/sessions/${enc(id)}/provider`, { provider }),

  /** D63 P5: moves a session to another account profile of its CLI (answers when the switch is over). */
  switchAccount: (id: string, profileId: string) => request<Session>('POST', `/api/sessions/${enc(id)}/account`, { profileId }),
  /** D63: pins a session to its account (automatic switching leaves it) or unpins it. */
  pinProfile: (id: string, pinned: boolean) => request<Session>('PUT', `/api/sessions/${enc(id)}/profile-pin`, { pinned }),
  /** D138: what choosing an account (overall, or for Project `planId`) would move: the confirm's counts. */
  accountChoicePreview: (body: { readonly cli: CliProviderId; readonly profileId: string | null; readonly planId?: string }) => request<AccountChoicePreview>('POST', '/api/accounts/choice/preview', body),
  /** D138: the overall account choice of a CLI (`null` = Automatic); the live sessions it applies to move now. */
  setAccountChoice: (cli: CliProviderId, profileId: string | null) => request<AccountChoiceResult>('PUT', '/api/accounts/choice', { cli, profileId }),

  tools: () => request<Tool[]>('GET', '/api/tools'),
  saveTools: (body: readonly Tool[]) => request<Tool[]>('PUT', '/api/tools', body),
  probeTool: (id: string) => request<ToolProbe>('POST', `/api/tools/${enc(id)}/probe`),
  /** Additive (M8.1, docs/tools.md): the Codebase Memory strip and its "Reindex n now" (gap #4). */
  codebaseMemory: (folder?: string) => request<CodebaseMemoryStatus>('GET', `/api/codebase-memory${query({ folder })}`),
  reindexCodebaseMemory: (folder?: string) => request<Session>('POST', `/api/codebase-memory/reindex${query({ folder })}`),
  // D35, additive (docs/frame-helper.md → Guided setup): the frame-helper setup; the two POSTs answer 204, or 502 `open-failed` with the opener's error.
  frameHelper: () => request<FrameHelperInfo>('GET', '/api/frame-helper'),
  /** Opens the OS file manager on `tools/frame-helper`. */
  revealFrameHelper: () => request<null>('POST', '/api/frame-helper/reveal'),
  /** Opens `chrome://extensions` in Chrome (a page cannot open `chrome://` URLs itself). */
  openChromeExtensions: () => request<null>('POST', '/api/frame-helper/open-extensions'),

  system: () => request<SystemInfo>('GET', '/api/system'),

  /** "Start at login" (M9.1, additive to the contract, `docs/service.md`). */
  loginService: () => request<LoginServiceStatus>('GET', '/api/service'),
  setStartAtLogin: (startAtLogin: boolean) => request<LoginServiceStatus>('PUT', '/api/service', { startAtLogin } satisfies LoginServiceRequest),
  /** M5.3: `?fresh=1` checks the CLI and gh again (the setup wizard's first step). */
  systemFresh: () => request<SystemInfo>('GET', '/api/system?fresh=1'),

  // M5.3, additive to the contract: the first-run setup wizard (docs/setup.md).
  setup: () => request<SetupState>('GET', '/api/setup'),
  /** Browse…: one folder's subfolders (`GET /api/setup/folders`). */
  folders: (path?: string) => request<FolderListing>('GET', `/api/setup/folders${query({ path })}`),
  completeSetup: () => request<SetupState>('POST', '/api/setup/complete'),

  // D14, additive to the contract: the saved folders (docs/folders.md).
  savedFolders: () => request<Folder[]>('GET', '/api/folders'),
  /** The check line of a typed path; nothing is saved. */
  checkFolder: (path: string) => request<FolderCheck>('GET', `/api/folders/check${query({ path })}`),
  /**
   * 201 added / 200 already saved; 422 `{ error: "invalid", message, check }` for anything but an existing folder (D59: a plain folder is saved too).
   * D18: `label` is the optional custom name (sent only when not empty); 409 `label-taken`, 422 `invalid-label`.
   */
  addFolder: (path: string, label?: string) => request<Folder>('POST', '/api/folders', label ? { path, label } : { path }),
  /** D18: Rename (`null` or empty = the folder's own name again); the whole list; 404, 409 `label-taken`, 422 `invalid-label`. */
  renameFolder: (id: string, label: string | null) => request<Folder[]>('PUT', `/api/folders/${enc(id)}/label`, { label }),
  /** The list left; 409 `folder-in-use` (`FolderInUse`) while schedules start their runs there. */
  removeFolder: (id: string) => request<Folder[]>('DELETE', `/api/folders/${enc(id)}`),
  setDefaultFolder: (id: string) => request<Folder[]>('PUT', `/api/folders/${enc(id)}/default`),
  /** D169: what binding folder `id` to profile `to` moves there. */
  folderBindPreview: (id: string, to: string) => request<FolderBindPreview>('GET', `/api/folders/${enc(id)}/user-profile/preview?to=${enc(to)}`),
  /** D169: binds folder `id` to a profile (`null` shares it again); the password of the profile it goes to (or of its owner to unbind). */
  bindFolder: (id: string, userProfileId: string | null, password?: string) =>
    request<{ readonly folderId: string; readonly userProfileId: string | null; readonly moved: readonly string[]; readonly schedules: number }>('PUT', `/api/folders/${enc(id)}/user-profile`, { userProfileId, ...(password ? { password } : {}) }),

  // D48, additive (docs/peers.md): Settings → Machines.
  machines: () => request<MachinesView>('GET', '/api/machines'),
  /** D65: what a take-over would do (both machines' view), before anything changes. */
  takeoverPreview: (body: { readonly sessionId: string; readonly targetMachine: string | null; readonly clonePaths?: Readonly<Record<string, string>>; readonly placement?: TargetPlacement | null; readonly workspaceFiles?: WorkspaceFileChoice; readonly excludeRepos?: readonly string[]; readonly includeRepos?: readonly string[]; readonly stashTargets?: readonly string[]; readonly overwriteTargets?: readonly string[]; readonly conversationOnly?: boolean }) =>
    request<TakeoverPreview>('POST', '/api/takeover/preview', body),
  /** D65: starts the take-over (202; poll {@link takeoverRun}). */
  takeoverStart: (body: { readonly sessionId: string; readonly targetMachine: string | null; readonly clonePaths?: Readonly<Record<string, string>>; readonly placement?: TargetPlacement; readonly confirmStopTerminal?: boolean; readonly workspaceFiles?: WorkspaceFileChoice; readonly excludeRepos?: readonly string[]; readonly includeRepos?: readonly string[]; readonly stashTargets?: readonly string[]; readonly overwriteTargets?: readonly string[]; readonly cleanupSource?: boolean; readonly conversationOnly?: boolean }) =>
    request<TakeoverRun>('POST', '/api/takeover', body),
  /** D156: what Clean up on this computer… would do for a moved agent of this computer (nothing changes). */
  moveCleanupPreview: (sessionId: string) => request<SourceCleanupReport>('GET', `/api/takeover/cleanup/${enc(sessionId)}`),
  /** D156: runs it (the agent archived, its carried worktrees and conversation file removed when safe); answers what was removed and what is left. */
  moveCleanupRun: (sessionId: string) => request<SourceCleanupReport>('POST', `/api/takeover/cleanup/${enc(sessionId)}`),
  /** D110: the target machine's folder picker (`machine` = `null` for this one): the starting places, or one folder's subfolders. */
  takeoverFolders: (machine: string | null, path?: string | null) => request<TargetDirListing>('POST', '/api/takeover/folders', { ...(machine ? { machine } : {}), ...(path ? { path } : {}) }),
  takeoverRun: (id: string) => request<TakeoverRun>('GET', `/api/takeover/runs/${enc(id)}`),
  /** D154: the moves list (this machine's and the paired machines' take-overs, running and recent). */
  moves: () => request<MoveRecord[]>('GET', '/api/moves'),
  /** D154: one move with the git commands both machines ran (a paired machine's is asked there). */
  move: (id: string) => request<MoveDetail>('GET', `/api/moves/${enc(id)}`),
  /** D154: a finished move leaves the list (409 `running`). */
  dismissMove: (id: string) => request<void>('POST', `/api/moves/${enc(id)}/dismiss`),
  /** D155: what moving a chat would do (both computers' view; `lookAt` maps each looked-at folder to a folder there or `null`). */
  chatMovePreview: (body: { readonly chatId: string; readonly targetMachine: string | null; readonly lookAt?: Readonly<Record<string, string | null>> }) => request<ChatMovePreview>('POST', '/api/takeover/chat/preview', body),
  /** D155: starts moving a chat (202; poll {@link chatMoveRun}). */
  chatMoveStart: (body: { readonly chatId: string; readonly targetMachine: string | null; readonly lookAt?: Readonly<Record<string, string | null>> }) => request<ChatMoveRun>('POST', '/api/takeover/chat', body),
  chatMoveRun: (id: string) => request<ChatMoveRun>('GET', `/api/takeover/chat/runs/${enc(id)}`),
  /** D65: the one-click delete of a temporary branch left on a remote; `machineId` = the machine that pushed it (`null` = this one). */
  takeoverDeleteLeftover: (machineId: string | null, leftoverId: string) =>
    request<{ readonly deleted: boolean }>('POST', machineId ? `/api/machines/${enc(machineId)}/api/takeover/leftovers/${enc(leftoverId)}/delete` : `/api/takeover/leftovers/${enc(leftoverId)}/delete`),
  renameSelf: (name: string) => request<{ id: string; name: string }>('PUT', '/api/machines/self', { name }),
  setListener: (body: PeerListenerInput) => request<PeerListenerState>('PUT', '/api/machines/listener', body),
  /** "Allow a new peer": a one-time code for the other machine. */
  pairingCode: () => request<PairingCode>('POST', '/api/machines/pairing-code'),
  /** "Add machine": 201; 409 `pairing-refused` (wrong / expired / used code), 502 `peer-unreachable`, 422 `invalid`. */
  addMachine: (body: AddMachineInput) => request<Machine>('POST', '/api/machines', body),
  renameMachine: (id: string, name: string) => request<Machine>('PUT', `/api/machines/${enc(id)}`, { name }),
  removeMachine: (id: string) => request<null>('DELETE', `/api/machines/${enc(id)}`),
  /** D71: the sidebar layout shared with machine `id`, on / off (turning it on merges both layouts). */
  setMachineSidebarSync: (id: string, enabled: boolean) => request<Machine>('PUT', `/api/machines/${enc(id)}/sidebar-sync`, { enabled }),
  /** Fix · peer reconnects: Reconnect now (cuts the wait, tries at once; answers when the attempt is over). */
  reconnectMachine: (id: string) => request<ReconnectResult>('POST', `/api/machines/${enc(id)}/reconnect`),

  // D73, additive (docs/devices.md): Settings → Devices (this machine's UI only) and the device's own settings.
  devices: () => request<DevicesView>('GET', '/api/devices'),
  setDeviceAccess: (body: DeviceAccessInput) => request<DeviceAccessState>('PUT', '/api/devices/access', body),
  /** "Pair a device": a one-time code and the URL its QR code carries; 409 `access-off`. */
  devicePairingCode: () => request<DevicePairingCode>('POST', '/api/devices/pairing'),
  cancelDevicePairing: () => request<null>('DELETE', '/api/devices/pairing'),
  renameDevice: (id: string, name: string) => request<Device>('PUT', `/api/devices/${enc(id)}`, { name }),
  /** Revoke: the device loses access at once. */
  revokeDevice: (id: string) => request<null>('DELETE', `/api/devices/${enc(id)}`),
  /** Who is asking: the paired device (or `null` on this machine), the VAPID key, the push toggles. */
  deviceSelf: () => request<DeviceSelfView>('GET', '/api/device'),
  renameThisDevice: (name: string) => request<Device>('PUT', '/api/device', { name }),
  saveDevicePush: (body: DevicePushInput) => request<DeviceSelfView>('PUT', '/api/device/push', body),
  deleteDevicePush: () => request<DeviceSelfView>('DELETE', '/api/device/push'),
  testDevicePush: () => request<{ readonly ok: boolean; readonly error?: string }>('POST', '/api/device/push/test'),
  /** D189 (a paired phone): the computers it can switch to, this one first. */
  deviceComputers: () => request<DeviceComputer[]>('GET', '/api/device/computers'),
  /** D189 (a paired phone): a one-time switch to another computer; open the answered URL. */
  deviceHandover: (machineId: string) => request<{ readonly url: string }>('POST', '/api/device/handover', { machineId }),
  /** D84: the clean-up dry run (nothing changes). */
  cleanupScan: () => request<CleanupScan>('GET', '/api/cleanup'),
  saveCleanupSettings: (body: CleanupSettings) => request<CleanupSettings>('PUT', '/api/cleanup/settings', body),
  /** D84: removes the ticked items (202; poll {@link cleanupRun}); 422 `confirmation-required`, 409 `busy`. */
  startCleanup: (body: CleanupRunRequest) => request<CleanupRun>('POST', '/api/cleanup/runs', body),
  cleanupRun: (id: string) => request<CleanupRun>('GET', `/api/cleanup/runs/${enc(id)}`),
  /** D191: stray worktrees and leftovers (read-only scan) and the branches still restorable; `machine` = a paired computer's (its peer API). */
  strayScan: (machine: string | null = null) => request<{ readonly scan: StrayScan; readonly restorable: readonly StrayRestorable[] }>('GET', onMachine(machine, '/api/cleanup/strays')),
  /** D191: cleans the ticked items (`force` = risky ones too, confirmed); 409 `busy`. */
  cleanStrays: (body: StrayCleanRequest, machine: string | null = null) => request<StrayCleanResult>('POST', onMachine(machine, '/api/cleanup/strays/clean'), body),
  /** D191: puts a deleted branch back at its tip. */
  restoreStray: (body: StrayRestoreRequest, machine: string | null = null) => request<{ readonly restorable: readonly StrayRestorable[] }>('POST', onMachine(machine, '/api/cleanup/strays/restore'), body),
  /** D85: the tutorial's state on this machine (docs/tutorial.md). */
  tutorial: () => request<TutorialState>('GET', '/api/tutorial'),
  /** D85: a tour (`main` or a What's-new feature id) was finished or skipped. */
  recordTour: (id: string, body: TourOutcome) => request<TutorialState>('PUT', `/api/tutorial/tours/${enc(id)}`, body),
} as const;

/**
 * D48: a route on machine `machine` (`null` = this machine): the path as it is, or
 * through that machine's peer API (`/api/machines/{id}/api/…`); answers come back
 * namespaced (remote ids, `docs/peers.md` → *Proxy*).
 */
export function onMachine(machine: string | null, path: string): string {
  return machine ? `/api/machines/${enc(machine)}${path}` : path;
}

/** D63 (`docs/accounts.md`): Settings → Accounts' calls on a machine (`null` = this one; a paired machine's go through its peer API). */
export function accountsApi(machine: string | null) {
  const at = (path: string): string => onMachine(machine, path);
  return {
    overview: (refresh = false) => request<AccountsOverview>('GET', at(`/api/accounts${refresh ? '?refresh=1' : ''}`)),
    saveSettings: (body: Partial<AccountSettings> | Record<string, unknown>) => request<AccountSettings>('PUT', at('/api/accounts/settings'), body),
    createProfile: (body: NewProfileInput) => request<AccountProfile>('POST', at('/api/accounts/profiles'), body),
    updateProfile: (id: string, body: { name?: string; enabled?: boolean; shareSettings?: boolean }) => request<AccountProfile>('PUT', at(`/api/accounts/profiles/${enc(id)}`), body),
    /** D192: binds the account to a Switchboard profile (`null` = Everyone); admins only. */
    bindToProfile: (id: string, userProfileId: string | null) => request<AccountProfile>('PUT', at(`/api/accounts/profiles/${enc(id)}/profile`), { userProfileId }),
    deleteProfile: (id: string, removeFiles = false) => request<null>('DELETE', at(`/api/accounts/profiles/${enc(id)}${removeFiles ? '?removeFiles=1' : ''}`)),
    order: (cli: CliProviderId, order: readonly string[]) => request<AccountsOverview>('PUT', at('/api/accounts/order'), { cli, order }),
    check: (id: string) => request<AccountProfile>('POST', at(`/api/accounts/profiles/${enc(id)}/check`)),
    syncSettings: (id: string) => request<{ shared: string[]; mcp: string }>('POST', at(`/api/accounts/profiles/${enc(id)}/sync-settings`)),
    signIn: (id: string, body: { email?: string; deviceCode?: boolean; provider?: string; apiKey?: string } = {}) => request<AccountSignIn>('POST', at(`/api/accounts/profiles/${enc(id)}/signin`), body),
    signInState: (id: string) => request<AccountSignIn>('GET', at(`/api/accounts/signin/${enc(id)}`)),
    pasteBack: (id: string, value: string) => request<AccountSignIn>('POST', at(`/api/accounts/signin/${enc(id)}/paste`), { value }),
    cancelSignIn: (id: string) => request<AccountSignIn>('DELETE', at(`/api/accounts/signin/${enc(id)}`)),
    signOut: (id: string) => request<{ ok: boolean; message: string; profile?: AccountProfile }>('POST', at(`/api/accounts/profiles/${enc(id)}/signout`)),
  };
}

/** D48 (P3): the New-session form's calls on the chosen machine (`null` = this one). */
export function machineApi(machine: string | null) {
  return {
    savedFolders: () => request<Folder[]>('GET', onMachine(machine, '/api/folders')),
    models: (provider?: CliProviderId) => request<ModelSettings>('GET', onMachine(machine, `/api/models${query({ provider })}`)),
    /** D63: that machine's account profiles (the forms' Account row). */
    accounts: () => request<AccountsOverview>('GET', onMachine(machine, '/api/accounts')),
    /** D62: that machine's CLIs (the forms' CLI row for a start there). */
    clis: () => request<CliOverview>('GET', onMachine(machine, '/api/clis')),
    solutions: (folder?: string) => request<SolutionGroup[]>('GET', onMachine(machine, `/api/solutions${query({ folder })}`)),
    branchingPreflight: (body: BranchingPreflightRequest) => request<BranchingPreflight>('POST', onMachine(machine, '/api/branching/preflight'), body),
    createSession: (body: NewSession | NewRepoSession | NewSimpleSession) => request<Session>('POST', onMachine(machine, '/api/sessions'), body),
    /** D57: a staged upload for the start's first message (its id goes in `attachments`), on that machine. */
    uploadAttachment: (body: AttachmentUpload) => request<Attachment>('POST', onMachine(machine, '/api/attachments'), body),
    // D48 P4: the machine's terminal sessions and its hooks.
    terminalSessions: () => request<TerminalSession[]>('GET', onMachine(machine, '/api/terminal-sessions')),
    /** 201 a new hooked session (200 one that existed); 404, 409 `already-in-switchboard`. */
    hookTerminal: (id: string) => request<Session>('POST', onMachine(machine, `/api/terminal-sessions/${enc(id)}/hook`)),
    hooks: () => request<HooksStatus>('GET', onMachine(machine, '/api/hooks')),
    installHooks: () => request<HooksStatus>('POST', onMachine(machine, '/api/hooks/install')),
    removeHooks: () => request<HooksStatus>('POST', onMachine(machine, '/api/hooks/remove')),
    // D170: the machine's terminals (its socket: `terminalSocketUrl`).
    terminals: () => request<TerminalsView>('GET', onMachine(machine, '/api/terminals')),
    openTerminal: (body: { readonly shell?: string; readonly folderId?: string; readonly cwd?: string; readonly cols?: number; readonly rows?: number }) => request<TerminalInfo>('POST', onMachine(machine, '/api/terminals'), body),
    terminal: (id: string) => request<TerminalInfo>('GET', onMachine(machine, `/api/terminals/${enc(id)}`)),
    closeTerminal: (id: string) => request<null>('DELETE', onMachine(machine, `/api/terminals/${enc(id)}`)),
  } as const;
}

/** D170: the WebSocket URL of terminal `id` on `machine` (`null` = this computer), on this page's origin. */
export function terminalSocketUrl(machine: string | null, id: string): string {
  // This file also compiles without the DOM types (the server's tsconfig): read the page's location loosely.
  const page = (globalThis as { location?: { protocol: string; host: string } }).location ?? { protocol: 'http:', host: '127.0.0.1' };
  const scheme = page.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${page.host}${onMachine(machine, `/api/terminals/${enc(id)}/socket`)}`;
}

/** The client's type (for test doubles). */
export type Api = typeof api;

/**
 * D61: the MCP servers page's calls for one folder (`folder` = a saved folder's id)
 * on machine `machine` (`null` = this one; a paired machine's go through its peer
 * API, `docs/mcp.md` → *Peers*).
 */
export function mcpApi(machine: string | null, folder: string | undefined) {
  const at = (path: string, extra: Readonly<Record<string, string | undefined>> = {}): string => onMachine(machine, `${path}${query({ folder, ...extra })}`);
  return {
    view: () => request<McpView>('GET', at('/api/mcp')),
    check: (name?: string) => request<McpActionResult>('POST', at('/api/mcp/check'), name ? { name } : {}),
    definition: (name: string, scope: string) => request<McpServerDefinition>('GET', at(`/api/mcp/servers/${enc(name)}`, { scope })),
    add: (input: McpServerInput) => request<McpActionResult>('POST', at('/api/mcp/servers'), input),
    edit: (name: string, scope: string, input: McpServerInput) => request<McpActionResult>('PUT', at(`/api/mcp/servers/${enc(name)}`, { scope }), input),
    remove: (name: string, scope: string) => request<McpActionResult>('DELETE', at(`/api/mcp/servers/${enc(name)}`, { scope })),
    reconnect: (name: string) => request<McpActionResult>('POST', at(`/api/mcp/servers/${enc(name)}/reconnect`)),
    toggle: (name: string, enabled: boolean) => request<McpActionResult>('POST', at(`/api/mcp/servers/${enc(name)}/toggle`), { enabled }),
    startAuth: (name: string, reset: boolean) => request<McpAuthState>('POST', at(`/api/mcp/servers/${enc(name)}/auth`), { reset }),
    authState: (id: string) => request<McpAuthState>('GET', onMachine(machine, `/api/mcp/auth/${enc(id)}`)),
    submitCallback: (id: string, callbackUrl: string) => request<McpAuthState>('POST', onMachine(machine, `/api/mcp/auth/${enc(id)}/callback`), { callbackUrl }),
    cancelAuth: (id: string) => request<McpAuthState>('DELETE', onMachine(machine, `/api/mcp/auth/${enc(id)}`)),
    // D62 P7: Codex CLI's / OpenCode's servers through their own CLIs.
    cliView: (provider: CliProviderId) => request<CliMcpView>('GET', at(`/api/mcp/cli/${enc(provider)}`)),
    cliAdd: (provider: CliProviderId, input: CliMcpServerInput) => request<CliMcpView>('POST', at(`/api/mcp/cli/${enc(provider)}/servers`), input),
    cliRemove: (provider: CliProviderId, name: string) => request<CliMcpView>('DELETE', at(`/api/mcp/cli/${enc(provider)}/servers/${enc(name)}`)),
  };
}

/** D63: one sign-in as the server answers it (`src/server/accounts/signin.ts`). */
export interface AccountSignIn {
  readonly id: string;
  readonly profileId: string;
  readonly cli: CliProviderId;
  readonly state: 'starting' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'timeout';
  readonly url: string | null;
  readonly code: string | null;
  readonly instructions: string | null;
  readonly error: string | null;
  readonly command: string;
  readonly canPasteBack: boolean;
  readonly startedAt: string;
  readonly expiresAt: string;
}

/** D89: the URL of an artifact version's bytes (an html one is framed sandboxed, an svg / image is an `<img>`; `download` makes it a download). */
export function artifactRawUrl(sessionId: string, artifactId: string, n: number, download = false): string {
  return `/api/sessions/${enc(sessionId)}/artifacts/${enc(artifactId)}/versions/${n}/raw${download ? '?download' : ''}`;
}
