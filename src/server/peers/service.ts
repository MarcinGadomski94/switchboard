import { constants as zlib, createGzip } from 'node:zlib';
import type { ServerResponse } from 'node:http';
import os from 'node:os';
import { AgentDeltaEncoder } from '../../core/agent-delta.ts';
import type { FastifyInstance } from 'fastify';
import type { ArtifactListItem, HubEventName, HubEvents, InboxItem, Schedule, Session, SessionListItem, TerminalLoop, TodoGroup } from '../../core/api.ts';
import { ARCHIVE_PEER_LIMIT } from '../../core/session-archive.ts';
import { withoutAgents } from '../../core/session-list.ts';
import { PEER_HUB_EVENTS, type PeerMachineRef, isSavedArtifact, mapPeerAnswer, peerAnswerKind, peerArtifactItem, peerHubEvent, peerInboxItem, peerSchedule, peerSession, peerPlan, peerTerminalLoop, peerTodoGroup } from '../../core/peer-wire.ts';
import { type MoveRecord, moveFromPeer } from '../../core/moves.ts';
// Plans (D99) hook (docs/plans-removal.md): `peerPlan` above and the Plan type.
import type { Plan } from '../../core/plans.ts';
import { type PowerStatus, readPowerStatus } from '../../core/power.ts';
import { type MachineUpdate, readMachineUpdate } from '../../core/updates.ts';
import { type MachineStats, readMachineStats } from '../../core/machine-stats.ts';
import {
  type AddMachineInput,
  DEFAULT_PEER_PORT,
  type Machine,
  type MachineListSync,
  type MachineState,
  type MachinesView,
  type PairingCode,
  type PeerListenerInput,
  type PeerListenerState,
  type PeerSyncedList,
  PEER_SYNCED_LISTS,
  type ReconnectResult,
  cleanMachineName,
  connectionHint,
  formatPeerAddress,
  isMachineId,
  isPort,
  isRemoteId,
  normalizePairingCode,
  parseIPv4,
  parsePeerAddress,
  parseRemoteId,
} from '../../core/peers.ts';
import type { ServerConfig } from '../config.ts';
import type { MachineRecord } from '../db/repos/machines.ts';
import type { Store } from '../db/store.ts';
import type { HubBus, HubMessage } from '../hub/bus.ts';
import type { RecordChanges } from '../../core/sidebar-records.ts';
import { KEEPALIVE_FRAME, SSE_CONTENT_TYPE, formatEvent } from '../hub/hub.ts';
import { inboxChangedPayload, inboxCount } from '../inbox/wire.ts';
import { TOKEN_COOKIE } from '../security.ts';
import { PEER_RAW_HEADERS, type PeerAnswer, PeerConnection, type PeerConnectionStatus, PeerUnreachableError } from './client.ts';
import { type PeerApiAnswer, type PeerHandlers, buildPeerApp, listenPeer } from './listener.ts';
import { PairingCodes } from './pairing.ts';
import { SidebarSync } from './sidebar-sync.ts';
import { tailscaleIPv4 } from './tailscale.ts';
import { hashPeerToken, hashesMatch, newMachineId, newPeerToken } from './tokens.ts';
// Team (D100) hook (docs/team-removal.md).
import { labelInboxItems } from '../team/hooks.ts';
// Project memory (D107) hook (follow-up 2026-10-16): a paired machine's memoryChanged retries a pending member-memory copy (docs/memory-removal.md).
import { memoryPeerChanged } from '../memory/hooks.ts';
import type { UserProfileRecord } from '../db/repos/user-profiles.ts';
import { type McpSyncComputer, mcpSignInServerOf, readMcpSignInWire } from '../../core/mcp-sign-in.ts';
import type { McpSignInService } from '../mcp/sign-in.ts';
import { type GitHubBindings, readGitHubSignIns } from '../github/bindings.ts';
import type { DeviceService, HandoverOffer } from '../devices/service.ts';
import type { UserProfileService, UserProfileWire } from '../user-profiles/service.ts';
import { runOutsideProfileScope } from '../user-profiles/context.ts';
import { INTERNAL_SCOPE_HEADER, INTERNAL_SECRET, USER_PROFILE_HEADER } from '../user-profiles/scope.ts';

/**
 * D48 "Switchboard peers" (`docs/peers.md`): this machine's identity, its optional
 * peer listener, the pairing of machines, one outbound {@link PeerConnection} per
 * paired machine, and the proxy between the local UI and the peers' APIs.
 *
 * - **Serving:** the peer listener (`listener.ts`) answers the peer API; its
 *   `/peer/v1/api/*` goes through an allow-list into this app's own routes
 *   (`app.inject`, as the local UI would call them), marked with
 *   {@link PEER_REQUEST_HEADER} so they answer local data only and never forward
 *   on to another peer. Its event stream forwards the bus's session and Inbox
 *   events about local sessions.
 * - **Connecting:** each connection keeps the peer's open sessions and Inbox items
 *   cached; `GET /api/sessions` and `GET /api/inbox` add them (namespaced, tagged);
 *   the peer's events are published on the local bus, namespaced.
 * - **Forwarding:** a local request that names a remote id goes to that peer
 *   ({@link forward}) and its answer is namespaced back.
 */

/** Header of a request the peer API injects into the local app (D48): answer local data only, never forward. */
export const PEER_REQUEST_HEADER = 'x-switchboard-peer';

/** D165: the profiles exchange (`docs/profiles.md` → *Paired computers*). */
export const USER_PROFILES_SYNC_PATH = '/peer/v1/user-profiles';

/** D184: the MCP sign-in exchange (`docs/mcp.md` → *Synced with paired computers (D184)*): the mutes and the claude.ai connectors. */
export const MCP_SIGN_IN_SYNC_PATH = '/peer/v1/mcp-sign-in';
/** D190: the route of a profile's shared GitHub sign-in (the only one that carries a token). */
export const GITHUB_SYNC_PATH = '/peer/v1/github';
/** D189: the phones exchange, and a phone's handover offer. */
export const DEVICES_SYNC_PATH = '/peer/v1/devices';
export const DEVICE_HANDOVER_PATH = '/peer/v1/devices/handover';

/** Settings key of this install's identity. */
export const SELF_SETTING = 'peers.self';

/** Settings key of the peer listener switch. */
export const LISTENER_SETTING = 'peers.listener';

/** Time limit of the calls that fetch or create on the peer (a start with worktrees, the branching preflight). */
export const PEER_LONG_TIMEOUT_MS = 180_000;

/** Time limit of the other forwarded calls. */
export const PEER_FORWARD_TIMEOUT_MS = 30_000;

/**
 * Fix · peer reconnects: how long an action on a `reconnecting` machine is held
 * for the reconnection before it is refused (ASSUMED reconnect-hold).
 */
export const PEER_HOLD_MS = 10_000;

/** 1.24 perf: a paired machine's offline snapshot is written at most this often. */
export const SNAPSHOT_SAVE_MS = 2_000;

/** D52: a peer's schedules / terminal loops are fetched again when a list read finds them older than this. */
export const PEER_LIST_STALE_MS = 10_000;

/** D52: the lists of a peer that are kept as last known (and snapshotted), with the peer API route each comes from. D68: its todos (the Todos page). */
/** Plans (D99) hook: its plans (`GET /api/plans`). */
/** D137 follow-up 2026-10-26: its archived sessions (the newest `ARCHIVE_PEER_LIMIT`, without agents), for this computer's Archived list. */
/** D154: its moves (`GET /api/moves`: the take-overs its runner drives, running and recently finished). */
/** 2026-11-18: how long the listener waits before trying again when it could not listen (no Tailscale address yet). */
export const LISTENER_RETRY_MS = 30_000;

const PEER_LISTS = { schedules: '/api/schedules', 'terminal-loops': '/api/terminal-loops', todos: '/api/todos', artifacts: '/api/artifacts', plans: '/api/plans', archived: '/api/sessions?closed=only', moves: '/api/moves' } as const;

/** D52: one of {@link PEER_LISTS}. */
export type PeerListKind = keyof typeof PEER_LISTS;

/**
 * The peer API's allow-list (`docs/peers.md` → *What a peer may call*): method +
 * path (no query). Everything else is 403 `peer-forbidden`: no settings, no folder
 * management, no tools, no terminal handoff (attach / detach), no teleport, no
 * history. D52 added the schedules and the terminal sessions' loops.
 */
