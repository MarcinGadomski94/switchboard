# Performance with long sessions (D95)

Developer report 2026-10-10: "When using Switchboard longer, it slows down." The running install showed no server leak (≈107 MB RSS after 10 h, idle CPU 0 %) but a large database (163 MB + 24 MB WAL; the biggest session 13,249 events / 32 MB of payload, the next ones ≈4,700 / ≈10 MB). So the suspects were work that grows with a conversation's size or with the uptime of a tab. This page is the harness that measured it, the numbers before and after, and the design of the fixes (`docs/decisions.md` → D95).

## The harness (`tools/bench/`)

Everything runs on a test port (`SWITCHBOARD_TEST_PORTS`, e.g. `4900-4909`), a throwaway data folder and the fake CLIs; it never reads a real install, CLI config or keychain.

| Script | What it does |
|---|---|
| `tools/bench/world.ts` | `seedWorld(dir)`: a synthetic world from a fixed seed: one **big** session (≈13,000 events, ≈32 MB: turns of a user message, Markdown answers with code blocks / tables / lists, 6–17 tool calls with long inputs and outputs cut at 4,000 characters as the recorder cuts them, subagents with their prompt and own calls, Workflow launches), four **medium** sessions (≈4,700 events, ≈11.6 MB each), 2,000 usage readings, 280 turn checkpoints. `appendHistory(store, sessionId, …)` adds such a history to any session, also one a running server has open (SQLite WAL). |
| `tools/bench/server.ts` | One server run per phase, each with its own CPU profile (`--profile <dir>`). **open**: median of 5 for every route the session view calls (detail, events whole and paged, checkpoints, todos, loops, drafts, artifacts, diff count) for the big, a medium and a small session, plus the session list. **stream**: a live fake-claude session fires 100 turns of its own (`[fake:fire 100 20]`), once while its conversation is small and once after ≈13,000 events of history were added to it (with a live `CronCreate`, so the loop tracker follows it): server CPU (`ps`), events, `/hub` bytes per event name, on a whole-list stream (`/hub`, as older tabs and peers read it) and an agent-delta stream (`/hub?delta=1`, as the page reads it since the follow-up) side by side. `--out <file.json>` keeps the numbers. |
| `tools/bench/browser.ts` | Headless Chromium (Playwright) over CDP (`Performance.getMetrics`, `HeapProfiler.collectGarbage`, `Profiler`). **list** (follow-up 2): the Inbox open while a live session fires 100 short turns: the page's `/api` requests and bytes per route (`GET /api/sessions` apart) and main-thread time; `--list-only` stops after it. **open**: the big session's chat, cold: time to its first message, time until the main thread is quiet, main-thread time, DOM nodes, heap after a GC. **typing**: 21 keys in the composer, main-thread time per key. **scroll**: the conversation from the bottom to the top in 20 steps. **timeline**: the big session's Timeline tab: time until quiet, main-thread time, lanes, the Timeline's elements and the document's (the renderer's node count still holds the chat's nodes until a GC, so it varies from run to run). **soak**: `--minutes` (default 3) of a live session streaming turns while the tab switches between all sessions every 4 s: heap after a forced GC and nodes each minute, main-thread busy share; then back to the Inbox: heap, renderer nodes (attached or not) and document elements. `--profile <dir>` writes `browser-open-big.cpuprofile` and the soak's first minute. |
| `tools/bench/search.ts` | D97 (`docs/search.md` → *Performance*): seeds the world before the server starts (the startup backfill indexes it), times the usual reads while the backfill runs, then each search query `--runs` times: p50 / p95 per query and overall, and the index's size. `appendHistory(…, { index: true })` indexes what it adds as the server would. |
| `tools/bench/profile.ts` | Summarizes a `.cpuprofile` (V8 `--cpu-prof` or CDP): self and total time per function. |

```sh
SWITCHBOARD_TEST_PORTS=4900-4909 node tools/bench/server.ts --profile .bench/prof --out .bench/server.json
SWITCHBOARD_TEST_PORTS=4900-4909 node tools/bench/browser.ts --minutes 3 --profile .bench/prof --out .bench/browser.json
node tools/bench/profile.ts .bench/prof/stream-big/*.cpuprofile --top 30
```

`.bench/` is git-ignored. Numbers below: one machine (Apple silicon, Node 24, Chromium of Playwright 1.62), before = `cd0b2c7` (1.15.0), after = the D95 branch; CPU times from `ps` are ±10 ms.

## Numbers

### Opening a session (server, median of 5)

| Route (big session, 13k events) | Before | After |
|---|---|---|
| `GET /api/sessions/{id}` | 34 ms, 642 KB | 3.7 ms, 642 KB |
| `GET /api/sessions/{id}/events` (what the chat loaded) | 151 ms, **35.2 MB** | (still served) 162 ms, 35.2 MB |
| `GET /api/sessions/{id}/events?limit=1000` (what the chat loads now) | — | 11.4 ms, **2.7 MB** |
| `GET /api/sessions/{id}/checkpoints` | 34.5 ms | 10.5 ms |
| Medium session (4.7k): detail / events → page / checkpoints | 13.9 ms / 46 ms, 12.7 MB / 18.5 ms | 3.1 ms / 11.2 ms, 2.7 MB / 11.4 ms |

### Streaming (server, 100 fired turns = 203 events)

