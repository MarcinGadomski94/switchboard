import { registerUserProfileRoutes } from './api/user-profiles.ts';
import type { CliStatusService } from './cli/status.ts';
import { registerCliRoutes } from './api/clis.ts';
import { registerAccountRoutes } from './api/accounts.ts';
import { registerPluginRoutes } from './api/plugins.ts';
import type { PluginService } from './plugins/service.ts';
import type { SharedAccounts } from './accounts/shared.ts';
import type { AccountHint } from './accounts/hint.ts';
import type { AccountChoice } from './accounts/choice.ts';
import type { AccountService } from './accounts/service.ts';
import type { SignInManager } from './accounts/signin.ts';
import type { UserProfileService } from './user-profiles/service.ts';
import type { FastifyInstance } from 'fastify';
import { registerArtifactRoutes } from './api/artifacts.ts';
import { registerAttachmentRoutes } from './api/attachments.ts';
import type { AttachmentService } from './attachments/service.ts';
import type { ArtifactService } from './artifacts/service.ts';
import { registerBranchingRoutes } from './api/branching.ts';
import { registerFolderRoutes } from './api/folders.ts';
import { registerFrameHelperRoutes } from './api/frame-helper.ts';
import { registerHistoryRoutes } from './api/history.ts';
import { registerHubRoutes } from './api/hub.ts';
import { registerHookRoutes } from './api/hooks.ts';
import { registerInboxRoutes } from './api/inbox.ts';
import { registerMachineRoutes } from './api/machines.ts';
import { registerMcpRoutes } from './api/mcp.ts';
import { registerScheduleRoutes } from './api/schedules.ts';
import { registerServiceRoutes } from './api/service.ts';
import { registerSessionRoutes } from './api/sessions.ts';
import { registerSettingsRoutes } from './api/settings.ts';
import { registerSetupRoutes } from './api/setup.ts';
import { registerSidebarRoutes } from './api/sidebar.ts';
import { registerSolutionRoutes } from './api/solutions.ts';
import { registerSystemRoutes } from './api/system.ts';
import { registerTakeoverRoutes } from './api/takeover.ts';
import { registerMoveRoutes } from './api/moves.ts';
import { registerChatMoveRoutes } from './api/chat-move.ts';
import { registerToolRoutes } from './api/tools.ts';
import { registerUpdateRoutes } from './api/updates.ts';
import type { ServerConfig } from './config.ts';
import type { Store } from './db/store.ts';
import type { FolderService } from './folders/service.ts';
import type { HubBus } from './hub/bus.ts';
import type { SseHub } from './hub/hub.ts';
import type { QuestionPipeline } from './inbox/pipeline.ts';
import type { SystemItemService } from './inbox/system-items.ts';
import type { HookService } from './hooks/service.ts';
import type { McpSignInService } from './mcp/sign-in.ts';
import type { ReviewService } from './review/service.ts';
import type { McpService } from './mcp/service.ts';
import type { PeerService } from './peers/service.ts';
import type { Providers } from './providers.ts';
import type { Scheduler } from './schedules/scheduler.ts';
import type { SetupService } from './setup/service.ts';
import type { SessionSupervisor } from './supervisor/supervisor.ts';
import type { TakeoverRunner } from './takeover/runner.ts';
import type { MoveLog } from './takeover/moves.ts';
import type { TakeoverService } from './takeover/service.ts';
import type { WorktreeManager } from './worktrees/manager.ts';
import type { TodoService } from './todos/service.ts';
import { registerTodoRoutes } from './api/todos.ts';
import { registerDeviceRoutes } from './api/devices.ts';
import { registerCleanupRoutes } from './api/cleanup.ts';
import { registerStrayRoutes } from './api/strays.ts';
import { StrayService } from './cleanup/strays.ts';
import { agentWorking } from './worktrees/auto-clean-wire.ts';
import { scannedRepos } from './worktrees/adopt.ts';
import type { CleanupService } from './cleanup/service.ts';
import type { ArchiveService } from './sessions/archive.ts';
import type { AutoCleanService } from './worktrees/auto-clean.ts';
import type { DeviceService } from './devices/service.ts';
import { registerCheckpointRoutes } from './api/checkpoints.ts';
import type { CheckpointService } from './checkpoints/service.ts';
import type { TutorialService } from './tutorial/service.ts';
import { registerTutorialRoutes } from './api/tutorial.ts';
import type { DraftService } from './drafts/service.ts';
import { registerDraftRoutes } from './api/drafts.ts';
import type { LoopService } from './loops/owned.ts';
import { registerLoopRoutes } from './api/loops.ts';
import { registerSearchRoutes } from './api/search.ts';
import type { SearchService } from './search/service.ts';
import { registerInsightsRoutes } from './api/insights.ts';
import type { InsightsService } from './insights/service.ts';
import type { UsageService } from './insights/usage.ts';
import type { PrWatcher } from './ci/watcher.ts';
import { registerCiRoutes } from './api/ci.ts';
import { registerTurnStatusRoutes } from './api/turn-status.ts';
import { registerReviewRoutes } from './api/review.ts';
import { registerAgentFileRoutes } from './api/agent-files.ts';
import { registerTurnChangesRoutes } from './api/turn-changes.ts';
import { registerProcessRoutes } from './api/processes.ts';
import type { ProcessService } from './processes/service.ts';

