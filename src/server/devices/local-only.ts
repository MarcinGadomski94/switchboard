/**
 * D73 (`docs/devices.md` → *What a device may do*, `docs/security.md`): which
 * `/api` routes a paired device may call. **An allow-list** (developer ruling
 * 2026-10-08): a device request to `/api/…` is refused (403 `local-only`) unless
 * its method and path are on {@link DEVICE_ALLOWED}. Pages, static files and
 * `/hub` are not `/api` and are not judged here.
 *
 * Allowed is what a phone needs for normal use: sessions (list, detail, events,
 * diff, attachments, messages, stop, pause / resume, close / reopen, D83's continue in a fresh session, title,
 * model, CLI / account switch (D138: and the overall account choice), todos, D80's revert of a turn and Redo), the Inbox and its answers, starting a
 * session (folders read, models, solutions, branching preflight, staged
 * attachments), the sidebar layout, History and its Continue, schedules and
 * loops (save, run, pause / resume, delete, hook a terminal session), the reads
 * the UI needs (system / usage, settings, CLIs, accounts, machines, tools and
 * their probes, MCP and hooks status, updates), the UI preferences
 * (`PUT /api/settings`), Reconnect of a paired machine, the device's own name
 * and notifications (D87: and its pages' presence), (D140) updating this computer (check, install, dismiss), and (D85) the
 * tutorial's state (read it, mark a tour seen), (D88) the sessions' drafts and this machine's own (the New-session form), (D89) the saved artifacts (read, Save as artifact, Delete), (D94) a session's Switchboard loops (list, create, edit, pause / resume, run now, cancel), (D97) search, (D108) Insights (a read), (D99) plans (all of their routes, D102: a ready item's Merge, Open PR and Send back too), (D107) project memory (read, approve, reject, edit, pin), (D109) Import issues… and a session's PR status (Merge PR is an Inbox action), and (D91) a
 * session's Reload instruction (Settings' Apply to open sessions stays on the desktop), (D124) a session's Not waiting, and (D127) the processes sessions left running (read, Stop, Keep).
 *
 * Everything else is refused (D84: Clean-up too); {@link DEVICE_REFUSED} lists those routes
 * explicitly so every registered route is classified (a test enumerates the
 * app's routes and fails on one in neither list, or in both). A request to a
 * paired machine's API through `/api/machines/{id}/api/<rest>` is judged as
 * `/api/<rest>`.
 */

/** One rule: methods (`GET`, `POST|PUT|DELETE`, `*` = any; `GET` also covers `HEAD`) and path pattern (decoded, no query). */
export type DeviceRule = readonly [methods: string, path: RegExp];

/** Writes (every method but GET / HEAD). */
const WRITE = 'POST|PUT|DELETE|PATCH';