| | Before | After |
|---|---|---|
| Small conversation: CPU, per event | 840 ms, 4.1 ms | 810–930 ms, 4.0–4.6 ms |
| Same session with ≈13k events of history: CPU, per event | 2,450 ms, **12.1 ms** | 1,250 ms, **6.2 ms** |
| … of which the loop tracker (profile, total) | 868 ms (13k events read and parsed per refresh) | 41 ms (+ one first read of 74 ms) |
| … agents read for `sessionUpdated` (profile, total) | 318 ms | ≈0 (from memory) |
| `/hub` bytes | 26.7 MB (`sessionUpdated` ≈125 KB each: ≈430 agents) | whole-list stream unchanged (27.1 MB); agent-delta stream **4.2 MB** (follow-up, below) |

### Browser (big session, 1440×900)

| | Before | After |
|---|---|---|
| Open the chat: first message shown | 3.5 s | 0.47 s |
| … until the main thread is quiet | **8.7 s** (7.9 s of main-thread work) | **1.7 s** (0.48 s of work) |
| … chat messages rendered / DOM nodes | 2,128 / ≈371,000 | 163 / ≈44,000 |
| … heap after a GC | 143 MB | 24 MB |
| Typing, main-thread time per key | 7.7 ms | 3.1 ms |
| Soak (3 min streaming + 44 switches): main thread busy | **≈92 %** | ≈10 % |
| … heap after a GC, minute 1 / 2 | 198 / 197 MB | 36 / 37 MB |
| Back on the Inbox after the soak: heap / renderer nodes (document elements: 203 both) | 149 MB / **367,404** | 26 MB / 283 |
| Inbox before any visit (baseline) | 3.3 MB / ≈265 nodes | same |

### Follow-up 2: heavy fields only when changed, the session list in memory

Same harness, before = `b775b9f` (follow-up 1), after = `perf/list-and-fields`.

| | Before | After |
|---|---|---|
| `/hub` bytes per 100 short turns, delta stream (the page), session with ≈430 agents + a live `CronCreate` | 4.17 MB (`sessionUpdated` 4.06 MB, ≈18.8 KB each) | **0.81 MB** (`sessionUpdated` 0.70 MB, ≈3.2 KB each) |
| … small conversation | 0.89 MB | 0.58 MB |
| … whole-list stream (older tabs and peers): the loop's strip cut to 30 iterations | 27.1 MB | 25.2 MB |
| The page's `/api` requests while 100 short turns stream (Inbox open, sidebar listing 7 sessions) | 194 requests, **61.7 MB** (191 × `GET /api/sessions`, ≈323 KB each) | **3 requests, 1.9 KB** (`/api/solutions`, throttled; no list read) |
| … main-thread time meanwhile (the sidebar and what follows the list) | 925 ms | 215–321 ms |
| `GET /api/sessions` (server bench world, 6 sessions + a live one) | 281 KB (with every agent) | **10.9 KB** |

### Follow-up: agent deltas and the windowed Timeline

Same machine and harness, before = `687218f` (D95), after = `perf/followups`.

| | Before | After |
|---|---|---|
| `/hub` bytes per 100 short turns, session with ≈430 agents (216 `sessionUpdated`) | 27.1 MB (27.0 MB of `sessionUpdated`, ≈125 KB each) | **4.2 MB** (4.06 MB of `sessionUpdated`: one whole ≈122 KB, then ≈18.8 KB on average, growing with the loop's fires) |
| … what a later `sessionUpdated` still carries | — | the changed agent(s) ≈0.3 KB; the live `CronCreate`'s `loops` ≈11.5–12.8 KB; `model` ≈1.6 KB (see *Remaining*) |
| Same, small conversation (≈2 agents) | 0.89 MB | 0.89 MB (nothing to save) |
| Timeline of the big session: time until quiet (includes the 600 ms quiet wait) | 1.27–1.79 s | **0.79 s** |
| … main-thread time | 435–507 ms | **56–63 ms** |
| … lanes / the Timeline's elements / the document's | 428 / 12,657 / 18,915 | **28 / 961 / 7,219** |
| … events read / heap | every event (35.2 MB) / 81 MB | the newest page (1,000 events, 2.7 MB: ≥ 50 turns here) / 46 MB |

Scrolling to the top cost 14 ms a step before (one 690,000 px conversation, everything already there) and 22 ms after (each step near the top now loads and draws the page before: that is the load, not a slower scroll).

## Long runs (1.24)

Developer report: after about three days an install showed 771 MB server RSS, about 19 % CPU while idle and 16 `switchboard` MCP helpers at about 115 MB each. Suspects: what the server keeps per session or per file for the life of the process, what it polls while nothing works, and the helper every running agent CLI starts.

`tools/bench/soak.ts` (two paired test servers, `--sessions` live fake-claude sessions each with the real helper, a `/hub?delta=1` reader, an active phase of fired turns and 40 KB Write calls, then an idle phase measured with `ps`; heap after a forced GC, snapshots and an idle CPU profile through the inspector) and `tools/bench/heap-diff.ts` (two snapshots by node type).

```sh
SWITCHBOARD_TEST_PORTS=4600-4699 node tools/bench/soak.ts --sessions 10 --active-min 5 --idle-min 6 --profile-min 2 --sample-s 30 --extra-open 60 --extra-closed 200 --out .bench/soak
node tools/bench/heap-diff.ts .bench/soak/active-start.heapsnapshot .bench/soak/idle-end.heapsnapshot
```

Same machine (Apple silicon, Node 24.21), before = `8e0f4d88` (1.24.1 + tool annotations), after = the 1.24 perf branch:

| | before | after |
|---|---|---|
| Server heap after a GC, start → idle start (100 fired turns) | 43.8 → 51.9 MB (+8.1) | 44.3 → 48.1 MB (+3.8) |
| Heap snapshot, active start → idle end (strings) | +9.0 MB (+6.5 MB) | +4.9 MB (+2.5 MB) |
| Heap growth over 6 min idle | 0.6 MB | 0.5 MB |
| Server CPU while idle (`ps`) | 1.38 % | 0.67 % |
| JavaScript busy in 2 min of idle (profile) | 2,087 ms | 1,231 ms |
| Server RSS at idle end (after two heap snapshots) | 326 MB | 331 MB |
| A helper's RSS (10 helpers, average) | 118.2 MB | 71.1 MB |

The idle profile before was led by the hooks transcript polls listing every open session every 500 ms (`list sessions.ts`, 861 ms of 2,087). The server's RSS barely moves in a 15-minute run: what grew in the installed server is per-session and per-file state that only adds up over days (the recorder's tool inputs, the loop events of up to 32 transcripts, a change log per written session), each now bounded; see `b50abd64`.