export const PEER_API_ALLOW: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ['GET', /^\/api\/sessions$/],
  // D165: move that computer's agent to another profile (the profiles are synced, so the password check works there).
  ['PUT', /^\/api\/sessions\/[^/]+\/user-profile$/],
  ['POST', /^\/api\/sessions$/],
  ['GET', /^\/api\/sessions\/[^/]+$/],
  ['GET', /^\/api\/sessions\/[^/]+\/(?:events|diff)$/],
  // D90: which views the Diff tab offers for that machine's session (a peer before D90 answers 404: only the default view).
  ['GET', /^\/api\/sessions\/[^/]+\/diff\/targets$/],
  // D90 ruling: the session tab's "Diff · n" of the view shown (a peer without it answers 404: the tab falls back to the detail's files).
  ['GET', /^\/api\/sessions\/[^/]+\/diff\/count$/],
  // D180 follow-up 2026-11-20 (developer: "work across computers"): the side panel's Files and a turn's changes of that
  // machine's agent, READ only, with that machine's own checks (its folders, secrets held back until asked). Never
  // `POST …/files/open` (it would open an app on that machine): the route refuses a peer request too.
  ['GET', /^\/api\/sessions\/[^/]+\/files(?:\/(?:roots|dir|meta|text|raw|page|page\/info))?$/],
  ['GET', /^\/api\/sessions\/[^/]+\/turn-changes(?:\/diff)?$/],
  // D51: a Workflow agent's conversation (its transcript on that machine).
  ['GET', /^\/api\/sessions\/[^/]+\/workflow-agents\/[^/]+\/chat$/],
  // Fix · long messages: a cut event's whole text (from the transcript on that machine).
  ['GET', /^\/api\/sessions\/[^/]+\/events\/[^/]+\/full$/],
  // D50: Stop (interrupt) and the background-task stop work on a peer's session too.
  ['POST', /^\/api\/sessions\/[^/]+\/(?:messages|pause|resume|close|reopen|interrupt)$/],
  // D124: Not waiting on that machine's session (its turn wait is stored there).
  ['POST', /^\/api\/sessions\/[^/]+\/not-waiting$/],
  // D166: Mark reviewed (an agent's pending review; stored on that agent's computer).
  ['POST', /^\/api\/sessions\/[^/]+\/reviewed$/],
  // D83: continue that machine's session in a fresh one (the handover and the new session run there).
  ['POST', /^\/api\/sessions\/[^/]+\/fresh$/],
  // D72: Continue in Switchboard of a hooked terminal session runs on the machine whose terminal it is.
  ['POST', /^\/api\/sessions\/[^/]+\/continue-in-switchboard$/],
  // D171: that computer's agent switches to CLI mode / back to chat mode there (the terminal runs on its computer).
  ['POST', /^\/api\/sessions\/[^/]+\/cli-mode$/],
  ['DELETE', /^\/api\/sessions\/[^/]+\/cli-mode$/],
  ['POST', /^\/api\/sessions\/[^/]+\/events\/[^/]+\/resend$/],
  // D103: Edit / Remove of a message held on that machine (its supervisor holds it; a peer before D103 answers 404).
  ['POST', /^\/api\/sessions\/[^/]+\/events\/[^/]+\/withdraw$/],
  // D80: Undo a turn of that machine's session (its checkpoints live in its repos; the revert runs there).
  ['GET', /^\/api\/sessions\/[^/]+\/checkpoints(?:\/[^/]+)?$/],
  ['POST', /^\/api\/sessions\/[^/]+\/checkpoints\/(?:redo|[^/]+\/revert)$/],
  ['POST', /^\/api\/sessions\/[^/]+\/background\/stop$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/(?:title|remote|model)$/],
  // D106: chats work like sessions: start one there, its folders to look at, delete it.
  ['POST', /^\/api\/chats$/],
  ['PUT', /^\/api\/chats\/[^/]+\/look-at$/],
  ['DELETE', /^\/api\/chats\/[^/]+$/],
  // D170: that computer's terminals (list, open, one, close); their sockets go through `/peer/v1/terminals/{id}/socket`.
  ['GET', /^\/api\/terminals(?:\/[^/]+)?$/],
  ['POST', /^\/api\/terminals$/],
  ['DELETE', /^\/api\/terminals\/[^/]+$/],
  // D182 follow-up 2026-11-20: the terminal at the bottom of that computer's agent's conversation (started there, in the
  // agent's folder, with its own checks); its socket and close are D170's above.
  ['POST', /^\/api\/sessions\/[^/]+\/terminal$/],
  ['GET', /^\/api\/inbox$/],
  ['POST', /^\/api\/questions\/batch\/[^/]+\/answers$/],
  ['POST', /^\/api\/inbox\/[^/]+\/actions\/[^/]+$/],
  ['GET', /^\/api\/folders$/],
  ['GET', /^\/api\/models$/],
  // D62: that machine's CLIs (the New-session form's CLI row for a start there) and a switch of its session's CLI.
  ['GET', /^\/api\/clis$/],
  ['POST', /^\/api\/sessions\/[^/]+\/provider$/],
  // D63: that machine's account profiles (list, rules, profiles, sign in / out with the paste-back) and a session's account / pin.
  ['GET', /^\/api\/accounts$/],
  ['PUT', /^\/api\/accounts\/(?:settings|order|profiles\/[^/]+)$/],
  ['POST', /^\/api\/accounts\/profiles(?:\/[^/]+\/(?:check|sync-settings|signin|signout))?$/],
  ['DELETE', /^\/api\/accounts\/profiles\/[^/]+$/],
  ['GET', /^\/api\/accounts\/signin\/[^/]+$/],
  ['POST', /^\/api\/accounts\/signin\/[^/]+\/paste$/],
  ['DELETE', /^\/api\/accounts\/signin\/[^/]+$/],
  // D98: the shared accounts' exchange (this machine's accounts, names and order for the caller's; never a credential).
  ['POST', /^\/api\/accounts\/shared$/],
  // D194: the plugin list's exchange (the list and each computer's install status; never a credential). Pairing is the trust.
  ['POST', /^\/api\/plugins\/shared$/],
  ['POST', /^\/api\/sessions\/[^/]+\/account$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/profile-pin$/],
  ['GET', /^\/api\/solutions$/],
  ['POST', /^\/api\/branching\/preflight$/],
  ['GET', /^\/api\/terminal-sessions$/],
  ['POST', /^\/api\/terminal-sessions\/[^/]+\/hook$/],
  ['GET', /^\/api\/hooks$/],
  ['POST', /^\/api\/hooks\/(?:install|remove)$/],
  // D52: the schedules (list, Save schedule = create / Edit, Run now, Pause / Resume, Delete) and the terminal sessions' loops.
  ['GET', /^\/api\/schedules$/],
  ['POST', /^\/api\/schedules$/],
  ['POST', /^\/api\/schedules\/[^/]+\/(?:run|pause|resume)$/],
  ['DELETE', /^\/api\/schedules\/[^/]+$/],
  ['GET', /^\/api\/terminal-loops$/],
  // D57: attachments: upload to a session (or staged for a start there), and serve them (the file lives on that machine).
  ['POST', /^\/api\/sessions\/[^/]+\/attachments$/],
  ['GET', /^\/api\/sessions\/[^/]+\/attachments\/[^/]+$/],
  ['POST', /^\/api\/attachments$/],
  // D61: the MCP servers page: that machine's servers (list, check, reconnect, sign in, enable / disable, add / edit / remove).
  ['GET', /^\/api\/mcp$/],
  ['POST', /^\/api\/mcp\/check$/],
  ['POST', /^\/api\/mcp\/servers$/],
  ['GET', /^\/api\/mcp\/servers\/[^/]+$/],
  ['PUT', /^\/api\/mcp\/servers\/[^/]+$/],
  ['DELETE', /^\/api\/mcp\/servers\/[^/]+$/],
  ['POST', /^\/api\/mcp\/servers\/[^/]+\/(?:reconnect|toggle|auth)$/],
  ['GET', /^\/api\/mcp\/auth\/[^/]+$/],
  ['POST', /^\/api\/mcp\/auth\/[^/]+\/callback$/],
  ['DELETE', /^\/api\/mcp\/auth\/[^/]+$/],
  // D62 P7: that machine's Codex CLI / OpenCode MCP servers.
  ['GET', /^\/api\/mcp\/cli\/[^/]+$/],
  ['POST', /^\/api\/mcp\/cli\/[^/]+\/servers$/],
  ['DELETE', /^\/api\/mcp\/cli\/[^/]+\/servers\/[^/]+$/],
  // D65: taking a session over: each end's operations (the initiating machine's runner drives them) and the leftover temp branches.
  ['POST', /^\/api\/takeover\/source\/(?:inspect|stop|capture|stop-terminal|files|chunk|finish|rollback|cleanup)$/],
  ['POST', /^\/api\/takeover\/target\/(?:plan|chunk|apply|abort|resume|close)$/],
  // D152: a complete move: the workspace's own files (read on the source, staged and placed on the target, both strictly checked).
  ['POST', /^\/api\/takeover\/source\/(?:workspace-files|workspace-chunk)$/],
  ['POST', /^\/api\/takeover\/target\/workspace-chunk$/],
  // D155: moving a chat: each end's chat operations (its record, look-at folders, attachments, scratch files, artifacts; the receiver checks names, caps and checksums).
  ['POST', /^\/api\/takeover\/chat\/source\/(?:inspect|data|data-chunk|release)$/],
  ['POST', /^\/api\/takeover\/chat\/target\/(?:plan|data-chunk|resume|abort|close)$/],
  // D152: which repos a session works in (the agent view's "Works in" for that machine's session).
  ['GET', /^\/api\/sessions\/[^/]+\/works-in$/],
  // D110: the target's folder picker and the verification of the chosen folders (read-only; folders only, inside the home / saved folders).
  ['POST', /^\/api\/takeover\/target\/(?:folders|verify)$/],
  ['GET', /^\/api\/takeover\/leftovers$/],
  // D191 follow-up 2026-12-01: that computer's stray worktrees and leftovers (its Inbox notice's Review opens its list): scan, clean, restore there.
  ['GET', /^\/api\/cleanup\/strays$/],
  ['POST', /^\/api\/cleanup\/strays\/(?:clean|restore)$/],
  // D68: a session's todo list (read, add, edit / tick, reorder, delete, clear done) and every session's (the Todos page).
  ['GET', /^\/api\/sessions\/[^/]+\/todos$/],
  ['POST', /^\/api\/sessions\/[^/]+\/todos(?:\/clear-done)?$/],
  // D75: ▶ Start (in progress + the start message sent there); D76: ▸ Run in new session (the run session starts on that machine).
  ['POST', /^\/api\/sessions\/[^/]+\/todos\/[^/]+\/(?:start|run)$/],
  // D81: quick capture into that machine's session (its machine asks its agent to fill the item in).
  ['POST', /^\/api\/sessions\/[^/]+\/todos\/capture$/],
  // D109: Import issues… into that machine's session (its gh, its Jira connection: no credential travels), and its PR chip.
  ['GET', /^\/api\/sessions\/[^/]+\/todos\/import\/sources$/],
  ['POST', /^\/api\/sessions\/[^/]+\/todos\/import(?:\/preview)?$/],
  ['GET', /^\/api\/sessions\/[^/]+\/ci$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/todos\/[^/]+$/],
  ['DELETE', /^\/api\/sessions\/[^/]+\/todos\/[^/]+$/],
  ['GET', /^\/api\/todos$/],
  ['POST', /^\/api\/takeover\/leftovers\/[^/]+\/delete$/],
  // D154: the moves list (its own moves only to a peer), one move with its git commands, and a finished move's dismiss.
  ['GET', /^\/api\/moves$/],
  ['GET', /^\/api\/moves\/[^/]+$/],
  ['POST', /^\/api\/moves\/[^/]+\/dismiss$/],
  // D89: that machine's saved artifacts (the Artifacts page's list; a session's list, one artifact, a version's bytes, Save as artifact, Delete).
  ['GET', /^\/api\/artifacts$/],
  ['GET', /^\/api\/sessions\/[^/]+\/artifacts(?:\/[^/]+(?:\/versions\/[^/]+\/raw)?)?$/],
  ['POST', /^\/api\/sessions\/[^/]+\/artifacts$/],
  ['DELETE', /^\/api\/sessions\/[^/]+\/artifacts\/[^/]+$/],
  // D200: the developer opened one of its artifacts here.
  ['POST', /^\/api\/sessions\/[^/]+\/artifacts\/[^/]+\/opened$/],
  // D89 follow-up: Delete on the Artifacts page for an artifact of that machine whose session is gone.
  ['DELETE', /^\/api\/artifacts\/[^/]+$/],
  // D88: a session's drafts live on the machine that runs it (read, save, clear).
  ['GET', /^\/api\/sessions\/[^/]+\/drafts$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/drafts\/[^/]+$/],
  ['DELETE', /^\/api\/sessions\/[^/]+\/drafts\/[^/]+$/],
  // D94: a session's Switchboard loops fire on the machine that runs it (list, create, edit, pause / resume, run now, cancel).
  ['GET', /^\/api\/sessions\/[^/]+\/loops$/],
  ['POST', /^\/api\/sessions\/[^/]+\/loops$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/loops\/[^/]+$/],
  ['POST', /^\/api\/sessions\/[^/]+\/loops\/[^/]+\/(?:pause|resume|run)$/],
  ['DELETE', /^\/api\/sessions\/[^/]+\/loops\/[^/]+$/],
  // D97: that machine's search (its own index; a peer-injected search never fans out further).
  ['GET', /^\/api\/search$/],
  // D127: the processes its sessions left running (listed, stopped and kept on that machine; a peer's own request never fans out).
  ['GET', /^\/api\/processes$/],
  ['GET', /^\/api\/sessions\/[^/]+\/processes$/],
  ['POST', /^\/api\/sessions\/[^/]+\/processes\/\d+\/stop$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/processes\/\d+\/keep$/],
  // D108: that machine's Insights (its own data) and its rows of a period (the merged view's pull).
  // D134: its Usage breakdown and its per-turn rows (the merged breakdown's pull).
  ['GET', /^\/api\/insights(?:\/rows|\/usage(?:\/rows)?)?$/],
  // Plans (D99) hook: that machine's plans (they run there): read, create / edit / delete, items, dependencies, start / pause / resume / cancel, mode and holds.
  // D121: an item's Reopen too, like retry and Mark done. D199: where its tests run (`tests`). D215: Restart of a stopped step, or of all of them (D139).
  ['GET', /^\/api\/plans(?:\/[^/]+)?$/],
  ['POST', /^\/api\/plans$/],
  ['PUT', /^\/api\/plans\/[^/]+(?:\/(?:mode|holds|tests|folder|items\/[^/]+))?$/],
  ['DELETE', /^\/api\/plans\/[^/]+(?:\/items\/[^/]+|\/edges\/[^/]+\/[^/]+)?$/],
  ['POST', /^\/api\/plans\/[^/]+\/(?:items|edges|start|pause|resume|cancel|head-dev|restart-stopped)$/],
  ['POST', /^\/api\/plans\/[^/]+\/items\/[^/]+\/(?:retry|restart|done|reopen|merge|open-pr|send-back)$/],
  // Team (D100) hook (docs/team.md → Sync): the team exchange, and acting on a member on the machine that runs it
  // (adopt one of its sessions, edit, pause / resume, return, remove, move, approve its requests, hand-offs).
  ['POST', /^\/api\/team\/sync$/],
  ['GET', /^\/api\/team(?:\/members\/[^/]+|\/moves\/[^/]+)?$/],
  ['POST', /^\/api\/team\/(?:members|handoffs)$/],
  ['PUT', /^\/api\/team\/(?:members|handoffs)\/[^/]+$/],
  ['PUT', /^\/api\/team\/order$/],
  // D100 follow-up 2026-10-14 (multiple teams): the teams (list, create, rename, order, delete) and moving a member to another team.
  ['GET', /^\/api\/team\/teams$/],
  ['POST', /^\/api\/team\/teams$/],
  ['PUT', /^\/api\/team\/teams\/[^/]+$/],
  ['DELETE', /^\/api\/team\/teams\/[^/]+$/],
  ['POST', /^\/api\/team\/members\/[^/]+\/team$/],
  ['DELETE', /^\/api\/team\/members\/[^/]+$/],
  ['POST', /^\/api\/team\/members\/[^/]+\/(?:pause|resume|return|move|move\/check)$/],
  ['POST', /^\/api\/team\/requests\/[^/]+\/(?:approve|decline|dismiss)$/],
  // D105: a member's charter ask runs on the machine that runs it (the bulk ask forwards one by one).
  ['POST', /^\/api\/team\/members\/[^/]+\/charter\/ask$/],
  // D100-T2: access metadata (a member's Access tab, the catalog). D146: setup, test and revoke of an access whose member
  // runs on this machine (the route itself refuses any other access; the expiry and everything else of a value stay local).
  ['GET', /^\/api\/team\/members\/[^/]+\/access$/],
  ['GET', /^\/api\/team\/access\/catalog$/],
  ['POST', /^\/api\/team\/access\/[^/]+\/(?:setup|test|revoke)$/],
  // Plans (D99) hook: Jira import and sync run on the machine that owns the plan (its credentials); the credential routes are never forwarded.
  ['POST', /^\/api\/sessions\/[^/]+\/plans\/jira\/(?:preview|import)$/],
  // D112: an import from a folder of that machine (the plan's new session starts there, with its Jira connection).
  ['POST', /^\/api\/plans\/jira\/(?:preview|import)$/],
  ['GET', /^\/api\/plans\/[^/]+\/jira$/],
  // D131 (v2 Projects): the developer's read of an epic's or a ticket's Jira text, on the machine that owns the plan.
  ['GET', /^\/api\/plans\/[^/]+\/jira\/context$/],
  ['PUT', /^\/api\/plans\/[^/]+\/jira$/],
  ['POST', /^\/api\/plans\/[^/]+\/jira\/(?:refresh|dependencies)$/],
  // Plans (D99) hook: proposed order, on the machine that owns the plan.
  ['GET', /^\/api\/plans\/[^/]+\/proposals$/],
  ['POST', /^\/api\/plans\/[^/]+\/proposals\/(?:ask|accept-all|reject-all|[^/]+\/(?:accept|reject))$/],
  // D115: Ask again (the plan's agent picks its items' repositories), on the machine that owns the plan.
  ['POST', /^\/api\/plans\/[^/]+\/solutions\/ask$/],
  // Project memory (D107) hook: memory is per machine; a paired machine's is read and reviewed there through the proxy
  // (its folders, entries and size cap; approving reloads that machine's sessions).
  ['GET', /^\/api\/memory\/(?:state|scopes|entries|settings|scope-options)$/],
  ['POST', /^\/api\/memory\/entries(?:\/[^/]+\/(?:approve|reject))?$/],
  // D107 follow-up 2026-10-15: what a session there receives; "Draft memory" for a member running there; a moved member's entries arriving.
  ['GET', /^\/api\/memory\/sessions\/[^/]+$/],
  ['POST', /^\/api\/memory\/(?:draft|draft-all|import)$/],
  ['PUT', /^\/api\/memory\/(?:entries\/[^/]+|settings)$/],
  ['DELETE', /^\/api\/memory\/entries\/[^/]+$/],
  // D136: memory checks: the removed notes and Restore, a folder's check state, its switch, Check now, the settings (the checks run on the machine that owns the folder).
  ['GET', /^\/api\/memory\/(?:removed|check|check\/settings)$/],
  ['POST', /^\/api\/memory\/(?:removed\/[^/]+\/restore|check\/run)$/],
  ['PUT', /^\/api\/memory\/check(?:\/settings)?$/],
  // D140: that machine's updater (its version and the newest release, Check for updates, Update to the latest release:
  // checksum required, refused where it cannot restart itself, one per 10 minutes, recorded with the caller's name).
  // Dismiss, rollback and the updater's settings stay on that machine.
  ['GET', /^\/api\/updates$/],
  ['POST', /^\/api\/updates\/(?:check|install)$/],
];

/** D57: the peer API's attachment download (its answer is bytes, not JSON); D89: an artifact version's bytes too. */
export const PEER_ATTACHMENT_GET = /^\/api\/sessions\/[^/]+\/(?:attachments\/[^/]+|artifacts\/[^/]+\/versions\/\d+\/raw|files\/raw|files\/page)$/;

/** `true` when the peer API may serve `method path` (`url` may carry a query). */
export function peerApiAllowed(method: string, url: string): boolean {
  const pathname = url.split('?')[0] as string;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  // Never a remote id: a peer reaches this machine's own sessions only (no chains of peers).
  if (decoded.split('/').some((segment) => isRemoteId(segment))) return false;
  return PEER_API_ALLOW.some(([allowed, pattern]) => allowed === method.toUpperCase() && pattern.test(pathname));
}

/** The stored listener switch. */
interface ListenerSetting {
  readonly enabled: boolean;
  readonly address: string | null;
  readonly port: number;
}

/** Options of {@link PeerService}. */
export interface PeerServiceOptions {
  readonly config: ServerConfig;
  readonly store: Store;
  readonly bus: HubBus;
  /** The install token: injected peer requests carry it as the UI's cookie would. */
  readonly token: string;
  readonly onError?: (error: unknown) => void;
  /** The service's version, told to peers. */
  readonly version?: string;
  /**
   * Fix · peer reconnects: the connections' timings (`ServerConfig.peerTimings`;
   * tests shorten them). Absent fields keep the defaults.
   */
  readonly timings?: PeerTimings;
  /**
   * Connection state changes and failed attempts (`docs/peers.md` → *Connection states*),
   * each with its structured `fields` (machine id and name, state, attempt, next try).
   * `main.ts` routes them to the service's pino logger (`time`, `level`, the text in
   * `msg`); default: `console.info` / `console.warn`. Never a token.
   */
  readonly log?: (level: 'info' | 'warn', message: string, fields?: PeerLogFields) => void;
  /**
   * D125 (`docs/power.md`): this machine's power sampler. A peer's stream gets
   * the last reading when it opens and asks for a fresh one at each keepalive
   * (at most every 30 s); new readings go out as `machinePower`. Absent = this
   * machine reports no power.
   */
  readonly power?: { current(): PowerStatus | null };
  /**
   * D140 (`docs/updates.md` → *Remote updates*): this machine's update state in
   * short. A peer's stream gets it when it opens; changes go out as
   * `machineUpdate` (the updater publishes them). Absent = no updater here.
   */
  readonly update?: { current(): MachineUpdate | null };
  /**
   * D162 (`docs/peers.md` → *A paired computer's CPU and RAM*): this machine's CPU and
   * memory (the system probe's `stats()`). A peer's stream gets a reading when it opens
   * and at every keepalive (~10 s), as `machineStats`. Absent = this machine reports none.
   */
  readonly stats?: { current(): MachineStats | null };
}