/** What API route modules receive when they register. Later items add their services here. */
export interface ApiContext {
  readonly config: ServerConfig;
  /** D109: the shared PR watcher (CI failures, Merge PR, the session header's PR chip; docs/ci.md). */
  readonly ci: PrWatcher;
  /** D63: the account profiles of each CLI and the rules (docs/accounts.md). */
  readonly accounts: AccountService;
  /** D138: the account chosen overall and per Project (docs/accounts.md → Choosing the account); absent in some tests. */
  readonly accountChoice?: AccountChoice;
  /** D98: the paired machines' accounts, shared and merged by identity (absent in demo mode). */
  readonly sharedAccounts?: SharedAccounts;
  /** D194: Claude Code plugins kept in sync on every account and paired computer (docs/plugins.md; absent in demo mode). */
  readonly plugins?: PluginService;
  /** D142: the "can't switch accounts" hint (Settings › Accounts' line; absent in demo mode). */
  readonly accountHint?: AccountHint;
  /** D63: signing profiles in and out. */
  readonly signIn: SignInManager;
  /** D62: the CLIs sessions run on: status, default, command overrides (docs/providers.md). */
  readonly clis: CliStatusService;
  /** The database repositories (db/store.ts, docs/database.md). */
  readonly store: Store;
  /** Computed data sources (providers.ts); demo implementations when SWITCHBOARD_DEMO=1. */
  readonly providers: Providers;
  /** The claude process supervisor (M2.1). */
  readonly supervisor: SessionSupervisor;
  /** Git worktrees, their PR state and the session diff (M2.2). */
  readonly worktrees: WorktreeManager;
  /** The in-process event bus: services publish the contract's `/hub` events here (M2.3, docs/hub.md). */
  readonly bus: HubBus;
  /** The `/hub` SSE fan-out over {@link bus} (M2.3). */
  readonly hub: SseHub;
  /** Question batches and permission items: the supervisor's control-request handler (M3.1, docs/questions.md). */
  readonly questions: QuestionPipeline;
  /** System Inbox items: failed scheduled runs, removable worktrees, and their actions (M3.3, docs/system-items.md). */
  readonly systemItems: SystemItemService;
  /** First-run setup: wizard state, Browse…'s folder listing (M5.3, docs/setup.md). */
  readonly setup: SetupService;
  /** Saved folders (D14, docs/folders.md): which folder a session, a scan or a schedule works in. */
  readonly folders: FolderService;
  /** Schedules: cron runs from templates, Run now, Pause/Resume (M7.1, docs/schedules.md). */
  readonly scheduler: Scheduler;
  /** Paired machines, the peer listener and the proxy to peers (D48, docs/peers.md). */
  readonly peers: PeerService;
  /** Hand-started terminal sessions: hooks, the hook endpoints, hooked sessions (D48 P4, docs/peers.md). */
  readonly hooks: HookService;
  /** Chat attachments: uploads, storage, serving, a message's inline blocks and paths (D57, docs/chat.md → Attachments). */
  readonly attachments: AttachmentService;
  /** D89: artifacts saved on purpose by the agent or the developer (docs/artifacts.md). */
  readonly artifacts: ArtifactService;
  /** D61: the MCP servers page: list, check, reconnect, sign in, enable / disable, add / edit / remove (docs/mcp.md). */
  readonly mcp: McpService;
  /** D163: MCP sign-in where it happens (an agent's notice, the Needs-you item, reconnect after a sign-in; docs/mcp.md). */
  readonly mcpSignIn?: McpSignInService;
  /** D166: the agents' pending reviews (To review). */
  readonly review?: ReviewService;
  /** D65: this machine's side of taking a session over to / from a paired machine (docs/peers.md). */
  readonly takeover: TakeoverService;
  /** D65: the initiating machine's runner (preview, start, progress). */
  readonly takeoverRunner: TakeoverRunner;
  /** D154: the moves list (running and recent take-overs, merged with the paired machines'; docs/peers.md). */
  readonly moves: MoveLog;
  /** D68: the sessions' todo lists (the UI's routes and the agent's, docs/todos.md). */
  readonly todos: TodoService;
  /** D73: paired devices, the device listener and web push (docs/devices.md). */
  readonly devices: DeviceService;
  /** D165: the user profiles (`docs/profiles.md`); absent in some test contexts (then nothing is scoped by the routes that read it). */
  readonly userProfiles?: UserProfileService;
  /** D80: checkpoints before each turn, revert and Redo (docs/undo.md). */
  readonly checkpoints: CheckpointService;
  /** D85: the tutorial's state on this machine (docs/tutorial.md). */
  readonly tutorial: TutorialService;
  /** D88: the sessions' drafts (docs/chat.md → Drafts). */
  readonly drafts: DraftService;
  /** D94: the loops Switchboard fires itself (docs/loops.md). */
  readonly loops: LoopService;
  /** D97: search across everything (docs/search.md). */
  readonly search: SearchService;
  /** D108: the Insights page (docs/insights.md). */
  readonly insights: InsightsService;
  /** D134: Insights → Usage breakdown (docs/insights.md → Usage breakdown). */
  readonly usage: UsageService;
  /** D127: the processes sessions leave running: tracking, Stop / Keep, the automatic stop (docs/processes.md). */
  readonly processes: ProcessService;
  /** D84: Clean-up's scan and removal (its routes make their own when absent). */
  readonly cleanup?: CleanupService;
  /** D137: the archive: deletes archived sessions after their period (docs/cleanup.md → The archive). */
  readonly archive?: ArchiveService;
  /** D145: the automatic clean-up of merged worktrees (docs/cleanup.md → Automatic clean-up of merged worktrees). */
  readonly autoClean?: AutoCleanService;
  /** D191: stray worktrees and leftovers (docs/worktrees.md → Stray worktrees); its routes make their own when absent. */
  readonly strays?: StrayService;
}