### The MCP helper's footprint

`npm run build` bundles each helper into one minified file in `dist/hook/` (`tools/release/helper-bundle.ts`), used while `dist/hook/manifest.json` matches the sources (`src/server/mcp/helper-bundle.ts`). One helper after `initialize` and `tools/list`, macOS:

| | RSS (`ps`) | private footprint (`footprint`) |
|---|---|---|
| `node` doing nothing (`--max-semi-space-size=1`) | 45.7 MB | 13 MB |
| Helper from TypeScript (1.24.1) | 125 MB | 80 MB |
| Helper bundle, `--max-semi-space-size=1` | 69–71 MB | 31–33 MB |

Under 60 MB of RSS is not reachable without changing what the helper runs: about 36 MB of every helper's RSS is the `node` binary's clean, shared pages (`__TEXT` 24 MB, `__LINKEDIT` 11 MB), counted once per process by `ps` but held once in memory, and an idle `node` alone is 45.7 MB. The bundle adds about 23 MB (V8 heap ≈9 MB, the rest the parser's and compiler's malloc). Measured and left out: `--lite-mode` / `--jitless` (−2 MB RSS, +1 MB footprint), `--single-threaded`, `--v8-pool-size=1`, `--max-old-space-size=32` (no gain); passing the SDK a `jsonSchemaValidator` (no gain: `ajv` is still loaded); replacing the SDK's `ajv` provider with a stub at bundle time (−3 MB, only used for elicitation, which the helper never sends; it patches an SDK internal path, so not done).

### Guards (1.24)
- `npm run perf:guard`: builds the helper bundles, then a short soak (6 sessions, 1 min active, 3 min idle) that exits 1 over 4 % idle CPU, 5 MB of heap growth while idle, or a helper over 85 MB of RSS. About 6 minutes; not part of `npm test`.
- `tests/server/perf/idle.test.ts`: three live sessions with helpers stay under 4 % of a core for 20 s. About a minute, so opt-in: `SWITCHBOARD_PERF=1 npx vitest run tests/server/perf`.
- In the default suite: `tests/server/mcp/helper-bundle.test.ts` (the manifest gate; the bundles' sizes, sb-mcp under 512 KB; a running bundled helper under 90 MB and 30 MB under the source one), `tests/server/insights/peers.test.ts` (the newest 24 peer row copies), `tests/server/db/event-memo.test.ts` (the change log of 32 sessions), `tests/core/agent-delta.test.ts` (a closed session is forgotten), `tests/server/loops/transcript-events.test.ts` (the slimmed loop events), `tests/server/supervisor/agent-placement.test.ts` (the recorder keeps a write's path only), `tests/server/team/team.test.ts` (a budget sees a reading written a moment ago).

## What the profiles showed (the top offenders)

