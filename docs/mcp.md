# MCP servers page (D61)

The **MCP** nav item (after *Schedules & loops*, route `/mcp`) shows the MCP servers Claude Code would load in a saved folder, and manages them: **check**, **reconnect**, **sign in** (OAuth), **enable / disable** for the folder, **add**, **edit** and **remove**. It is one global page (no per-session tab). Everything goes through the `claude` CLI: Switchboard never writes Claude Code's config files itself.

Code: `src/core/mcp.ts` (wire types, masking, parsing, validation), `src/server/mcp/` (`config.ts` reads the files, `helper.ts` the short-lived control-request process, `service.ts` the actions), `src/server/api/mcp.ts` (routes), `src/web/views/McpView.tsx` + `mcp.ts` (page). Contract: `docs/handoff/contracts/local-api.md` → *MCP servers page (D61)*. Security: `docs/security.md` → *MCP servers (D61)*.

## The page

- **Folder selector** at the top: this machine's saved folders (the default first), then each online paired machine's folders as `<machine> · <folder>` (D48). What loads depends on the folder: project and local servers are per folder.
- **Groups by scope:** *Local* (private to you in this folder, `~/.claude.json`), *Project* (`.mcp.json` in the folder: shared, may be committed, needs approval), *User* (all your folders, `~/.claude.json`), then read-only groups for what a **Check all** found beyond the config files (plugin servers, claude.ai connectors, managed / enterprise servers). A plugin or connector row can be checked, reconnected, signed in and disabled, but not edited or removed here.
- **Per server:** name, transport (stdio / http / sse / ws), `command args…` or the URL (secrets masked, see below), the **names** of its env variables / headers, status (connected · failed + the CLI's error · needs authentication · still connecting · pending approval · rejected · disabled · not checked), the tool count of the last check, and when it was checked.
- **Actions per row:** Check · Reconnect · Authenticate / Re-authenticate (HTTP / SSE / claude.ai only) · Disable / Enable · Edit · Remove (confirmed). In the header: **Check all** and **+ Add server**.
- After every action the page shows the **CLI command(s)** it ran (secrets masked) and, on failure, the CLI's own words. After an add, edit, remove, enable or disable a note says: *live sessions pick the change up on their next start* (a running `claude` process keeps the servers it started with).

## Where servers come from (reading)

Listing reads the files the CLI reads (read-only, CLI 2.1.285, read in its code):

| Scope | File | Key |
|---|---|---|
| user | `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json` (`<config dir>/.config.json` wins when it exists) | `mcpServers` |
| local | the same file | `projects[<folder>].mcpServers` |
| project | `<folder>/.mcp.json` | `mcpServers` |

- **Disabled for the folder:** `projects[<folder>].disabledMcpServers` (what the CLI's `mcp_toggle` writes).
- **Project approval:** `enableAllProjectMcpServers`, `enabledMcpjsonServers`, `disabledMcpjsonServers` in `<config dir>/settings.json`, `<folder>/.claude/settings.json`, `<folder>/.claude/settings.local.json` and the folder's entry in the global file. Not approved → *pending approval* (approve it by running `claude` in the folder); rejected → *rejected*.
- The project key is the folder's path; both the path as saved and its realpath are tried (ASSUMED D61-project-key).
- Listing starts no process and connects to nothing. Statuses come from the last check (kept in memory per folder, lost at a restart: ASSUMED D61-cache).

## Checking

- **Check (one server):** `claude mcp get <name>` with the folder as cwd (45 s limit). Only its `Status:` and `Issue:` lines are read; the rest of its output prints env values and headers in clear, so it is never stored or sent on. Status texts (CLI 2.1.285, VERIFIED in code): `✓ Connected`, `! Connected · tools fetch failed`, `! Needs authentication`, `✗ Failed to connect`, `✗ Connection error`, `- Not configured`, `⏸ Pending approval (run \`claude\` to approve)`, `✗ Rejected (see disabledMcpjsonServers in settings)`, `⊘ Disabled for this project (re-enable via /mcp)`.
- **Check all:** the helper process (below) answers `mcp_status`: every server Claude Code loads in the folder with `status` (`connected | failed | needs-auth | pending | disabled`), `error`, `error_code` (`APPROVAL_REQUIRED` → pending approval), `scope`, `source` (`plugin`, a config scope, …), `config` and `tools[]` (counted). While a server is still `pending` the helper asks again every second, up to 30 s. When the helper fails, `claude mcp list` is the fallback (`<name>: <command or URL> - <status>[ — <issue>]`, VERIFIED in code; no tool counts, no scopes).

## The helper process

Reconnect, enable / disable, sign-in and Check all use a short-lived `claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio` (the usage poller's argv) in the folder, driven only by **control requests**: `initialize`, then the action's request. It never gets a user message, so **no model call and no transcript** (VERIFIED for the usage poller in M0.3; the MCP handlers answer in the CLI's control loop without starting a turn, VERIFIED in code). It is closed right after the answer (EOF, then SIGTERM / SIGKILL), also on errors and timeouts; a sign-in keeps it until the server connects, the sign-in is cancelled or 5 minutes pass. Every helper is stopped when Switchboard stops.

| Action | Control request (CLI 2.1.285, schema read in the binary) | Effect |
|---|---|---|
| Check all | `{subtype:"mcp_status"}` → `{mcpServers:[…]}` | read-only |
| Reconnect | `{subtype:"mcp_reconnect", serverName}`, then `mcp_status` | reconnects in the helper; the status shows what a new session would get |
| Disable / Enable | `{subtype:"mcp_toggle", serverName, enabled}` | the CLI writes `disabledMcpServers` of the folder's project entry in `~/.claude.json` (for the built-in servers `enabledMcpServers`): **the CLI's own mechanism**, per folder |
| Authenticate | `{subtype:"mcp_authenticate", serverName}` | answers `{authUrl, requiresUserAction, callbackExpected, redirectScheme:"localhost", state, callbackPort}` and listens on localhost for the redirect |
| Re-authenticate | `{subtype:"mcp_clear_auth", serverName}`, then `mcp_authenticate` | clears the stored tokens first |
| Paste the redirect | `{subtype:"mcp_oauth_callback_url", serverName, callbackUrl}` | completes a sign-in whose browser could not reach the localhost callback |

There is no `claude mcp enable/disable` command; `mcp_toggle` is what `/mcp` → Disable does inside Claude Code.

### Sign-in (OAuth), headless

VERIFIED in the CLI's code: `mcp_authenticate` runs the OAuth flow **without opening a browser** (`skipBrowserOpen`) and answers the authorization URL; the CLI's local callback server (on `callbackPort`) takes the browser's redirect, stores the tokens and reconnects the server. So the page:

1. opens a new tab (at the click, so no popup blocker) and points it at `authUrl`;
2. keeps the helper running and polls its `mcp_status` every second until the server is `connected` → **Signed in** (or 5 minutes → failed);
3. offers a field to **paste the redirect URL** (`mcp_oauth_callback_url`) when the browser is not on the machine that runs the helper (a paired machine's server) or the callback could not be reached;
4. on a failure shows the CLI's error and the terminal fallback with a Copy button: *Run `claude` in a terminal in `<folder>` and use /mcp → `<server>` → Authenticate (or `claude mcp login <server>` there).*

A claude.ai connector's `mcp_authenticate` answers `callbackExpected: false` (the sign-in completes on claude.ai); the page then waits for the status like any other. Stdio servers have no OAuth: the service refuses before starting anything.

## Sign-in where it happens (D163)

The Connections page is where a server is signed in on purpose; D163 brings the sign-in to the agent that needs it (`docs/decisions.md` → D163).

- **Detect.** Every turn's `system/init` carries the CLI's `mcp_servers` (`{name, status, source}`, `src/core/mcp-sign-in.ts` → `parseInitMcpServers`). A server with status `needs-auth` is one the agent needs a sign-in to. The supervisor keeps the list per live session in memory (`McpSignInNeeds`, `src/server/mcp/sign-in-needs.ts`): replaced at each turn start, dropped when the process ends; `toSession` adds it as `Session.mcpSignIn` (absent when empty), and a change publishes `sessionUpdated`.
- **The agent view** (v2, `McpSignInNotice` in the dock above the composer): "<server> needs you to sign in again" with **Sign in** and **Dismiss** (dismissed for this view until it is reloaded). Sign in opens a browser tab at the click, starts `POST /api/sessions/{id}/mcp-sign-in/{server}` (D61's `McpService.startAuth` in the agent's folder: its cwd, else its root), points the tab at the `authUrl` and polls `GET /api/mcp/auth/{id}` until done or failed (the CLI's words and the terminal fallback).
- **Needs you.** One system item per server and episode (kind `mcp-sign-in`, "Sign in to <server>", **Open agent** = the first agent, **Dismiss**), naming the agents that wait. It is brought up to date as agents join or leave, and closed (`resolved`) when no running agent needs the server any more. An episode ends when nobody needs the server; a dismissed item is not raised again in the same episode (`McpSignInService`, `src/server/mcp/sign-in.ts`).
- **Reconnect running agents.** After every finished sign-in of a server (`McpService.onSignedIn`: from an agent's notice or from the Connections page), each running agent that needs it gets `{subtype:"mcp_reconnect", serverName}` on its stdin (`SessionSupervisor.mcpReconnect`, 30 s limit) and leaves the list when its CLI answers success; its next turn's `init` lists it again if it still cannot connect. `POST /api/sessions/{id}/mcp-sign-in/{server}/reconnect` does the same on demand (`{ server, reconnected, failed }`). A CLI that does not take it (an error, or no answer in 30 s: it hung) is **restarted** (`SessionSupervisor.restartForMcp`, 2026-12-11: before, the agent stayed stuck until the developer paused and started it): its process stops and starts again with `--resume`, so it connects its servers afresh; a turn that was running is picked up with "Continue.", an idle agent comes back idle. Only a session that cannot restart now (no live process, detached, switching) ends in `failed`.
- **claude.ai connectors** (`source: "claudeai"`, e.g. "claude.ai Google Drive") are signed in on claude.ai: the notice offers **Open claude.ai connectors** (https://claude.ai/settings/connectors) and **Reconnect**; the local sign-in answers 409 `claude-ai`.
- **Paired computers.** A peer's agent carries its `mcpSignIn` like every session field, but its CLI listens for the sign-in's redirect on that computer: the notice says "Sign in on <computer>" without a button (the routes are not on `PEER_API_ALLOW`).
- **Not covered:** a hooked terminal session (no process Switchboard owns: /mcp in its terminal) and Codex / OpenCode sessions (their CLIs report no such list).
- Refusals: 404 `not-found` (no session), 404 `not-needed` (the agent does not need that server now), 409 `claude-ai`, 409 `no-folder`; D61's own errors otherwise.

### Don't ask again (D183)

Every Claude Code session loads the account's **claude.ai connectors** (e.g. "claude.ai Google Drive"): they are not in this computer's MCP config, so the Connections list never showed them, yet an unauthorised one asked for a sign-in in every agent, again at every turn (the notice's Dismiss lasted only for the page).

- **Don't ask again** on an agent's sign-in notice (any server, not only connectors) mutes that server's sign-in **on this computer**: no notice in any agent, no Needs-you item (an open one closes, outcome `resolved`), no phone message. The CLI's reports are still read: muting only leaves the server out of what `McpSignInNeeds` answers (`of`, `byServer`, `sessionsNeeding`), so asking again brings it back at once. Stored as the setting `mcp.signInMuted` (server names; per install until 2.5.8, shared with the paired computers since: *Synced with paired computers (D184)* below).
- **A claude.ai connector's notice** says it is managed on claude.ai (Settings → Connectors), not in Switchboard's MCP list; Open claude.ai connectors and Reconnect stay as in D163.
- **Settings › Advanced › Connections** starts with **claude.ai connectors and sign-in requests**: every connector this computer's agents reported (remembered in the setting `mcp.claudeAiConnectors` with its last status and time), each "managed on claude.ai", and a switch **Ask me to sign in** (off = muted); the other servers you muted are listed under it with the same switch.
- Routes (local-only, refused to phones; not on the peer API): `GET /api/mcp/sign-in` → `{ muted: string[], connectors: { name, status, at }[] }`; `PUT /api/mcp/sign-in/muted/{server}` `{ muted: boolean }` → the same.
- Code: `src/core/mcp-sign-in.ts` (`readMutedServers`, `withMuted`, `readConnectorsSeen`), `McpSignInNeeds.setMuted` / `connectors`, `McpSignInService.settings` / `setMuted`, `src/web/v2/settings/ConnectorsCard.tsx` + `connectors-model.ts`, the notice's button in `McpSignInNotice.tsx`. Tests: `tests/core/mcp-sign-in.test.ts`, `tests/server/mcp/sign-in.test.ts` (D183 case), `tests/web/v2-mcp-sign-in.test.ts`.

### Synced with paired computers (D184)

Since 2.5.8 the mutes and the list are shared by the paired computers, so a sign-in request is turned off once, from any computer.

- **Mutes:** each server's mute is a record `{ name, muted, clock }` (setting `mcp.signInMutes`; asking again keeps a record with `muted: false`, so a computer still muting it learns the change). Per server the later clock wins (`core/hlc.ts`; the same clock: a mute). The D183 list (`mcp.signInMuted`) is read once as records older than any synced change, and is still written (the muted names) for a computer going back to an older version.
- **The exchange:** `POST /peer/v1/mcp-sign-in` `{ v: 1, mutes, connectors }`, answered with the same shape: every record and the sender's claude.ai connectors. It runs when a connection comes (back) and at once after a change here (a mute, a connector's status) or records taken from a paired computer (passed on to the others, so a computer paired only through another learns it too; a record already the same is not taken, so the pass-on ends). `docs/peers.md` → *The peer API*.
- **Settings › Advanced › Connections** lists each connector once, with its status on each computer ("needs a sign-in on PC · connected on MacBook"); `GET /api/mcp/sign-in` adds `self` (this computer's name) and `computers` (`{ id, name, synced, connectors }` per paired computer). A paired computer that answers the exchange with 404 (older than 2.5.8) is named ("Not synced with … : update Switchboard there"): it keeps its own mutes.
- **Muted here, left out here:** a paired computer's sign-in item for a server muted here is left out of the merged Inbox (`PeerService.remoteInbox`: the Inbox, the counts, the toasts and the phone pushes read it), by its `mcpServer` or, from an older computer, its "Sign in to <server>" title of source `mcp`. So an updated computer stops showing an older computer's Google Drive item as soon as it is muted.
- **Don't ask again** shows for a paired computer's agent too: it mutes here, and the mute goes to the agent's computer.
- Code: `src/core/mcp-sign-in.ts` (`mergeMuteRecords`, `readMcpSignInWire`, `mcpSignInServerOf`), `McpSignInService.merge` / `wire` / `onShare`, `PeerService.useMcpSignIn` / `mcpSignIn` / `mcpComputers`. Tests: `tests/core/mcp-mute-sync.test.ts`, `tests/server/peers/mcp-sign-in-sync.test.ts`, `tests/web/v2-mcp-sign-in.test.ts`.

## Add, edit, remove

| Action | Command (cwd = the folder) |
|---|---|
| Add | `claude mcp add-json <name> '<json>' --scope <local\|project\|user>` |
| Edit, same name and scope | `claude mcp remove <name> --scope <scope>`, then `claude mcp add-json <name> '<json>' --scope <scope>`; if that add fails, `add-json` with the **previous** definition restores it |
| Edit, new name or scope | `add-json` the new one first, then `remove` the old one (nothing is lost if the add fails) |
| Remove | `claude mcp remove <name> --scope <scope>` (after a confirm) |

- The JSON: stdio `{"type":"stdio","command","args":[…],"env":{…}}`; http / sse / ws `{"type","url","headers":{…}}`. On an edit the keys the form does not show (`oauth`, `timeout`, …) are carried over when the transport stays.
- **Validation mirrors the CLI** (code read): name `[a-zA-Z0-9_-]+` (*Invalid name X. Names can only contain letters, numbers, hyphens, and underscores.*), scope local / user / project, transport stdio / sse / http / ws, a command for stdio, an http(s) URL for http / sse and a ws(s) URL for ws (ASSUMED D61-url-rule), env names `[A-Za-z_][A-Za-z0-9_]*` (ASSUMED), header names RFC 7230 tokens (the CLI's rule), one-line values. The CLI checks again; its error (e.g. *MCP server x already exists in user config*) is shown verbatim (409).
- **Project scope** writes `<folder>/.mcp.json`: the form says it is a file in the repo that may get committed. A new project server then needs approval like any other.

## Secrets

- The list and the Edit form **never carry an env value or a header value**: only their names. Args are masked where they look like secrets (`--token x`, `--api-key=x`, `API_KEY=x`, `Bearer x`, URLs), and URLs lose their password and secret-looking query values (`token`, `key`, `secret`, `password`, `auth`, `session`, `signature`, …) → `••••`.
- **Edit keeps secrets server-side:** a kept env / header row is sent as `{name, keep:true}` and the service puts the stored value back; a masked arg or URL posted back unchanged is restored from the stored definition. Typing a value replaces it.
- Command logs, CLI errors and outputs pass through a scrubber that replaces every known secret value (and any `Authorization: …` value) with `••••`.
- The one place a secret leaves the service: the `add-json` argv (the CLI takes the definition only as an argument), visible to this user's own processes while the command runs (`docs/security.md`).

## Peers (D48)

The MCP routes are on `PEER_API_ALLOW`, so the page manages a paired machine's servers through `/api/machines/{id}/api/mcp…` (its folders, its CLI, its files). A sign-in on a peer: its CLI listens on **that** machine's localhost, so after signing in in the browser paste the address the browser ends on (the page shows the field).

## Switchboard's own server (D68)
Every session Switchboard starts gets a built-in `switchboard` server (its todo tools, `docs/todos.md`), passed to the CLI at spawn (`--mcp-config`). It is in none of the config files this page reads, and the page's helper process starts without it, so it is not listed here and cannot be edited or removed from this page.

### Artifacts: `artifact_save` (D89, D126)
`artifact_save { title, kind, content? | path?, language?, id? }` (`src/core/artifacts.ts`, always on; `docs/artifacts.md`). Kinds: `markdown`, `code`, `html`, `mermaid`, `svg`, `image`, `pdf`, `csv`. D126: `pdf` takes a `path` to a PDF file the session made (up to 100 MB since D177, it must start with `%PDF-`), like `image`; the tool's description tells the agent to save a PDF as it is, not to convert it to HTML or Markdown first.

### How the turn ends: `turn_status` (D124)
`turn_status { status: 'done' | 'waiting_for_you' | 'blocked', ask? }` (`src/core/turn-status.ts`, registered in `src/hook/sb-mcp.ts`, always on): the agent calls it as the **last action of every turn that ends without a question card**: `done` when the task is finished, `waiting_for_you` when it needs the developer's answer, decision or action, `blocked` when it cannot go on (a permission, an external dependency), with a one-line `ask` (at most 300 characters, required for the last two). The helper refuses, sending nothing, without an ask or with an unknown status; else it calls `POST /agent/v1/turn-status` (the session the agent token belongs to). Switchboard stores it on the session for the turn it was made in (`sessions.turn_wait`) and a new turn clears it; the session then reads **needs you** with the ask (`docs/derivations.md` → *Session status* → *Waiting for you at a turn's end*). The D64 standing instruction carries one line asking for it; the tool's description says the rest. A CLI without the tool (or an agent that forgets it) falls back on the text check of its last message.

### A process the developer needs: `process_keep` (D127)
`process_keep { pid | match, keep, reason? }` (`src/core/process-keep.ts`, registered in `src/hook/sb-mcp.ts`, always on; `docs/processes.md`): Switchboard stops what a session leaves running (build servers, test hosts, dev servers) when the session is closed or has been idle for the delay; a kept process never is. The agent keeps one by `pid`, or by `match` (a case-insensitive part of the command line or the short name; every process of the session that matches), with an optional one-line `reason` (at most 200 characters, shown in the row's tooltip); `keep: false` hands it back to the automatic stop. Its description tells the agent to keep a server **only when the developer needs it running** after the turn, and to say so in its reply. The helper refuses, sending nothing, without `keep` or without `pid` / `match`; else it calls `POST /agent/v1/processes/keep`, which acts only on the processes of the session the agent token belongs to (404 with the session's process list when nothing matches).

### Finding another agent: `agent_find` (D202)
`agent_find { query?, team?, crew?, state?, include_work?, limit?, cursor? }` (`src/core/agent-find.ts`, registered in `src/hook/sb-mcp.ts`, always on, read-only) answers the agents that fit, crew members or not, as JSON (`AgentFindResult`), from `GET /agent/v1/agents` (`src/server/api/agent-find.ts`). It starts, wakes and messages nothing and gives no conversation text.

- **Matching:** the query is compared with the crew member's name, its crew, the session's name and its title; case, accents and punctuation are ignored. `match_score`: 1 the same, 0.9 its beginning, 0.8 every word, 0.7 and less with typing mistakes (two letters in a word of six or more, one in a word of four or five, none in a shorter one). Best score first, then running before stopped, then the last active. Nothing found: `did_you_mean`, at most three names that look alike.
- **`address`** is what `SendMessage` takes: the name `claude agents --json` gives the session, read with the caller's own account folder, which is the list `ListAgents` shows. It is `null`, with the reason in `address_note`, when the agent is stopped, runs on Codex or OpenCode, runs under another account (its live list is another folder's), is on a paired computer (Switchboard cannot tell whether Remote Control reaches it), or shares its name with another live session (the caller then takes the `[ref]` from `ListAgents`, by `started_at`: the CLI gives Switchboard no refs).
- **Who is listed:** the open sessions the caller's user profile may see, on this computer and on the paired ones, and the sessions of the caller's account started in a terminal. Archived sessions never. `open_todos` is `null` where it is not known here (paired computers, terminals).
- **Errors:** an unknown `crew` / `state` names the allowed values, an unknown `team` the crews there are; with Switchboard not reachable the tool tells the agent to use `ListAgents` and to say crew names could not be checked.

### Tools that appear without a restart (2026-10-16)
The feature tools of the `switchboard` server (Team's `team_*` and `request_access`, Plans' `plan_*`, Project memory's `memory_*`) depend on state that changes while a process runs. The helper (`src/hook/sb-feature-tools.ts`) therefore keeps them in step:

- **Probes.** At start, and again on every wake-up, it asks `GET /agent/v1/team`, `/agent/v1/plans` and `/agent/v1/memory` (3 s each). 200 = the tools are registered, any other answer = removed. A probe that fails (no answer in time, Switchboard not reachable) leaves its set as it was; the next check tries again, so a timeout at start no longer leaves the session without its tools.
- **Wake-ups.** It holds `GET /agent/v1/tools/watch?since=N` open; Switchboard answers it when something the tools depend on changed for that session (adopt, return, move or a charter change: `TeamService` → `supervisor.agentToolsChanged(sessionId)`) or for everyone (Settings → Experimental → Team / Plans / Project memory), and otherwise after **25 s**, which makes the periodic check. An older Switchboard (404) or none: a plain 30 s wait.
- **list_changed.** Adding and removing go through the MCP SDK's `registerTool` / `RegisteredTool.remove()`, which send `notifications/tools/list_changed` once connected. Claude Code (VERIFIED in 2.1.296's code) then lists the tools again; Codex CLI and OpenCode are ASSUMED not to (`.loop/questions.md` → *Feature tools without a restart*).
- **Reports.** Every `tools/list` answer the CLI gets is reported as `POST /agent/v1/tools { tools }` (`ListedToolsTransport`), kept in memory per session (`AgentToolsRegistry`, `src/server/todos/agent-tools.ts`) and dropped when the process ends. So Switchboard knows what the CLI really has, whatever the CLI does with `list_changed`.
- **Asks that need a tool** (`SessionSupervisor.sendNeedingTool`: D105's charter ask needs `team_propose_charter`, D107's draft ask `memory_propose`): listed already → sent; else the helper is woken and the ask waits up to 8 s for a report with the tool (a CLI that re-lists: no restart); else the process restarts **once** with `--resume` (D91's restart; the chat's divider "Switchboard tools updated") and the ask goes to the new process once its helper listed the tool. A running turn (or a question waiting on the developer) is never interrupted: the restart and the ask wait for its end, in order. No process: the ask starts one as any message does (its helper probes at start). A helper that never reported (a CLI without it, a hooked terminal session): sent as before.
- **The least disruptive rule.** Adoption, return and the switches only **wake** the helpers; nothing restarts for a missing tool unless an ask that needs it is about to go out. (Adoption itself still restarts an idle process because its charter changes the instruction, D64 / D91, as before.)
- **A call to a tool that is off** (a CLI that has not re-listed yet) is answered by the helper with a tool error that says why (the probe route's message, e.g. "this session is not a team member (or Team is off): the Team tools work only in a member's session") and that the tools come back by themselves, instead of the SDK's bare "Tool … not found". The routes check eligibility on every call as before.
- Tests: `tests/server/todos/feature-tools.test.ts` (the tool list before and after, over the SDK's in-memory transport; the registry), `tests/server/team/tools-refresh.test.ts` (fake-claude runs the real helper, `docs/fake-claude.md` → *Running the switchboard MCP server*: the charter ask live, with one restart, and after a running turn).

### Tool annotations (2026-10-19)
Every tool the `switchboard` server can expose declares a `title` and all four MCP behaviour hints as explicit booleans (directories, OpenAI's among them, reject a tool with a hint missing or not a boolean). They are written out in the tool's definition (`src/core/todos.ts`, `artifacts.ts`, `owned-loops.ts`, `plans.ts`, `plans-jira.ts`, `plans-jira-context.ts`, `memory.ts`, `team-tools.ts`, `team-access-tools.ts`) and again, as literals, where the tool is registered, so a static scanner resolves them too. Read-only = changes nothing; destructive = can delete or overwrite; idempotent = repeating it with the same arguments has no further effect; open-world = reaches outside Switchboard's own state.

| Tool | Feature | readOnly | destructive | idempotent | openWorld |
|---|---|---|---|---|---|
| `todo_list` | always | true | false | true | false |
| `todo_get` | always | true | false | true | false |
| `todo_add` | always | false | false | false | false |
| `todo_update` | always | false | true | true | false |
| `todo_start` | always | false | false | true | false |
| `todo_done` | always | false | false | true | false |
| `todo_remove` | always | false | true | true | false |
| `artifact_save` | always | false | false | false | false |
| `artifact_list` | always | true | false | true | false |
| `artifact_get` | always | true | false | true | false |
| `loop_create` | always | false | false | false | false |
| `loop_list` | always | true | false | true | false |
| `loop_update` | always | false | true | true | false |
| `loop_pause` | always | false | false | true | false |
| `loop_resume` | always | false | false | true | false |
| `loop_cancel` | always | false | true | true | false |
| `turn_status` | always | false | false | true | false |
| `process_keep` | always | false | false | true | false |
| `agent_find` | always | true | false | true | false |
| `team_handoff` | Team (member) | false | false | false | false |
| `team_members` | Team (member) | true | false | true | false |
| `team_report` | Team (member) | false | false | false | false |
| `team_propose_charter` | Team (member) | false | false | true | false |
| `request_access` | Team (member) | false | false | true | false |
| `plan_create` | Plans | false | false | false | false |
| `plan_add_item` | Plans | false | false | false | false |
| `plan_add_dependency` | Plans | false | false | true | false |
| `plan_status` | Plans | true | false | true | false |
| `plan_list` | Plans | true | false | true | false |
| `plan_start` | Plans | false | false | true | true |
| `plan_set_solutions` | Plans | false | true | true | false |
| `plan_update_item` | Plans | false | false | true | false |
| `plan_remove_item` | Plans | false | true | true | false |
| `plan_remove_dependency` | Plans | false | true | true | false |
| `plan_set_mode` | Plans | false | false | true | true |
| `plan_set_parallel` | Plans | false | false | true | false |
| `plan_pause` | Plans | false | false | false | false |
| `plan_resume` | Plans | false | false | false | false |
| `plan_set_notes` | Plans | false | false | false | false |
| `plan_answer_step` | Plans | false | false | false | false |
| `plan_record_interview` | Plans | false | false | false | false |
| `plan_get_item` | Plans | true | false | true | false |
| `plan_get_artifact` | Plans | true | false | true | false |
| `plan_message_step` | Plans | false | false | false | false |
| `plan_propose_dependencies` | Plans | false | false | true | false |
| `plan_jira_context` | Plans | true | false | true | true |
| `memory_propose` | Project memory | false | false | true | false |
| `memory_list` | Project memory | true | false | true | false |
| `memory_propose_edit` | Project memory | false | false | false | false |
| `memory_propose_retract` | Project memory | false | false | false | false |

D130: `plan_start` also takes `sidebar_folder` (the runs' sidebar subfolder's name, `''` = none; `docs/plans.md` → *The runs' sidebar subfolder (D130)*); its description tells the agent to ask the developer for it with the merge mode, suggesting the plan's title. Its hints are unchanged.

D195 (`docs/plans.md` → *The head dev (D195)*, *The interview before a plan (D195)*): `plan_create` takes `interview` (`[{ question, answer }]`, required: without it the tool answers the refusal, which tells the agent to interview the developer first; only the developer's **Skip interview** in Needs you lets one call through), and its description says so and that every plan gets a head dev. `plan_answer_step` (`plan_id`, `question_id`, `answers`, `source`, `from_developer`) is the head dev's answer to a step's question or needs-you stop (refused to any other session); `plan_record_interview` (`plan_id`, `interview`) records an interview made after the plan (the Jira import's). Neither is idempotent (a second answer is refused as `not-held`; a second interview is appended again).

D197 (`docs/plans.md` → *What it reads, edits and hears (D197)*): `plan_get_item` (`plan_id`, `item`) and `plan_get_artifact` (`plan_id`, `artifact_id`) read one item in full and an artifact of the plan's sessions from any session (read-only, idempotent); `plan_message_step` (`plan_id`, `item`, `message`) sends a message to a step's run session (not idempotent: a second call is a second message). `plan_update_item` also takes `plan` and `mode` (`replace` | `append`).

D135: `memory_propose_edit` and `memory_propose_retract` only create proposals the developer decides on (approving an edit replaces the entry, approving a retract deletes it; `docs/memory.md` → *Changing approved entries (D135)*), so they are not destructive; a second call is a second proposal or refused as a duplicate, so they are not idempotent.

`plan_start`, `plan_set_mode` and `plan_jira_context` are the open-world tools: the plan's runs work in git repositories and merge pull requests (D129's `plan_set_mode` decides whether agents merge them, and its protected-target check asks gh), and `plan_jira_context` (D118, read-only) reads the plan's tickets and epic from Jira (`docs/plans.md` → *Jira context (D118)*); its route answers only the plan's source session and its item run sessions. `tests/server/todos/tool-annotations.test.ts` lists every tool with all features on in a member's session and fails when a tool lacks a hint, a hint is not a boolean, a hint differs from this table, or the registered hints differ from the definition; a new tool needs a row there and here.

## Tests

- `tests/core/mcp.test.ts`: masking, `mcp get` / `mcp list` text (fixtures built from the CLI's code), `mcp_status` rows, validation, the add-json definition with kept secrets.
- `tests/server/mcp/mcp.test.ts`: the routes against fake-claude with a temp `HOME` / `CLAUDE_CONFIG_DIR`: the exact argv of get / add-json / remove, the helper's control requests, the edit orders and the restore, 409 verbatim errors, plugin rows read-only, the OAuth flow (URL, completion, pasted redirect, cancel), no secret in any answer, the peer allow-list.
- `tests/tools/fake-claude-mcp.test.ts`: the fake's `mcp` family and control requests.
- `tests/web/mcp.test.ts`: labels, groups, folder choices, form ↔ input.
- E2E `tests/e2e/mcp.spec.ts`: open /mcp, see the folder's servers, check, add, edit (the kept env value), disable / enable, remove with confirm, sign in (the fake's authorization page opens in a new tab).

## Codex CLI and OpenCode (D62)
Under Claude Code's servers, a *Codex CLI and OpenCode* section lists each CLI's own servers through its CLI: Codex with `codex mcp list --json`, **+ Add server** (a command and its arguments, or an https URL → `codex mcp add`) and **Remove** (`codex mcp remove`); OpenCode with `opencode mcp list`, Add / Remove marked (its `mcp add` is interactive: edit opencode.json). Check, Reconnect and sign-in are Claude Code's control requests and stay Claude Code's. Routes `GET|POST|DELETE /api/mcp/cli/{provider}…` (on the peer API). `docs/providers.md` → *MCP*.