/** The routes a paired device may call. */
export const DEVICE_ALLOWED: readonly DeviceRule[] = [
  // D165: the profiles list (a phone works in the profile Settings → Devices gives it).
  ['GET', /^\/api\/user-profiles$/],
  // D170 (developer ruling): terminals from a paired phone too (list, open, one, its socket, close), in the phone's profile.
  ['GET|POST', /^\/api\/terminals$/],
  ['GET|DELETE', /^\/api\/terminals\/[^/]+$/],
  ['GET', /^\/api\/terminals\/[^/]+\/socket$/],
  // D171: an agent's CLI tab from a paired phone too (switch to CLI mode / back to chat mode; its terminal is the socket above).
  ['POST|DELETE', /^\/api\/sessions\/[^/]+\/cli-mode$/],
  // D182: the terminal at the bottom of an agent's conversation, from a paired phone too (as D170's terminals; its socket and close are D170's).
  ['POST', /^\/api\/sessions\/[^/]+\/terminal$/],
  // Sessions.
  ['GET|POST', /^\/api\/sessions$/],
  ['GET', /^\/api\/sessions\/[^/]+$/],
  ['GET', /^\/api\/sessions\/[^/]+\/(?:events|diff|todos)$/],
  // D90: which views the Diff tab offers (a read, like the diff).
  ['GET', /^\/api\/sessions\/[^/]+\/diff\/targets$/],
  // D90 ruling: the session tab's "Diff · n" (a read, like the diff).
  ['GET', /^\/api\/sessions\/[^/]+\/diff\/count$/],
  // D152: which repos a session works in (a read, like the Diff's targets).
  ['GET', /^\/api\/sessions\/[^/]+\/works-in$/],
  ['GET', /^\/api\/sessions\/[^/]+\/events\/[^/]+\/full$/],
  ['GET', /^\/api\/sessions\/[^/]+\/attachments\/[^/]+$/],
  ['GET', /^\/api\/sessions\/[^/]+\/workflow-agents\/[^/]+\/chat$/],
  ['POST', /^\/api\/sessions\/[^/]+\/(?:messages|attachments|pause|resume|close|reopen|interrupt|account|provider|continue-in-switchboard|fresh)$/],
  // D91: a session's ⋯ → Reload instruction (restarts its idle process like Pause / Resume; normal use).
  ['POST', /^\/api\/sessions\/[^/]+\/reload-instruction$/],
  // D124: a session's Not waiting (clears a false "needs you" for its turn; normal use).
  ['POST', /^\/api\/sessions\/[^/]+\/not-waiting$/],
  // D166: Mark reviewed (an agent's pending review; stored on that agent's computer).
  ['POST', /^\/api\/sessions\/[^/]+\/reviewed$/],
  // D127: the processes sessions left running (read, Stop, Keep; normal use, also on a phone).
  ['GET', /^\/api\/processes$/],
  ['GET', /^\/api\/sessions\/[^/]+\/processes$/],
  ['POST', /^\/api\/sessions\/[^/]+\/processes\/[^/]+\/stop$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/processes\/[^/]+\/keep$/],
  ['POST', /^\/api\/sessions\/[^/]+\/background\/stop$/],
  ['POST', /^\/api\/sessions\/[^/]+\/events\/[^/]+\/resend$/],
  // D103: Edit / Remove of a message held for an account with allowance (normal use, like editing a queued message).
  ['POST', /^\/api\/sessions\/[^/]+\/events\/[^/]+\/withdraw$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/(?:title|remote|model|profile-pin)$/],
  // D138: the status pill's account picker (the overall choice moves sessions like a session's own account switch; normal use, also on a phone).
  ['PUT', /^\/api\/accounts\/choice$/],
  ['POST', /^\/api\/accounts\/choice\/preview$/],
  // D106: chats (start one, the folders it looks at, delete it): normal use, like a session.
  ['POST', /^\/api\/chats$/],
  ['PUT', /^\/api\/chats\/[^/]+\/look-at$/],
  ['DELETE', /^\/api\/chats\/[^/]+$/],
  // D80: Undo a turn (the checkpoints, the confirm dialog's plan, revert, Redo): normal use, with the confirm.
  ['GET', /^\/api\/sessions\/[^/]+\/checkpoints(?:\/[^/]+)?$/],
  ['POST', /^\/api\/sessions\/[^/]+\/checkpoints\/(?:redo|[^/]+\/revert)$/],
  // Todos.
  ['GET', /^\/api\/todos$/],
  ['POST', /^\/api\/sessions\/[^/]+\/todos(?:\/clear-done)?$/],
  ['PUT|DELETE', /^\/api\/sessions\/[^/]+\/todos\/[^/]+$/],
  // D75: ▶ Start (normal use: in progress + the start message); D76: ▸ Run in new session (normal use: a new session for the item).
  ['POST', /^\/api\/sessions\/[^/]+\/todos\/[^/]+\/(?:start|run)$/],
  // D89: saved artifacts: read them (list, one artifact, a version's bytes), Save as artifact from a message, Delete (normal use).
  ['GET', /^\/api\/sessions\/[^/]+\/artifacts(?:\/[^/]+(?:\/versions\/[^/]+\/raw)?)?$/],
  ['POST', /^\/api\/sessions\/[^/]+\/artifacts$/],
  ['DELETE', /^\/api\/sessions\/[^/]+\/artifacts\/[^/]+$/],
  // D200: opening one on the phone counts as the developer opening it.
  ['POST', /^\/api\/sessions\/[^/]+\/artifacts\/[^/]+\/opened$/],
  // D89 follow-up: Delete on the Artifacts page for one whose session is gone (here or, through the proxy, on a paired machine).
  ['DELETE', /^\/api\/artifacts\/[^/]+$/],
  // D94: a session's Switchboard loops: list, New loop…, Edit, Pause / Resume, Run now, Cancel (normal use).
  ['GET|POST', /^\/api\/sessions\/[^/]+\/loops$/],
  ['PUT|DELETE', /^\/api\/sessions\/[^/]+\/loops\/[^/]+$/],
  ['POST', /^\/api\/sessions\/[^/]+\/loops\/[^/]+\/(?:pause|resume|run)$/],
  // D81: quick capture (the palette, a chat selection, the share sheet's page).
  ['POST', /^\/api\/sessions\/[^/]+\/todos\/capture$/],
  // D109: Import issues… (the sources, a preview, the import: normal use, like adding todos) and the header's PR chip.
  // Merge PR is the Inbox item's action (an explicit click, allowed on phones with the Inbox's actions).
  ['GET', /^\/api\/sessions\/[^/]+\/todos\/import\/sources$/],
  ['POST', /^\/api\/sessions\/[^/]+\/todos\/import(?:\/preview)?$/],
  ['GET', /^\/api\/sessions\/[^/]+\/ci$/],
  // Inbox and answers.
  ['GET', /^\/api\/inbox$/],
  ['POST', /^\/api\/inbox\/[^/]+\/actions\/[^/]+$/],
  ['POST', /^\/api\/questions\/batch\/[^/]+\/answers$/],
  // Starting a session: folders (read), models, solutions, the branching preflight, staged attachments, artifacts.
  ['GET', /^\/api\/folders(?:\/check)?$/],
  ['GET', /^\/api\/(?:models|solutions|artifacts)$/],
  ['GET', /^\/api\/solutions\/[^/]+\/branches$/],
  ['POST', /^\/api\/branching\/preflight$/],
  ['POST', /^\/api\/attachments$/],
  // Sidebar layout.
  ['GET', /^\/api\/sidebar$/],
  ['POST', /^\/api\/sidebar\/(?:folders|place)$/],
  ['PUT', /^\/api\/sidebar\/folders\/[^/]+(?:\/position)?$/],
  ['DELETE', /^\/api\/sidebar\/folders\/[^/]+$/],
  // History and Continue.
  ['GET', /^\/api\/history$/],
  ['POST', /^\/api\/history\/[^/]+\/continue$/],
  ['POST', /^\/api\/history\/cli\/[^/]+\/[^/]+\/continue$/],
  // Schedules and loops.
  ['GET|POST', /^\/api\/schedules$/],
  ['POST', /^\/api\/schedules\/[^/]+\/(?:run|pause|resume)$/],
  ['DELETE', /^\/api\/schedules\/[^/]+$/],
  ['GET', /^\/api\/terminal-(?:loops|sessions)$/],
  ['POST', /^\/api\/terminal-sessions\/[^/]+\/hook$/],
  // Reads the UI needs (status, usage, settings, lists) and the UI preferences.
  ['GET', /^\/api\/(?:system|settings|clis|accounts|machines|tools|setup|service|hooks|updates|codebase-memory|frame-helper|mcp)$/],
  ['GET', /^\/api\/mcp\/(?:servers|cli)\/[^/]+$/],
  ['GET', /^\/api\/frame-helper\/check$/],
  ['PUT', /^\/api\/settings$/],
  ['POST', /^\/api\/tools\/[^/]+\/probe$/],
  // D140: updating this computer from the phone: Check for updates, Update (the latest release, checksum, refused where it
  // cannot restart itself, one per 10 minutes, recorded with the phone's name) and the banner's ×. Through the machines proxy
  // the same on a paired computer (its peer API takes check / install). Rollback and the updater's settings are no routes: local.
  ['POST', /^\/api\/updates\/(?:check|install|dismiss)$/],
  // A paired machine's Reconnect.
  ['POST', /^\/api\/machines\/[^/]+\/reconnect$/],
  // D88: a session's drafts (they follow the developer to the phone: read, save, clear).
  ['GET', /^\/api\/sessions\/[^/]+\/drafts$/],
  ['PUT|DELETE', /^\/api\/sessions\/[^/]+\/drafts\/[^/]+$/],
  // D88 ruling 2026-10-09: this machine's own drafts (the New-session form follows the developer to the phone).
  ['GET', /^\/api\/drafts$/],
  ['PUT|DELETE', /^\/api\/drafts\/[^/]+$/],
  // D85: the tutorial (one state per machine; reading it and marking a tour seen is normal use).
  ['GET', /^\/api\/tutorial$/],
  ['PUT', /^\/api\/tutorial\/tours\/[^/]+$/],
  // This device: who is asking, its name and notifications.
  ['GET|PUT', /^\/api\/device$/],
  // D189: the computers a phone can switch to, and a one-time handover to one of them (the phone's own sign-in there).
  ['GET', /^\/api\/device\/computers$/],
  ['POST', /^\/api\/device\/handover$/],
  ['PUT|DELETE', /^\/api\/device\/push$/],
  ['POST', /^\/api\/device\/push\/test$/],
  // D87: this device's open page says whether it is in front (no system notifications meanwhile).
  ['PUT', /^\/api\/device\/presence$/],
  // D97: search across everything (a read; normal use, on the phone too).
  ['GET', /^\/api\/search$/],
  // D108: the Insights page (a read; phones may look at it too); D134: its Usage breakdown and its rows.
  ['GET', /^\/api\/insights(?:\/rows|\/usage(?:\/rows)?)?$/],
  // Plans (D99) hook: plans, all of it (ruling recorded in docs/plans.md → *Phones and paired machines*): reads, create / edit / delete,
  // items and dependencies, start / pause / resume / cancel, mode and holds, retry / mark done. A start is no more than the
  // phone's ▸ Run in new session (D76) many times; its safeguards (target branch, merge mode, green checks) hold on any device.
  ['GET|POST', /^\/api\/plans$/],
  ['GET|PUT|DELETE', /^\/api\/plans\/[^/]+$/],
  ['POST', /^\/api\/plans\/[^/]+\/(?:items|edges|start|pause|resume|cancel|restart-stopped|head-dev)$/],
  ['PUT|DELETE', /^\/api\/plans\/[^/]+\/items\/[^/]+$/],
  // D102: a ready-to-merge item's Merge (local only), Open PR and Send back, as the review cards' were.
  ['POST', /^\/api\/plans\/[^/]+\/items\/[^/]+\/(?:retry|restart|done|reopen|merge|open-pr|send-back)$/],
  ['DELETE', /^\/api\/plans\/[^/]+\/edges\/[^/]+\/[^/]+$/],
  ['PUT', /^\/api\/plans\/[^/]+\/(?:mode|holds|tests|folder)$/],
  // Project memory (D107) hook (docs/memory.md → *Phones and paired machines*): read it, and review proposals on the phone:
  // approve (as proposed or edited), reject, edit and pin an entry. Adding by hand, deleting and the size cap stay on the desktop.
  ['GET', /^\/api\/memory\/(?:state|scopes|entries|settings|scope-options)$/],
  // D107 follow-up 2026-10-15: what a session receives (the panel's line); the scope selector reads its options.
  ['GET', /^\/api\/memory\/sessions\/[^/]+$/],
  ['PUT', /^\/api\/memory\/entries\/[^/]+$/],
  ['POST', /^\/api\/memory\/entries\/[^/]+\/(?:approve|reject)$/],
  // D136: the removed notes and a folder's check state (read), Restore (review on the phone).
  ['GET', /^\/api\/memory\/(?:removed|check|check\/settings)$/],
  ['POST', /^\/api\/memory\/removed\/[^/]+\/restore$/],
  // Team (D100) hook (docs/team.md → Devices): read the team, answer (requests), pause / resume, give tasks (hand-offs),
  // adopt / create, return and remove a member (the session itself is never lost). Settings edits, moves and the sync stay off phones.
  ['GET', /^\/api\/team(?:\/(?:state|templates|suggestions|activity|needs-you))?$/],
  ['GET', /^\/api\/team\/(?:members|moves)\/[^/]+$/],
  ['POST', /^\/api\/team\/(?:members|handoffs)$/],
  ['DELETE', /^\/api\/team\/members\/[^/]+$/],
  ['POST', /^\/api\/team\/members\/[^/]+\/(?:pause|resume|return)$/],
  ['PUT', /^\/api\/team\/handoffs\/[^/]+$/],
  // D100 follow-up 2026-10-14: reordering the members (organising, not configuration).
  ['PUT', /^\/api\/team\/order$/],
  // D100 follow-up 2026-10-14 (multiple teams): list, create, order and delete teams, move a member to another team (renaming stays a desktop setting).
  ['GET|POST', /^\/api\/team\/teams$/],
  ['PUT', /^\/api\/team\/teams\/order$/],
  ['DELETE', /^\/api\/team\/teams\/[^/]+$/],
  // D100 follow-up 2026-10-16: fold / unfold a team in the drawer's sidebar.
  ['PUT', /^\/api\/team\/teams\/[^/]+\/sidebar$/],
  ['POST', /^\/api\/team\/members\/[^/]+\/team$/],
  ['POST', /^\/api\/team\/requests\/[^/]+\/(?:approve|decline|dismiss)$/],
  // D105: Redraft charter / Draft better charters (a message to the members' agents, like giving a task) and Not now on the offer;
  // Accept / Dismiss of a proposal are the requests' approve / dismiss above.
  ['POST', /^\/api\/team\/members\/[^/]+\/charter\/ask$/],
  ['POST', /^\/api\/team\/charters\/(?:ask|offer\/dismiss)$/],
  // Team (D100) hook, D100-T2: a member's Access tab read-only (Deny / Not now are the request decisions above).
  ['GET', /^\/api\/team\/members\/[^/]+\/access(?:\/shareable)?$/],
  ['GET', /^\/api\/team\/access\/catalog$/],
  // Plans (D99) hook: Jira import (preview, import) and a plan's Jira sync (read, settings, refresh); a phone may (developer ruling 2026-10-13).
  ['POST', /^\/api\/sessions\/[^/]+\/plans\/jira\/(?:preview|import)$/],
  // D112: the same import from a folder (a new session owns the plan).
  ['POST', /^\/api\/plans\/jira\/(?:preview|import)$/],
  ['GET|PUT', /^\/api\/plans\/[^/]+\/jira$/],
  ['POST', /^\/api\/plans\/[^/]+\/jira\/(?:refresh|dependencies)$/],
  // D131 lane P: the v2 project page's "From Jira" (the D118 context, read now; a read like the plan's Jira state).
  ['GET', /^\/api\/plans\/[^/]+\/jira\/context$/],
  // Plans (D99) hook: proposed order (read, Propose order, accept / reject one or all); a phone may (developer ruling 2026-10-13).
  ['GET', /^\/api\/plans\/[^/]+\/proposals$/],
  ['POST', /^\/api\/plans\/[^/]+\/proposals\/(?:ask|accept-all|reject-all|[^/]+\/(?:accept|reject))$/],
  // D115: Ask again (the plan's agent picks its items' repositories).
  ['POST', /^\/api\/plans\/[^/]+\/solutions\/ask$/],
  // D154: the moves list (read, one move, a finished one's dismiss): a phone follows a move it did not start (starting one stays desktop-only).
  ['GET', /^\/api\/moves$/],
  ['GET', /^\/api\/moves\/[^/]+$/],
  ['POST', /^\/api\/moves\/[^/]+\/dismiss$/],
];