1. **The chat drew the whole history** (`browser-open-big.cpuprofile`: Markdown parsing and highlight.js regexes, React mounting 2,128 messages, 1.0 s of layout). `GET /events` sent 35 MB, the tab parsed and kept it, and the per-tab session cache kept up to 20 such lists (the soak's 150–200 MB).
2. **Every message's Markdown was parsed again on every `/hub` event.** D89 passed a new `onSaveCode` closure on each chat render, which defeated `ChatMarkdown`'s memo: during the soak the main thread was busy 92 % of the time.
3. **The loop tracker re-read the session** (`#refreshNow → events.list → JSON decode`: 868 ms of 2,450 ms in `stream-big`): a session with loops is refreshed every 150 ms while it streams, and each refresh read and parsed all 13k events (32 MB).
4. **History scans on hot routes**: the detail's reported status table (`assistantTextsNewestFirst`, ≈13 ms: `json_extract` + `LIKE` over every payload when no table matches) on every detail read (twice a second while a session streams), and the checkpoints' turn count (`countUserMessages`, ≈11 ms) on **every event**: the chat keyed its checkpoints read on the event count, and each read also runs git in the session's repos.
5. **The agents list** for every `sessionUpdated` (`toSession → agents.listBySession`: ≈430 rows decoded each time).
6. **A detached view kept alive** (heap snapshot retainer path): React DOM's select-event plugin keeps the focused text field in a module variable until it handles a `focusout`; a field removed with its view sends that `focusout` while React commits, when React ignores events, so a focused composer kept the whole left chat (≈44k nodes) in memory.
7. Found while fixing 1: measuring the scroll anchor on every render laid the page out from a layout effect on each `/hub` event (0.9 s a minute of `getBoundingClientRect` in the soak profile) — fixed before it shipped.

## Design

### Paged events (server)
`GET /api/sessions/{id}/events` takes additive, combinable queries (`docs/handoff/contracts/local-api.md` → *Paged events (D95)*): `?limit=n` the newest n matching events (oldest first), `?before=<eventId>` only events older than that one in time order (ts, then id: the chat's order, so imported terminal turns with older timestamps land in the right page), `?agent=<agentId>` that agent's events plus the Agent / Task call that started it (its `toolUseId`). Without them it answers every event, as before (old clients, peers, the Timeline). `EventRepository.page` reads them through the `(session_id, ts, id)` index; no migration was needed (0042 not used). The peer proxy keeps only the latest page as a session's offline snapshot (`before` / `agent` reads are not snapshots).

### Chat window (browser)
- `useSessionData` fetches the newest `CHAT_EVENTS_PAGE` (1,000) events; a full page leaves a **cursor** at its oldest event (time order). `older.load()` fetches the page before the cursor and puts it in front (`withOlderPage`); a page that adds nothing (a machine without paging answers everything) ends the window.
- The chat loads that page when scrolled within 600 px of the top, or through the row above the messages ("Show earlier messages" / "Loading earlier messages…" / "Could not load earlier messages · Retry"), and by itself when the window is too short to scroll. While a page lands, the item the view is anchored to (the topmost one in view, never the first item, which can merge with the text before it) stays where it was on screen; the anchor is measured only while scrolled up.
- `/hub` events older than the cursor are left for their page (`inWindow`); events already in the window update as before. A question batch without its call among the loaded events goes last only while it waits (an answered one belongs to a page not loaded yet).
- A subagent's chat loads that subagent's events whole (`?agent=`, `useAgentEvents`) and merges them with the window, so its brief, steps and result show whatever the main chat has loaded.
- The per-tab session cache (D45) keeps a session's window cut to its newest page once it grew past two pages, and 6,000 events across all sessions (the least recently stored lose their events first; their detail stays).
- Checkpoints are read again per turn, not per event (`checkpointsKey`: the user messages, their withdrawn / queued marks, revert dividers, the status); the header's Undo follows the status and, at most once a minute, the activity time.
- `ChatMarkdown`'s memo compares `onSaveCode` by presence and calls the newest one through a ref.
- `useReleaseFocus` (the composer): when the field unmounts with the focus, a `focusout` goes to React's root after the commit, so React lets go of the field.

### Incremental derivations (server)
- **Write revisions.** `EventRepository` counts the writes (append / update) per session in this process and keeps a log of the newest ids written (`revision`, `changedSince`, `byIds`). Every write to `events` goes through it, so "revision unchanged" means "history unchanged".
- **Loop tracker.** Keeps each session's events cut to what `deriveLoops` reads (`loopPayloadEssentials`: the type; a `/loop` message's text; a lifecycle action; a result's error and task-notification flags; a loop tool call whole; any other call its name) with their times parsed once (16 sessions at most); a refresh reads only the rows written since. `deriveLoops(slim) = deriveLoops(whole)` is a unit test.
- **`EventMemo`.** A value derived from a whole history is kept until an event that can change it is written: the reported status table (assistant messages), the session's turn count (user messages). After writes only the changed rows are read to decide.
- **Agents.** `listBySession` answers from memory while a count / newest-row mark says nothing changed; an update replaces its row in the kept list. `mainOf` reads the main agent alone.

### Agent deltas (`/hub`, peers)
`sessionUpdated` used to carry every agent of the session on every status or context change. A stream may now ask for deltas (`/hub?delta=1`, `/peer/v1/events?delta=1`; `docs/handoff/contracts/local-api.md` → *Agent deltas over `/hub`*). `src/core/agent-delta.ts`:
- **`AgentDeltaEncoder`**, one per stream (the SSE hub's client, the peer service's inbound stream): remembers, per session, the ids in order and each agent's JSON it last sent. The first update of a session is whole; later ones carry only the agents whose JSON changed (a finished agent once, with its final state), `agentsDelta.removed`, and `agentsDelta.order` only when the ids or their order changed. Each published session's agents are serialized once (a `WeakMap` per session object) whatever the number of streams; a plain stream still gets the one shared frame.
- **`AgentDeltaDecoder`**, one per reading stream: the page's hub client (`useHub.ts`, reset whenever the `EventSource` opens, also after the browser reconnected by itself) and the peer client (`PeerConnection`, a new one per stream). It expands each update back to the whole list **before** any handler sees it, so the tabs' handlers, the peer cache and namespacing (`peerSession`) are unchanged: the tab patches its in-memory copy; the whole list stays in `GET /api/sessions/{id}` and `GET /api/sessions`. A malformed frame passes untouched.
- **Compatibility:** without the query nothing changes (an older tab, an older machine asking this one). A machine with this change asks its peers for deltas; one before it ignores the query and sends whole lists, which the decoder passes as they are. A reconnect is a new stream: whole lists again, so nothing needs a resync protocol.

### Heavy fields only when they change (`/hub`, peers; D95-q3)
After the agent deltas a delta update of a session with a live loop was still ≈16–19 KB: `Session.loops` (≈12 KB: the stored strip of up to 100 iterations, each with its time and label, growing with every fire) and `model` (≈1.6 KB, the model list). The same encoder (`src/core/agent-delta.ts`, one per delta stream) now remembers each of `DELTA_FIELDS` (`loops`, `model`) as JSON per session and leaves a field out while it equals the last one sent, naming it in `Session.unchanged`; the decoder (page, peer client) puts its previous value back before any handler. The opt-in became `?delta=1` (it was `?agents=delta`, never released). `Session.loops` itself was bounded (100 stored iterations) but carried more than any card shows: the wire now carries a loop's newest 30 (`LOOP_WIRE_ITERATIONS` = the strip's `MAX_STRIP_CELLS`; an unlisted series' interval reads its last 6 times), cut after `iteration`, the note and visibility were computed from all of them, so the cards are the same (`tests/web/loops.test.ts` compares strip, facts and visibility of a 100-iteration loop and its cut).

### Session list in memory (browser; D95 follow-up 2)
The sidebar read `GET /api/sessions` (≈323 KB in the bench: every session with every agent) on **every** `sessionUpdated`, the palette, folder switcher and New-session form once a second, the loop cards once and then patched. Now:
- **One copy per page** (`src/web/api/session-list.ts`, pure part `session-list-store.ts`): `useSessionListOf('open' | 'all')` is shared by the sidebar, palette, folder switcher (`useSessionList`), loop cards, the standing-instruction setting and the New-session form (`all`: closed ones too). The first reader reads the list; every `sessionUpdated` patches it (`patchSessionList`: the row replaced in place; a closed session leaves the open list; an unknown one goes first, a paired machine's last). The last reader leaves → the copy is dropped (it would go stale without the hub).
- **Read again only to resynchronize:** when the hub stream (re)opens after the list was read without it (events may have been missed), when a paired machine's **state** changes (its sessions come or go; its connection refreshes its list before it reports online), and 300 ms after an update names a session the list does not hold (a burst is one read; it brings the server's order). Updates that arrive while a read is in flight are applied over its answer, in order; an older read landing after a newer one is dropped.
- **No agents in the list.** `GET /api/sessions` leaves them out (`SessionListItem`); `?include=agents` asks for them; the detail keeps them; the copy drops an update's agents too. No view of the list read them. A paired machine reading this one's list always gets them (a machine before this change keeps them in its cache and namespaces them), and this machine's UI list leaves a peer's out as its own.
- The Codebase Memory strip's status read on `sessionUpdated` is throttled to one a second; the other views that read other routes on `sessionUpdated` (Solutions, Schedules, Artifacts, History, the badge sources) were already throttled.

### Windowed Timeline (browser)
The Timeline tab (`TimelineTab.tsx`, `timeline.ts`) shows the session's **last 50 turns** (`TIMELINE_TURNS`; a turn starts at a user message, `payload.type` `user`, as D80's turn count reads it):
- It reads the newest 1,000 events (`?limit=1000`, *Paged events*) and the pages before them (`&before=`) until it holds 50 turn starts or the session's first event. **Show earlier** (a row above the lanes, with *Last n turns*; Loading… / Could not load · Retry, as the chat's row) adds 50 turns and reads pages as needed. The row shows only while earlier events exist, so a short session looks as before.
- `timelineWindow` cuts the loaded events at the start of the 50th newest turn (everything when the session has no more); the axis starts there. `windowAgents` keeps the lanes of the main agent, the agents with an event in the window and the agents still working (`run` / `need`, a subagent that just started may have none yet), in the session's order.
- `/hub` events newer than the loaded pages (and updates of loaded ones) are added as before (`inWindow`); after the hub stream reopens the newest page is read again. A machine without paging answers every event: complete at once, still windowed by turns.