/**
 * Registry of the REST routes (`/api/*`, contracts/local-api.md) and the `/hub`
 * SSE endpoint. Each API area registers from its own module in `api/` with one
 * line here (`docs/lanes.md` has the ownership map). Every contract route exists
 * from M1.4 on and answers 501 until its item implements it. The security guard
 * (security.ts) already covers every route registered here: none of them may be
 * marked `config.public`, except D73's device-listener pairing page and exchange
 * (`/pair`, `/device/v1/pair`), which answer 404 anywhere but the device listener.
 */
export async function registerApiRoutes(app: FastifyInstance, context: ApiContext): Promise<void> {
  await registerSessionRoutes(app, context);
  // D165: the profiles (docs/profiles.md).
  await registerUserProfileRoutes(app, context);
  await registerAttachmentRoutes(app, context);
  await registerInboxRoutes(app, context);
  await registerSolutionRoutes(app, context);
  await registerScheduleRoutes(app, context);
  await registerArtifactRoutes(app, context);
  await registerHistoryRoutes(app, context);
  await registerSettingsRoutes(app, context);
  await registerCliRoutes(app, context);
  await registerAccountRoutes(app, context);
  // D194: Settings › Plugins and the paired computers' plugin exchange (docs/plugins.md).
  await registerPluginRoutes(app, context);
  await registerToolRoutes(app, context);
  await registerFrameHelperRoutes(app, context);
  await registerSystemRoutes(app, context);
  await registerServiceRoutes(app, context);
  await registerSetupRoutes(app, context);
  await registerFolderRoutes(app, context);
  await registerBranchingRoutes(app, context);
  await registerMachineRoutes(app, context);
  await registerTakeoverRoutes(app, context);
  await registerMoveRoutes(app, context);
  await registerChatMoveRoutes(app, context);
  await registerHookRoutes(app, context);
  await registerSidebarRoutes(app, context);
  await registerTodoRoutes(app, context);
  await registerCiRoutes(app, context);
  await registerCheckpointRoutes(app, context);
  await registerUpdateRoutes(app, context);
  await registerMcpRoutes(app, context);
  await registerDeviceRoutes(app, context);
  await registerCleanupRoutes(app, context, context.cleanup);
  // D191: stray worktrees and leftovers (docs/worktrees.md → Stray worktrees).
  await registerStrayRoutes(app, context.strays ?? new StrayService({ store: context.store, dataDir: context.config.dataDir, isWorking: (sessionId) => agentWorking(context.supervisor, sessionId), repos: scannedRepos }));
  await registerTutorialRoutes(app, context);
  await registerDraftRoutes(app, context);
  await registerLoopRoutes(app, context);
  // D124: the agent's turn_status and a session's Not waiting.
  await registerTurnStatusRoutes(app, context);
  await registerReviewRoutes(app, context);
  // D180: the side panel's Files (`src/core/agent-files.ts`).
  await registerAgentFileRoutes(app, context);
  // D180: what each turn changed (`src/core/turn-changes.ts`).
  await registerTurnChangesRoutes(app, context);
  // D127: the processes sessions leave running (and the agent's process_keep).
  await registerProcessRoutes(app, context);
  await registerSearchRoutes(app, context);
  await registerInsightsRoutes(app, context);
  await registerHubRoutes(app, context);
}