/**
 * The routes refused to a device, listed so every route is classified (anything
 * not on {@link DEVICE_ALLOWED} is refused anyway): machine administration and
 * the flows that act on this computer itself.
 */
export const DEVICE_REFUSED: readonly DeviceRule[] = [
  // D180 (side panel): an agent's files and what each of its turns changed are never a phone's (2026-11-20: a paired computer reads them, read-only, over the peer API).
  ['*', /^\/api\/sessions\/[^/]+\/files(?:\/.*)?$/],
  ['*', /^\/api\/sessions\/[^/]+\/turn-changes(?:\/.*)?$/],
  // D165: profiles are managed and switched on the computer; moving an agent between profiles too.
  [WRITE, /^\/api\/user-profiles(?:\/.*)?$/],
  // D190: a profile's GitHub account (its sign-in, the code, the commit email) is set up on the computer only.
  ['GET', /^\/api\/user-profiles\/[^/]+\/github$/],
  ['PUT', /^\/api\/sessions\/[^/]+\/user-profile$/],
  // D193: moving a crew between profiles (sharing it with Everyone) like moving an agent.
  ['PUT', /^\/api\/team\/teams\/[^/]+\/user-profile$/],
  // Devices: pairing others, revoking, the access switch.
  ['*', /^\/api\/devices(?:\/.*)?$/],
  // Paired machines: pairing, adding, removing, renaming, listener, shared layout.
  ['POST', /^\/api\/machines(?:\/pairing-code)?$/],
  ['PUT', /^\/api\/machines\/[^/]+(?:\/sidebar-sync)?$/],
  ['DELETE', /^\/api\/machines\/[^/]+$/],
  // Terminal hooks install / remove.
  ['POST', /^\/api\/hooks\/(?:install|remove)$/],
  // MCP servers: edits, toggles, reconnects, checks, sign-ins.
  [WRITE, /^\/api\/mcp\/servers(?:\/.*)?$/],
  ['*', /^\/api\/mcp\/(?:auth|check)(?:\/.*)?$/],
  [WRITE, /^\/api\/mcp\/cli\/[^/]+\/servers(?:\/.*)?$/],
  // D163: an agent's MCP sign-in and its reconnect (the sign-in's localhost callback is on this computer, like /api/mcp/auth).
  ['POST', /^\/api\/sessions\/[^/]+\/mcp-sign-in\/[^/]+(?:\/reconnect)?$/],
  // D183: which servers' sign-ins are asked for, and the claude.ai connectors seen (Settings › MCP, this computer).
  ['*', /^\/api\/mcp\/sign-in(?:\/.*)?$/],
  // D168: backup and restore (the whole setup, its secrets in an encrypted file): this computer only.
  ['*', /^\/api\/backup(?:\/.*)?$/],
  // Updates: anything but D140's check / install / dismiss (allowed above); Start at login.
  [WRITE, /^\/api\/updates\/(?!(?:check|install|dismiss)$).+$/],
  ['PUT', /^\/api\/service$/],
  // CLIs: command overrides, the default, checks.
  [WRITE, /^\/api\/clis\/.+$/],
  // Account profiles and their sign-ins (D138: not the overall account choice, allowed above).
  ['*', /^\/api\/accounts\/(?!choice(?:\/preview)?$).+$/],
  // D194: Settings › Plugins (installs on this computer's accounts and on every paired computer) and its exchange.
  ['*', /^\/api\/plugins(?:\/.*)?$/],
  // Embedded tools' URLs, the frame helper's openers.
  ['PUT', /^\/api\/tools$/],
  [WRITE, /^\/api\/frame-helper\/.+$/],
  // Saved folders, the setup wizard (Browse… lists the file system).
  [WRITE, /^\/api\/folders(?:\/.*)?$/],
  // D169: binding a folder to a profile is this computer's (the preview too; the bind is a WRITE above).
  ['GET', /^\/api\/folders\/[^/]+\/user-profile\/preview$/],
  ['*', /^\/api\/setup\/.+$/],
  // Take-over between machines (D65).
  ['*', /^\/api\/takeover(?:\/.*)?$/],
  // Terminal handoff, teleport, solution isolation, codebase-memory reindex.
  ['POST', /^\/api\/sessions\/[^/]+\/(?:attach|detach)$/],
  ['POST', /^\/api\/sessions\/teleport$/],
  ['POST', /^\/api\/solutions\/[^/]+\/isolate$/],
  ['POST', /^\/api\/codebase-memory\/reindex$/],
  // D84: Clean-up (desktop only).
  ['*', /^\/api\/cleanup(?:\/.*)?$/],
  // Test hooks.
  ['*', /^\/api\/test(?:\/.*)?$/],
  // D91: Settings → Apply the standing instruction to open sessions (a settings action: desktop only).
  ['POST', /^\/api\/settings\/standing-instruction\/apply$/],
  // Team (D100) hook: renaming the team and editing a member's charter / rhythm / budget / gates (configuration: desktop),
  // moving a member (a take-over, D65: desktop only) and the machines' sync exchange (peer API only).
  ['PUT', /^\/api\/team(?:\/members\/[^/]+)?$/],
  // D100 follow-up 2026-10-14: renaming another team, as renaming the first one.
  ['PUT', /^\/api\/team\/teams\/(?!order$)[^/]+$/],
  ['POST', /^\/api\/team\/members\/[^/]+\/move(?:\/check)?$/],
  // D152: moving a whole crew (desktop only, like a member's move).
  ['POST', /^\/api\/team\/teams\/[^/]+\/move(?:\/check)?$/],
  ['GET', /^\/api\/team\/crew-moves\/[^/]+$/],
  ['POST', /^\/api\/team\/sync$/],
  // Team (D100) hook, D100-T2: entering, testing, revoking or timing out an access's values: "set this up on a computer".
  ['POST', /^\/api\/team\/access\/[^/]+\/(?:setup|test|revoke)$/],
  ['PUT', /^\/api\/team\/access\/[^/]+$/],
  // Plans (D99) hook: Settings → Integrations → Jira (the credentials) stay on this computer.
  ['*', /^\/api\/integrations\/jira$/],
  // Project memory (D107) hook: adding an entry by hand, deleting one and the block's size cap (desktop).
  ['POST', /^\/api\/memory\/entries$/],
  ['DELETE', /^\/api\/memory\/entries\/[^/]+$/],
  ['PUT', /^\/api\/memory\/settings$/],
  // D136: the checks' switches and Check now (desktop and paired machines).
  ['PUT', /^\/api\/memory\/check(?:\/settings)?$/],
  ['POST', /^\/api\/memory\/check\/run$/],
  // D107 follow-up 2026-10-15: "Draft memory" asks and a moved member's import (desktop and paired machines only).
  ['POST', /^\/api\/memory\/(?:draft|draft-all|import)$/],
];