### Disk use (D208)

Measured on a copy of a long-lived install (400 MB, 384 sessions, 12 open): one status update, 16 session lists and the message / edited-file lookups of one agent read 586 MB and wrote 137 MB in 1.2 s; now 2.4 MB, 0 MB and 16 ms.

- `SessionRepository.list` answers from `SessionMemo` (`src/server/db/repos/session-memo.ts`): temp triggers name the written rows and only those are read again; another connection's write (`PRAGMA data_version`) reads all of them. The records are shared: do not write into them.
- `events_user` and `events_tool_name` (migration 0068) are partial indexes on the payload's type and tool name. A query uses them only when it spells the `json_extract` the same way (`tests/server/db/disk-use.test.ts`).
- Each connection has a 64 MB cache and sorts in memory.

### Database maintenance
`DatabaseMaintenance` (`src/server/db/maintenance.ts`): at start `PRAGMA analysis_limit=400; PRAGMA optimize=0x10002` (2 ms on the synthetic world); every 10 minutes, once no event was written for a minute, `PRAGMA optimize` and `PRAGMA wal_checkpoint(TRUNCATE)` (the WAL goes back to empty). No index was missing for the paths above: the hot queries use `(session_id, ts, id)`, `agents(session_id)`, and the remaining JSON scans are now memoized.