/** The structured fields of a peer connection log line (see {@link PeerServiceOptions.log}). */
export interface PeerLogFields {
  readonly machine: string;
  readonly machineName: string;
  /** The machine's connection state now. */
  readonly state: MachineState;
  /** The state before a change. */
  readonly from?: MachineState | 'start';
  /** Failed attempts so far (a failed attempt's number). */
  readonly attempt?: number;
  /** Seconds until the next try. */
  readonly nextTryS?: number;
  readonly reason?: string;
}

/** Fix · peer reconnects: tunable timings of the peer connections. */
export interface PeerTimings {
  /** `reconnecting` → `offline` after this long (default `PEER_GRACE_MS`). */
  readonly graceMs?: number;
  /** A quiet stream counts as stalled after this long (default `PEER_STALL_MS`). */
  readonly stallMs?: number;
  /** An action on a `reconnecting` machine waits at most this long (default {@link PEER_HOLD_MS}). */
  readonly holdMs?: number;
}

/** A refusal of a machines action, sent as `{ error, message }` with `status`. */
export class PeerError extends Error {
  override name = 'PeerError';
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** One peer's open event stream to us. */
interface InboundStream {
  readonly machineId: string;
  readonly res: ServerResponse;
  readonly close: () => void;
}

/** The D48 service. */
export class PeerService implements PeerHandlers {
  readonly #config: ServerConfig;
  readonly #store: Store;
  readonly #bus: HubBus;
  readonly #token: string;
  readonly #onError: (error: unknown) => void;
  readonly #version: string;
  readonly #timings: PeerTimings;
  readonly #log: (level: 'info' | 'warn', message: string, fields?: PeerLogFields) => void;
  /** Per machine: the state last logged and the failed attempt last logged (so the log tells each change once). */
  readonly #logged = new Map<string, { state: MachineState | null; attempt: number; failures: number }>();
  /** Tests only (`SWITCHBOARD_PEER_TEST_HOOKS`): the end of a simulated outage of the listener. */
  #outage: NodeJS.Timeout | undefined;
  readonly #pairing = new PairingCodes();
  readonly #connections = new Map<string, PeerConnection>();
  /** The machines' records, by id (kept in step with the store by every change here). */
  readonly #records = new Map<string, MachineRecord>();
  readonly #inbound = new Set<InboundStream>();
  #app: FastifyInstance | null = null;
  #listener: FastifyInstance | null = null;
  #listening: string | null = null;
  #listenerError: string | null = null;
  #listenerChange: Promise<void> = Promise.resolve();
  /** 2026-11-18: while the switch is on but nothing listens (Tailscale not up yet at boot), the next try. */
  #listenerRetry: NodeJS.Timeout | undefined;
  #started = false;
  #closed = false;
  #self: { id: string; name: string } | null = null;
  /** The session list last stored per machine (so an unchanged list is not written again). */
  readonly #savedLists = new Map<string, string>();
  /** `true` while a peer's event is being published on the local bus (listeners run synchronously): never sent on to a peer. */
  #republishing = false;
  /** D52: each machine's schedules and terminal loops as last known (raw, as the peer answered), by machine then kind. */
  readonly #lists = new Map<string, Map<PeerListKind, unknown[]>>();
  /** D52: when each `<machine> <kind>` list was last fetched (ms), and the fetch in flight. */
  readonly #listFetched = new Map<string, number>();
  /** D203: what the peer named each kept list (`<machine> <kind>`): asked again with it, an unchanged list is not sent. */
  readonly #listEtags = new Map<string, string>();
  readonly #listRefresh = new Map<string, Promise<boolean>>();
  /** The one fetch that follows a running one, shared by everyone who asked meanwhile. */
  readonly #listRefreshNext = new Map<string, Promise<boolean>>();
  /** D125: this machine's power sampler (`null`: reports none). */
  readonly #power: { current(): PowerStatus | null } | null;
  /** D125: each paired machine's power as it last reported it (`machinePower` on its stream). */
  readonly #peerPower = new Map<string, PowerStatus>();
  /** D140: this machine's update state in short (`null`: no updater). */
  readonly #update: { current(): MachineUpdate | null } | null;
  /** D140: each paired machine's update state as it last reported it (`machineUpdate` on its stream). */
  readonly #peerUpdate = new Map<string, MachineUpdate>();
  /** D162: this machine's CPU and memory (`null`: reports none). */
  readonly #stats: { current(): MachineStats | null } | null;
  /** D162: each paired machine's CPU and memory as it last reported them (`machineStats` on its stream). */
  readonly #peerStats = new Map<string, MachineStats>();
  /** D113: per `<machine> <list>` (artifacts, inbox): a fetch is running, and when the last one arrived (ms). */
  readonly #listSync = new Map<string, { syncing: boolean; syncedAt: number | null }>();
  /** D113: machines whose Inbox has not arrived since they came online (its count is published when it does). */
  readonly #inboxAwaited = new Set<string>();
  /** D113, tests only (`SWITCHBOARD_PEER_TEST_HOOKS=1`): the peers' list reads (artifacts, Inbox) wait for this. */
  #listHold: { readonly promise: Promise<void>; readonly release: () => void } | null = null;
  /** D71: the sidebar layout shared with the machines it is switched on for. */
  readonly #sidebar: SidebarSync;