/** The paired-machine proxy (`/api/machines/{id}/api/<rest>`): judged by its `<rest>`. */
export const DEVICE_PROXY = /^\/api\/machines\/[^/]+\/api\/(.*)$/;

/** The path of a URL (no query), percent-decoded, repeated slashes collapsed; `null` when it cannot be decoded. */
export function normalizedPath(url: string): string | null {
  const cut = url.indexOf('?');
  const raw = cut < 0 ? url : url.slice(0, cut);
  try {
    return decodeURIComponent(raw).replace(/\/{2,}/g, '/');
  } catch {
    return null;
  }
}

/** `true` when `method path` matches one of `rules` (HEAD counts as GET). */
export function matchesRule(rules: readonly DeviceRule[], method: string, pathname: string): boolean {
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return rules.some(([methods, pattern]) => (methods === '*' || methods.split('|').includes(verb)) && pattern.test(pathname));
}

/**
 * `true` when a paired device may not make this request: an `/api` path not on
 * {@link DEVICE_ALLOWED} (a proxied request is judged by its `<rest>`; a proxy
 * inside a proxy is refused). A path that cannot be decoded is refused.
 * Non-`/api` paths (pages, files, `/hub`) are not judged here.
 */
export function isLocalOnly(method: string, url: string): boolean {
  let pathname = normalizedPath(url);
  if (pathname === null) return true;
  const proxied = DEVICE_PROXY.exec(pathname);
  if (proxied) {
    pathname = `/api/${proxied[1]}`;
    if (DEVICE_PROXY.test(pathname)) return true;
  }
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return false;
  return !matchesRule(DEVICE_ALLOWED, method, pathname);
}