## Guards
- `tests/e2e/long-session.spec.ts`: a real fake-claude session grown to ≈13k events opens with ≤ 400 messages (163 measured; 2,087 before) and the earlier-messages row; scrolling to the top loads the page before without moving the message in view (±2 px); the button loads the next page. Five rounds of switching between it and a 2k-event session, leaving each with a draft in the focused composer: heap and renderer nodes do not grow after the first round, the heap stays under 30 MB (≈15 measured, ≈50 before), and back on the Inbox no node of the left views is alive (31,664 before the focus fix, against 289).
- Follow-up 2: `tests/core/agent-delta.test.ts` (*loops and model only when they change*), `tests/server/hub/hub.test.ts` (`unchanged` on the delta stream, whole on the plain one; the field-by-field contract against `?include=agents`), `tests/server/peers/reconnect.test.ts` (a field named unchanged keeps its value), `tests/web/loops.test.ts` (the wire's cut draws the same cards), `tests/web/session-list.test.ts` (patching, one read for many updates, one resync for a burst of unknown ones, updates over a read in flight, an older read dropped), `tests/server/api/sessions.test.ts` (no agents; `?include=agents`; 422), `tests/server/peers/proxy.test.ts` (a peer's list on this machine without agents, with them under `?include=agents`: the peer-facing list keeps them).
- Follow-up: `tests/core/agent-delta.test.ts` (encode / decode round trips: whole first, changed only, added / removed / reordered, separate sessions, a new stream starts whole; one changed agent of 430 is < 1/50 of the whole), `tests/server/hub/hub.test.ts` (*agent deltas*: a `?delta=1` stream next to a plain one), `tests/server/peers/reconnect.test.ts` (*agent deltas*: the peer client asks for them, hands on and caches whole lists, starts over on a new stream, passes an older peer's whole lists), `tests/web/timeline.test.ts` (*windowed Timeline*: `timelineWindow`, `windowAgents`), `tests/e2e/long-session.spec.ts` (the big session's Timeline: *Last 50 turns*, fewer than half the lanes, **Show earlier** → *Last 100 turns*, more lanes, an earlier axis).
- `tests/server/loops/tracker.test.ts` (*D95 incremental refresh*): after the first refresh, `events.list` is never called again; a refresh after two appends and an update reads exactly those two ids; nothing written, nothing read.
- `tests/core/loops.test.ts` (*loopPayloadEssentials*), `tests/server/db/event-memo.test.ts` (revisions, the change log, `EventMemo`, the turn count, the agents cache), `tests/server/db/maintenance.test.ts`, `tests/server/api/sessions.test.ts` (*D95 pages*), `tests/web/session-loading.test.ts` (*the chat window*: cursor, `inWindow`, older pages, trimming, the cache budget), `tests/web/chat.test.ts` (trailing batches), `tests/web/undo.test.ts` (`checkpointsKey`).
- Unchanged and still green: `typing-long-chat.spec.ts` (no message re-renders while typing), `session-loading.spec.ts`, `subagent-chat.spec.ts`, `session-chat.spec.ts`, `undo.spec.ts`, `drafts.spec.ts`.