  constructor(options: PeerServiceOptions) {
    this.#config = options.config;
    this.#store = options.store;
    this.#bus = options.bus;
    this.#token = options.token;
    this.#onError = options.onError ?? ((error) => console.error('switchboard peers:', error));
    this.#version = options.version ?? '0.1.0';
    this.#power = options.power ?? null;
    this.#update = options.update ?? null;
    this.#stats = options.stats ?? null;
    this.#timings = options.timings ?? options.config.peerTimings ?? {};
    this.#log =
      options.log ??
      ((level, message) => {
        if (level === 'warn') console.warn(`switchboard peers: ${message}`);
        else console.info(`switchboard peers: ${message}`);
      });
    this.#sidebar = new SidebarSync({
      store: this.#store,
      bus: this.#bus,
      selfId: async () => (await this.self()).id,
      // D172: a paired machine's folder profiles, as this machine names them.
      mapProfile: (machineId, id) => this.#userProfiles?.fromRemote(machineId, id) ?? id,
      // D179: the layout is shared per profile.
      profileOfSession: (sessionId) => (this.#userProfiles ? this.#userProfiles.knownProfileOfSession(sessionId) : null),
      liveProfiles: async () => (this.#userProfiles ? await this.#userProfiles.liveIds() : new Set(['default'])),
      connection: (id) => this.#connections.get(id),
      machines: () => [...this.#records.keys()],
      onStatus: (id) => this.#publishMachine(id),
      onError: (error) => this.#onError(error),
      log: (level, message) => this.#log(level, message),
    });
  }

  /** The local app the peer API injects into (set once it is built). */
  useApp(app: FastifyInstance): void {
    this.#app = app;
  }

  // ── lifecycle ─────────────────────────────────────────────────────────

  /** Starts the peer listener (when switched on) and connects to every paired machine. Called once the UI port is ours. */
  async start(): Promise<void> {
    if (this.#started || this.#closed) return;
    this.#started = true;
    // D71: this machine's id stamps the shared sidebar layout's clocks.
    this.#store.sidebar.useNode((await this.self()).id);
    await this.#sidebar.start();
    for (const record of await this.#store.machines.list()) {
      this.#records.set(record.id, record);
      this.#connect(record.id);
      // D48 ruling D48-cache-persist: the last known sessions stay listed (unreachable) until the machine is reached.
      const snapshot = await this.#store.peerSnapshots.get(record.id, 'sessions', '');
      if (Array.isArray(snapshot)) {
        this.#connections.get(record.id)?.seed(snapshot as Session[]);
        this.#savedLists.set(record.id, JSON.stringify(snapshot));
      }
      // D52: its schedules and terminal loops stay listed from the snapshot too.
      for (const kind of Object.keys(PEER_LISTS) as PeerListKind[]) {
        const list = await this.#store.peerSnapshots.get(record.id, kind, '');
        if (Array.isArray(list)) this.#setList(record.id, kind, list);
      }
    }
    await this.#applyListener();
  }

  /** Stops the listener, the streams and the connections. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#flushSaves().catch((error: unknown) => this.#onError(error));
    clearTimeout(this.#outage);
    clearTimeout(this.#listenerRetry);
    this.#mcpOff?.();
    this.testHoldLists(false);
    this.testHoldTakeover(null);
    await this.#listenerChange.catch(() => undefined);
    for (const stream of [...this.#inbound]) stream.close();
    await Promise.all([...this.#connections.values()].map((connection) => connection.close()));
    this.#connections.clear();
    await this.#stopListener();
  }

  // ── identity ──────────────────────────────────────────────────────────

  /** This install's id and name (made on first use: a random id, the host name). */
  async self(): Promise<{ readonly id: string; readonly name: string }> {
    if (this.#self) return this.#self;
    const stored = (await this.#store.settings.get(SELF_SETTING)) as { id?: unknown; name?: unknown } | undefined;
    const id = isMachineId(stored?.id) ? stored.id : newMachineId();
    const name = cleanMachineName(stored?.name) ?? defaultMachineName();
    if (stored?.id !== id || stored?.name !== name) await this.#store.settings.set(SELF_SETTING, { id, name });
    this.#self = { id, name };
    return this.#self;
  }

  /** Renames this machine (what peers see at their next pairing; ASSUMED D48-names). */
  async renameSelf(name: unknown): Promise<{ readonly id: string; readonly name: string }> {
    const clean = cleanMachineName(name);
    if (!clean) throw new PeerError(422, 'invalid', 'the name must be 1–40 characters');
    const self = await this.self();
    this.#self = { id: self.id, name: clean };
    await this.#store.settings.set(SELF_SETTING, this.#self);
    return this.#self;
  }

  // ── the listener ──────────────────────────────────────────────────────

  async #listenerSetting(): Promise<ListenerSetting> {
    const stored = (await this.#store.settings.get(LISTENER_SETTING)) as Partial<ListenerSetting> | undefined;
    return {
      enabled: stored?.enabled === true,
      address: typeof stored?.address === 'string' && parseIPv4(stored.address) ? stored.address : null,
      port: isPort(stored?.port) ? stored.port : DEFAULT_PEER_PORT,
    };
  }

  /** The listener's switch and what it does now. */
  async listenerState(): Promise<PeerListenerState> {
    const setting = await this.#listenerSetting();
    return {
      enabled: setting.enabled,
      configuredAddress: setting.address,
      port: setting.port,
      listening: this.#listening,
      error: setting.enabled ? this.#listenerError : null,
    };
  }

  /** Saves the switch (`PUT /api/machines/listener`) and applies it when the service runs. */
  async setListener(input: unknown): Promise<PeerListenerState> {
    const body = (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : null) as PeerListenerInput | null;
    if (!body) throw new PeerError(422, 'invalid', 'the body must be { enabled?, address?, port? }');
    const current = await this.#listenerSetting();
    const next: { enabled: boolean; address: string | null; port: number } = { ...current };
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') throw new PeerError(422, 'invalid', 'enabled must be true or false');
      next.enabled = body.enabled;
    }
    if (body.address !== undefined) {
      const text = typeof body.address === 'string' ? body.address.trim() : body.address;
      if (text === null || text === '') next.address = null;
      else if (typeof text === 'string' && parseIPv4(text)) next.address = text;
      else throw new PeerError(422, 'invalid', 'the address must be an IPv4 address (the Tailscale 100.x address), or empty for `tailscale ip -4`');
    }
    if (body.port !== undefined) {
      if (!isPort(body.port) || body.port === this.#config.port) throw new PeerError(422, 'invalid', `the port must be 1–65535 and not the UI's port ${this.#config.port}`);
      next.port = body.port;
    }
    await this.#store.settings.set(LISTENER_SETTING, next);
    if (this.#started && !this.#closed) await this.#applyListener();
    return this.listenerState();
  }

  /** (Re)starts or stops the listener to match the switch; serialized. */
  #applyListener(): Promise<void> {
    clearTimeout(this.#listenerRetry);
    this.#listenerRetry = undefined;
    const run = this.#listenerChange.catch(() => undefined).then(async () => {
      const setting = await this.#listenerSetting();
      await this.#stopListener();
      this.#listenerError = null;
      if (!setting.enabled || this.#closed) return;
      const host = setting.address ?? (await tailscaleIPv4(this.#config.tailscaleCommand, { cwd: this.#config.dataDir }));
      if (!host) {
        this.#listenerError = 'No Tailscale address: is Tailscale running and signed in? (`tailscale ip -4` found none; or set the address)';
        this.#retryListener();
        return;
      }
      const app = buildPeerApp({ host, port: setting.port, handlers: this });
      try {
        await listenPeer(app, host, setting.port, this.#config.peerTestLoopback);
        this.#listener = app;
        this.#listening = formatPeerAddress({ host, port: setting.port });
      } catch (error) {
        await app.close().catch(() => undefined);
        this.#listenerError = error instanceof Error ? error.message : String(error);
        // E.g. the Tailscale address is not on an interface yet right after boot (EADDRNOTAVAIL).
        this.#retryListener();
      }
      // Paired machines learn the new address with the next hello.
      for (const connection of this.#connections.values()) connection.kick();
    });
    this.#listenerChange = run;
    return run;
  }

  /**
   * 2026-11-18: the switch is on but nothing listens: try again in a while (a computer restarted with
   * Switchboard up before Tailscale stayed unreachable from its paired computers until a restart).
   */
  #retryListener(): void {
    if (this.#closed) return;
    clearTimeout(this.#listenerRetry);
    this.#listenerRetry = setTimeout(() => {
      this.#listenerRetry = undefined;
      if (!this.#closed && this.#listener === null) void this.#applyListener().catch((error: unknown) => this.#onError(error));
    }, this.#config.peerListenerRetryMs ?? LISTENER_RETRY_MS);
    this.#listenerRetry.unref();
  }

  async #stopListener(): Promise<void> {
    for (const stream of [...this.#inbound]) stream.close();
    const app = this.#listener;
    this.#listener = null;
    this.#listening = null;
    if (app) await app.close();
  }

  // ── machines ──────────────────────────────────────────────────────────

  /** `GET /api/machines`. */
  async view(): Promise<MachinesView> {
    const self = await this.self();
    return { self, listener: await this.listenerState(), machines: await this.machines() };
  }

  /** The paired machines with their connection state. */
  async machines(): Promise<Machine[]> {
    return (await this.#store.machines.list()).map((record) => this.#machine(record));
  }

  #machine(record: MachineRecord): Machine {
    const connection = this.#connections.get(record.id);
    const status = connection?.status;
    const iso = (ms: number | null | undefined): string | null => (ms === null || ms === undefined ? null : new Date(ms).toISOString());
    return {
      id: record.id,
      name: record.name,
      address: record.address,
      state: connection?.state ?? (record.address ? 'offline' : 'no-address'),
      lastError: connection?.lastError ?? null,
      lastSeenAt: record.lastSeenAt,
      pairedAt: record.pairedAt,
      connection: {
        attempt: status?.attempt ?? 0,
        trying: status?.trying ?? false,
        nextAttemptAt: status && !status.trying && status.state !== 'online' ? iso(status.nextAttemptAt) : null,
        graceUntil: iso(status?.graceUntil),
        lastFailure: status?.lastFailure ? { kind: status.lastFailure.kind, message: status.lastFailure.message, at: new Date(status.lastFailure.at).toISOString() } : null,
        hint: status && status.state !== 'online' ? connectionHint(record.name, status.recentFailures) : null,
      },
      sidebarSync: this.#sidebar.view(record.id),
      listSync: this.#listSyncView(record.id),
      ...this.#powerView(record.id, connection?.state),
      ...this.#updateView(record.id, connection?.state),
      ...this.#statsView(record.id, connection?.state),
    };
  }

  /** D162: a machine's CPU and memory while it is online or reconnecting (a stale reading of an unreachable machine is not shown). */
  #statsView(id: string, state: MachineState | undefined): { stats?: MachineStats } {
    const stats = this.#peerStats.get(id);
    return stats && (state === 'online' || state === 'reconnecting') ? { stats } : {};
  }

  /**
   * D140: a machine's update state while it is online or reconnecting; while it
   * is away after an update made it restart, the last state too (the UI says it
   * reconnects when it is back).
   */
  #updateView(id: string, state: MachineState | undefined): { update?: MachineUpdate } {
    const update = this.#peerUpdate.get(id);
    if (!update) return {};
    if (state === 'online' || state === 'reconnecting') return { update };
    return update.progress.phase === 'restarting' || update.progress.phase === 'switching' ? { update } : {};
  }

  /** D125: a machine's power while it is online or reconnecting (a stale reading of an unreachable machine is not shown). */
  #powerView(id: string, state: MachineState | undefined): { power?: PowerStatus } {
    const power = this.#peerPower.get(id);
    return power && (state === 'online' || state === 'reconnecting') ? { power } : {};
  }

  /** D113: the machine's synced lists as `GET /api/machines` shows them. */
  #listSyncView(id: string): MachineListSync {
    const view = (list: PeerSyncedList) => {
      const sync = this.#listSync.get(`${id} ${list}`);
      return { syncing: sync?.syncing ?? false, syncedAt: sync?.syncedAt ? new Date(sync.syncedAt).toISOString() : null };
    };
    return { artifacts: view('artifacts'), inbox: view('inbox') };
  }

  /**
   * D113 (`docs/peers.md` → *List sync (D113)*): a fetch of machine `id`'s `list`
   * started (`syncing`) or ended (`arrived`: its list came back). A change is
   * published as `machineState`, so the page that merges the list shows "Syncing
   * with …" and reads the list again once it is in.
   */
  #setListSync(id: string, list: PeerSyncedList, syncing: boolean, arrived: boolean): void {
    if (!this.#records.has(id) || this.#closed) return;
    const key = `${id} ${list}`;
    const before = this.#listSync.get(key) ?? { syncing: false, syncedAt: null };
    const next = { syncing, syncedAt: arrived ? Date.now() : before.syncedAt };
    this.#listSync.set(key, next);
    if (before.syncing !== next.syncing || before.syncedAt !== next.syncedAt) this.#publishMachine(id);
  }

  /**
   * Fix · peer reconnects: **Reconnect now** (`POST /api/machines/{id}/reconnect`).
   * Cuts the wait and tries at once (joining an attempt that already runs: never
   * two at once); answers when that attempt is over.
   */
  async reconnect(id: string): Promise<ReconnectResult> {
    const record = this.#records.get(id);
    const connection = this.#connections.get(id);
    if (!record || !connection) throw new PeerError(404, 'not-found', `no machine ${id}`);
    if (connection.state !== 'online') this.#log('info', `${this.#label(record)}: Reconnect now`, { machine: record.id, machineName: record.name, state: connection.state });
    const outcome = await connection.reconnectNow();
    const current = this.#records.get(id) ?? record;
    return { outcome, machine: this.#machine(current) };
  }

  /** `name (id)` for the log. */
  #label(record: MachineRecord): string {
    return `${record.name} (${record.id})`;
  }

  /** Publishes a machine's status on `/hub` (`machineState`: Settings → Machines and every note follow it live). */
  #publishMachine(id: string): void {
    const record = this.#records.get(id);
    if (!record || this.#closed) return;
    this.#bus.publish('machineState', this.#machine(record));
  }

  /** Logs a state change (with the reason and attempt count) and each failed attempt, once. */
  #logStatus(id: string, status: PeerConnectionStatus): void {
    const record = this.#records.get(id);
    if (!record) return;
    const seen = this.#logged.get(id) ?? { state: null, attempt: 0, failures: 0 };
    const label = this.#label(record);
    const reason = status.lastFailure?.message ?? status.lastError ?? 'unknown';
    const base = { machine: record.id, machineName: record.name, state: status.state };
    if (seen.state !== status.state) {
      const from = seen.state ?? 'start';
      if (status.state === 'online') this.#log('info', `${label}: ${from} → online${seen.failures > 0 ? ` after ${seen.failures} failed attempt${seen.failures === 1 ? '' : 's'}` : ''}`, { ...base, from, attempt: seen.failures });
      else if (status.state === 'reconnecting') this.#log(seen.state === 'online' ? 'warn' : 'info', seen.state === null ? `${label}: connecting` : `${label}: ${from} → reconnecting (${reason})`, { ...base, from, ...(seen.state === null ? {} : { reason }) });
      else this.#log('warn', `${label}: ${from} → ${status.state} (${reason}; ${status.attempt} failed attempt${status.attempt === 1 ? '' : 's'})`, { ...base, from, attempt: status.attempt, reason });
      seen.state = status.state;
    }
    if (status.state === 'online') {
      seen.attempt = 0;
      seen.failures = 0;
    } else if (!status.trying && status.attempt > seen.attempt) {
      seen.attempt = status.attempt;
      seen.failures = status.attempt;
      // Every failed attempt while reconnecting, then the first five and every 20th (a long outage stays readable).
      if (status.state === 'reconnecting' || status.attempt <= 5 || status.attempt % 20 === 0) {
        const nextTryS = status.nextAttemptAt === null ? null : Math.max(0, Math.round((status.nextAttemptAt - Date.now()) / 1000));
        const next = nextTryS === null ? '' : `; next try in ${nextTryS} s`;
        this.#log('warn', `${label}: attempt ${status.attempt} failed (${reason})${next}`, { ...base, attempt: status.attempt, reason, ...(nextTryS === null ? {} : { nextTryS }) });
      }
    }
    this.#logged.set(id, seen);
  }

  /**
   * Tests only (`SWITCHBOARD_PEER_TEST_HOOKS=1`): closes every peer's open event
   * stream to this machine, as a dropped connection would (they reconnect at once).
   */
  testDropStreams(): number {
    const streams = [...this.#inbound];
    for (const stream of streams) stream.res.destroy();
    return streams.length;
  }

  /**
   * Tests only (`SWITCHBOARD_PEER_TEST_HOOKS=1`): an outage of this machine's
   * peer listener: it stops now (peers get "connection refused") and starts again
   * after `ms`, or at {@link testEndOutage}.
   */
  async testOutage(ms: number): Promise<void> {
    clearTimeout(this.#outage);
    await this.#listenerChange.catch(() => undefined);
    await this.#stopListener();
    this.#outage = setTimeout(() => void this.testEndOutage(), ms);
  }

  /**
   * D113, tests only (`SWITCHBOARD_PEER_TEST_HOOKS=1`): while `on`, the paired
   * machines' reads of this machine's artifacts and Inbox (`GET /api/artifacts`,
   * `GET /api/inbox` through the peer API) wait; off answers the held ones.
   */
  /**
   * D154, tests only (`SWITCHBOARD_PEER_TEST_HOOKS`): the paired machines' take-over calls to
   * `POST /api/takeover/<route>` here (e.g. `target/apply`) wait while held (a move stays at that
   * step); `null` answers the held ones.
   */
  testHoldTakeover(route: string | null): void {
    this.#takeoverHold?.release();
    this.#takeoverHold = null;
    if (route === null) return;
    let release = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#takeoverHold = { route, promise, release };
  }

  #takeoverHold: { readonly route: string; readonly promise: Promise<void>; readonly release: () => void } | null = null;

  testHoldLists(on: boolean): void {
    if (on && !this.#listHold) {
      let release = (): void => undefined;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.#listHold = { promise, release };
    } else if (!on && this.#listHold) {
      this.#listHold.release();
      this.#listHold = null;
    }
  }

  /** Tests only: ends a {@link testOutage} now (the listener starts again). */
  async testEndOutage(): Promise<void> {
    clearTimeout(this.#outage);
    this.#outage = undefined;
    if (!this.#closed) await this.#applyListener();
  }

  #ref(machineId: string): PeerMachineRef | null {
    const record = this.#records.get(machineId);
    if (!record) return null;
    const connection = this.#connections.get(machineId);
    return { id: record.id, name: record.name, state: connection?.state ?? 'offline' };
  }

  /** "Allow a new peer": a new one-time code (the listener must be on for the other machine to use it). */
  createPairingCode(): PairingCode {
    const { code, expiresAt } = this.#pairing.create();
    return { code, expiresAt: expiresAt.toISOString() };
  }

  /** "Add machine": pairs with the machine at `address` using its code (`POST /api/machines`). */
  async addMachine(input: unknown): Promise<Machine> {
    const body = (typeof input === 'object' && input !== null ? input : {}) as Partial<AddMachineInput>;
    const address = parsePeerAddress(body.address);
    if (!address) throw new PeerError(422, 'invalid', 'the address must be the other machine\'s Tailscale IPv4, optionally with :port (default 13002)');
    const code = normalizePairingCode(body.code);
    if (!code) throw new PeerError(422, 'invalid', 'the code must be the 8-character code shown on the other machine (XXXX-XXXX)');
    const self = await this.self();
    const inbound = newPeerToken();
    const target = formatPeerAddress(address);
    let response: Response;
    try {
      response = await fetch(`http://${target}/peer/v1/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ code, id: self.id, name: self.name, address: this.#listening, token: inbound }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new PeerError(502, 'peer-unreachable', `${target} could not be reached (is its peer listener on?): ${error instanceof Error ? error.message : String(error)}`);
    }
    const answer = (await response.json().catch(() => null)) as { id?: unknown; name?: unknown; token?: unknown; error?: unknown; reason?: unknown } | null;
    if (response.status === 403 && answer?.error === 'pairing-refused') {
      throw new PeerError(409, 'pairing-refused', pairingRefusalText(String(answer.reason ?? '')));
    }
    if (response.status !== 200 || !answer || !isMachineId(answer.id) || typeof answer.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(answer.token)) {
      throw new PeerError(502, 'pairing-failed', `${target} answered the pairing with HTTP ${response.status}`);
    }
    if (answer.id === self.id) throw new PeerError(409, 'pairing-refused', 'that address is this machine itself');
    const record = await this.#store.machines.upsert({
      id: answer.id,
      name: cleanMachineName(answer.name) ?? answer.id,
      address: target,
      outboundToken: answer.token,
      inboundTokenHash: hashPeerToken(inbound),
    });
    this.#records.set(record.id, record);
    this.#connect(record.id, true);
    // D176: the other paired computers learn this one's new pairing (their access checklists list it).
    this.#announceComputers(record.id);
    return this.#machine(record);
  }

  /** Renames a machine here (its tag). */
  async renameMachine(id: string, name: unknown): Promise<Machine> {
    const clean = cleanMachineName(name);
    if (!clean) throw new PeerError(422, 'invalid', 'the name must be 1–40 characters');
    const record = await this.#store.machines.update(id, { name: clean });
    if (!record) throw new PeerError(404, 'not-found', `no machine ${id}`);
    this.#records.set(id, record);
    this.#publishMachineSessions(id);
    this.#publishMachine(id);
    return this.#machine(record);
  }

  /** Removes (revokes) a machine: its tokens stop working here, and the machine is told to forget us too (best effort). */
  async removeMachine(id: string): Promise<void> {
    const record = await this.#store.machines.get(id);
    if (!record) throw new PeerError(404, 'not-found', `no machine ${id}`);
    const connection = this.#connections.get(id);
    if (connection && record.address) await connection.request('DELETE', '/peer/v1/pair', undefined, { timeoutMs: 5_000 }).catch(() => undefined);
    await this.#forget(id);
  }

  async #forget(id: string): Promise<void> {
    const sessions = this.#connections.get(id)?.sessions ?? [];
    const ref = this.#ref(id);
    const record = this.#records.get(id);
    const gone = record ? this.#machine(record) : null;
    await this.#connections.get(id)?.close();
    this.#connections.delete(id);
    this.#logged.delete(id);
    await this.#store.peerSnapshots.deleteMachine(id);
    // D71: forgetting it stops sharing the sidebar layout with it (the layout here stays as it is).
    await this.#sidebar.forget(id);
    // D189: the phones it introduced that never signed in here go with it.
    this.#peerDevices.delete(id);
    await this.#devices?.forgetComputer(id).catch((error: unknown) => this.#log('warn', `phones of ${id}: ${error instanceof Error ? error.message : String(error)}`));
    await this.#store.machines.delete(id);
    this.#records.delete(id);
    this.#savedLists.delete(id);
    for (const list of PEER_SYNCED_LISTS) this.#listSync.delete(`${id} ${list}`);
    this.#peerPower.delete(id);
    this.#peerUpdate.delete(id);
    this.#peerStats.delete(id);
    // D176: what it reported of its own pairings goes; the others learn it is no longer paired here.
    this.#peerComputers.delete(id);
    this.#peerMcp.delete(id);
    this.#announceComputers(null);
    this.#inboxAwaited.delete(id);
    clearTimeout(this.#saveTimers.get(id));
    this.#saveTimers.delete(id);
    this.#lists.delete(id);
    // D203: paired again, its lists are fetched whole.
    for (const kind of Object.keys(PEER_LISTS)) this.#listEtags.delete(`${id} ${kind}`);
    for (const stream of [...this.#inbound]) if (stream.machineId === id) stream.close();
    if (ref) for (const session of sessions) this.#publishFromPeer('sessionUpdated', peerSession({ ...ref, state: 'offline' }, session));
    // Fix · peer reconnects: Settings → Machines (and every note) drop it at once.
    if (gone && !this.#closed) this.#bus.publish('machineState', { ...gone, removed: true });
    await this.#publishInboxCount();
  }

  #connect(id: string, kick = false): void {
    const existing = this.#connections.get(id);
    if (existing) {
      if (kick) existing.kick();
      return;
    }
    if (this.#closed) return;
    const connection = new PeerConnection({
      target: async () => {
        const record = this.#records.get(id) ?? (await this.#store.machines.get(id));
        return record ? { id: record.id, address: record.address, token: record.outboundToken } : null;
      },
      ownAddress: () => this.#listening,
      onEvent: (name, payload) => this.#onPeerEvent(id, name, payload),
      onState: (state) => this.#onPeerState(id, state),
      onStatus: (status) => {
        this.#logStatus(id, status);
        this.#publishMachine(id);
      },
      onCache: () => this.#saveSessionsSoon(id),
      onInboxSync: (syncing, arrived) => {
        this.#setListSync(id, 'inbox', syncing, arrived);
        // D113: the first Inbox after (re)connecting: the merged count (and the Inbox page) follow.
        if (!syncing && arrived && this.#inboxAwaited.delete(id)) void this.#publishInboxCount();
      },
      onSeen: () => {
        void this.#touch(id);
      },
      onError: (error) => this.#onError(error),
      ...(this.#timings.graceMs !== undefined ? { graceMs: this.#timings.graceMs } : {}),
      ...(this.#timings.stallMs !== undefined ? { stallMs: this.#timings.stallMs } : {}),
    });
    this.#connections.set(id, connection);
    if (this.#started) connection.start();
  }

  /**
   * 1.24 perf: the snapshot is written at most every {@link SNAPSHOT_SAVE_MS} per machine. It was
   * written on every update of the peer's sessions: the whole list with every agent turned into
   * JSON (and stored) several times a second while the other machine's agents work.
   */
  #saveSessionsSoon(id: string): void {
    if (this.#saveTimers.has(id) || this.#closed) return;
    const timer = setTimeout(() => {
      this.#saveTimers.delete(id);
      void this.#saveSessions(id);
    }, SNAPSHOT_SAVE_MS);
    timer.unref();
    this.#saveTimers.set(id, timer);
  }

  /** Writes the snapshots still waiting (the service is closing). */
  async #flushSaves(): Promise<void> {
    const ids = [...this.#saveTimers.keys()];
    for (const timer of this.#saveTimers.values()) clearTimeout(timer);
    this.#saveTimers.clear();
    await Promise.all(ids.map((id) => this.#saveSessions(id, true)));
  }

  readonly #saveTimers = new Map<string, NodeJS.Timeout>();

  /** D48 ruling D48-cache-persist: stores the machine's open sessions as last known (and drops the snapshots of the others). */
  async #saveSessions(id: string, closing = false): Promise<void> {
    const connection = this.#connections.get(id);
    if (!connection || !this.#records.has(id) || (this.#closed && !closing)) return;
    const sessions = connection.sessions;
    const text = JSON.stringify(sessions);
    if (this.#savedLists.get(id) === text) return;
    this.#savedLists.set(id, text);
    try {
      await this.#store.peerSnapshots.put(id, 'sessions', '', sessions);
      await this.#store.peerSnapshots.prune(id, sessions.map((session) => session.id));
    } catch (error) {
      this.#onError(error);
    }
  }

  async #touch(id: string): Promise<void> {
    const record = await this.#store.machines.update(id, { lastSeenAt: new Date().toISOString() });
    if (record) this.#records.set(id, record);
  }

  #onPeerState(id: string, state: MachineState): void {
    const connection = this.#connections.get(id);
    if (connection) this.#logStatus(id, connection.status);
    this.#publishMachine(id);
    this.#publishMachineSessions(id);
    void this.#publishInboxCount();
    // D113: (re)connected: its Inbox is fetched now (PeerConnection); its count goes out when it arrives.
    if (state === 'online') this.#inboxAwaited.add(id);
    else this.#inboxAwaited.delete(id);
    // D52: (re)connected: its schedules and terminal loops are fetched again.
    if (state === 'online') for (const kind of Object.keys(PEER_LISTS) as PeerListKind[]) void this.refreshList(id, kind);
    // D71: (re)connected: the shared sidebar layout catches up both ways; away: it says so.
    if (state === 'online') {
      this.#sidebar.connected(id);
      // D165: the profiles, both ways, every time the connection comes (back).
      void this.#exchangeProfiles(id, true);
      // D184: the MCP sign-in mutes and connectors too.
      void this.#exchangeMcp(id);
      // D189: and the phones.
      void this.#exchangeDevices(id);
      // D190: and the profiles' GitHub sign-ins.
      void this.#exchangeGitHub(id);
    }
    else if (state === 'offline' || state === 'auth-failed') this.#sidebar.disconnected(id);
  }

  /** Every cached session of the machine again (its tag's state changed, or its name). */
  #publishMachineSessions(id: string): void {
    const ref = this.#ref(id);
    const connection = this.#connections.get(id);
    if (!ref || !connection) return;
    for (const session of connection.sessions) this.#publishFromPeer('sessionUpdated', peerSession(ref, session));
  }

  #onPeerEvent<K extends HubEventName>(id: string, name: K, payload: HubEvents[K]): void {
    const ref = this.#ref(id);
    if (!ref) return;
    if (name === 'memoryChanged') {
      // Project memory (D107) hook (follow-up 2026-10-16): its memory changed (switched on there?): a pending member-memory copy is retried. Never republished.
      memoryPeerChanged(this.#store, id);
      return;
    }
    if (name === 'inboxChanged') {
      void this.#publishInboxCount();
      return;
    }
    if (name === 'machinePower') {
      // D125: the machine's own power reading: kept as its Machine.power (machineState), never republished.
      const power = readPowerStatus(payload);
      if (power) {
        this.#peerPower.set(id, power);
        this.#publishMachine(id);
      }
      return;
    }
    if (name === 'machineStats') {
      // D162: the machine's CPU and memory (every ~10 s): kept as its Machine.stats (machineState), never republished.
      const stats = readMachineStats(payload);
      if (stats) {
        this.#peerStats.set(id, stats);
        this.#publishMachine(id);
      }
      return;
    }
    if (name === 'machineUpdate') {
      // D140: the machine's update state: kept as its Machine.update (machineState), never republished.
      const update = readMachineUpdate(payload);
      if (update) {
        this.#peerUpdate.set(id, update);
        this.#publishMachine(id);
      }
      return;
    }
    if (name === 'artifactsChanged') {
      // D89: the peer's artifacts are fetched again first, so the Artifacts page that reloads on the event sees the change.
      void this.refreshList(id, 'artifacts').then(() => {
        const current = this.#ref(id);
        const mapped = current ? peerHubEvent(current, name, payload) : null;
        if (mapped !== null) this.#publishFromPeer(name, mapped);
      });
      return;
    }
    if (name === 'planChanged') {
      // Plans (D99) hook: the peer's plans are fetched again first, so the Plans page that reloads on the event sees the change.
      void this.refreshList(id, 'plans').then(() => {
        const current = this.#ref(id);
        const mapped = current ? peerHubEvent(current, name, payload) : null;
        if (mapped !== null) this.#publishFromPeer(name, mapped);
      });
      return;
    }
    if (name === 'todosChanged') {
      // D68: the peer's todo groups are fetched again first, so the Todos page that reloads on the event sees the change.
      void this.refreshList(id, 'todos').then(() => {
        const current = this.#ref(id);
        const mapped = current ? peerHubEvent(current, name, payload) : null;
        if (mapped !== null) this.#publishFromPeer(name, mapped);
      });
      return;
    }
    if (name === 'movesChanged') {
      // D154: the peer's moves are fetched again first (a reload of the list sees the change), then the move is published mapped.
      void this.refreshList(id, 'moves').then(async () => {
        const current = this.#ref(id);
        const changed = payload as HubEvents['movesChanged'];
        const move = current ? moveFromPeer(current, (await this.self()).id, changed.move) : null;
        if (move) this.#publishFromPeer('movesChanged', { move, ...(changed.removed ? { removed: true } : {}) });
      });
      return;
    }
    if (name === 'scheduleRun' || name === 'schedulesChanged') {
      // D52: the peer's schedules are fetched again first, so a page that reloads on the event sees the run.
      void this.refreshList(id, 'schedules').then(() => {
        const current = this.#ref(id);
        const mapped = current ? peerHubEvent(current, name, payload) : null;
        if (mapped !== null) this.#publishFromPeer(name, mapped);
      });
      return;
    }
    // D137 follow-up 2026-10-26: an archive or a restore there moves the session in or out of its archived list here.
    if (name === 'sessionUpdated') this.#patchArchived(id, payload as Session);
    const mapped = peerHubEvent(ref, name, payload);
    if (mapped !== null) this.#publishFromPeer(name, mapped);
  }

  /** Publishes a peer's (mapped) event locally, marked so the peer streams of this machine skip it. */
  #publishFromPeer<K extends HubEventName>(name: K, payload: HubEvents[K]): void {
    this.#republishing = true;
    try {
      this.#bus.publish(name, payload);
    } finally {
      this.#republishing = false;
    }
  }

  async #publishInboxCount(): Promise<void> {
    try {
      // D178: with the per-profile map (the hub gives each client its profile's number; before, every profile got the whole count).
      const local = await inboxChangedPayload(this.#store);
      const payload = { ...local, count: local.count + this.remoteInbox().length };
      this.#publishFromPeer('inboxChanged', payload);
    } catch (error) {
      this.#onError(error);
    }
  }

  // ── merged lists ──────────────────────────────────────────────────────

  /** The paired machines' open sessions as last known, namespaced and tagged (an unreachable machine's too). */
  remoteSessions(): Session[] {
    const out: Session[] = [];
    for (const [id, connection] of this.#connections) {
      const ref = this.#ref(id);
      if (ref) for (const session of connection.sessions) out.push(peerSession(ref, session));
    }
    return out;
  }

  /**
   * D137 follow-up 2026-10-26: the paired machines' archived sessions as last known (`GET
   * /api/sessions?closed=only` there: its newest `ARCHIVE_PEER_LIMIT`, each with that machine's
   * own `deletesAt` / `keptReason`, passed on unchanged), namespaced and tagged; an unreachable
   * machine's from its snapshot, tagged with its state (like its open sessions). See {@link remoteSchedules}.
   * `refresh: false` (D203): only looks something up (whose agent, archived or not), so an older copy is not
   * fetched again: every event of a peer's agent asks, and its archive and restore events patch the copy.
   */
  remoteArchived(options: { readonly refresh?: boolean } = {}): SessionListItem[] {
    return this.#remoteList('archived', (ref, item) => (isArchivedSession(item) ? peerSession(ref, item as Session) : null), options.refresh).filter((session): session is Session => session !== null);
  }

  /**
   * D137 follow-up 2026-10-26: a peer's `sessionUpdated` keeps its archived list current at once
   * (a Restore there leaves it, an Archive there joins it, newest first), so the merged list read
   * right after the event agrees with it; the countdown itself is refreshed with the list.
   */
  #patchArchived(id: string, session: Session): void {
    const list = this.#lists.get(id)?.get('archived');
    if (!list) return;
    const known = list.some((item) => isArchivedSession(item) && item.id === session.id);
    if (!known && !session.closedAt) return;
    const rest = list.filter((item) => !(isArchivedSession(item) && item.id === session.id));
    const next = session.closedAt
      ? [withoutAgents(session), ...rest].sort((a, b) => Date.parse(String((b as Session).closedAt ?? '')) - Date.parse(String((a as Session).closedAt ?? ''))).slice(0, ARCHIVE_PEER_LIMIT)
      : rest;
    this.#setList(id, 'archived', next);
    this.#listEtags.delete(`${id} archived`);
    void this.#store.peerSnapshots.put(id, 'archived', '', next).catch((error: unknown) => this.#onError(error));
    // The next read fetches the list again (its countdowns and Kept reasons as that machine computes them now).
    this.#listFetched.delete(`${id} archived`);
  }

  /** The reachable machines' Inbox items, namespaced and tagged. */
  /**
   * D178: the profile a paired computer named for its agent `sessionId` (`r~<machine>~<id>`) on its
   * last known Inbox items (that computer's own id for it), `null` when none of them says.
   */
  remoteProfileHint(sessionId: string): string | null {
    const parsed = parseRemoteId(sessionId);
    const connection = parsed ? this.#connections.get(parsed.machineId) : undefined;
    if (!parsed || !connection) return null;
    const item = connection.inbox.find((candidate) => candidate.sessionId === parsed.id && typeof candidate.userProfileId === 'string');
    return item?.userProfileId ?? null;
  }

  remoteInbox(): InboxItem[] {
    const out: InboxItem[] = [];
    for (const [id, connection] of this.#connections) {
      const ref = this.#ref(id);
      if (ref) for (const item of connection.inbox) out.push(peerInboxItem(ref, item));
    }
    // D184: a sign-in item for a muted server is left out, even from a paired computer that does not sync the mutes (older than 2.5.8).
    const muted = this.#mcpSignIn?.mutedNames();
    const shown = muted && muted.size > 0 ? out.filter((item) => {
      const server = mcpSignInServerOf(item);
      return server === null || !muted.has(server);
    }) : out;
    // Team (D100) hook: a paired machine's member sessions' items carry the role name too (docs/team-removal.md).
    return labelInboxItems(this.#store, shown);
  }

  /**
   * D52: the paired machines' schedules as last known, namespaced and tagged (an
   * unreachable machine's from its snapshot, tagged with its state). A list older
   * than {@link PEER_LIST_STALE_MS} is fetched again in the background: nothing here
   * waits on the network.
   */
  remoteSchedules(): Schedule[] {
    return this.#remoteList('schedules', (ref, item) => peerSchedule(ref, item as Schedule));
  }

  /** D68: the paired machines' todo groups (`GET /api/todos` there) as last known; see {@link remoteSchedules}. */
  remoteTodos(): TodoGroup[] {
    return this.#remoteList('todos', (ref, item) => peerTodoGroup(ref, item as TodoGroup));
  }

  /** Plans (D99) hook: the paired machines' plans (`GET /api/plans` there) as last known; see {@link remoteSchedules}. */
  remotePlans(): Plan[] {
    return this.#remoteList('plans', (ref, item) => (typeof item === 'object' && item !== null && Array.isArray((item as Record<string, unknown>)['items']) ? peerPlan(ref, item as unknown as Plan) : null)).filter((plan): plan is Plan => plan !== null);
  }

  /** D89: the paired machines' saved artifacts (`GET /api/artifacts` there) as last known, namespaced and tagged; see {@link remoteSchedules}. */
  remoteArtifacts(): ArtifactListItem[] {
    return this.#remoteList('artifacts', (ref, item) => (isSavedArtifact(item) ? peerArtifactItem(ref, item as ArtifactListItem) : null)).filter((item): item is ArtifactListItem => item !== null);
  }

  /** D154: the paired machines' moves (`GET /api/moves` there) as last known, as machine `viewerId` (this one) lists them; see {@link remoteSchedules}. */
  remoteMoves(viewerId: string): MoveRecord[] {
    return this.#remoteList('moves', (ref, item) => moveFromPeer(ref, viewerId, item)).filter((move): move is MoveRecord => move !== null);
  }

  /** D52: the paired machines' terminal loops (`GET /api/terminal-loops` there) as last known; see {@link remoteSchedules}. */
  remoteTerminalLoops(): TerminalLoop[] {
    return this.#remoteList('terminal-loops', (ref, item) => peerTerminalLoop(ref, item as TerminalLoop));
  }

  #remoteList<T>(kind: PeerListKind, map: (ref: PeerMachineRef, item: unknown) => T, refresh = true): T[] {
    const out: T[] = [];
    for (const id of this.#records.keys()) {
      const ref = this.#ref(id);
      if (!ref) continue;
      // A fetch already running is enough for a read (on a slow link one that queued another would never end).
      if (refresh && ref.state === 'online' && !this.#listRefresh.has(`${id} ${kind}`) && Date.now() - (this.#listFetched.get(`${id} ${kind}`) ?? 0) > PEER_LIST_STALE_MS) void this.refreshList(id, kind);
      for (const item of this.#lists.get(id)?.get(kind) ?? []) {
        if (typeof item === 'object' && item !== null) out.push(map(ref, item));
      }
    }
    return out;
  }

  #setList(id: string, kind: PeerListKind, list: unknown[]): void {
    let lists = this.#lists.get(id);
    if (!lists) {
      lists = new Map();
      this.#lists.set(id, lists);
    }
    lists.set(kind, list);
  }

  /**
   * D52: fetches machine `id`'s list `kind` now (coalesced per machine and kind: asked for
   * during a fetch, one more follows it, as the running one may have read the list before the change) and
   * keeps it as last known (the cache and its snapshot). Resolves `true` when the
   * list changed; `false` when it did not, the machine is not connected, or it did
   * not answer the list (an older Switchboard without D52 answers 403: its list
   * stays empty).
   */
  refreshList(id: string, kind: PeerListKind): Promise<boolean> {
    const key = `${id} ${kind}`;
    const running = this.#listRefresh.get(key);
    if (running) {
      const queued = this.#listRefreshNext.get(key);
      if (queued) return queued;
      const next = running
        .catch(() => false)
        .then(() => {
          this.#listRefreshNext.delete(key);
          return this.refreshList(id, kind);
        });
      this.#listRefreshNext.set(key, next);
      return next;
    }
    // D178: the copy every profile here shares: fetched naming no profile, whatever request asked for it.
    const run = runOutsideProfileScope(async (): Promise<boolean> => {
      const connection = this.#connections.get(id);
      if (!connection || connection.state !== 'online' || this.#closed) return false;
      this.#listFetched.set(key, Date.now());
      // D113: the Artifacts page says "Syncing with …" while its copy is fetched.
      const synced = kind === 'artifacts' ? 'artifacts' : null;
      if (synced) this.#setListSync(id, synced, true, false);
      let arrived = false;
      try {
        let answer: PeerAnswer;
        try {
          answer = await connection.request('GET', `/peer/v1${PEER_LISTS[kind]}`, undefined, { timeoutMs: PEER_FORWARD_TIMEOUT_MS, etag: this.#listEtags.get(key) });
        } catch (error) {
          if (!(error instanceof PeerUnreachableError)) this.#onError(error);
          return false;
        }
        if (answer.status === 304) {
          arrived = true;
          return false;
        }
        // Plans (D99) hook: a 1.x machine with Plans off answers 404 `plans-off` (D132: 2.0 has no switch): it has no plans to show.
        const body = kind === 'plans' && answer.status === 404 ? [] : answer.body;
        if ((answer.status !== 200 && body === answer.body) || !Array.isArray(body) || !this.#records.has(id) || this.#closed) return false;
        arrived = true;
        const before = JSON.stringify(this.#lists.get(id)?.get(kind) ?? []);
        this.#setList(id, kind, body);
        if (answer.etag) this.#listEtags.set(key, answer.etag);
        else this.#listEtags.delete(key);
        if (before === JSON.stringify(body)) return false;
        await this.#store.peerSnapshots.put(id, kind, '', body).catch((error: unknown) => this.#onError(error));
        return true;
      } finally {
        if (synced) this.#setListSync(id, synced, false, arrived);
      }
    }).finally(() => this.#listRefresh.delete(key));
    this.#listRefresh.set(key, run);
    return run;
  }

  // ── forwarding (local UI → peer) ──────────────────────────────────────

  /**
   * Sends a local API request to machine `machineId` (`path` is the peer's own
   * path, ids raw) and namespaces its answer. 404 `not-found` for an unknown machine,
   * 502 `peer-unreachable` when it cannot be reached, 502 `peer-auth-failed` when it
   * refuses our token; any other answer is passed on (2xx bodies mapped).
   */
  async forward(machineId: string, method: string, path: string, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    const connection = this.#connections.get(machineId);
    const ref = this.#ref(machineId);
    if (!connection || !ref) return { status: 404, body: { error: 'not-found', message: `no paired machine ${machineId}` } };
    // D52: Save schedule (a folder scan) and Run now (a start with worktrees) take the long limit too.
    // D57: an upload (up to 20 MiB over the tailnet) takes the long limit too.
    const long =
      (method === 'POST' && (path === '/api/sessions' || path === '/api/plans/jira/import' || path.startsWith('/api/takeover/') || path.startsWith('/api/branching/') || path.startsWith('/api/hooks/') || path.startsWith('/api/schedules') || path.split('?')[0]?.endsWith('/attachments'))) ||
      path.endsWith('/hook') ||
      // D72: stopping a running terminal's claude takes up to its grace time plus the wait for it to leave the registry.
      path.split('?')[0]?.endsWith('/continue-in-switchboard') === true ||
      // D171: entering CLI mode may stop a turn; Back to chat mode waits for the CLI to exit, then D72's continue.
      path.split('?')[0]?.endsWith('/cli-mode') === true ||
      // D177: an artifact's save and its detail carry up to 100 MB of text (the raw bytes take the long limit already).
      ((method === 'POST' || method === 'GET') && /^\/api\/sessions\/[^/]+\/artifacts\/?[^/]*$/.test(path.split('?')[0] ?? ''));
    const kind = peerAnswerKind(method, path);
    // D48 ruling D48-cache-persist: a session's detail and its (whole) events are kept as last known and read while the machine is away.
    const snapshot = snapshotOf(method, path, kind);
    const offline = async (reason: string): Promise<{ readonly status: number; readonly body: unknown }> => {
      if (snapshot) {
        const stored = await this.#store.peerSnapshots.get(machineId, snapshot.kind, snapshot.key);
        if (stored !== undefined) return { status: 200, body: mapPeerAnswer(this.#ref(machineId) ?? ref, kind, stored) };
      }
      const current = this.#ref(machineId) ?? ref;
      return { status: 502, body: { error: 'peer-unreachable', message: unreachableMessage(current), reason, state: current.state } };
    };
    // Fix · peer reconnects: while it reconnects, a read with a snapshot answers from it at once; anything else is
    // held for the reconnection (at most the hold time, or until the grace ends).
    if (connection.state === 'reconnecting' && !(snapshot && (await this.#store.peerSnapshots.get(machineId, snapshot.kind, snapshot.key)) !== undefined)) {
      await connection.whenSettled(this.#timings.holdMs ?? PEER_HOLD_MS);
    }
    // Nothing is sent to a machine that is not connected: reads come from the snapshot, everything else is refused at once.
    if (connection.state !== 'online') return offline(connection.lastError ?? connection.state);
    let answer: { status: number; body: unknown };
    try {
      answer = await connection.request(method, `/peer/v1${path}`, body ?? undefined, { timeoutMs: long ? PEER_LONG_TIMEOUT_MS : PEER_FORWARD_TIMEOUT_MS });
    } catch (error) {
      if (error instanceof PeerUnreachableError) return offline(error.message);
      throw error;
    }
    if (snapshot && answer.status === 200) await this.#store.peerSnapshots.put(machineId, snapshot.kind, snapshot.key, answer.body).catch((error: unknown) => this.#onError(error));
    if (answer.status === 401) {
      connection.kick();
      return { status: 502, body: { error: 'peer-auth-failed', message: `${ref.name} refused this pairing (revoked there?): pair again` } };
    }
    if (answer.status >= 200 && answer.status < 300) {
      // D52: a schedule changed there (saved, run, paused, resumed, deleted): its list is fetched again before the answer goes back.
      if (method.toUpperCase() !== 'GET' && path.split('?')[0]?.startsWith('/api/schedules')) await this.refreshList(machineId, 'schedules');
      // D68: a todo list changed there: the Todos page's groups are fetched again too.
      if (method.toUpperCase() !== 'GET' && /\/todos(?:\/|$)/.test(path.split('?')[0] ?? '')) await this.refreshList(machineId, 'todos');
      // D89: an artifact was saved or deleted there: the Artifacts page's list is fetched again too.
      if (method.toUpperCase() !== 'GET' && /\/artifacts(?:\/|$)/.test(path.split('?')[0] ?? '')) await this.refreshList(machineId, 'artifacts');
      // Plans (D99) hook: a plan changed there: the plans are fetched again too.
      if (method.toUpperCase() !== 'GET' && (path.split('?')[0] ?? '').startsWith('/api/plans')) await this.refreshList(machineId, 'plans');
      return { status: answer.status, body: mapPeerAnswer(this.#ref(machineId) ?? ref, kind, answer.body) };
    }
    return answer;
  }

  /**
   * D97 (`docs/search.md` → *Paired machines*): `GET path` (the peer's own path) on
   * every paired machine at once (or only `only`), each bounded by `timeoutMs`. A
   * machine that is not online is not asked; each answer comes back with its machine
   * (a 2xx body as the peer sent it: the caller namespaces it), or `null` and why
   * it was not searched (offline, unreachable, too slow, refused, an older Switchboard).
   */
  async fanOutGet(path: string, options: { readonly timeoutMs: number; readonly only?: string }): Promise<Array<{ readonly machine: PeerMachineRef; readonly body: unknown; readonly reason: string | null }>> {
    const ids = [...this.#records.keys()].filter((id) => options.only === undefined || id === options.only);
    return Promise.all(
      ids.map(async (id) => {
        const connection = this.#connections.get(id);
        const ref = this.#ref(id) ?? { id, name: id, state: 'offline' as const };
        if (!connection || connection.state !== 'online') return { machine: ref, body: null, reason: ref.state === 'reconnecting' ? 'reconnecting' : 'offline' };
        try {
          const answer = await connection.request('GET', `/peer/v1${path}`, undefined, { timeoutMs: options.timeoutMs });
          if (answer.status === 401) {
            connection.kick();
            return { machine: ref, body: null, reason: 'refused this pairing' };
          }
          // A machine before D97 has no such route (403 peer-forbidden, 404).
          if (answer.status === 403 || answer.status === 404) return { machine: ref, body: null, reason: 'an older Switchboard without search' };
          if (answer.status < 200 || answer.status >= 300) return { machine: ref, body: null, reason: `answered ${answer.status}` };
          return { machine: ref, body: answer.body, reason: null };
        } catch (error) {
          if (error instanceof PeerUnreachableError) return { machine: ref, body: null, reason: /timeout|aborted/i.test(error.message) ? 'did not answer in time' : 'unreachable' };
          this.#onError(error);
          return { machine: ref, body: null, reason: 'failed' };
        }
      }),
    );
  }

  /**
   * D98 (`docs/accounts.md` → *Shared across paired machines*): one call to the
   * peer API of machine `machineId` when it is online (`path` is the peer's own
   * path), bounded by `timeoutMs`. The answer as the peer sent it (not
   * namespaced), or `status: null` and why it was not asked or did not answer.
   */
  async ask(machineId: string, method: string, path: string, body: unknown, options: { readonly timeoutMs: number }): Promise<{ readonly status: number; readonly body: unknown } | { readonly status: null; readonly reason: string }> {
    const connection = this.#connections.get(machineId);
    if (!connection || connection.state !== 'online') return { status: null, reason: connection?.state ?? 'offline' };
    try {
      const answer = await connection.request(method, `/peer/v1${path}`, body ?? undefined, { timeoutMs: options.timeoutMs });
      if (answer.status === 401) connection.kick();
      return answer;
    } catch (error) {
      if (error instanceof PeerUnreachableError) return { status: null, reason: error.message };
      throw error;
    }
  }

  /**
   * D57: a GET of an attachment on machine `machineId` (`path` is the peer's own
   * path): the bytes and their serving headers, passed on as they are. 404 for an
   * unknown machine, 502 `peer-unreachable` when it is not connected (no snapshot:
   * an offline machine's files are not kept here).
   */
  async forwardRaw(machineId: string, path: string): Promise<{ readonly status: number; readonly bytes: Buffer | null; readonly headers: Readonly<Record<string, string>>; readonly body?: unknown }> {
    const connection = this.#connections.get(machineId);
    const ref = this.#ref(machineId);
    if (!connection || !ref) return { status: 404, bytes: null, headers: {}, body: { error: 'not-found', message: `no paired machine ${machineId}` } };
    const offline = (reason: string) => {
      const current = this.#ref(machineId) ?? ref;
      return { status: 502, bytes: null, headers: {}, body: { error: 'peer-unreachable', message: unreachableMessage(current), reason, state: current.state } };
    };
    if (connection.state === 'reconnecting') await connection.whenSettled(this.#timings.holdMs ?? PEER_HOLD_MS);
    if (connection.state !== 'online') return offline(connection.lastError ?? connection.state);
    try {
      const answer = await connection.requestRaw(`/peer/v1${path}`, { timeoutMs: PEER_LONG_TIMEOUT_MS });
      if (answer.status === 401) {
        connection.kick();
        return { status: 502, bytes: null, headers: {}, body: { error: 'peer-auth-failed', message: `${ref.name} refused this pairing (revoked there?): pair again` } };
      }
      return { status: answer.status, bytes: answer.bytes, headers: answer.headers };
    } catch (error) {
      if (error instanceof PeerUnreachableError) return offline(error.message);
      throw error;
    }
  }

  /** D71: records the sidebar layout wrote here (a local change): sent on to the machines the shared layout is on with. */
  sidebarChanged(changes: RecordChanges): void {
    this.#sidebar.changed(changes);
  }

  /** D71: the switch of the shared sidebar layout with machine `id` (`PUT /api/machines/{id}/sidebar-sync` `{ enabled }`). */
  async setSidebarSync(id: string, input: unknown, profile: string | null = null): Promise<Machine> {
    const record = this.#records.get(id);
    if (!record) throw new PeerError(404, 'not-found', `no machine ${id}`);
    const enabled = (typeof input === 'object' && input !== null ? (input as { enabled?: unknown }).enabled : undefined) as unknown;
    if (typeof enabled !== 'boolean') throw new PeerError(422, 'invalid', 'the body must be { enabled: true | false }');
    // D179: the switch is the profile's the browser works in (Default outside a profile).
    await this.#sidebar.setEnabled(id, enabled, profile ?? 'default');
    return this.#machine(this.#records.get(id) ?? record);
  }

  // ── D170 · terminals (docs/terminals.md → Paired computers) ──

  #terminalHost: ((scope: string | null, terminalId: string, socket: import('ws').WebSocket) => void) | null = null;

  /** D170: serves a terminal socket of this computer (set by the app); without one the socket closes at once (4404). */
  useTerminals(host: ((scope: string | null, terminalId: string, socket: import('ws').WebSocket) => void) | null): void {
    this.#terminalHost = host;
  }

  /** D170 · `GET /peer/v1/terminals/{id}/socket`: the caller's browser attaches to one of this computer's terminals, in its profile. */
  terminalSocket(machine: MachineRecord, terminalId: string, profile: string | null, socket: import('ws').WebSocket): void {
    if (!this.#terminalHost) {
      socket.close(4404, 'not found');
      return;
    }
    // D172: the calling computer's profile id, as this computer names it.
    const local = profile && this.#userProfiles ? this.#userProfiles.fromRemote(machine.id, profile) : profile;
    // D173: a profile an admin did not allow on this computer gets no terminal here.
    if (local && this.#userProfiles && !this.#userProfiles.allowedHere(local)) {
      socket.close(4403, 'not allowed on this computer');
      return;
    }
    this.#terminalHost(local ?? '*', terminalId, socket);
  }

  /**
   * D170: opens the socket of terminal `terminalId` on paired computer `machineId` for a browser of
   * this computer working in `profile`.
   * @throws {PeerUnreachableError} the machine is unknown, not connected, or refused.
   */
  async openTerminalSocket(machineId: string, terminalId: string, profile: string | null): Promise<WebSocket> {
    const connection = this.#connections.get(machineId);
    if (!connection || connection.state !== 'online') throw new PeerUnreachableError(`${machineId} is not connected`);
    return connection.openSocket(`/peer/v1/terminals/${encodeURIComponent(terminalId)}/socket`, profile);
  }

  // ── D165 · the user profiles, synced with every paired computer (docs/profiles.md → Paired computers) ──

  #userProfiles: UserProfileService | null = null;

  /** D165: the profiles service (set by the app); without one the exchange answers 404 (an older machine's answer). */
  useUserProfiles(service: UserProfileService | null): void {
    this.#userProfiles = service;
  }

  // ── D176 · the computers known through a paired computer (docs/profiles.md → Admins and computer access) ──

  /** D176: each paired computer's own paired computers, as it last reported them in the profile exchange. */
  readonly #peerComputers = new Map<string, ReadonlyArray<{ readonly id: string; readonly name: string }>>();

  /** D176: this computer's paired computers (id, name) as told to paired computer `forMachine` (not itself). */
  #pairedComputers(forMachine: string): Array<{ id: string; name: string }> {
    return [...this.#records.values()].filter((record) => record.id !== forMachine).map((record) => ({ id: record.id, name: record.name }));
  }

  /** D176: remembers what paired computer `machineId` reported of its own pairings (a malformed list is ignored). */
  #notePeerComputers(machineId: string, value: unknown): void {
    if (!Array.isArray(value) || value.length > 200) return;
    const list: Array<{ id: string; name: string }> = [];
    for (const entry of value) {
      const raw = typeof entry === 'object' && entry !== null ? (entry as { id?: unknown; name?: unknown }) : {};
      if (!isMachineId(raw.id)) continue;
      list.push({ id: raw.id, name: cleanMachineName(raw.name) ?? raw.id });
    }
    this.#peerComputers.set(machineId, list);
  }

  /**
   * D176: records a paired computer's exchange wrote here go on to the other paired computers (a
   * computer paired only with this one learns a change now, not at its next reconnect). It ends: a
   * record already the same there is not written, so not passed on again.
   */
  #relayProfiles(fromMachine: string, written: readonly UserProfileRecord[]): void {
    const service = this.#userProfiles;
    if (!service || written.length === 0) return;
    const records = service.wireOfRecords(written);
    for (const id of this.#records.keys()) if (id !== fromMachine) void this.#exchangeProfiles(id, false, records);
  }

  /** D176: tells every paired computer (but `except`) this computer's paired computers now (a profile exchange without records). */
  #announceComputers(except: string | null): void {
    for (const id of this.#records.keys()) if (id !== except) void this.#exchangeProfiles(id, false, []);
  }

  /**
   * D176: the computers this one knows only through a paired computer: reported by a paired computer,
   * neither this computer nor paired with it. Each once (the first paired computer, by name, that
   * reported it), sorted by name.
   */
  computersThrough(): Array<{ id: string; name: string; through: string }> {
    const self = this.#self?.id ?? null;
    const out = new Map<string, { id: string; name: string; through: string }>();
    const peers = [...this.#peerComputers.entries()].map(([id, list]) => ({ via: this.#records.get(id)?.name ?? id, list })).sort((a, b) => a.via.localeCompare(b.via));
    for (const { via, list } of peers) {
      for (const computer of list) {
        if (computer.id === self || this.#records.has(computer.id) || out.has(computer.id)) continue;
        out.set(computer.id, { id: computer.id, name: computer.name, through: via });
      }
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** D176: every computer this one knows besides itself: the paired ones and the ones known through them (ids). */
  knownComputers(): string[] {
    return [...this.#records.keys(), ...this.computersThrough().map((computer) => computer.id)];
  }

  /** D165: profiles changed here: each online paired computer gets the records written. */
  userProfilesChanged(records: readonly UserProfileWire[]): void {
    if (records.length === 0) return;
    for (const id of this.#records.keys()) void this.#exchangeProfiles(id, false, records);
  }

  #exchangeProfiles(machineId: string, full: boolean, records?: readonly UserProfileWire[]): Promise<void> {
    // D179: Switchboard's own work, never in the profile of the browser request that changed a profile.
    return runOutsideProfileScope(() => this.#exchangeProfilesNow(machineId, full, records));
  }

  async #exchangeProfilesNow(machineId: string, full: boolean, records?: readonly UserProfileWire[]): Promise<void> {
    const service = this.#userProfiles;
    const connection = this.#connections.get(machineId);
    if (!service || !connection || connection.state !== 'online') return;
    try {
      const answer = await connection.request('POST', USER_PROFILES_SYNC_PATH, { v: 1, full, profiles: records ?? (await service.wire(machineId)), computers: this.#pairedComputers(machineId) }, { timeoutMs: 30_000 });
      const body = answer.body as { profiles?: unknown; computers?: unknown } | null;
      // D176: its own paired computers (an older computer sends none).
      if (answer.status === 200 && body) this.#notePeerComputers(machineId, body.computers);
      // D172: the ids are the other computer's: translated per profile (its Default stays its own).
      if (answer.status === 200 && body && Array.isArray(body.profiles)) this.#relayProfiles(machineId, await service.merge(body.profiles, machineId));
    } catch (error) {
      this.#log('warn', `profiles sync with ${machineId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** D165 · `POST /peer/v1/user-profiles`: a paired computer's profile records (merged; a full exchange answers every record here). */
  async userProfiles(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    if (this.#closed) return { status: 503, body: { error: 'closing' } };
    const service = this.#userProfiles;
    if (!service) return { status: 404, body: { error: 'not-found' } };
    const input = typeof body === 'object' && body !== null ? (body as { v?: unknown; full?: unknown; profiles?: unknown; computers?: unknown }) : {};
    if (input.v !== 1 || !Array.isArray(input.profiles) || input.profiles.length > 200) return { status: 422, body: { error: 'invalid' } };
    // D176: the caller's own paired computers (an older computer sends none).
    this.#notePeerComputers(machine.id, input.computers);
    // D172: the caller's ids are translated per profile (its Default stays its own, never this computer's).
    this.#relayProfiles(machine.id, await service.merge(input.profiles, machine.id));
    return { status: 200, body: { v: 1, profiles: input.full === true ? await service.wire(machine.id) : [], computers: this.#pairedComputers(machine.id) } };
  }

  // ── D184 · the MCP sign-in mutes and claude.ai connectors, synced with every paired computer (docs/mcp.md) ──

  #mcpSignIn: McpSignInService | null = null;
  #mcpOff: (() => void) | null = null;
  /** D184: what each paired computer last told of itself: whether it syncs (`false`: older, no exchange) and its connectors. */
  readonly #peerMcp = new Map<string, { readonly synced: boolean; readonly connectors: McpSyncComputer['connectors'] }>();

  /** D184, tests only (`SWITCHBOARD_PEER_TEST_HOOKS`): act as a computer older than 2.5.8 (no exchange either way). */
  #testMcpOld = false;

  testMcpOld(on: boolean): void {
    this.#testMcpOld = on;
  }

  /** D184: the MCP sign-in service (set by the app): its changes go to every paired computer at once. */
  useMcpSignIn(service: McpSignInService | null): void {
    this.#mcpOff?.();
    this.#mcpOff = null;
    this.#mcpSignIn = service;
    if (!service) return;
    this.#mcpOff = service.onShare(() => {
      for (const id of this.#records.keys()) void this.#exchangeMcp(id);
    });
    service.usePeers(() => this.mcpComputers());
  }

  /** D184: this computer's name and every paired computer as Settings › Connections lists them. */
  mcpComputers(): { readonly self: string; readonly computers: McpSyncComputer[] } {
    const computers: McpSyncComputer[] = [];
    for (const record of this.#records.values()) {
      const known = this.#peerMcp.get(record.id);
      computers.push({ id: record.id, name: record.name, synced: known?.synced ?? true, connectors: known?.connectors ?? [] });
    }
    return { self: this.#self?.name ?? defaultMachineName(), computers: computers.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /** D184: records a paired computer's exchange wrote here go on to the other paired computers (as D176's profiles). */
  #relayMcp(fromMachine: string, written: number): void {
    if (written === 0) return;
    for (const id of this.#records.keys()) if (id !== fromMachine) void this.#exchangeMcp(id);
  }

  #exchangeMcp(machineId: string): Promise<void> {
    return runOutsideProfileScope(() => this.#exchangeMcpNow(machineId));
  }

  async #exchangeMcpNow(machineId: string): Promise<void> {
    const service = this.#mcpSignIn;
    const connection = this.#connections.get(machineId);
    if (!service || !connection || connection.state !== 'online' || this.#testMcpOld) return;
    try {
      const answer = await connection.request('POST', MCP_SIGN_IN_SYNC_PATH, service.wire(), { timeoutMs: 30_000 });
      // An older computer has no such route: it keeps its own mutes (Settings says so).
      if (answer.status === 404 || answer.status === 403 || answer.status === 405) {
        this.#peerMcp.set(machineId, { synced: false, connectors: [] });
        return;
      }
      const wire = answer.status === 200 ? readMcpSignInWire(answer.body) : null;
      if (!wire) return;
      this.#peerMcp.set(machineId, { synced: true, connectors: wire.connectors });
      this.#relayMcp(machineId, (await service.merge(wire.mutes)).length);
    } catch (error) {
      this.#log('warn', `MCP sign-in sync with ${machineId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** D184 · `POST /peer/v1/mcp-sign-in`: a paired computer's mute records and connectors; answers this computer's. */
  async mcpSignIn(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    if (this.#closed) return { status: 503, body: { error: 'closing' } };
    const service = this.#mcpSignIn;
    if (!service || this.#testMcpOld) return { status: 404, body: { error: 'not-found' } };
    const wire = readMcpSignInWire(body);
    if (!wire) return { status: 422, body: { error: 'invalid' } };
    this.#peerMcp.set(machine.id, { synced: true, connectors: wire.connectors });
    this.#relayMcp(machine.id, (await service.merge(wire.mutes)).length);
    return { status: 200, body: service.wire() };
  }

  // ── D190 · a profile's GitHub sign-in, shared with the paired computers the profile may use (docs/profiles.md) ──

  #github: GitHubBindings | null = null;
  #githubOff: (() => void) | null = null;
  /** D190: the paired computers that answered without the route (older than 2.5.15: "Connect GitHub on <computer>"). */
  readonly #peerGitHubOld = new Set<string>();
  /** D190, tests only (`SWITCHBOARD_PEER_TEST_HOOKS`): act as a computer older than 2.5.15 (no GitHub exchange either way). */
  #testGitHubOld = false;

  testGitHubOld(on: boolean): void {
    this.#testGitHubOld = on;
  }

  /** D190: the GitHub bindings (set by the app): a sign-in or a sign-out here goes to every paired computer at once. */
  useGitHub(service: GitHubBindings | null): void {
    this.#githubOff?.();
    this.#githubOff = null;
    this.#github = service;
    if (!service) return;
    this.#githubOff = service.onChange(() => {
      for (const id of this.#records.keys()) void this.#exchangeGitHub(id);
    });
  }

  /** D190: the paired computers that do not take a shared GitHub sign-in (older ones), by name. */
  githubUnsynced(): string[] {
    return [...this.#peerGitHubOld].map((id) => this.#records.get(id)?.name ?? id);
  }

  #exchangeGitHub(machineId: string, except: string | null = null): Promise<void> {
    if (machineId === except) return Promise.resolve();
    return runOutsideProfileScope(() => this.#exchangeGitHubNow(machineId));
  }

  async #exchangeGitHubNow(machineId: string): Promise<void> {
    const service = this.#github;
    const connection = this.#connections.get(machineId);
    if (!service || !connection || connection.state !== 'online' || this.#testGitHubOld) return;
    try {
      // The tokens are read now, kept in memory for this request only, and sent only on this route.
      const answer = await connection.request('POST', GITHUB_SYNC_PATH, await service.wire(machineId), { timeoutMs: 60_000 });
      if (answer.status === 404 || answer.status === 403 || answer.status === 405) {
        this.#peerGitHubOld.add(machineId);
        return;
      }
      this.#peerGitHubOld.delete(machineId);
      const signIns = answer.status === 200 ? readGitHubSignIns(answer.body) : null;
      if (!signIns) return;
      if ((await service.merge(machineId, signIns)) > 0) for (const id of this.#records.keys()) void this.#exchangeGitHub(id, machineId);
    } catch (error) {
      // Never the request body: it may carry a token.
      this.#log('warn', `GitHub sign-in sync with ${machineId}: ${error instanceof Error ? error.message.slice(0, 200) : 'failed'}`);
    }
  }

  /** D190 · `POST /peer/v1/github`: a paired computer's sign-ins (merged); answers this computer's for the caller. */
  async githubSync(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    if (this.#closed) return { status: 503, body: { error: 'closing' } };
    const service = this.#github;
    if (!service || this.#testGitHubOld) return { status: 404, body: { error: 'not-found' } };
    const signIns = readGitHubSignIns(body);
    if (!signIns) return { status: 422, body: { error: 'invalid' } };
    this.#peerGitHubOld.delete(machine.id);
    if ((await service.merge(machine.id, signIns)) > 0) for (const id of this.#records.keys()) void this.#exchangeGitHub(id, machine.id);
    return { status: 200, body: await service.wire(machine.id) };
  }

  // ── D189 · phones paired on one computer work on every paired computer (docs/devices.md) ──

  #devices: DeviceService | null = null;
  #devicesOff: (() => void) | null = null;
  /** D189: what each paired computer last told of itself: whether it syncs (`false`: older) and its device origin. */
  readonly #peerDevices = new Map<string, { readonly synced: boolean; readonly origin: string | null }>();
  /** D189, tests only (`SWITCHBOARD_PEER_TEST_HOOKS`): act as a computer older than 2.5.14 (no device exchange). */
  #testDevicesOld = false;

  testDevicesOld(on: boolean): void {
    this.#testDevicesOld = on;
  }

  /** D189: the device service (set by the app): its changes go to every paired computer at once; it can hand a phone over. */
  useDevices(service: DeviceService | null): void {
    this.#devicesOff?.();
    this.#devicesOff = null;
    this.#devices = service;
    if (!service) return;
    // A change goes to every paired computer at once; the service may wait for it (a revoke does, briefly).
    this.#devicesOff = service.onShare(async () => {
      await Promise.allSettled([...this.#records.keys()].map((id) => this.#exchangeDevices(id)));
    });
    service.usePeers({
      selfId: async () => (await this.self()).id,
      offer: (machineId, offer) => this.#offerHandover(machineId, offer),
      computers: () => this.deviceComputers(),
    });
  }

  /** D189: every paired computer with its device origin (while it is online and phones can reach it). */
  deviceComputers(): Array<{ id: string; name: string; origin: string | null; synced: boolean; online: boolean }> {
    return [...this.#records.values()]
      .map((record) => {
        const known = this.#peerDevices.get(record.id);
        return { id: record.id, name: record.name, origin: known?.origin ?? null, synced: known?.synced ?? true, online: this.#connections.get(record.id)?.state === 'online' };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  #exchangeDevices(machineId: string): Promise<void> {
    return runOutsideProfileScope(() => this.#exchangeDevicesNow(machineId));
  }

  async #exchangeDevicesNow(machineId: string): Promise<void> {
    const service = this.#devices;
    const connection = this.#connections.get(machineId);
    if (!service || !connection || connection.state !== 'online' || this.#testDevicesOld) return;
    try {
      const answer = await connection.request('POST', DEVICES_SYNC_PATH, await service.wire(), { timeoutMs: 30_000 });
      // An older computer has no such route: it keeps its own phones (Settings says so).
      if (answer.status === 404 || answer.status === 403 || answer.status === 405) {
        this.#peerDevices.set(machineId, { synced: false, origin: null });
        return;
      }
      const wire = answer.status === 200 ? service.readWire(answer.body) : null;
      if (!wire) return;
      this.#peerDevices.set(machineId, { synced: true, origin: wire.origin });
      this.#relayDevices(machineId, await service.mergeShared(machineId, wire));
    } catch (error) {
      this.#log('warn', `phones sync with ${machineId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** D189: records a paired computer's exchange wrote here go on to the other paired computers (as D176's profiles). */
  #relayDevices(fromMachine: string, written: number): void {
    if (written === 0) return;
    for (const id of this.#records.keys()) if (id !== fromMachine) void this.#exchangeDevices(id);
  }

  /** D189 · `POST /peer/v1/devices`: a paired computer's phones and revokes; answers this computer's. */
  async devicesSync(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    if (this.#closed) return { status: 503, body: { error: 'closing' } };
    const service = this.#devices;
    if (!service || this.#testDevicesOld) return { status: 404, body: { error: 'not-found' } };
    const wire = service.readWire(body);
    if (!wire) return { status: 422, body: { error: 'invalid' } };
    this.#peerDevices.set(machine.id, { synced: true, origin: wire.origin });
    this.#relayDevices(machine.id, await service.mergeShared(machine.id, wire));
    return { status: 200, body: await service.wire() };
  }

  /** D189 · `POST /peer/v1/devices/handover`: a paired computer asks this one to expect a phone (the token's hash only). */
  async deviceHandover(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    if (this.#closed) return { status: 503, body: { error: 'closing' } };
    const service = this.#devices;
    if (!service || this.#testDevicesOld) return { status: 404, body: { error: 'not-found' } };
    return service.acceptOffer(machine.id, body);
  }

  async #offerHandover(machineId: string, offer: HandoverOffer): Promise<{ readonly ok: true; readonly origin: string } | { readonly ok: false; readonly status: number; readonly error: string; readonly message: string }> {
    const connection = this.#connections.get(machineId);
    const name = this.#records.get(machineId)?.name ?? machineId;
    if (!connection || connection.state !== 'online') return { ok: false, status: 409, error: 'offline', message: `${name} cannot be reached right now.` };
    try {
      const answer = await runOutsideProfileScope(() => connection.request('POST', DEVICE_HANDOVER_PATH, offer, { timeoutMs: 15_000 }));
      if (answer.status === 404 || answer.status === 403 || answer.status === 405) {
        return { ok: false, status: 409, error: 'old-computer', message: `Update Switchboard on ${name} to switch this phone to it.` };
      }
      const origin = answer.status === 200 && this.#devices ? this.#devices.readOrigin((answer.body as { origin?: unknown } | null)?.origin) : null;
      if (origin) return { ok: true, origin };
      const refusal = (answer.body ?? {}) as { error?: unknown; message?: unknown };
      return { ok: false, status: answer.status === 200 ? 502 : answer.status, error: typeof refusal.error === 'string' ? refusal.error : 'refused', message: typeof refusal.message === 'string' ? refusal.message : `${name} refused the switch.` };
    } catch (error) {
      return { ok: false, status: 502, error: 'unreachable', message: `${name} could not be reached: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** D71 · `POST /peer/v1/sidebar`: a paired machine's sidebar records (merged only while this machine's switch for it is on). */
  async sidebar(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    if (this.#closed) return { status: 503, body: { error: 'closing' } };
    return this.#sidebar.receive(machine.id, body);
  }

  /** `true` when `id` is a paired machine. */
  hasMachine(id: string): boolean {
    return this.#records.has(id);
  }

  // ── PeerHandlers (the peer listener's routes) ─────────────────────────

  async authenticate(token: string): Promise<MachineRecord | null> {
    const hash = hashPeerToken(token);
    const record = await this.#store.machines.getByInboundHash(hash);
    return record && hashesMatch(record.inboundTokenHash, hash) ? record : null;
  }

  async pair(input: unknown): Promise<{ readonly status: number; readonly body: unknown }> {
    const body = (typeof input === 'object' && input !== null ? input : {}) as { code?: unknown; id?: unknown; name?: unknown; address?: unknown; token?: unknown };
    const refusal = this.#pairing.consume(body.code);
    if (refusal) return { status: 403, body: { error: 'pairing-refused', reason: refusal } };
    const self = await this.self();
    if (!isMachineId(body.id) || body.id === self.id || typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) {
      return { status: 400, body: { error: 'invalid', message: 'the pairing request is not well-formed' } };
    }
    const address = body.address === null || body.address === undefined ? null : parsePeerAddress(body.address);
    const outbound = body.token;
    const inbound = newPeerToken();
    const record = await this.#store.machines.upsert({
      id: body.id,
      name: cleanMachineName(body.name) ?? body.id,
      address: address ? formatPeerAddress(address) : null,
      outboundToken: outbound,
      inboundTokenHash: hashPeerToken(inbound),
    });
    this.#records.set(record.id, record);
    this.#connect(record.id, true);
    // D176: the other paired computers learn this one's new pairing (their access checklists list it).
    this.#announceComputers(record.id);
    return { status: 200, body: { id: self.id, name: self.name, token: inbound } };
  }

  async hello(machine: MachineRecord, input: unknown): Promise<unknown> {
    const body = (typeof input === 'object' && input !== null ? input : {}) as { address?: unknown };
    const parsed = typeof body.address === 'string' ? parsePeerAddress(body.address) : null;
    const address = parsed ? formatPeerAddress(parsed) : null;
    const patch: { lastSeenAt: string; address?: string } = { lastSeenAt: new Date().toISOString() };
    // The caller's listener moved (or was switched on): remember where it is now (never forgotten on a hello without one).
    if (address && address !== machine.address) patch.address = address;
    const record = await this.#store.machines.update(machine.id, patch);
    if (record) this.#records.set(record.id, record);
    if (patch.address) this.#connect(machine.id, true);
    // The machine just reached us: reach back now instead of waiting out the reconnect backoff (an attempt in progress goes on).
    else if (this.#connections.get(machine.id)?.state !== 'online') this.#connections.get(machine.id)?.wake();
    const self = await this.self();
    return { id: self.id, name: self.name, version: this.#version };
  }

  async unpair(machine: MachineRecord): Promise<void> {
    await this.#forget(machine.id);
  }

  events(machine: MachineRecord, res: ServerResponse, options: { readonly agentDeltas?: boolean; readonly gzip?: boolean } = {}): void {
    if (this.#closed) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'closing' }));
      return;
    }
    res.writeHead(200, { 'content-type': SSE_CONTENT_TYPE, 'cache-control': 'no-store', connection: 'keep-alive', ...(options.gzip ? { 'content-encoding': 'gzip' } : {}) });
    res.flushHeaders();
    // D203: compressed as one stream (each event repeats most of the last one), every event sent at once.
    const packed = options.gzip ? createGzip({ flush: zlib.Z_SYNC_FLUSH }) : null;
    packed?.pipe(res);
    packed?.on('error', () => stream.close());
    const out = packed ?? res;
    const write = (frame: string): void => {
      if (out.writableEnded || res.destroyed) return;
      out.write(frame);
      // A peer that stopped reading is dropped (it reconnects and refetches).
      if (res.writableLength + (packed?.writableLength ?? 0) > 8 * 1024 * 1024) stream.close();
    };
    // D95 follow-up: a caller that asked for agent deltas (a machine with D95's follow-up; an older one does not ask).
    const deltas = options.agentDeltas ? new AgentDeltaEncoder() : null;
    const unsubscribe = this.#bus.subscribe((message) => {
      // Only this machine's own events: never one that came from a peer (no echo, no chains).
      if (this.#republishing || !PEER_HUB_EVENTS.has(message.name) || isAboutRemote(message)) return;
      if (message.name === 'inboxChanged') {
        // This machine's own count (the bus's count may include other peers' items).
        void inboxCount(this.#store).then(
          (count) => write(formatEvent('inboxChanged', { count })),
          (error: unknown) => this.#onError(error),
        );
        return;
      }
      if (deltas && message.name === 'sessionUpdated') write(formatEvent('sessionUpdated', deltas.encode(message.payload)));
      else write(formatEvent(message.name, message.payload));
    });
    // D125: this machine's power: the last reading now, and a fresh sample asked for at each keepalive (at most every 30 s).
    const power = this.#power?.current() ?? null;
    if (power) write(formatEvent('machinePower', power));
    // D140: this machine's update state (version, newest release, progress); changes follow as machineUpdate.
    const update = this.#update?.current() ?? null;
    if (update) write(formatEvent('machineUpdate', update));
    // D162: this machine's CPU and memory now and at every keepalive (written here only, never on the bus).
    const writeStats = (): void => {
      const stats = this.#stats?.current() ?? null;
      if (stats) write(formatEvent('machineStats', stats));
    };
    writeStats();
    const keepalive = setInterval(() => {
      write(KEEPALIVE_FRAME);
      this.#power?.current();
      writeStats();
    }, 10_000);
    keepalive.unref();
    let closed = false;
    const stream: InboundStream = {
      machineId: machine.id,
      res,
      close: () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(keepalive);
        this.#inbound.delete(stream);
        if (!out.writableEnded) out.end();
      },
    };
    this.#inbound.add(stream);
    res.on('close', stream.close);
    res.on('error', stream.close);
  }

  async api(machine: MachineRecord, method: string, url: string, body: unknown, userProfileId: string | null = null): Promise<PeerApiAnswer> {
    if (!peerApiAllowed(method, url)) {
      return { status: 403, body: JSON.stringify({ error: 'peer-forbidden', message: `${method} ${url.split('?')[0]} is not part of the peer API` }), contentType: 'application/json; charset=utf-8' };
    }
    // D113, tests only: a held list read (testHoldLists).
    if (this.#listHold && method.toUpperCase() === 'GET' && /^\/api\/(?:artifacts|inbox)(?:\?|$)/.test(url)) await this.#listHold.promise;
    // D154, tests only: a held take-over step (testHoldTakeover).
    if (this.#takeoverHold && method.toUpperCase() === 'POST' && url.split('?')[0] === `/api/takeover/${this.#takeoverHold.route}`) await this.#takeoverHold.promise;
    const app = this.#app;
    if (!app) return { status: 503, body: JSON.stringify({ error: 'closing' }), contentType: 'application/json; charset=utf-8' };
    // D172: the calling computer names its profile with its own id (`default` = its Default, not this one's).
    if (userProfileId && this.#userProfiles) userProfileId = this.#userProfiles.fromRemote(machine.id, userProfileId);
    const response = await app.inject({
      method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
      url,
      headers: {
        host: `127.0.0.1:${this.#config.port}`,
        cookie: `${TOKEN_COOKIE}=${this.#token}`,
        [PEER_REQUEST_HEADER]: machine.id,
        // D165: the peer API answers every profile's data (the asking computer filters by profile).
        [INTERNAL_SCOPE_HEADER]: INTERNAL_SECRET,
        ...(userProfileId ? { [USER_PROFILE_HEADER]: userProfileId } : {}),
        ...(body === undefined || body === null ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined || body === null ? {} : { payload: JSON.stringify(body) }),
    });
    const contentType = response.headers['content-type'];
    // D57: an attachment is bytes: sent as they are, with the headers that say how to show it.
    if (method.toUpperCase() === 'GET' && PEER_ATTACHMENT_GET.test(url.split('?')[0] ?? '')) {
      const headers: Record<string, string> = {};
      for (const name of PEER_RAW_HEADERS) {
        const value = response.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      return { status: response.statusCode, body: response.rawPayload, contentType: typeof contentType === 'string' ? contentType : null, headers };
    }
    return { status: response.statusCode, body: response.body, contentType: typeof contentType === 'string' ? contentType : null };
  }
}

/** `true` for a bus message about a peer's session (its ids are remote ids): never sent on to another peer. */
function isAboutRemote(message: HubMessage): boolean {
  const payload = message.payload as unknown as Record<string, unknown>;
  if (typeof payload !== 'object' || payload === null) return false;
  return isRemoteId(payload['sessionId']) || isRemoteId(payload['id']) || isRemoteId(payload['scheduleId']) || (message.name === 'sessionUpdated' && payload['machine'] != null);
}

/** The host name without a `.local` / domain tail. */
function defaultMachineName(): string {
  return cleanMachineName(os.hostname().replace(/\.local$/i, '').split('.')[0]) ?? 'this machine';
}

function pairingRefusalText(reason: string): string {
  switch (reason) {
    case 'no-code':
      return 'the other machine has no pairing code waiting: click "Allow a new peer" there first';
    case 'expired':
      return 'the code expired: make a new one on the other machine';
    case 'too-many-tries':
      return 'too many wrong codes: make a new one on the other machine';
    default:
      return 'the code is wrong';
  }
}

/**
 * D48 ruling D48-cache-persist, reworded by the fix · peer reconnects: the 502's
 * message while a machine cannot be reached (the UI shows its own line with the
 * retry countdown and **Reconnect now**).
 */
export function offlineMessage(name: string): string {
  return `${name} is unreachable — it retries by itself; Reconnect now tries at once`;
}

/** Fix · peer reconnects: the 502's message for the machine's state now (a held action that timed out says so). */
export function unreachableMessage(machine: { readonly name: string; readonly state: MachineState }): string {
  if (machine.state === 'reconnecting') return `${machine.name} is still reconnecting — try again in a moment`;
  if (machine.state === 'auth-failed') return `${machine.name} refused this pairing (revoked there?): pair again`;
  return offlineMessage(machine.name);
}

/** The snapshot a forwarded read is kept as: a session's detail, or its (latest) event list (no `since` / `before` / `agent`); `null` for anything else. */
function snapshotOf(method: string, path: string, kind: ReturnType<typeof peerAnswerKind>): { readonly kind: 'detail' | 'events'; readonly key: string } | null {
  if (method.toUpperCase() !== 'GET' || (kind !== 'detail' && kind !== 'events')) return null;
  const [pathname, query] = path.split('?') as [string, string | undefined];
  // D95: an older page (`before`) or one agent's events (`agent`) is not the latest list either; D97: nor a page around or after an event.
  if (kind === 'events' && query && ['since', 'before', 'agent', 'around', 'after'].some((name) => new URLSearchParams(query).has(name))) return null;
  const segment = pathname.split('/')[3];
  if (!segment) return null;
  try {
    return { kind, key: decodeURIComponent(segment) };
  } catch {
    return null;
  }
}

/** D137 follow-up 2026-10-26: an item of a peer's archived list (a session with `closedAt`). */
function isArchivedSession(item: unknown): item is Session {
  if (typeof item !== 'object' || item === null) return false;
  const record = item as Record<string, unknown>;
  return typeof record['id'] === 'string' && typeof record['closedAt'] === 'string';
}