### Large non-git roots (D144)
A session in a big folder that is no repository (80 GB, 405,000 files, one declared solution, 89 agent worktrees under the solution's `.claude/worktrees`, 10,627 events) took a median 3.2 s per detail, 11 s per Diff count (up to 125 s), ~2 min per full diff and 5.1 s per sent message on the developer's machine; every other session answered in 0.2 to 1.2 s. Cause: the session's working trees include every repo it edited (`docs/worktrees.md` → *Which repositories*), and every detail, count and diff read all of them **one after another**, re-reading all the session's edit events and resolving every edited path again **for each working tree**; the agent views asked again on every `/hub` event (throttled) and dropped the answer in flight, and each message waited for a checkpoint of every working tree, one at a time. Fix: the count and the detail's files come from a per-session cache with one computation in flight (`docs/worktrees.md` → *Cached counts (D144)*), working trees are read and snapshotted a few at a time, the edited paths are read once per session, git reads only the touched files in place, and the clients never drop a load in flight (`SingleFlight`).

Synthetic tree (`tests/server/perf/large-root-bench.test.ts`, `SB_BENCH=1 SB_WT=40`: 20,000 sibling files incl. a fake `node_modules`, one solution repo, 40 agent worktrees with 1,000 `node_modules` files each that the session edited in, 10,000 events; real git, Apple silicon, 12 cores):

| | before | after |
|---|---|---|
| `GET /api/sessions/{id}` (median of 6) | 3.0 s | 63 ms (first 91 ms) |
| `GET …/diff/count` Since last commit (median) | 17.3 s | 0 ms (first 1.5 s, `stale`, counted in the background) |
| `GET …/diff/count?scope=repo` (median) | 2.5 s | 0 ms (first 0.7 s) |
| `GET …/diff?scope=head` (median) | 18.0 s | 0.85 s |
| 20 details + 20 counts at once after an event | 133 s | 0.16 s |
| checkpoint before a turn (41 working trees) | 5.6 s | 0.9 to 1.9 s |

## Typing in a long chat (2026-10-29)

Developer report (a Windows PC): "for some chats, it feels like there is a lag when I'm writing in a text box." The developer's Mac showed one big session (10,627 events, 24 MB) with 122 `PUT …/drafts/composer` in the log window.

### The harness
`tools/bench/typing.ts` (`SWITCHBOARD_TEST_PORTS=4800-4899 node tools/bench/typing.ts [--events 3000] [--throttle 4] [--delay 50] [--only v2|classic] [--phone no|only] [--profile <dir>] [--out <file.json>]`): a live fake-claude session with `--events` events of the benchmark history (`world.ts`: Markdown, code blocks, tables, tool calls, subagents) and three messages with an image, opened in headless Chromium with the CPU throttled (`Emulation.setCPUThrottlingRate`), in the v2 agent view and the classic session view, at 1440 × 900 and 390 × 844. Per view: **typing** a 76-key line at 50 ms a key; **streaming**, the same line while the agent fires 40 short turns (`[fake:fire 40 120]`); **idle** 11 s; **received**, one `[fake:say]` turn. The in-page probe (`tests/e2e/typing-probe.ts`) records keydown → the task after the next animation frame (p50 / p95 / max), Event Timing durations, React commits and the components rendered inside the conversation (a stub of React's DevTools hook); the harness adds main-thread time (CDP `Performance.getMetrics`), the page's `/api` requests and the `/hub` events.

### What it showed
1. **Every row of the window rendered again on every render of the agent view** (v2). `Row` is memoized, but it got a new `AgentData` object and new `onSave` / `onOpenResult` closures on each render, the rows were built anew (new objects) on each `/hub` event, and the needs-you map passed to each row was new whenever the needs store changed. The agent view renders on every `/hub` event of its session (`event`, `sessionUpdated`, `activity`), and the v2 shell (status pill, rail) renders every 5 s on `/hub` `system`, taking the agent view with it. 3,000 events = ≈165 rows ≈ 1,050 components a render: while the agent streamed, 72,000 components rendered in the conversation during one typed line.
2. **The chat clock built an `Intl.DateTimeFormat` per row.** `defaultClock` / `defaultGapText` called `toLocaleTimeString(…, options)`, and `chatRows` runs on each `/hub` event: 726 ms of 2,485 ms busy (CPU profile, typing while streaming, 4×), ≈7 ms a build.
3. **The v2 composer collapsed the field on every key** (`height = 'auto'`, read `scrollHeight`, write the height and `overflow-y`), laying the composer and the chat above it out twice a key. Classic had been fixed for this on 2026-10-08 (`docs/chat.md` → *Composer*); v2's Dock had the old pattern.
4. Classic: the same whole-window render on each `/hub` event (`ChatItemView` was not memoized): ≈7,000–8,000 components for one received turn. Typing itself rendered nothing there.
5. **Not causes:** draft saves. They are already debounced (`DRAFT_SAVE_MS` = 400 ms after the last change, plus blur / hide / unmount): one `PUT` per pause in typing, none per key (76 keys at 50 ms: 1 PUT), and the `draftChanged` it publishes renders nothing in the typing tab (the page's own client is skipped). 122 PUTs in a log window are 122 pauses. The derivations are memoized per event list, not per keystroke; the composer's `@` / slash suggestions do not scan the chat.

### Fixes
- `AgentPage` is `memo` (`src/web/v2/agent/index.tsx`): the shell's own renders skip the agent view (`route` keeps its identity while the address does).
- Rows get stable props (`ChatPane.tsx`): `RowData` (session id, `working`, blocked, closed, conversation, a checkpoints source), the same object while those are (`useRowData`); `onSave` / `onOpenResult` through `useStableCallback`; a question row gets its own needs item, the other rows `null`; `sameRowProps` compares only the fields a row's kind reads (a turn starting renders your messages, not the replies).
- The save points (D80) change every turn but are read only by an open reply menu and a revert divider's Redo: rows read them through a `useSyncExternalStore` source with a selector (`useCheckpointsPick`), so a new turn renders those, not every reply.
- Rows that did not change stay the same objects (`keepIdentity` + `samePlain`, `src/web/views/session/keep-identity.ts`, in `useChatRows` and classic's `MainChat`); classic's items render through `MemoChatItemView` (`ChatItems.tsx`), with `answer` / `onHeld` stable and the revert compared by value.
- `defaultClock` / `defaultGapText` use formatters made once (same output).
- The v2 composer's autosize (`Dock.tsx`, `composerMayShrink` in `composer-model.ts`) collapses the field only when it may have shrunk (shorter text, fewer line breaks, emptied, a new cap) and writes `height` / `overflow-y` only when they change; the cap's line height is read only when the visible height or variant changes.

### Numbers (Apple silicon, Chromium of Playwright, 3,000 events ≈ 165 messages in the window)

4× CPU, v2 at 1440 × 900 (before = `7a0cb40d`, after = `fix/composer-typing-lag`):

| | Before | After |
|---|---|---|
| Typing: keystroke → frame p50 / p95 / max | 5.2 / 9.0 / 40.7 ms | 4.9 / 8.6 / 39.2 ms |
| … components rendered per key / in the conversation for the whole line | 47.4 / 2,110 | 11.9 / 2 |
| … draft PUTs for the line (76 keys, 4.2 s) | 1 | 1 |
| Typing while the agent streams: p50 / p95 / max | 9.4 / 49.9 / 80.3 ms | 8.9 / 17.4 / 26.7 ms |
| … main-thread time per key | 37.0 ms | 20.4 ms |
| … components rendered in the conversation | 71,828 | 522 |
| Idle 11 s: components in the conversation | 4,888 | 4 |
| One received turn: components in the conversation | 8,608 | 38 |

10× CPU (a slow PC), v2 desktop: typing while the agent streams p95 **389 → 72 ms** (max 486 → 111 ms; main thread per key 69 → 43 ms); typing alone p95 20 → 17 ms. v2 at 390 × 844 (4×): streaming 54,930 → 336 components, a received turn 7,499 → 30. Classic (4×, desktop / phone): a received turn 7,871 / 7,773 → 41 / 43 components, streaming 68,514 / 65,492 → 399 / 393, typing unchanged (0 in the conversation, p95 6–11 ms).

Left as is: a key still renders the v2 dock (≈12 components: the dock, its status row, the routines indicator, the chips, the buttons; classic ≈4); the dock re-renders once a second for its clock. Both cost under 1 ms at 4×.

### Guards
- `tests/e2e/typing-perf.spec.ts` (always on, counts only): a fake-claude session grown to 3,000 events, v2 desktop and phone and classic: typing 30 keys renders fewer than 20 components in the conversation, 6 s idle (a `system` tick) fewer than 20, one received turn fewer than 300; v2 typing one line writes nothing to the field's style. Fails on the code before the fix (v2: the style writes; classic: ≈1,030 components per commit for a received turn). With `SWITCHBOARD_PERF=1` also timings at 4× CPU: keystroke → frame p95 under 50 ms idle and under 100 ms while the agent streams, at most one draft PUT per 0.5 s of typing.
- `tests/web/typing-lag.test.ts`: `samePlain`, `keepIdentity` (also over `chatRows` with an appended message), `composerMayShrink`, `lineBreaks`, the clock's output against `toLocaleTimeString`.
- Still green: `typing-long-chat.spec.ts`, `drafts.spec.ts`, `v2-drafts.spec.ts`, `v2-send.spec.ts`, `v2-agent.spec.ts`, `v2-agent-space.spec.ts`, `undo.spec.ts`, `queued-send.spec.ts`, `queued-messages.spec.ts`, `attachments.spec.ts`, `long-session.spec.ts`, `session-chat.spec.ts`.

## Many agents at once (2026-12-10)

Developer report: "when I'm running 10+ agents, I'm running into 100% CPU usage on my MacBook." The agents' own CLIs and their MCP servers are outside Switchboard; this section is about what Switchboard itself does per agent.

### The harness
`tools/bench/many.ts` starts one test server with `--agents` live fake-claude sessions (each with the real MCP helper) working in one git repo, and measures over `--measure-s`: the CPU seconds of the server and of every process under it, the server's CPU profile, the child processes started per minute by parent and command (`tools/bench/spawn-log.ts`, a `--import` preload; `--stacks` names the callers), events stored and `/hub` bytes. `--load turns` sends each agent a message every second that writes a file and fires 4 short turns of its own (`[fake:fire]`), the heaviest load per agent; `--load steps` is one long turn with a Write every second (`[fake:steps]`). `--browser` then times the v2 page on Home, the Agents list and one chat.

```sh
SWITCHBOARD_TEST_PORTS=4900-4909 node tools/bench/many.ts --agents 12 --load turns --warmup-s 130 --measure-s 40 --out .bench/many
```

### What it showed
On the code before (2.5.21), the server's profile was dominated by starting child processes (`spawn`: ≈26 s of ≈36 s of server CPU in 40 s, 12 agents), ≈12,000 a minute, ≈8 per turn:
- **The process lister on every session update.** `onSessionChanged` sampled the process table on every `sessionUpdated`, and a working agent publishes one per assistant message (its context meter). Each sample is a `ps` of every process of the user (on Windows a PowerShell CIM query, ≈0.6 s of CPU).
- **A full diff of every session ever opened, after each of its turns.** The D144 cache computes again, when a turn ends, the views asked before, so the next ask finds them ready; a view once asked stayed warmed for the life of the server (up to 300 sessions), so opening each agent once meant a full diff (patches included) per turn of each, with nobody looking.
- **Git per turn.** The checkpoint before a turn and D180's snapshot at its end: `rev-parse`, `write-tree` (staged), `add -A`, `write-tree`, each, plus the Diff's `rev-parse` / `symbolic-ref` pairs.

### Fixes
- The process lister samples at once only when a session **closes** (`src/server/processes/wire.ts`); its periodic sample and the idle auto-stop are unchanged (`docs/processes.md`).
- A turn's end warms only the views asked in the last 2 minutes (`WARM_ASKED_WITHIN_MS`, `src/server/worktrees/diff-cache.ts`; `docs/worktrees.md` → *Cached counts*). A view not asked since is computed on its next ask, as any stale view.
- A turn's end snapshot reads only the tree (`CheckpointGit.tree`: one `rev-parse` of the index path, `add -A`, `write-tree`; no staged tree, HEAD or branch), 3 git runs instead of 4.
- The checkpoint reads both git paths, HEAD's commit and the branch in one `rev-parse` (`--abbrev-ref=loose`), the Diff HEAD and the branch in one; before the first commit both fall back to the separate calls.

### Numbers (Windows, 12 agents, `--load turns`, 40 s)
| | Server CPU | Turns ended | Server CPU per turn | Child processes / min | Per turn | Process lister / min |
|---|---|---|---|---|---|---|
| Before (2.5.21) | 36.0 s | 1,003 | 36 ms | 12,000 | 8.1 | 61 |
| After | 32.1 s | 1,391 | 23 ms | 8,640 | 4.2 | 2 |

The server runs as many agents as fast as they go (the fake CLIs answer at once), so the total CPU stays near a core and the turns per second go up; the cost of one turn is what fell (≈−36 % of the server's CPU, half the child processes, each a git or PowerShell process whose own CPU is on top). Left per turn: the checkpoint before it (≈6 git runs when its tree changed) and the end tree (3).

## Remaining hotspots
- ~~**`sessionUpdated` size.**~~ Done in the follow-ups (*Agent deltas*, *Heavy fields only when they change*): 27.1 → 0.81 MB per 100 turns on the page's stream.
- ~~**The Timeline tab**~~ Done in the follow-up (*Windowed Timeline*).
- ~~**Session-list reloads on `sessionUpdated`**~~ and ~~**the session list's agents**~~: done in follow-up 2 (*Session list in memory*).
- **Git per turn.** The checkpoint snapshot and the touched-files snapshot spawn git (D102: the review card's fingerprint is gone) several times per turn (the largest remaining share of the server's streaming CPU, ≈0.4 s per 100 turns here); not conversation-size dependent. Fewer since *Many agents at once* (≈4 child processes per turn, was ≈8).
- **The whole-list stream** (older tabs, older peers) still carries every agent on each update (25.2 MB per 100 turns here); it goes once every client and machine runs this version.
