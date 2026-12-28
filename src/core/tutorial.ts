import { compareSemVer, parseSemVer } from './semver.ts';

/**
 * D85 · the interactive tutorial (`docs/tutorial.md`): the main tour, the
 * "What's new" registry and the rules that decide what opens by itself. Shared
 * by the service (`src/server/tutorial/`, which stores what was seen) and the UI
 * (`src/web/tutorial/`, which spotlights the elements). Plain data: every step
 * names the `data-tour="…"` anchors it highlights, never a test id or a class.
 *
 * **Adding a feature?** Add a {@link WhatsNewFeature} to {@link WHATS_NEW}
 * (its id, the version it ships in, 2–3 steps) and put `data-tour` on what it
 * points at. Existing installs see it once after they update; new installs see
 * the main tour instead (`docs/tutorial.md` → *Adding a What's-new mini-tour*).
 */

/** Where a step goes before it looks for its anchor. `session` = the newest open session (none: the step's {@link TourStep.missing} card). */
export type TourRoute =
  // Team (D100) hook: `team` (docs/team-removal.md). Plans (D99) hook: `plans` (docs/plans-removal.md).
  // Project memory (D107) hook: `memory` (docs/memory-removal.md).
  | { readonly view: 'inbox' | 'todos' | 'schedules' | 'mcp' | 'artifacts' | 'search' | 'insights' | 'team' | 'plans' | 'memory' }
  | { readonly view: 'settings'; readonly section: string }
  | { readonly view: 'session'; readonly tab?: 'diff' };

/** One step of a tour: a spotlight on an element and a card next to it. */
export interface TourStep {
  /** Stable within its tour. */
  readonly id: string;
  readonly title: string;
  /** What it is (one or two sentences). */
  readonly what: string;
  /** What to do: the steps the developer would take, in order. */
  readonly todo: readonly string[];
  /** `data-tour` names, in order of preference: the first one on screen (visible) is highlighted. */
  readonly anchors: readonly string[];
  /** Go here first (unset = stay where the tour is). */
  readonly route?: TourRoute;
  /** On tablets and phones the element sits in the sidebar: open the ☰ drawer first. */
  readonly drawer?: boolean;
  /**
   * D131 · a v2 tour's step ({@link WhatsNewFeature.ui} `'v2'`): the v2 address to
   * go to first (`/agents`, `/settings/appearance`, …), or `'agent'` for the
   * newest open agent's view. The classic host ignores it (it never runs v2 tours).
   */
  readonly v2Route?: string;
  /**
   * No anchor on screen (no sessions yet, a feature switched off): `null` skips
   * the step; a text shows a centred card with it instead of the spotlight.
   */
  readonly missing: string | null;
}

/** A "What's new" mini-tour: one feature, once, for installs that had it arrive in an update. */
export interface WhatsNewFeature {
  /** Stable id, stored per machine once its mini-tour was seen or skipped. */
  readonly id: string;
  /** The decision it implements (`docs/decisions.md`), for the record. */
  readonly decision: string;
  /** The Switchboard version it ships in (`MAJOR.MINOR.PATCH`). */
  readonly version: string;
  /** The feature's name (Settings → Tutorial lists it). */
  readonly title: string;
  /** 2–3 steps (a v2 welcome may have more: {@link MAX_V2_TOUR_STEPS}). */
  readonly steps: readonly TourStep[];
  /**
   * D131 · the UI that can highlight it. Unset = the classic UI (its anchors are
   * on classic pages); `'v2'` = the v2 theme's own tour (`src/web/v2/tour/`).
   * Each UI opens, lists and replays only its own tours (`docs/tutorial.md` → *Two themes*).
   */
  readonly ui?: 'v2';
}

/** The id the main tour is stored under. */
export const MAIN_TOUR_ID = 'main';

/**
 * The last version before the tutorial existed. An install that already had
 * data when migration 0037 ran starts from it, so it is shown every What's-new
 * mini-tour introduced after it (and not the main tour).
 */
export const PRE_TUTORIAL_VERSION = '1.12.0';

/** The version the D76–D84 features ship in. */
const V1_13 = '1.13.0';

/** The version D88, D89, D90 and D91 ship in. */
const V1_14 = '1.14.0';
const V1_15 = '1.15.0';

/** The version D97 (search across everything) ships in. */
const V1_16 = '1.16.0';

/** The version D98 (accounts shared across paired machines), D100 (Team) and D99 (Plans) ship in (both experimental until D132). */
const V1_17 = '1.17.0';

/** The version D101 (the sidebar's navigation as an icon grid, collapsible TOOLS) ships in. */
const V1_18 = '1.18.0';

/** The version D106 (chats) ships in. */
const V1_19 = '1.19.0';

/** The version D107 (project memory, experimental until D132), D108 (Insights) and D109 (the CI / pull-request feedback loop, importing issues as todos) ship in. */
const V1_20 = '1.20.0';

/** The version D110 (choosing the target folders of a move, and their verification) ships in. */
const V1_21 = '1.21.0';

/** The version the D99 follow-up of 2026-10-15 (plans for anything: any target branch, or none) ships in. */
const V1_22 = '1.22.0';

/** The version the D100 follow-up of 2026-10-16 (the sidebar lists each team's members with their status) ships in. */
const V1_23 = '1.23.0';

/** The version the D100 follow-up of 2026-10-16 (the Team page's left column folds to a slim strip) ships in. */
const V1_24 = '1.24.0';

/** The version D111 (deleting artifacts from the lists) ships in. */
const V1_25 = '1.25.0';

/** The version D124 (sessions that wait for you at a turn's end) ships in. */
const V1_31 = '1.31.0';

/** The version D125 (machine power: battery or an estimated draw, shared with paired machines) ships in. */
const V1_32 = '1.32.0';

/** The version D127 (the processes sessions leave running: tracked, listed, stopped when idle or closed) ships in. */
const V1_34 = '1.34.0';

/** The version D128 (multi-select questions take several answers) ships in. */
const V1_35 = '1.35.0';

/** The version D132 (Team, Plans and Project memory graduate from Settings → Experimental: always on) ships in. */
const V2_0 = '2.0.0';

/** The version D134 (Insights → Usage: where each account's usage windows went) ships in. */
const V2_1 = '2.1.0';

/** The version D135 (agents propose edits and removals of approved Project memory entries) ships in. */
const V2_2 = '2.2.0';

/** The version D136 (Project memory checks: duplicates and contradictions of a proposal, a periodic check per folder) ships in. */
const V2_3 = '2.3.0';

/** The version D138 (choose the account overall and per Project) ships in. */
const V2_4 = '2.4.0';

/** The version the redrawn v2 Project graph (Fixes after 2.0 → The Project graph, redrawn) ships in. */
const V2_4_2 = '2.4.2';

/** The version the Project graph's full screen (Fixes after 2.0) and D140 (update Switchboard from a phone or another computer) ship in. */
const V2_4_3 = '2.4.3';

/** The version v2's Bring in a terminal conversation (D16 in the v2 theme) and pinned crews with compact teammate cards (Fixes after 2.0) ship in. */
const V2_4_4 = '2.4.4';

/** The version D142 (a computer that can't switch accounts: one usable account there, more on a paired one) ships in. */
const V2_4_7 = '2.4.7';

/** The version D145 (merged worktrees of Switchboard's agents are cleaned up by themselves) ships in. */
const V2_4_8 = '2.4.8';

/** The version D147 (a task's actual time is its agent's working time; calibration per estimate band) ships in. */
const V2_4_11 = '2.4.11';

/** The version D150 (the Projects list's Done section; the Start dialog's parent folder for the steps' subfolder) ships in. */
const V2_4_14 = '2.4.14';

/** The version moving folders into other folders in the v2 Agents tree (drag, ⋯ › Move to…) ships in. */
const V2_4_16 = '2.4.16';

/** The version D152 (a complete move: the workspace created on the target, files copied, which repos an agent works in, a whole crew moved) ships in. */
const V2_4_21 = '2.4.21';

/** The version D154 (a move's status after its dialog closed) and D155 (a chat moves to a paired computer) ship in. */
const V2_4_23 = '2.4.23';

/** The version D156 (cleaning up the source computer after a move) ships in. */
const V2_4_25 = '2.4.25';

/** The version D158 (a conversation-only move) ships in. */
const V2_4_30 = '2.4.30';

/** The version D161 (pinned projects and the Projects pulse) ships in. */
const V2_4_34 = '2.4.34';
const V2_4_38 = '2.4.38';
/** The version D167 (self-correcting estimates) ships in (the next release after 2.4.39; adjust if it ships later). */
const V2_4_40 = '2.4.40';
/** The version D168 (backup and restore) ships in (the next release after 2.4.42; adjust if it ships later). */
const V2_4_43 = '2.4.43';
/** The version D170 (terminals) ships in (the next release after 2.4.43; adjust if it ships later). */
const V2_4_44 = '2.4.44';
/** The version D173 (admins and computer access) ships in (the next release after 2.4.45; adjust if it ships later). */
const V2_4_46 = '2.4.46';
/** The version D174 (For review and side by side) and D175 (pinned conversations) ship in (the next release after 2.4.46; adjust if it ships later). */
const V2_4_47 = '2.4.47';
/** The version D176 (computers known through a paired one) ships in (the next release after 2.4.47; adjust if it ships later). */
const V2_4_48 = '2.4.48';
/** The version D179 (the shared layout per profile) ships in (the next release after 2.4.49; adjust if it ships later). */
const V2_4_50 = '2.4.50';
/** The version D180 (the agent view's side panel) ships in. */
const V2_5_1 = '2.5.1';
/** The version the Terminals rail item (D170 follow-up) ships in (the next release after 2.5.1; adjust if it ships later). */
const V2_5_2 = '2.5.2';
/** The version D181 (the icon rail) and D182 (the agent terminal) ship in (adjust if it ships later). */
const V2_5_4 = '2.5.4';
/** The version D183 (Don't ask again for MCP sign-ins) ships in (adjust if it ships later). */
const V2_5_6 = '2.5.6';
/** The version the sidebar's resize handle (D181, 2026-11-20) ships in (adjust if it ships later). */
const V2_5_7 = '2.5.7';
/** The version D184 (the MCP sign-in mutes synced with the paired computers) ships in (adjust if it ships later). */
const V2_5_8 = '2.5.8';
/** The version D185 (a project before Start) and D186 (a pin is a shortcut, not a place) ship in (adjust if it ships later). */
const V2_5_11 = '2.5.11';
/** The version a plan's Max agents at once on the v2 project page ships in (adjust if it ships later). */
const V2_5_13 = '2.5.13';
/** The version D188 (the Tasks page by agent) and D189 (one phone pairing for all the paired computers) ship in (adjust if it ships later). */
const V2_5_14 = '2.5.14';
const V2_5_15 = '2.5.15';
/** The version D192 (AI accounts bound to a profile) ships in (the next release after 2.5.18; adjust if it ships later). */
const V2_5_19 = '2.5.19';
/** The version agents' plan_pause / plan_resume ship in (the next release after 2.5.20). */
const V2_5_21 = '2.5.21';
/** The version binding an existing AI account to a profile in v2 (D192 follow-up, 2026-12-11) ships in (the next release after 2.5.22; adjust if it ships later). */
const V2_5_23 = '2.5.23';
/** The version the interview after a Jira import and agents' plan_set_notes (2026-12-11) ship in (the next release after 2.5.26). */
const V2_5_27 = '2.5.27';
/** The version D194 (Claude Code plugins installed everywhere) and D195 (a head dev per plan, the interview before plan_create) ship in (the next release after 2.5.28; adjust if it ships later). */
const V2_5_29 = '2.5.29';
/** The version D197 (the head dev reads, edits and hears of every step) ships in (the next release after 2.5.30; adjust if it ships later). */
const V2_5_31 = '2.5.31';
/** The version D198 (a move carries only the repos the agent edited; a problem unticks a repo) ships in (the next release after 2.5.33; adjust if it ships later). */
const V2_5_34 = '2.5.34';
const V2_5_35 = '2.5.35';
const V2_5_37 = '2.5.37';
const V2_5_39 = '2.5.39';
const V2_5_42 = '2.5.42';
const V2_5_46 = '2.5.46';
const V2_5_47 = '2.5.47';
const V2_5_48 = '2.5.48';

/** Team (D100): the steps on the Team page say this when it is not on screen (D132: Team is always on, so they point to its sidebar icon). */
const TEAM_OPEN = 'Open Team in the sidebar (the ⚑ icon) to see this. ';

/** Team (D100): the steps that need a member. */
const TEAM_NO_MEMBER = 'This shows once a team has a member: adopt one with ＋ Member on the Team page. ';

/** D131 · the v2 welcome tour's id ("Welcome to Switchboard 2"). */
export const V2_WELCOME_ID = 'welcome-v2';

/** The most steps a v2 tour may have (a classic mini-tour has 1–3). */
export const MAX_V2_TOUR_STEPS = 8;

/**
 * D131 · classic What's-new tours the v2 welcome covers: when the welcome opens
 * by itself in v2 and ends, these are recorded with its outcome too (when they
 * are still pending), so a v2 user who later switches to Classic is not shown
 * them again. `graduated` (D132: Team, Plans and Memory always on) is told by the
 * welcome's Projects-and-Crews step; `two-themes` by its Appearance step.
 */
export const V2_COVERS: readonly string[] = ['graduated', 'two-themes'];

const SESSION: TourRoute = { view: 'session' };
const NO_SESSION = 'Start a session with + New session to see this. ';

/** The main tour (~15 steps): shown once on a new install, again from Settings → Tutorial or ⌘K → Tutorial. */
export const MAIN_TOUR: readonly TourStep[] = [
  {
    id: 'sessions',
    title: 'Your sessions',
    what: 'Every Claude Code, Codex or OpenCode session this machine (and any paired machine) runs is listed here, with what it is doing right now.',
    todo: ['Click a session to open its chat.', 'Drag a session onto Pinned or into a folder to arrange the list.', 'Hover a row for its ⋯ menu (rename, close, Undo last turn).'],
    anchors: ['sessions', 'sessions-label'],
    drawer: true,
    missing: "You'll see your sessions here once you start one.",
  },
  {
    id: 'new-session',
    title: 'Start a session',
    what: 'Starts an agent in a folder you saved. Simple asks only for the folder and the prompt; Full adds the CLI, model, worktree per solution, branch and schedule.',
    todo: ['Click + New session.', 'Pick a folder (a workspace or a repo); a git repo gets its own worktree when Worktree per session is on.', 'Type what the agent should do and press Start.'],
    anchors: ['new-session'],
    drawer: true,
    missing: 'Use + New session in the sidebar to start one.',
  },
  {
    id: 'chat',
    title: 'The chat',
    what: "A session's chat: the agent's replies, its tool calls and its questions. The message box sends the next turn.",
    todo: ['Type in the message box and press Enter (Shift+Enter for a new line).', 'Attach files or images with the paperclip next to Send, or paste or drop them on the box.', 'Stop ends the running turn.'],
    anchors: ['composer'],
    route: SESSION,
    missing: `${NO_SESSION}Its chat has a message box with attachments and Stop.`,
  },
  {
    id: 'inbox',
    title: 'The Inbox',
    what: "Everything waiting for you: agents' questions and permission requests, failed scheduled runs, merged worktrees to remove, plan items ready to merge and updates.",
    todo: ['Open the Inbox when its count shows up.', 'Answer a question or approve a request right in the card.', 'Jump to the session from a card when you need more context.'],
    anchors: ['inbox'],
    route: { view: 'inbox' },
    missing: 'The Inbox sits at the top of the sidebar.',
  },
  {
    id: 'todo-strip',
    title: 'The todo list',
    what: "Each session has a todo list above the message box. You and the agent both add to it; every item carries a priority, an estimate and a plan another agent could pick up.",
    todo: ['Ask the agent to "add that to the todo list", or click + to add one yourself.', 'Press ▶ Start on an item to send it to the agent; it shows as in progress.', 'Tick an item when it is done.'],
    anchors: ['todo-strip', 'todo-add'],
    route: SESSION,
    missing: `${NO_SESSION}The todo list sits above its message box.`,
  },
  {
    id: 'run-in-new-session',
    title: 'Run an item in its own session',
    what: 'An item can be handed to a fresh session of its own (its own worktree in a git repo), so the current session keeps going.',
    todo: ["Open an item's ⋯ menu.", 'Choose Run in new session.', 'The item shows its run; it is done when the run marks it done.'],
    anchors: ['todo-actions', 'todo-strip', 'todo-add'],
    route: SESSION,
    missing: `${NO_SESSION}Each todo's ⋯ menu offers Run in new session.`,
  },
  {
    id: 'todos-board',
    title: 'Todos page and board',
    what: "Every session's todo list in one place, as a list or as a board with Open, In progress and Done columns, with estimates against actual time.",
    todo: ['Open Todos in the sidebar.', 'Switch between List and Board.', 'Drag a card between columns, or filter by priority, folder or session.'],
    anchors: ['todos-mode', 'todos-page'],
    route: { view: 'todos' },
    missing: 'Todos sits in the sidebar.',
  },
  {
    id: 'undo-turn',
    title: 'Undo a turn',
    what: "Before each turn Switchboard saves a checkpoint of the session's working trees, so a turn's changes can be taken back.",
    todo: ['Hover one of your messages in the chat.', 'Click ↶ Revert to before this turn and check the files it lists.', 'Confirm; Redo on the divider takes the revert back.'],
    anchors: ['undo-turn'],
    route: SESSION,
    missing: 'Once a session has a turn, each of your messages gets ↶ Revert to before this turn (also Undo last turn in the session ⋯ menu).',
  },
  {
    id: 'usage',
    title: 'Usage and accounts',
    what: "The usage grid: each account's 5-hour and weekly window, with a marker for the pace you can keep. CPU and RAM sit above it.",
    todo: ['Watch the bars as sessions run.', 'Click a line to open Settings → Accounts.', 'Add a second account there to switch over automatically at the limit.'],
    anchors: ['usage'],
    drawer: true,
    missing: 'The usage grid sits at the bottom of the sidebar.',
  },
  {
    id: 'palette',
    title: '⌘K and quick capture',
    what: 'The palette jumps to any session, view, tool or solution, and captures a todo without leaving what you are doing.',
    todo: ['Press ⌘K (Ctrl+K) anywhere.', 'Type to jump; Enter opens the result.', 'Type "todo " and a title to add it to a session\'s todo list.'],
    anchors: ['palette'],
    drawer: true,
    missing: 'Press ⌘K (Ctrl+K) anywhere to open the palette.',
  },
  {
    id: 'schedules',
    title: 'Schedules and loops',
    what: 'Runs a prompt on a cron schedule or as a loop, each run in its own session, with failed runs raised in the Inbox.',
    todo: ['Open Schedules & loops.', 'Press + New scheduled run and pick the folder, prompt and schedule.', 'Run now, pause or resume it from its row.'],
    anchors: ['schedules'],
    drawer: true,
    missing: 'Schedules & loops sits in the sidebar.',
  },
  {
    id: 'mcp',
    title: 'MCP servers and tools',
    what: 'The MCP servers your CLIs use (check, reconnect, sign in, enable or disable) and the web tools embedded in Switchboard.',
    todo: ['Open MCP to see which servers are connected.', 'Under Tools, press + Add to embed a web tool you use next to your sessions.'],
    anchors: ['mcp'],
    drawer: true,
    missing: 'MCP and Tools sit in the sidebar.',
  },
  {
    id: 'machines',
    title: 'Machines and devices',
    what: 'Pair another computer to see and drive its sessions from here, or pair your phone or tablet over Tailscale for notifications and the chat on the go.',
    todo: ['Open Settings → Machines to pair a computer.', 'Open Settings → Devices and scan the QR code with your phone.'],
    anchors: ['settings-machines', 'settings-content'],
    route: { view: 'settings', section: 'machines' },
    missing: 'Machines and Devices are in Settings.',
  },
  {
    id: 'settings',
    title: 'Settings, and this tour again',
    what: 'Settings holds the CLIs, accounts, folders, sessions, notifications and more. This tour and the What\'s-new tours can be replayed here, or from ⌘K → Tutorial.',
    todo: ['Open Settings → Tutorial.', 'Press Show the tutorial again, or Replay next to a What\'s-new tour.'],
    anchors: ['tutorial-replay', 'settings-content'],
    route: { view: 'settings', section: 'tutorial' },
    missing: 'Settings sits at the bottom of the sidebar.',
  },
];

/** The What's-new registry: every feature with a mini-tour, oldest first. */
export const WHATS_NEW: readonly WhatsNewFeature[] = [
  {
    id: 'run-in-new-session',
    decision: 'D76',
    version: V1_13,
    title: 'Run in new session',
    steps: [
      {
        id: 'menu',
        title: 'Run a todo in its own session',
        what: "A todo item can be handed to a new session of its own, with its own worktree in a git repo, while this one keeps going.",
        todo: ["Open an item's ⋯ menu.", 'Choose Run in new session.'],
        anchors: ['todo-actions', 'todo-strip', 'todo-add'],
        route: SESSION,
        missing: `${NO_SESSION}Each todo's ⋯ menu offers Run in new session.`,
      },
      {
        id: 'many',
        title: 'Several at once',
        what: 'On the Todos page, Select picks several items; Run N in new sessions starts one session each.',
        todo: ['Open Todos and press Select.', 'Tick the items, then Run N in new sessions.'],
        anchors: ['todos-select'],
        route: { view: 'todos' },
        missing: null,
      },
    ],
  },
  {
    id: 'todo-board',
    decision: 'D77',
    version: V1_13,
    title: 'Todos board',
    steps: [
      {
        id: 'mode',
        title: 'The board',
        what: 'The Todos page can show every list as a board: Open, In progress, Review and Done.',
        todo: ['Open Todos and switch to Board.', 'Drag a card to another column (on a phone, swipe between columns).'],
        anchors: ['todos-mode', 'todos-page'],
        route: { view: 'todos' },
        missing: 'Todos sits in the sidebar.',
      },
    ],
  },
  {
    id: 'todo-actuals',
    decision: 'D78',
    version: V1_13,
    title: 'Estimates against actuals',
    steps: [
      {
        id: 'actuals',
        title: 'How long it really took',
        what: 'A finished item shows its estimate next to the time it spent in progress and the tokens its turns used; each session sums them up.',
        todo: ['Finish a few items.', 'Compare "est 30m · took 42m" on the cards and the totals per session.'],
        anchors: ['todos-actuals', 'todos-page'],
        route: { view: 'todos' },
        missing: 'Todos sits in the sidebar.',
      },
    ],
  },
  {
    id: 'undo-turn',
    decision: 'D80',
    version: V1_13,
    title: 'Undo a turn',
    steps: [
      {
        id: 'revert',
        title: 'Revert to before a turn',
        what: "Each of your messages can take the session's files back to how they were before that turn; Redo undoes the revert.",
        todo: ['Hover one of your messages.', 'Click ↶ Revert to before this turn, check the files, confirm.'],
        anchors: ['undo-turn'],
        route: SESSION,
        missing: 'Once a session has a turn, each of your messages gets ↶ Revert to before this turn (also Undo last turn in the session ⋯ menu).',
      },
      {
        id: 'setting',
        title: 'Checkpoints',
        what: 'A checkpoint is saved before each turn (hidden refs; your index and branch are never touched), kept 7 days or 100 turns.',
        todo: ['Turn it off in Settings → Sessions & worktrees if you do not want it.'],
        anchors: ['setting-checkpoints'],
        route: { view: 'settings', section: 'sessions' },
        missing: null,
      },
    ],
  },
  {
    id: 'quick-capture',
    decision: 'D81',
    version: V1_13,
    title: 'Quick capture',
    steps: [
      {
        id: 'palette',
        title: 'Capture a todo from anywhere',
        what: 'Type "todo " and a title in ⌘K to add it to a session; the agent fills in the description, plan, priority and estimate when it is next idle.',
        todo: ['Press ⌘K (Ctrl+K).', 'Type "todo fix the flaky test" and pick the session.'],
        anchors: ['palette'],
        drawer: true,
        missing: 'Press ⌘K (Ctrl+K) anywhere to open the palette.',
      },
      {
        id: 'selection',
        title: 'From the chat or your phone',
        what: 'Select text in a chat to get Add to todo, or share to Switchboard from your phone\'s share sheet.',
        todo: ['Select a sentence in the chat.', 'Press Add to todo.'],
        anchors: ['composer'],
        route: SESSION,
        missing: null,
      },
    ],
  },
  {
    id: 'model-routing',
    decision: 'D82',
    version: V1_13,
    title: 'Model by task',
    steps: [
      {
        id: 'rules',
        title: 'Pick the model per todo',
        what: 'Ordered rules choose the CLI, model, effort and account a todo runs with, by its priority and estimate.',
        todo: ['Open Settings → Sessions & worktrees → Model by task.', 'Add a rule, e.g. low priority and under 15 minutes → a faster model.'],
        anchors: ['setting-model-rules'],
        route: { view: 'settings', section: 'sessions' },
        missing: 'The rules are in Settings → Sessions & worktrees.',
      },
    ],
  },
  {
    id: 'fresh-session',
    decision: 'D83',
    version: V1_13,
    title: 'Fresh session',
    steps: [
      {
        id: 'context',
        title: 'When the context fills',
        what: 'The bar above the message box shows how full the context is; past the threshold Switchboard offers to continue in a fresh session with the agent\'s handover.',
        todo: ['Watch the context bar.', 'Press Continue in a fresh session when it is offered: the new session takes over the place, todos and pin.'],
        anchors: ['context-bar', 'composer'],
        route: SESSION,
        missing: `${NO_SESSION}The context bar sits above its message box.`,
      },
      {
        id: 'setting',
        title: 'The threshold',
        what: 'Choose at what share of the context window the offer shows, or turn it off.',
        todo: ['Settings → Sessions & worktrees → Fresh session when the context fills.'],
        anchors: ['setting-fresh-offer'],
        route: { view: 'settings', section: 'sessions' },
        missing: null,
      },
    ],
  },
  {
    id: 'cleanup',
    decision: 'D84',
    version: V1_13,
    title: 'Clean-up',
    steps: [
      {
        id: 'page',
        title: 'Clean up what Switchboard left',
        what: 'Lists worktrees, branches, closed sessions and old files Switchboard made and no longer needs, with sizes. Nothing goes until you tick it and confirm.',
        todo: ['Open Settings → Clean-up.', 'Look through the dry run, tick what can go, press Clean up.'],
        anchors: ['cleanup', 'settings-content'],
        route: { view: 'settings', section: 'cleanup' },
        missing: 'Clean-up is the last section of Settings (on this computer only).',
      },
    ],
  },
  {
    id: 'drafts',
    decision: 'D88',
    version: V1_14,
    title: 'Your drafts follow you',
    steps: [
      {
        id: 'composer',
        title: 'Your drafts follow you',
        what: 'What you type and have not sent yet stays with the session: the message box, a question\'s own answer, a Send-back comment or Commit message and the todo forms, and a New session you cancelled. Switch sessions, reload, or pick it up on your phone.',
        todo: ['Type a message and switch to another session.', 'Come back (here or on a paired device): the text is still there.'],
        anchors: ['composer'],
        route: SESSION,
        missing: `${NO_SESSION}Its message box keeps what you type until you send it.`,
      },
    ],
  },
  {
    id: 'saved-artifacts',
    decision: 'D89',
    version: V1_14,
    title: 'Artifacts are saved on purpose',
    steps: [
      {
        id: 'save',
        title: 'Artifacts are saved on purpose',
        what: "Agents save the deliverables you should see (reports, plans, docs, diagrams, mockups) as artifacts, with versions; nothing is collected automatically any more.",
        todo: ['Ask the agent for a report or a plan: it saves it with its artifact_save tool.', "Or open an agent message's ⋯ and choose Save as artifact (code blocks have their own button)."],
        anchors: ['message-menu', 'composer'],
        route: SESSION,
        missing: `${NO_SESSION}Its agent's messages get ⋯ → Save as artifact.`,
      },
      {
        id: 'page',
        title: 'Every artifact in one place',
        what: "The Artifacts page lists every session's artifacts; one opens in its session's Artifacts tab with its versions, Compare, Download and Full screen.",
        todo: ['Open Artifacts in the sidebar.', 'Filter by kind or session, then open one.'],
        anchors: ['artifacts-filters', 'artifacts'],
        route: { view: 'artifacts' },
        missing: 'Artifacts sits in the sidebar.',
      },
    ],
  },
  {
    id: 'diff-since-commit',
    decision: 'D90',
    version: V1_14,
    title: 'Diff shows the work since the last commit',
    steps: [
      {
        id: 'toggle',
        title: 'Diff shows the work since the last commit',
        what: "The Diff tab opens on the uncommitted changes since the last commit; in a repo the session works in place, only the files this session touched. Whole branch shows everything a worktree's branch contains; All uncommitted changes in this repo shows other people's edits too.",
        todo: ["Open a session's Diff tab.", 'Read the line at the top: what is shown, how many files, +/−.', 'Switch to Whole branch or All uncommitted changes; the tab remembers it for the session.'],
        anchors: ['diff-scope', 'diff-scope-bar'],
        route: { view: 'session', tab: 'diff' },
        missing: `${NO_SESSION}Its Diff tab shows the changes since the last commit.`,
      },
    ],
  },
  {
    id: 'apply-instruction',
    decision: 'D91',
    version: V1_14,
    title: 'Apply the standing instruction to open sessions',
    steps: [
      {
        id: 'button',
        title: 'Apply the standing instruction to open sessions',
        what: 'A changed standing instruction used to reach only sessions started or resumed afterwards. Apply to open sessions gives it to the ones already running: an idle session restarts its CLI with the same conversation (no message is sent), a busy one right after its turn.',
        todo: ['Edit the standing instruction in Settings → Sessions & worktrees and Save.', 'Press Apply to open sessions next to it; read the result line.', "Or one session at a time: its ⋯ menu → Reload instruction."],
        anchors: ['standing-apply', 'standing-instruction'],
        route: { view: 'settings', section: 'sessions' },
        missing: 'Apply to open sessions is under the standing instruction in Settings → Sessions & worktrees (on this computer).',
      },
    ],
  },
  {
    id: 'copy-code',
    decision: 'D92',
    version: V1_14,
    title: 'Copy code with one click',
    steps: [
      {
        id: 'copy',
        title: 'Copy code with one click',
        what: 'Every code block an agent writes in the chat has a Copy button at its top right, next to Save as artifact. It copies just the code.',
        todo: ['Hover a code block in a chat (on a touch screen the buttons are always shown).', 'Press Copy; it reads "Copied ✓" for a moment.'],
        anchors: ['code-copy', 'composer'],
        missing: 'Open a session whose agent wrote a code block: Copy sits at the top right of the block.',
      },
    ],
  },
  {
    id: 'unlisted-schedules',
    decision: 'D93',
    version: V1_15,
    title: 'Schedules the CLI keeps to itself',
    steps: [
      {
        id: 'card',
        title: 'Schedules the CLI keeps to itself',
        what: 'When a session\'s CLI keeps starting the same prompt on its own, about every so often, and no job for it is visible (CronList does not list it), Schedules & loops shows it as "Unlisted schedule in the CLI": how many times it ran, about how often, when it last ran, and an estimate of the next time. It goes when the prompts stop or the session\'s process ends.',
        todo: ['Open Schedules & loops.', 'An "Unlisted schedule in the CLI" card shows the prompt in its note; Open session goes to the session.'],
        anchors: ['loop-cards', 'schedules'],
        route: { view: 'schedules' },
        missing: 'Shown on Schedules & loops once a session\'s CLI has started the same prompt by itself at least three times at a regular interval.',
      },
    ],
  },
  {
    id: 'owned-loops',
    decision: 'D94',
    version: V1_15,
    title: 'Loops run by Switchboard',
    steps: [
      {
        id: 'cards',
        title: 'Loops run by Switchboard',
        what: 'Agents now schedule recurring or one-time work with the switchboard loop_create tool instead of the CLI\'s own /loop or CronCreate, and Switchboard sends the prompt into the session at each firing: it waits while the agent is busy, resumes a paused session and survives restarts. Each loop is a card with its schedule, the exact next firing, its expiry (or "no expiry") and its runs; the CLI\'s own schedules still show, marked "Managed by the CLI".',
        todo: ['Open Schedules & loops.', 'Pause / Resume, Run now, Edit or Cancel a loop on its card.'],
        anchors: ['loop-cards', 'schedules'],
        route: { view: 'schedules' },
        missing: 'A card appears here once an agent (or you) creates a loop.',
      },
      {
        id: 'new',
        title: 'Make one yourself',
        what: 'Create a loop for any open session: the prompt, every n minutes, a cron expression or once at a time, and an optional expiry and run limit. A session\'s ⋯ → New loop… does the same for that session.',
        todo: ['Click + New loop.', 'Pick the session, write the prompt and the schedule, then Create loop.'],
        anchors: ['loop-new', 'schedules'],
        route: { view: 'schedules' },
        missing: null,
      },
    ],
  },
  {
    id: 'search',
    decision: 'D97',
    version: V1_16,
    title: 'Search across everything',
    steps: [
      {
        id: 'page',
        title: 'Search across everything',
        what: 'One field searches every conversation (your messages, the agents\' text and progress notes, tool calls, session titles), the saved artifacts, the todos and History, here and on your paired machines. Results come grouped by type and machine, the matching words highlighted.',
        todo: ['Press ⌘⇧F (Ctrl+Shift+F), or the search button in the app bar on a phone or tablet.', 'Type a few words; "quotes" find a phrase, a trailing * a prefix.', 'Click a message: its chat opens scrolled to it, highlighted, even when it is far back.'],
        anchors: ['search-input'],
        route: { view: 'search' },
        missing: 'Open Search with ⌘⇧F (Ctrl+Shift+F).',
      },
      {
        id: 'scopes',
        title: 'Narrow it down, or search from ⌘K',
        what: 'The chips keep one kind of result (Conversations, Artifacts, Todos or History) and page through all of it. In the ⌘K palette, start with ? to search from anywhere: ?invoice lists the best matches.',
        todo: ['Pick a chip to see only that kind of result.', 'Press ⌘K and type ? and a few words.'],
        anchors: ['search-chips'],
        route: { view: 'search' },
        missing: null,
      },
    ],
  },
  {
    id: 'shared-accounts',
    decision: 'D98',
    version: V1_17,
    title: 'Accounts shared across your machines',
    steps: [
      {
        id: 'footer',
        title: 'One usage grid for every machine',
        what: 'With paired machines connected, the usage grid lists their accounts too, each labelled with the machine it is on. The same login on two machines is one line: its newest reading counts on both, because both spend from the same limits.',
        todo: ['Pair a second machine in Settings → Machines.', 'Look at the grid: each line ends with the machines it is on.', 'Hover a line to see whose reading it shows.'],
        anchors: ['usage'],
        drawer: true,
        missing: 'The usage grid sits at the bottom of the sidebar.',
      },
      {
        id: 'settings',
        title: 'Names, order and limits follow the account',
        what: 'An account signed in on several machines shows "Same account on …" in Settings → Accounts. Its name and the account order are shared, and when one machine finds it out of usage the others skip it until the reset. Accounts only another machine has are listed under "On other machines". Each machine still signs in on its own.',
        todo: ['Rename a shared account: the other machine shows the new name.', 'Reorder the accounts: the order follows.', 'Use Manage on a listed account to open its machine\'s accounts.'],
        anchors: ['accounts-shared', 'accounts-others', 'accounts-list'],
        route: { view: 'settings', section: 'accounts' },
        missing: null,
      },
    ],
  },
  // Plans (D99) hook: its What's-new tour, shown only while Plans is available (the web filters it: src/web/plans/store.ts; docs/plans-removal.md).
  {
    id: 'plans',
    decision: 'D99',
    version: V1_17,
    title: 'Plans',
    steps: [
      {
        id: 'nav',
        title: 'Plans: todos that run by themselves',
        what: "A plan groups a session's todos into a dependency graph (\"B after A\"). Switchboard starts each ticket in its own session and worktree when the ones it waits on are done, and merges the work into one epic branch, never into dev or master.",
        todo: ['Open Plans in the sidebar.', 'The number next to it counts the plans running now.'],
        anchors: ['plans'],
        drawer: true,
        missing: 'Plans sits in the sidebar, after Todos. ',
      },
      {
        id: 'new',
        title: 'Make a plan',
        what: 'Pick a session, name the epic branch and tick the todos that belong to it. On the plan page, ✎ Edit dependencies orders them; ▶ Start plan asks how finished tickets should be merged: there is no default.',
        todo: ['Press ＋ New plan.', 'Fill in the title and the target branch, tick the todos, Create plan.', 'Edit the dependencies, then ▶ Start plan and choose the merge mode.'],
        anchors: ['plans-new'],
        route: { view: 'plans' },
        missing: null,
      },
      {
        id: 'jira',
        title: 'Import from Jira',
        what: "Or start from a Jira epic: Import from Jira… reads the epic's tickets and their links and makes a draft plan from them, each ticket a todo with its key. From the Plans page you pick the folder it runs in, and a new session there owns the plan. Nothing runs until you press ▶ Start plan.",
        todo: ['Press Import from Jira… (on the Plans page, or in a session\'s Plan tab).', 'Type the epic key, check the preview, pick where it runs, and press Create plan.'],
        anchors: ['plans-jira-epic', 'plans-import'],
        route: { view: 'plans' },
        missing: null,
      },
    ],
  },
  // Team (D100) hook: its What's-new tour (docs/team-removal.md).
  {
    id: 'team',
    decision: 'D100',
    version: V1_17,
    title: 'Team',
    steps: [
      {
        id: 'switch',
        title: 'Team',
        what: 'Run a set of role agents ("members") from one page: each member is one of your sessions with a role, a charter, a rhythm, a budget and the things it needs you for. Until a session becomes a member, nothing else changes.',
        todo: ['Open Team in the sidebar (the ⚑ icon).'],
        anchors: ['team'],
        drawer: true,
        missing: 'Team sits in the sidebar, next to Plans. ',
      },
      {
        id: 'adopt',
        title: 'Adopt a session as a member',
        what: 'Switchboard suggests sessions that look like team members (recurring loops, mostly reading, mostly editing…) and drafts a charter for each. Adopting one moves it from your session list into Team, with its history, worktrees, todos and loops.',
        todo: ['Press ＋ Member (or Review on the banner).', 'Pick a suggestion, check its charter and gates, and press Adopt into the team.', 'Or start a new member from a template.'],
        anchors: ['team-add'],
        route: { view: 'team' },
        missing: TEAM_OPEN,
      },
      {
        id: 'needs-you',
        title: 'Needs you, and Return to sessions',
        what: "Needs you lists everything your members wait for: their questions, permission requests and plan items ready to merge, and Team's own approvals (a budget); answer them in place. A member's ⋯ menu gives it a task, pauses it or moves it to your other machine, and ↩ Return to sessions puts its session back in its folder as a plain session.",
        todo: ['Tap an option to answer a question, Reply… to open the chat, or Approve / Decline a request.', "Open a member's ⋯ menu and pick ↩ Return to sessions when it is no longer needed."],
        anchors: ['team-needs-you', 'team-member-menu'],
        route: { view: 'team' },
        missing: TEAM_NO_MEMBER,
      },
    ],
  },
  {
    id: 'sidebar-icons',
    decision: 'D101',
    version: V1_18,
    title: 'Navigation as icons',
    steps: [
      {
        id: 'grid',
        title: 'Navigation is now icons: hover for names',
        what: 'Inbox, Solutions, Schedules & loops, MCP, Artifacts, History and Todos (and Team and Plans when they are on) are a grid of icons under + New session, so the sessions get more room. Each icon keeps its count or warning as a badge; hover an icon (or long-press it on a touch screen) for its name. TOOLS folds away from its header too.',
        todo: ['Hover an icon to see its name, click it to open the page.', 'Click the TOOLS header to fold the tools away; it stays folded after a reload.'],
        anchors: ['nav'],
        drawer: true,
        missing: 'The icons sit in the sidebar, under + New session.',
      },
    ],
  },
  // Team (D100) hook: the D100 follow-ups of 2026-10-14 (multiple teams, the members' order, the model dropdown; docs/team-removal.md).
  {
    id: 'team-update',
    decision: 'D100',
    version: V1_18,
    title: 'Team update',
    steps: [
      {
        id: 'teams',
        title: 'More than one team',
        what: 'The tabs above the Team page switch between your teams, each with its own members, hand-offs, activity and Needs you; All teams lists everything that waits for you. Drag a tab to reorder the teams; each team also has its own entry in the sidebar.',
        todo: ['Press ＋ New team and name it.', 'Adopt or create members into it (the form has a Team picker), or move one there from its ⋯ menu → Move to team ▸.'],
        anchors: ['team-new', 'team-switcher'],
        route: { view: 'team' },
        missing: TEAM_OPEN,
      },
      {
        id: 'order',
        title: 'Put the members in your order',
        what: 'The member cards sit in one row that scrolls sideways. Drag a card left or right (long-press it on a touch screen), or use Move left / Move right in its ⋯ menu; the order is saved and shows on your other machine too.',
        todo: ['Drag a card to where you want it.', 'Or focus a card and press Alt+← / Alt+→.'],
        anchors: ['team-cards'],
        route: { view: 'team' },
        missing: TEAM_NO_MEMBER,
      },
      {
        id: 'model',
        title: "Pick a member's model",
        what: "A member's Settings tab (and the Adopt / Create form) chooses its model from the models its CLI offers, with the effort when the model has levels; its session runs on it from its next turn. A change made in the session's own header is kept for the member too.",
        todo: ["Open a member's Settings tab.", 'Open Model · effort, pick a model, and Save.'],
        anchors: ['team-model'],
        route: { view: 'team' },
        missing: "Model · effort sits in a member's Settings tab (open a member, then Settings) and in the Adopt / Create form. ",
      },
    ],
  },
  {
    id: 'credits',
    decision: 'D103',
    version: V1_18,
    title: 'Credits: see them, and save them',
    steps: [
      {
        id: 'footer',
        title: 'An amber badge when an account pays from credits',
        what: 'An account past its 5-hour or weekly limit that keeps answering is paid from credits (extra usage). Its line in the usage grid then gets an amber "on credits" badge with what is left of its credit limit, like "€12.40 left of €50". The Inbox (and your phone, if it gets Inbox pushes) tells you once when it starts, and when less than 20 % is left.',
        todo: ['Look at the usage grid at the bottom of the sidebar.', 'Hover an account\'s line for its credits and when its limit resets.'],
        anchors: ['usage'],
        drawer: true,
        missing: 'The usage grid sits at the bottom of the sidebar.',
      },
      {
        id: 'settings',
        title: 'Allowance first, credits last',
        what: 'New sessions and automatic switches always prefer an account with subscription allowance. When an account resets, sessions running on credits move back to it as soon as their turn ends. If no account has allowance, choose here: keep going on credits, or pause new turns until an account resets.',
        todo: ['Open Settings → Accounts.', 'Pick what happens "When every account is out of allowance".'],
        anchors: ['accounts-credits'],
        route: { view: 'settings', section: 'accounts' },
        missing: null,
      },
    ],
  },
  {
    id: 'chip-fold',
    decision: 'D104',
    version: V1_18,
    title: 'One-line session header',
    steps: [
      {
        id: 'toggle',
        title: 'Long chip rows fold to one line — +N more',
        what: "A session's title stays on one line (hover it for the whole title), and when its chips (work, mode, phase, loops, then one per solution in scope) need more than one line they fold to the chips that fit plus +N more. Your choice is remembered per session.",
        todo: ['Press +N more ▾ to see every chip.', 'Press ▴ less to fold them back to one line.'],
        anchors: ['session-chips-toggle'],
        route: { view: 'session' },
        missing: 'When a session has more chips than fit on one line (many solutions in scope), its header shows them folded with a +N more ▾ button under the title; ▴ less folds them back.',
      },
    ],
  },
  // Team (D100) hook: D105, the members' own agents draft their charters (docs/team-removal.md).
  {
    id: 'better-charters',
    decision: 'D105',
    version: V1_18,
    title: 'Charters your members write themselves',
    steps: [
      {
        id: 'draft',
        title: 'Draft better charters',
        what: "Each member's own agent can now propose a specific charter from its session: the feature it owns, what it delivers, how it works today (its rounds and who gives it feedback) and what it never does. A proposal waits in Needs you with a before → after; nothing changes until you accept it.",
        todo: ['Press Draft better charters to ask every member of the team (or one member: ⋯ → Redraft charter).', 'In Needs you, Accept a proposal, Edit… it in the member\'s Settings, or Dismiss it.'],
        anchors: ['team-draft-charters'],
        route: { view: 'team' },
        missing: `${TEAM_NO_MEMBER}Draft better charters then sits in the Team page's header.`,
      },
    ],
  },
  {
    id: 'chats',
    decision: 'D106',
    version: V1_19,
    title: 'Chats',
    steps: [
      {
        id: 'new-chat',
        title: 'Start a chat instead of a session',
        what: 'A chat is a conversation to think and plan in: its agent reads files, searches, browses the web and looks at what you attach, but never edits or runs commands that change things (its CLI stays in plan mode). It runs in its own empty folder, can look at folders you name, and gets its own CHATS section. When you want it built, ⋯ → Continue as session… carries the conversation into a new session.',
        todo: ['Press + New chat on the CHATS header in the sidebar (or ⌘K → New chat).', 'Write your question; add folders to look at if it needs code.', 'In the chat, ⋯ → Continue as session… to start coding.'],
        anchors: ['new-chat'],
        drawer: true,
        missing: 'Start one from ⌘K → New chat, or + New chat on the CHATS header in the sidebar.',
      },
    ],
  },
  // Project memory (D107) hook: its What's-new tour (docs/memory-removal.md).
  {
    id: 'memory',
    decision: 'D107',
    version: V1_20,
    title: 'Project memory',
    steps: [
      {
        id: 'switch',
        title: 'Project memory',
        what: 'Agents can propose durable facts about a project (build commands, gotchas, decisions, where things live). Nothing reaches a session until you approve it; approved entries go to every new or resumed session in that folder.',
        todo: ['Open Memory in the sidebar.'],
        anchors: ['memory'],
        drawer: true,
        missing: 'Memory sits in the sidebar, next to Plans. ',
      },
      {
        id: 'review',
        title: 'Review what agents propose',
        what: "Proposals wait in the review queue of their folder, each linked to the session that made it, and the Inbox tells you when there are some. Approve one as it is, Edit… it first (your edit is what sessions get) or Reject it. You can add, pin, edit and delete entries yourself too.",
        todo: ['Pick a folder.', 'Approve, Edit… or Reject each proposal.', 'Press + Add entry to write one yourself; ☆ pins it first.'],
        anchors: ['memory-queue', 'memory-folder'],
        route: { view: 'memory' },
        missing: 'Open Memory in the sidebar to see this. ',
      },
    ],
  },
  {
    id: 'insights',
    decision: 'D108',
    version: V1_20,
    title: 'Insights',
    steps: [
      {
        id: 'nav',
        title: 'Insights: where the time and tokens went',
        what: 'A page of numbers about your agents: time and tokens per folder, session and model, how close the todo estimates were, how often work came back (reopened todos, Plans sent back, reverted turns), what the todo runs would cost at the prices you set, when each account\'s usage windows fill at the current pace, and routing rules worth trying.',
        todo: ['Click the bar-chart icon in the sidebar (or ⌘K → Insights).', 'Pick a period and narrow it by folder, CLI, model or account.'],
        anchors: ['insights'],
        drawer: true,
        missing: 'Open it from ⌘K → Insights.',
      },
      {
        id: 'filters',
        title: 'Filter, then read the six sections',
        what: 'The filters scope every section. Costs use example prices until you set your own in Settings → Notifications & usage → Prices; suggested routing rules open Model by task pre-filled and change nothing until you save them.',
        todo: ['Pick Last 7 days, 30 days, 90 days or a custom range.', 'Edit the prices in Settings if the cost matters to you.'],
        anchors: ['insights-filters'],
        route: { view: 'insights' },
        missing: null,
      },
    ],
  },
  {
    id: 'ci-loop',
    decision: 'D109',
    version: V1_20,
    title: 'CI back to the session, Merge PR, issues as todos',
    steps: [
      {
        id: 'chip',
        title: "The session's pull request, at a glance",
        what: "When a session's branch has an open pull request, its header shows a chip: CI running, failed, green (or ready to merge) and merged. A failed check sends the end of the failing job's log to the session, which fixes it and pushes; after a few tries (or the same failure twice) Switchboard stops and asks you in the Inbox. Green and approved, the Inbox offers Merge PR: nothing merges without your click.",
        todo: ['Look at the chip next to the session\'s title; click it to open the pull request.', 'In the Inbox, press Merge PR on a "ready to merge" item, then Remove worktree once it is merged.'],
        anchors: ['session-ci-chip'],
        route: { view: 'session' },
        missing: "The chip shows next to a session's title once its branch has an open pull request (CI running, failed, green, merged). Failed checks go back to the session with their log; green and approved PRs get Merge PR in the Inbox.",
      },
      {
        id: 'settings',
        title: 'Tune the loop',
        what: 'Choose whether failures go to the session, how many fixes per pull request, how much of the log is sent, how often pull requests are read, and how Merge PR merges (the repository\'s default, squash, merge or rebase).',
        todo: ['Open Settings → CI & pull requests.', 'Change what you need; it applies from the next read.'],
        anchors: ['settings-ci'],
        route: { view: 'settings', section: 'ci' },
        missing: null,
      },
      {
        id: 'import',
        title: 'Import issues as todos',
        what: "Bring GitHub issues (a repository's open issues, by label or assigned to you) or Jira issues (a project key or JQL, through the Jira connection of Settings → Jira) into a session's todo list, with a link back. Issues imported before are skipped.",
        todo: ['Press Import issues… on the Todos page (or Import… on a session\'s todo strip).', 'Pick the source, Preview, tick the issues and Import.'],
        anchors: ['todos-import', 'todo-import'],
        route: { view: 'todos' },
        missing: null,
      },
    ],
  },
  {
    id: 'move-target',
    decision: 'D110',
    version: V1_21,
    title: 'Choose where a moved session lands',
    steps: [
      {
        id: 'folders',
        title: 'Choose the folders on the other machine',
        what: "Moving a session (or a Team member) to a paired machine no longer assumes its repos sit at the same paths. Choose folders on that machine (its saved folders, a typed path, or Browse its folders); it looks for each repo by its remote and shows ✓ found, ⚠ on another branch / with changes / to be cloned / several to choose from, ✖ blocked. Move is enabled only when every repo is found or will be cloned, and the next move of that folder remembers your choice.",
        todo: ['Open a session that runs on this machine and press Move to <machine> ▸ (or Take over to this machine on a paired one).', 'Press Choose folders… and pick the workspace or code folder on that machine.', 'Check the table, pick a checkout where there are several, then Move.'],
        anchors: ['session-takeover'],
        route: { view: 'session' },
        missing: 'Move to <machine> ▸ sits in the header of a session once a paired machine is online (Settings → Machines). In its dialog, Choose folders… picks where the repos are on that machine.',
      },
    ],
  },
  // Plans (D99) hook: the D99 follow-up's tour, shown only while Plans is available like the Plans tour (src/web/plans/store.ts; docs/plans-removal.md).
  {
    id: 'plans-any',
    decision: 'D99',
    version: V1_22,
    title: 'Plans for anything',
    steps: [
      {
        id: 'target',
        title: 'Any target branch, or none',
        what: 'A plan no longer needs an epic branch. Target dev or main (agents merging straight into it needs your tick in the Start dialog), or leave the target empty for work that is not merged at all: research, docs elsewhere, ops tasks. Such a plan still runs its items in order within its limits, and an item is done when its agent marks it done; the ones you mark ⚑ wait for your Done.',
        todo: ['Press ＋ New plan and leave the target branch empty.', 'Tick the todos, Create plan, then ▶ Start plan.'],
        anchors: ['plans-new'],
        route: { view: 'plans' },
        missing: 'Open Plans in the sidebar. ＋ New plan takes an optional target branch: empty means no merge step.',
      },
    ],
  },
  // Project memory (D107) hook: the scopes follow-up's tour (docs/memory-removal.md).
  {
    id: 'memory-scopes',
    decision: 'D107',
    version: V1_22,
    title: 'Memory for a member, a repo or the folder',
    steps: [
      {
        id: 'scopes',
        title: 'Who an entry is for',
        what: "Every memory entry now has a scope: one Team member, the sessions working in one repository, or everyone in the folder (Workspace; every entry you had). A member's session gets its own entries first, then its repositories', then the folder's, each with its share of the block, so a member's knowledge is never pushed out by the rest. Agents suggest the narrowest scope; you confirm or change it when you approve.",
        todo: ['Pick a scope in the filter to see only those entries.', 'In the review queue, check the scope each proposal suggests and change it before Approve if it is wrong.'],
        anchors: ['memory-kind', 'memory-queue'],
        route: { view: 'memory' },
        missing: 'Open Memory in the sidebar to see this. ',
      },
      {
        id: 'draft',
        title: 'Draft memory from a session',
        what: "A session's ⋯ menu (and a member's) has Draft memory from this session: its own agent reviews its history and proposes its durable facts. Draft memory for all members asks every Team member at once. Nothing is applied: the proposals wait for you here.",
        todo: ['Press Draft memory for all members (with Team on), or a session\'s ⋯ → Draft memory from this session.', 'Review the proposals here when they arrive.'],
        anchors: ['memory-draft-all', 'memory-queue'],
        route: { view: 'memory' },
        missing: "Use a session's ⋯ menu in the sidebar → Draft memory from this session; with Team on, Draft memory for all members sits on this page and in the Team page's header. ",
      },
    ],
  },
  // Team (D100) hook: the sidebar's member rows (D100 follow-up 2026-10-16; docs/team-removal.md).
  {
    id: 'team-sidebar',
    decision: 'D100',
    version: V1_23,
    title: 'Who is working, in the sidebar',
    steps: [
      {
        id: 'members',
        title: 'Each team lists its members',
        what: "Under each team in the sidebar, its members are listed in the team's order: a blue ● while one works (with its current item, like PROJ-14 · 40m), ? when it needs you, ○ idle (and for how long), ⏸ paused, ⌁ offline. Click a member to open it on the Team page with its chat. The ▾ / ▸ in front of a team folds it to one line (\"2 working · 1 idle\"); each team remembers how you left it.",
        todo: ['Look at the member rows under your team.', 'Click a member to open it; fold the team with ▸ when you need the room.'],
        anchors: ['sidebar-team'],
        route: { view: 'team' },
        missing: TEAM_OPEN,
      },
    ],
  },
  // Team (D100) hook: the left column folds to a slim strip (D100 follow-up 2026-10-16; docs/team-removal.md).
  {
    id: 'team-left-column',
    decision: 'D100',
    version: V1_24,
    title: 'More room for the chat',
    steps: [
      {
        id: 'fold',
        title: 'Fold Needs you and Activity away',
        what: "The ‹ at the top of the Team page's left column (or the [ key) folds Needs you and Activity into a slim strip, so the member's chat gets the full width. The strip keeps the needs-you count as an amber badge and shows a dot when there is new activity; a new item makes the badge pulse but never opens the column. Click the strip, the badge or › (or press [ again) to bring it back; the page remembers how you left it.",
        todo: ['Press ‹ at the top of Needs you, or the [ key.', 'Click the strip or its badge to open the column again.'],
        anchors: ['team-left-column'],
        route: { view: 'team' },
        missing: `${TEAM_NO_MEMBER}On a phone the page is one column, with nothing to fold.`,
      },
    ],
  },
  {
    id: 'artifacts-delete',
    decision: 'D111',
    version: V1_25,
    title: 'Delete artifacts from the list',
    steps: [
      {
        id: 'delete',
        title: 'Delete one or several at once',
        what: "Each artifact row has a ⋯ with Delete…, here and in a session's Artifacts tab, also for artifacts whose session is gone. Tick rows (or Select all) to delete several at once; a row on an unreachable machine can't be picked.",
        todo: ["Open a row's ⋯ and choose Delete…, or tick a few rows.", 'Press Delete N and confirm.'],
        anchors: ['artifacts-select', 'artifacts'],
        route: { view: 'artifacts' },
        missing: 'Artifacts sits in the sidebar; its rows get a ⋯ and a checkbox once an agent has saved one.',
      },
    ],
  },
  {
    id: 'turn-status',
    decision: 'D124',
    version: V1_31,
    title: 'Sessions that wait for you',
    steps: [
      {
        id: 'needs-you',
        title: 'Done, or waiting for you?',
        what: "A session whose agent ended its turn with a question for you, or said it is waiting or blocked, now shows amber \"needs you\" with what it asks, in its row and header, with an Inbox item \"Waiting for you\". When Switchboard only read it from the agent's last message, it says \"detected\". Your reply clears it.",
        todo: ['Look for the amber ask under a session in the sidebar.', 'Open the session and reply, or press Not waiting when it is not waiting for you.'],
        anchors: ['sessions'],
        drawer: true,
        missing: 'Start a session: when its agent ends a turn waiting for you, its row and header say so.',
      },
    ],
  },
  {
    id: 'machine-power',
    decision: 'D125',
    version: V1_32,
    title: 'Battery and power draw',
    steps: [
      {
        id: 'footer',
        title: 'Battery, or the estimated draw',
        what: 'Under CPU and RAM: on a laptop its battery (🔋 discharging with the time left, ⚡ charging with the time to full); on a desktop an estimated total in watts (the GPU where it can be read, the CPU from its use, and a fixed baseline). Hover it for the details. A paired machine shows its own next to its name in Settings → Machines and on its sessions\' machine tags.',
        todo: ['Hover the PWR line for the details.', 'Pair another machine to see its battery or draw too.'],
        anchors: ['power'],
        drawer: true,
        missing: 'The power line sits under RAM at the bottom of the sidebar once this machine has a reading.',
      },
      {
        id: 'estimate',
        title: 'Tune the desktop estimate',
        what: "A desktop's draw is an estimate, never a measurement: CPU idle + CPU use × (max − idle) + the rest of the system, plus the GPU where it can be read. Set this machine's numbers here; an empty field keeps its default.",
        todo: ['Open Settings → Machines → Power estimate.', 'Enter the CPU idle and max watts and the rest of the system, then Save.'],
        anchors: ['power-estimate', 'settings-content'],
        route: { view: 'settings', section: 'machines' },
        missing: 'Power estimate is in Settings → Machines.',
      },
    ],
  },
  {
    id: 'processes',
    decision: 'D127',
    version: V1_34,
    title: 'Processes sessions leave running',
    steps: [
      {
        id: 'footer',
        title: 'What sessions left running',
        what: "Builds, test runs and dev servers an agent starts can outlive its turn (a .NET build server, a test host, a vite or dotnet watch). Switchboard tracks them per session: the line under RAM sums their memory while there are any, and each session's right panel lists its own under Processes, with Stop and Keep.",
        todo: ['Click the procs line at the bottom of the sidebar.', "Open a session's right panel to see its Processes."],
        anchors: ['processes-footer'],
        drawer: true,
        missing: 'The procs line sits under RAM at the bottom of the sidebar while sessions have processes running.',
      },
      {
        id: 'settings',
        title: 'Stopped by themselves',
        what: 'A session\'s leftovers stop when it is closed, and once it has been idle for the delay set here (10 min by default; never while it works or waits on a background task). Keep a process to leave it running; an agent can keep a dev server it leaves for you. Sessions also build .NET without build servers that linger.',
        todo: ['Open Settings → Processes.', 'Pick the idle delay, or Keep a process you still need.'],
        anchors: ['processes-settings', 'settings-content'],
        route: { view: 'settings', section: 'processes' },
        missing: 'Processes is in Settings; its list fills while sessions have processes running.',
      },
    ],
  },
  {
    id: 'multi-select-answers',
    decision: 'D128',
    version: V1_35,
    title: 'Pick several answers',
    steps: [
      {
        id: 'choose-any',
        title: 'Choose any',
        what: 'When an agent asks a multi-select question, its card says "Choose any" and its options are checkboxes: tick as many as apply, and tick Other… to add your own words alongside them. The agent gets every choice.',
        todo: ['Tick the options that apply (Space toggles one).', 'Tick Other… to add your own words, then press Send (or Enter).'],
        anchors: ['question-card'],
        route: { view: 'inbox' },
        missing: 'Shown on a question card in the Inbox or the chat once an agent asks a multi-select question.',
      },
    ],
  },
  // D132: Team, Plans and Project memory left Settings → Experimental: always on, no switch.
  {
    id: 'graduated',
    decision: 'D132',
    version: V2_0,
    title: 'Team, Plans and Project memory are always on',
    steps: [
      {
        id: 'nav',
        title: 'No switches any more',
        what: 'Team, Plans and Project memory are no longer experimental: they are on for everyone and Settings → Experimental is gone. Nothing changes until you use them: no session leaves your list until you make it a team member, nothing runs until you start a plan, and no memory reaches a session until you approve an entry. The Jira connection moved to Settings → Jira.',
        todo: ['Find Plans, Team and Memory in the sidebar.', 'Open one when you need it.'],
        anchors: ['plans', 'team', 'memory'],
        drawer: true,
        missing: 'Plans, Team and Memory sit in the sidebar. ',
      },
    ],
  },
  // D131: Switchboard 2 ships the v2 theme; Classic stays one switch away.
  {
    id: 'two-themes',
    decision: 'D131',
    version: V2_0,
    title: 'Two looks: v2 and Classic',
    steps: [
      {
        id: 'theme',
        title: 'Switch to v2 or back',
        what: 'Switchboard 2 comes with a new design, v2, and keeps this one as Classic. Both show the same agents, folders and settings; the choice is kept in this browser (each phone chooses its own).',
        todo: ['Press v2 to try the new design (Classic stays one switch away, in its Settings › Appearance).', 'Or make your choice the default for new browsers.'],
        anchors: ['theme-switch'],
        route: { view: 'settings', section: 'appearance' },
        missing: 'Settings → Appearance has the Theme switch. ',
      },
    ],
  },
  // D131: the v2 theme's own tour, shown once on the first v2 load (src/web/v2/tour/).
  {
    id: V2_WELCOME_ID,
    decision: 'D131',
    version: V2_0,
    title: 'Welcome to Switchboard 2',
    ui: 'v2',
    steps: [
      {
        id: 'home',
        title: 'Home and Needs you',
        what: 'Home shows what needs you, what is working now and what was done today. Needs you is one queue for every question, approval and stop, from every agent and computer: answer right there, with Undo for a few seconds.',
        todo: ['Answer the cards under Needs you (keys 1–9 work on a focused card).', 'Open Needs you for the full queue with its filters.'],
        anchors: ['v2-home-needs', 'v2-needs'],
        v2Route: '/',
        missing: 'Home lists what needs you; the Needs you button shows its count. ',
      },
      {
        id: 'start',
        title: 'The start box',
        what: 'Write what an agent should do and press Start agent; the folder and the computer next to it can be changed first. The chips under it start something else, such as a task, a project or a routine.',
        todo: ['Describe the work in a sentence.', 'Check the folder and the computer, then press Start agent (⌘↩).'],
        anchors: ['v2-start'],
        v2Route: '/',
        missing: 'The start box sits at the top of Home. ',
      },
      {
        id: 'agents',
        title: 'Agents and folders',
        what: 'Every agent, grouped in your folders. List groups them by folder, Chats shows them like a messenger, Board sorts them by status.',
        todo: ['Switch between List, Chats and Board.', 'Show or hide the folder tree with ⌘\\.'],
        anchors: ['v2-agents-view', 'v2-nav-agents', 'v2-tab-agents'],
        v2Route: '/agents',
        missing: 'Open Agents to see every agent in its folder. ',
      },
      {
        id: 'agent',
        title: 'One agent',
        what: 'An agent is its chat, the changes it made, its results and its helpers. The side panel (⌘.) holds its changes, its files and its helpers; its details (computer, usage, routines) are behind the ⓘ at the end of the panel’s tabs. Each reply has a ⋯ menu: copy it, save it as a result, add it to tasks or undo from there.',
        todo: ['Press ⌘. to show or hide the side panel.', 'Hover a reply and open its ⋯ menu.'],
        anchors: ['v2-agent-details'],
        v2Route: 'agent',
        missing: 'Start an agent from Home to see its view. ',
      },
      {
        id: 'projects-crews',
        title: 'Projects and Crews',
        what: 'Projects split a bigger piece of work into steps that agents run in order; Crews are standing teams of agents (teammates) with roles. Both are always on now: Settings › Experimental is gone and the Jira connection is under Settings › Advanced › Jira.',
        todo: ['Open Projects to plan work in steps.', 'Open Crews to give agents roles and a lead.'],
        anchors: ['v2-nav-projects', 'v2-tab-more'],
        v2Route: '/projects',
        missing: 'Projects and Crews are in the rail (on a phone: under More). ',
      },
      {
        id: 'appearance',
        title: 'Prefer the old look?',
        what: 'Settings › Appearance switches this browser back to Classic, the design of Switchboard 1, at once and without a reload. Everything stays where it is; you can come back any time.',
        todo: ['Choose v2 or Classic for this browser.', 'Make your choice the default for new browsers if you like.'],
        anchors: ['v2-theme'],
        v2Route: '/settings/appearance',
        missing: 'Settings › Appearance has the Theme switch. ',
      },
    ],
  },
  // D134: Insights → Usage ("Where your usage went"); in classic (v2 runs only its welcome tour).
  {
    id: 'usage-breakdown',
    decision: 'D134',
    version: V2_1,
    title: 'Where your usage went',
    steps: [
      {
        id: 'section',
        title: 'Which sessions used your limits',
        what: 'Insights now ranks the sessions by the tokens they used in each account’s current 5-hour or weekly window (or today, or the last 7 days), with their share, cache reads, replies, models and cost. Subagents and workflow agents count towards their session. The share is of the tokens Switchboard recorded, not of the limit itself.',
        todo: ['Pick the period and, if you like, one account.', 'Group by folder, model, account or kind to see it another way.'],
        anchors: ['insights-usage'],
        route: { view: 'insights' },
        missing: 'Open Insights (the bar-chart icon) and scroll to Where your usage went. ',
      },
    ],
  },
  // Project memory (D107) hook: D135's tour (docs/memory-removal.md); in classic (v2 runs only its welcome tour).
  {
    id: 'memory-changes',
    decision: 'D135',
    version: V2_2,
    title: 'Agents propose changes to memory',
    steps: [
      {
        id: 'review',
        title: 'Edits and removals, reviewed like proposals',
        what: 'An agent that finds an approved entry wrong or outdated now proposes an edit or its removal, with a reason, instead of adding a contradicting entry. An edit shows the entry now and as proposed side by side; approving replaces it (same entry), approving a removal deletes it, rejecting leaves it as it is. Nothing changes until you approve.',
        todo: ['Open the Memory page when a proposal waits.', 'Compare, then Approve, Edit… or Reject.'],
        anchors: ['memory-queue'],
        route: { view: 'memory' },
        missing: 'Open Memory (the book icon) to see the proposals. ',
      },
    ],
  },
  // Project memory (D107) hook: D136's tour (docs/memory-removal.md); in classic (v2 runs only its welcome tour).
  {
    id: 'memory-checks',
    decision: 'D136',
    version: V2_3,
    title: 'Notes are checked for you',
    steps: [
      {
        id: 'check',
        title: 'Stored notes stay true',
        what: 'Switchboard now checks project memory by itself. A new proposal is compared with the approved notes, and a duplicate or a contradiction shows on its card ("Approve and remove the old note" does both at once). Once a week, a short read-only check per folder verifies the notes against the code: a note that is no longer true is removed (Restore brings it back for 30 days), an edit waits for your review. No session opens; the cost shows in Insights › Usage as "Memory check".',
        todo: ['Open Memory to see when the folder was last checked.', 'Use Check now, or switch it off in Settings › Project memory.'],
        anchors: ['memory-check'],
        route: { view: 'memory' },
        missing: 'Open Memory (the book icon) to see the last check. ',
      },
    ],
  },
  // D137: the archive (docs/cleanup.md → The archive); in classic (v2 runs only its welcome tour).
  {
    id: 'session-archive',
    decision: 'D137',
    version: V2_3,
    title: 'Archived sessions go by themselves',
    steps: [
      {
        id: 'period',
        title: 'Archive instead of delete',
        what: 'Close is now Archive. An archived session stays in History, where Restore brings it back, and is deleted by itself after 14 days, quietly, with its worktree when nothing in it would be lost. Pinned sessions, Team members, plan sessions and sessions with an active loop are kept. Sessions archived before this version count from today, and changing the period never deletes anything at once. Your other paired computers’ archived sessions are listed too, with their own countdown, and Restore works on them.',
        todo: ['Pick the period (or Never) in Settings → Sessions & worktrees.', 'See each archived session’s countdown in History.'],
        anchors: ['setting-archive'],
        route: { view: 'settings', section: 'sessions' },
        missing: 'Settings → Sessions & worktrees has Delete archived sessions after. ',
      },
    ],
  },
  // D138: choosing the account overall and per plan (docs/accounts.md → Choosing the account); in classic (v2 runs only its welcome tour).
  {
    id: 'account-choice',
    decision: 'D138',
    version: V2_4,
    title: 'Choose the account',
    steps: [
      {
        id: 'overall',
        title: 'One account for every session',
        what: 'Pick the account sessions run on, per CLI: new sessions start on it and running ones move to it now (the same conversation; a running turn is interrupted and picked up again). Pinned sessions, and plans with their own account, keep theirs. If it runs out, automatic switching takes over and the chat says why; new sessions prefer it again once it has allowance. It replaces "New sessions start on: a fixed account". In the v2 theme it is in the usage pill.',
        todo: ['Pick an account (or Automatic) under Account for sessions.', 'Give a plan its own account when you start it, or in its limits.'],
        anchors: ['accounts-choice'],
        route: { view: 'settings', section: 'accounts' },
        missing: 'Settings → Accounts has Account for sessions once a CLI has a second account. ',
      },
    ],
  },
  // D131 · the redrawn v2 Project graph (docs/v2.md → Projects: the Graph view): a v2 tour, since the classic plan graph is unchanged.
  {
    id: 'project-graph',
    decision: 'D131',
    version: V2_4_2,
    title: 'The Project graph, redrawn',
    ui: 'v2',
    steps: [
      {
        id: 'graph',
        title: 'A project as a living graph',
        what: 'A project’s Graph now shows its steps by repository, each with a progress ring, arrows that move into the steps being worked on, and the critical path: the longest chain still to do. Hover a step to light up what it waits on and what waits on it. A minimap appears when the project does not fit. On a phone you can choose Graph too: pinch or double-tap to zoom, and long-press a step for its menu. Full screen shows it on the whole screen, live, and ⋯ › Open in a new window puts it on a second monitor.',
        todo: ['Open a project and choose Graph.', 'Turn Critical path on or off; zoom with + / −, ⌘-scroll or a pinch.'],
        anchors: ['v2-project-graph', 'v2-nav-projects', 'v2-tab-more'],
        v2Route: '/projects',
        missing: 'Open a project in Projects and choose Graph to see it. ',
      },
    ],
  },
  // The Project graph in full screen (docs/v2.md → Projects: the Graph view): its own tour, since a
  // tour already seen never opens again (the project-graph tour's version cannot bring it back).
  {
    id: 'project-graph-fullscreen',
    decision: 'D131',
    version: V2_4_3,
    title: 'The Project graph in full screen',
    ui: 'v2',
    steps: [
      {
        id: 'fullscreen',
        title: 'Watch a project on the whole screen',
        what: 'Full screen shows a project’s graph on the whole screen and keeps it live: it fits itself as the window or the project changes, and Follow keeps the steps being worked on in view. Esc leaves. ⋯ › Open in a new window gives it a window of its own, for a second monitor.',
        todo: ['Open a project, choose Graph and press Full screen.', 'Zoom or drag to look closer; Fit brings the whole project back.'],
        anchors: ['v2-graph-fullscreen', 'v2-project-graph', 'v2-nav-projects', 'v2-tab-more'],
        v2Route: '/projects',
        missing: 'Open a project in Projects, choose Graph, then Full screen. ',
      },
    ],
  },
  // D140: update Switchboard remotely (docs/updates.md → Remote updates): a v2 tour on Settings › Computers.
  {
    id: 'remote-update',
    decision: 'D140',
    version: V2_4_3,
    title: 'Update your other computers from here',
    ui: 'v2',
    steps: [
      {
        id: 'computers',
        title: 'Update a paired computer remotely',
        what: 'Each paired computer’s card in Settings › Computers now shows its Switchboard version and, when a newer release is out, Update. You confirm first, then follow it: downloading, checking, installing, restarting, and the new version once it reconnects. The same works from your phone, and the phone’s Settings › Advanced › Updates updates the computer it is paired with. A computer that runs from a git checkout or is started by hand says it has to be updated there.',
        todo: ['Open Settings › Computers and look at a paired computer’s card.', 'Press Update when a newer version is available, or Check for updates.'],
        anchors: ['v2-computer-update'],
        v2Route: '/settings/computers',
        missing: 'Pair another computer in Settings › Computers to see its version and Update. ',
      },
    ],
  },
  // D16 in the v2 theme (docs/v2.md → + New: From a terminal): classic had it in History and the
  // New-session form; v2 gets it in + New, ⌘K and the Agents page.
  {
    id: 'bring-in-terminal',
    decision: 'D16',
    version: V2_4_4,
    title: 'Bring in a terminal conversation',
    ui: 'v2',
    steps: [
      {
        id: 'bring-in',
        title: 'Continue a terminal conversation here',
        what: 'A Claude Code conversation you had only in a terminal can continue in Switchboard as the same conversation: + New › From a terminal lists this computer’s conversations that are not in Switchboard yet, newest first, with a search by folder, first message, name or id. Pick one, give it a name if you like, choose the folder it goes into and press Continue in Switchboard: its history shows in the chat and the agent waits for you. If a terminal may still have it open, you are asked first.',
        todo: ['Press + New and choose From a terminal.', 'Search for the conversation, pick it and press Continue in Switchboard.'],
        anchors: ['v2-tree-bring-in', 'v2-new'],
        v2Route: '/agents',
        missing: 'Press + New and choose From a terminal to see your terminal conversations. ',
      },
    ],
  },
  // Fixes after 2.0 (2.4.4): pin a crew to the v2 rail (docs/v2.md → Shell; docs/sidebar.md → Pinned crews).
  {
    id: 'crews-pin',
    decision: 'D131',
    version: V2_4_4,
    title: 'Pin a crew to the sidebar',
    ui: 'v2',
    steps: [
      {
        id: 'pin',
        title: 'Your crews, one click away',
        what: 'A crew’s ⋯ menu now has Pin to sidebar: the crew shows under Pinned in the left rail with how many of its teammates are working and how many need you. Its arrow opens the list of its teammates; click one to open its agent, or the crew to open its page. Pinned crews follow you to the computers you share the sidebar with. The teammate cards on a crew page are smaller too, and a long job description scrolls inside its card.',
        todo: ['Open a crew, press ⋯ and choose Pin to sidebar.', 'Press the arrow next to the pinned crew to see its teammates.'],
        anchors: ['v2-rail-pins', 'v2-nav-crews', 'v2-tab-more'],
        v2Route: '/crews',
        missing: 'Open Crews and pin a crew from its ⋯ menu. ',
      },
    ],
  },
  // D142: a computer that can't switch accounts (docs/accounts.md → One account here, more on a paired machine): a v2 tour on Advanced › Accounts.
  {
    id: 'account-hint',
    decision: 'D142',
    version: V2_4_7,
    title: 'Add an account another computer has',
    ui: 'v2',
    steps: [
      {
        id: 'hint',
        title: 'One account here, more on a paired computer',
        what: 'A computer with only one account signed in for Claude Code can’t switch when that account runs out. When a paired computer has another one signed in, Needs you says so on every computer ("Marcins-PC can’t switch Claude Code accounts"), and so does Settings › Advanced › Accounts: every option on that computer. Add it there opens that computer’s accounts with the name filled in: add it, sign in on that computer, and its agents switch from then on. Sign-ins never travel between computers.',
        todo: ['Press Add it there on the item in Needs you, or Add it here under the accounts.', 'Add the account, then sign in to it on that computer.'],
        anchors: ['account-hint', 'accounts-list'],
        v2Route: '/settings/advanced/accounts',
        missing: 'This shows when a computer has one Claude Code account signed in and a paired computer has another. ',
      },
    ],
  },
  // Fixes after 2.0 (2.4.7): the v2 Model and Effort pickers replace Smart / Fast and Thinking depth
  // (docs/v2.md → Model and effort; docs/design/v2-decisions.md → Model and effort instead of Smart / Fast).
  {
    id: 'v2-model-effort',
    decision: 'D131',
    version: V2_4_7,
    title: 'Choose the model and effort',
    ui: 'v2',
    steps: [
      {
        id: 'model',
        title: 'The engine’s own models and effort levels',
        what: 'Smart / Fast and Thinking depth are gone: Home’s start box, + New and an agent’s How it works now list the AI engine’s own models by their names (Opus 5.5, Sonnet 5, GPT-5.5 Codex, …) with Default (the CLI’s) first, and the chosen model’s effort levels as the engine names them (low, medium, high, xhigh, max). A model without effort levels says so instead. A new agent starts on your last choice for that engine; agents you started with Smart or Fast keep their model.',
        todo: ['Pick a model next to the folder on Home, or in + New.', 'Change a running agent’s model or effort under Details › How it works.'],
        anchors: ['v2-start-model', 'v2-new'],
        v2Route: '/',
        missing: 'Press + New: Model and Effort are under the message. ',
      },
    ],
  },
  // D145: merged worktrees clean up after themselves (docs/cleanup.md → Automatic clean-up of merged worktrees (D145)).
  {
    id: 'auto-clean-worktrees',
    decision: 'D145',
    version: V2_4_8,
    title: 'Merged worktrees clean up after themselves',
    ui: 'v2',
    steps: [
      {
        id: 'auto-clean',
        title: 'Agents clean up their merged worktrees',
        what: 'Once an agent’s work is merged into its base (or its pull request is merged), its separate copy of the code goes by itself: the worktree folder, its local branch and, when the agent pushed it, the branch on the remote. Also the copies agents make themselves, such as Claude Code’s .claude/worktrees. Nothing goes while the agent works, or with changes that are not committed or pushed, or an app still running in it; those stay for Clean-up. The agent’s chat says what was removed. Turn it off, or keep remote branches, here.',
        todo: ['Open Settings › Advanced › Agents & separate copies.', 'Leave Clean up merged worktrees automatically on, or turn it off.'],
        anchors: ['setting-auto-clean'],
        v2Route: '/settings/advanced/sessions',
        missing: 'Open Settings › Advanced › Agents & separate copies to see the clean-up switch. ',
      },
    ],
  },
  // D147: a task's "took" is its agent's working time (docs/todos.md → Actual vs. estimate): a v2 tour on Tasks.
  {
    id: 'working-time',
    decision: 'D147',
    version: V2_4_11,
    title: 'How long the agent really worked',
    ui: 'v2',
    steps: [
      {
        id: 'took',
        title: 'Took: the time the agent worked',
        what: 'A finished task’s “took” now counts only the time its agent was working on it: the clock stops while the agent waits for you (a question, a permission, a turn that ended with a question), waits for a wake-up it scheduled, or sits idle, and an agent working on several tasks at once splits its time between them. The time from start to finish is still there as “open”: est ~45m · took 12m (open 51h). A task in progress shows the time worked so far. Tasks finished before this show their open time only and are left out of the agents’ estimate feedback, which now comes per size: small, medium and large estimates.',
        todo: ['Open Tasks and look at a task in progress or a finished one: the time worked, then open.', 'Below Done, the estimates’ accuracy now uses the working time.'],
        anchors: ['v2-tasks-accuracy', 'v2-todo-estimate', 'v2-nav-tasks', 'v2-tab-more'],
        v2Route: '/tasks',
        missing: 'Finish a task in Tasks to see how long its agent worked on it. ',
      },
    ],
  },
  // D150: done projects in their own section; the Start dialog picks where the steps' folder goes (docs/plans.md → The Projects list).
  {
    id: 'projects-done',
    decision: 'D150',
    version: V2_4_14,
    title: 'Done projects tidied away; pick where the steps go',
    ui: 'v2',
    steps: [
      {
        id: 'done',
        title: 'Done projects in their own section',
        what: 'Finished and cancelled projects now leave the list and wait in Done below the others, newest finished first. It starts closed; open it with a click and this browser remembers it. A cancelled one says Cancelled on its card. When you start a project, In folder now picks the folder in Agents its steps’ folder goes into, any level deep; it starts as the project’s own agent’s folder, as before.',
        todo: ['Open Projects and click Done to see the finished ones.', 'Start a project and pick In folder.'],
        anchors: ['v2-projects-done', 'v2-nav-projects', 'v2-tab-more'],
        v2Route: '/projects',
        missing: 'Finish or cancel a project to see the Done section on Projects. ',
      },
    ],
  },
  // 2.4.16: folders move into other folders in v2's Agents tree (docs/v2.md → Agents › folders; the classic sidebar already could, D58).
  {
    id: 'v2-move-folders',
    decision: 'D131',
    version: V2_4_16,
    title: 'Move folders into other folders',
    ui: 'v2',
    steps: [
      {
        id: 'move-folder',
        title: 'Folders move, with everything in them',
        what: 'Drag a folder onto another folder in Agents to make it a subfolder there, or onto Folders to bring it back to the top level. Its agents and subfolders go with it. Without a mouse, a folder’s ⋯ › Move to… (or M) picks the place from the tree; on a phone, open the folder and tap Move to…. A folder can’t go inside itself or its own subfolders, and folders nest up to 5 levels: those places say why. Paired computers that share the layout follow.',
        todo: ['Drag a folder onto another folder.', 'Or open a folder’s ⋯ › Move to….'],
        anchors: ['v2-tree-folders', 'v2-nav-agents', 'v2-tab-agents'],
        v2Route: '/agents',
        missing: 'Open Agents and make a folder with + next to Folders to try it. ',
      },
    ],
  },
  // D152: a complete move from one computer to another (docs/peers.md → A complete move (D152), docs/team.md → Moving a whole crew).
  {
    id: 'complete-move',
    decision: 'D152',
    version: V2_4_21,
    title: 'Move everything to another computer in one go',
    ui: 'v2',
    steps: [
      {
        id: 'works-in',
        title: 'Which repos an agent works in',
        what: 'An agent’s Details now say which repos it works in, with their paths and branches: the ones picked when it started, its separate copies, the repos of the files it edited, and the repos it only read files in or ran commands in, the busiest first, each marked with what it did there (edited, commands, read). A workspace agent’s move carries all of them, not only the ones it was started with; untick one in the move dialog to leave it out.',
        todo: ['Open an agent and look at Works in at the top of its Details.'],
        anchors: ['v2-agent-works-in', 'v2-agent-details'],
        v2Route: '/agents',
        missing: 'Open an agent in Agents and press the ⓘ (Details) in its side panel to see Works in. ',
      },
      {
        id: 'move',
        title: 'Move to computer: one dialog for all of it',
        what: 'When the workspace isn’t on the other computer, Move to computer… creates it where you say: pick a folder there and type the new folder’s name (or paste a full path); the final path shows before you move. Each repo is used from a folder that is there, or cloned. The workspace’s own files (AGENTS.md, docs, .claude settings) are listed to copy over the paired link; files that look like they hold secrets are marked and copied only if you tick them and confirm, and a different file there is never overwritten. A repo’s worktrees are listed under it: the agent’s own worktrees travel only when their branch is on the remote and not merged (the others are shown as skipped, with a warning when they hold uncommitted changes). When a checkout there has uncommitted changes, the dialog lists them and offers Stash them on (that computer): they are stashed there only after you tick it, and the stash is kept for you to restore. Repos the agent works in outside its workspace folder have their own section, Outside the workspace: use the checkout that is there, clone it into a folder you pick, or leave it out; a carried one stays reachable for the agent after the move. Where it runs on (that computer) lets a workspace agent continue there as an agent of one of the repos it carries, with no workspace needed there.',
        todo: ['Open an agent’s ⋯ › Move to computer….', 'Under Workspace, choose Create a new folder, pick where, then Create it here.', 'Tick the files to copy, then Move.'],
        anchors: ['v2-agent-details'],
        v2Route: '/agents',
        missing: 'Pair another computer (Settings › Computers), then open an agent’s ⋯ › Move to computer…. ',
      },
      {
        id: 'crew',
        title: 'Move a whole crew',
        what: 'A crew’s ⋯ › Move crew to computer… checks every teammate first and shows all the blockers together, each with its own plan (workspace, repos, files; a choice for a shared workspace or repo applies to the teammates that share it). Then they move one by one; if one fails, the rest stay and the ones that moved stay moved, and the dialog says who moved and who did not.',
        todo: ['Open a crew and its ⋯ menu.', 'Choose Move crew to computer… and pick the computer.'],
        anchors: ['v2-crew-menu', 'v2-nav-crews', 'v2-tab-more'],
        v2Route: '/crews',
        missing: 'Make a crew with teammates and pair another computer to move it. ',
      },
    ],
  },
  // D154: a move's status after its dialog closed (docs/peers.md → Following a move (D154), docs/v2.md → Moves).
  {
    id: 'move-status',
    decision: 'D154',
    version: V2_4_23,
    title: 'Follow a move after closing its window',
    ui: 'v2',
    steps: [
      {
        id: 'home-moves',
        title: 'Moves on Home',
        what: 'Home has a Moves card while agents move between your computers: the running moves with the step they are at, and the ones that finished in the last day, done or failed with what happened. Click one to open its move window again (from any tab, after a reload, on your phone); × dismisses a finished one.',
        todo: ['Start a move, then Hide its window.', 'Find it under Moves on Home and click it.'],
        anchors: ['v2-home-moves', 'v2-nav-home'],
        v2Route: '/',
        missing: 'The Moves card shows on Home while a move runs or after one finished. Move an agent to another computer (its ⋯ › Move to computer…) to see it. ',
      },
      {
        id: 'badge',
        title: 'Moving to… on the agent and the crew',
        what: 'While an agent moves, its page, its row in Agents, its teammate card and its crew show “Moving to (computer)… (step)”. Click it to open the move window with its steps; a failed move has Try again there, with the choices you made last time.',
        todo: ['Click a “Moving to…” badge.'],
        anchors: ['v2-move-badge'],
        missing: 'The badge shows while an agent moves to another computer. ',
      },
      {
        id: 'needs-you',
        title: 'A failed move waits in Needs you',
        what: 'When a move fails, Needs you says why, at which step, what was undone or left behind and where a stash was kept, with Try again (the move window, pre-filled) and Dismiss. It goes by itself once a later move of the same agent succeeds.',
        todo: ['Open Needs you after a failed move.', 'Try again, or Dismiss.'],
        anchors: ['v2-home-needs', 'v2-needs'],
        v2Route: '/',
        missing: null,
      },
    ],
  },
  // D155: a chat moves to a paired computer (docs/chats.md → Moving a chat to another computer, docs/peers.md → Moving a chat (D155)).
  {
    id: 'chat-move',
    decision: 'D155',
    version: V2_4_23,
    title: 'Move a chat to another computer',
    ui: 'v2',
    steps: [
      {
        id: 'move-chat',
        title: 'Chats move too',
        what: 'A chat’s ⋯ › Move to computer… carries it to a paired computer: the conversation continues there, still a chat in plan mode, with its attachments, its scratch files, its saved artifacts and its tasks. For each folder it looks at you choose a folder on that computer (a matching one is suggested, by the code project’s remote or the same name) or leave it out; the choices are remembered for next time. The chat here ends as moved to that computer.',
        todo: ['Open a chat and its ⋯ menu.', 'Choose Move to computer…, check the folders it looks at, then Move.'],
        anchors: ['v2-agent-menu', 'v2-nav-agents', 'v2-tab-agents'],
        v2Route: '/agents',
        missing: 'Pair another computer (Settings › Computers), then open a chat’s ⋯ › Move to computer…. ',
      },
    ],
  },
  // D156: cleaning up the computer an agent left (docs/peers.md → Cleaning up the source after a move (D156)).
  {
    id: 'move-cleanup',
    decision: 'D156',
    version: V2_4_25,
    title: 'Clean up the computer an agent left',
    ui: 'v2',
    steps: [
      {
        id: 'checkbox',
        title: 'Clean up after a successful move',
        what: 'The Move dialog (an agent’s, a teammate’s, a whole crew’s) has “Clean up on (computer) after a successful move”, off by default and remembered on this computer. Only after the move succeeded, it archives the old agent (still in Archived with its history), removes the worktrees that moved and are unchanged since (their branch only when the remote has it) and the old copy of the conversation. Main checkouts, repos and workspace files are never touched. The result lists what was removed and what is left for you to remove by hand, with the paths and why.',
        todo: ['Open an agent’s ⋯ › Move to computer….', 'Tick Clean up on (this computer) after a successful move, then Move.'],
        anchors: ['v2-agent-menu', 'v2-nav-agents', 'v2-tab-agents'],
        v2Route: '/agents',
        missing: 'Pair another computer (Settings › Computers), then open an agent’s ⋯ › Move to computer…. ',
      },
      {
        id: 'already-moved',
        title: 'Agents moved before',
        what: 'An agent that already moved away has Clean up on this computer… on its page and in Archived: it shows what it would remove and the list of what stays, and cleans up only after you confirm.',
        todo: ['Open Agents › Archived.', 'Press Clean up on this computer… on a moved agent.'],
        anchors: ['v2-moved-cleanup', 'v2-nav-agents', 'v2-tab-agents'],
        v2Route: '/agents',
        missing: 'This shows on an agent that moved to another computer. ',
      },
    ],
  },
  // D158: a move that carries only the conversation (docs/peers.md → Conversation only (D158)).
  {
    id: 'conversation-only-move',
    decision: 'D158',
    version: V2_4_30,
    title: 'Move only the conversation',
    ui: 'v2',
    steps: [
      {
        id: 'tick',
        title: 'Conversation only',
        what: 'The Move dialog (an agent’s, a teammate’s, a whole crew’s) has “Conversation only (keep the files as they are on (computer))”. Ticked, only the chat, its settings, tasks and routines move: nothing is committed, pushed, checked out or compared, and the agent continues on whatever the other computer has checked out (for example its master). Uncommitted or unpushed work stays on this computer and is listed in the dialog; nothing is deleted.',
        todo: ['Open an agent’s ⋯ › Move to computer….', 'Tick Conversation only, check where it continues, then Move.'],
        anchors: ['v2-move-conversation-only', 'v2-agent-menu', 'v2-nav-agents', 'v2-tab-agents'],
        v2Route: '/agents',
        missing: 'Pair another computer (Settings › Computers), then open an agent’s ⋯ › Move to computer…. ',
      },
    ],
  },
  // D161: a project pinned to the sidebar with its status, and the Projects item's pulse (docs/sidebar.md → Pinned projects (D161)).
  {
    id: 'pinned-projects',
    decision: 'D161',
    version: V2_4_34,
    title: 'Pin a project to the sidebar',
    ui: 'v2',
    steps: [
      {
        id: 'pin',
        title: 'Pin to sidebar',
        what: 'A project’s ⋯ menu (on its card in Projects, or on its page) has Pin to sidebar. The pinned project sits in the sidebar’s Pinned list with its status: working with its steps done (3/7), the steps that need you in amber, Paused or Draft. Unpin from the same menu.',
        todo: ['Open Projects, then a project’s ⋯ › Pin to sidebar.'],
        anchors: ['v2-project-card-menu', 'v2-project-pin', 'v2-nav-projects', 'v2-tab-more'],
        v2Route: '/projects',
        missing: 'Make a project first (Projects › New project), then pin it from its ⋯ menu.',
      },
      {
        id: 'row',
        title: 'Its status in the sidebar',
        what: 'The pinned project’s row opens it. While any project works, the Projects item in the sidebar shows a live dot.',
        todo: ['Look at the Pinned list and the Projects item.'],
        anchors: ['v2-pin-project', 'v2-rail-pins', 'v2-nav-projects'],
        v2Route: '/projects',
        missing: 'Pin a project first: its row then shows here.',
      },
    ],
  },
  // D162: every paired computer's CPU and memory in the status pill's popover (docs/peers.md → A paired computer's CPU and RAM).
  {
    id: 'peer-computer-stats',
    decision: 'D162',
    version: V2_4_34,
    title: 'CPU and memory of every computer',
    ui: 'v2',
    steps: [
      {
        id: 'stats',
        title: 'Every computer’s CPU and memory',
        what: 'The status pill’s Computers list now shows each paired computer’s CPU and memory too (“Online · CPU 23% · RAM 18.2/32 GB”), updated about every 10 seconds while it is online. A computer on an older Switchboard shows only Online until it is updated.',
        todo: ['Click the status pill and look at Computers.'],
        anchors: ['v2-pill-peer', 'v2-status-pill', 'v2-tab-more'],
        v2Route: '/',
        missing: 'Pair a computer first (Settings › Computers): its row then shows here.',
      },
    ],
  },
  {
    id: 'mcp-sign-in',
    decision: 'D163',
    version: V2_4_34,
    title: 'Sign in to MCP servers where it happens',
    ui: 'v2',
    steps: [
      {
        id: 'notice',
        title: 'An MCP server needs you to sign in',
        what: 'When an agent’s MCP server needs a new sign-in, the agent shows it above the composer, with a Sign in item in Needs you. Sign in opens the sign-in in your browser; when it is done, every running agent that needs the server reconnects it by itself, without a restart. A claude.ai connector is signed in on claude.ai: open it from the notice, then Reconnect.',
        todo: ['Open an agent whose MCP server needs a sign-in, and use Sign in.'],
        anchors: ['v2-mcp-signin', 'v2-agent-menu', 'v2-tab-more'],
        v2Route: '/agents',
        missing: 'No agent needs an MCP sign-in right now: the notice shows in the agent when one does.',
      },
    ],
  },
  {
    id: 'user-profiles',
    decision: 'D165',
    version: V2_4_38,
    title: 'Profiles: one Switchboard, many people',
    ui: 'v2',
    steps: [
      {
        id: 'switcher',
        title: 'Switch profile',
        what: 'Each agent belongs to a profile. This browser works in one profile at a time and sees only its agents, projects, crews, tasks, folders and notifications. Pick another profile here (a profile with a password asks for it); Manage profiles adds, renames and deletes them.',
        todo: ['Open the profile menu at the top of the sidebar.'],
        anchors: ['v2-profile-switcher'],
        v2Route: '/agents',
        missing: 'The profile menu is at the top of the sidebar.',
      },
    ],
  },
  {
    id: 'to-review',
    decision: 'D166',
    version: V2_4_40,
    title: 'To review: finished is unread until you look',
    ui: 'v2',
    steps: [
      {
        id: 'strip',
        title: 'Changed files wait for your review',
        what: 'When an agent finishes a turn that changed files, it reads To review (green), not Done, and Needs you gets a green card. Open changes shows the diff; Mark reviewed, or simply replying to the agent, marks it read.',
        todo: ['Open an agent that changed files, or a green "To review" card in Needs you.'],
        anchors: ['v2-agent-review'],
        v2Route: '/agents',
        missing: 'An agent that finished a turn with changed files shows a green "To review" strip above its message box.',
      },
    ],
  },
  {
    id: 'self-correcting-estimates',
    decision: 'D167',
    version: V2_4_40,
    title: 'Estimates that correct themselves',
    ui: 'v2',
    steps: [
      {
        id: 'time-left',
        title: 'The likely time left',
        what: 'Switchboard learns how the agents’ estimates turn out from the work they finish, and corrects them by itself: a project’s time left is the likely time, with the agents’ own estimate and your reviews beside it, and a task card shows “likely ~12m (est 1h 30m)”. The more you work, the closer it gets; Insights shows how accurate the corrected estimates were.',
        todo: ['Look at a project’s time left on the Projects page.'],
        anchors: ['v2-project-time-left', 'v2-nav-projects', 'v2-tab-more'],
        v2Route: '/projects',
        missing: 'No project has time left right now: the likely time shows on a running project.',
      },
    ],
  },
  {
    id: 'backup-restore',
    decision: 'D168',
    version: V2_4_43,
    title: 'Back up everything, restore on another computer',
    ui: 'v2',
    steps: [
      {
        id: 'backup',
        title: 'One encrypted file with everything',
        what: 'Settings → Backup puts everything this Switchboard has (agents and their conversations, folders, projects, crews, tasks, artifacts, settings, accounts and the keychain values it keeps) into one file encrypted with your passphrase, now or every day. Restore it on a new computer: map the folders that are elsewhere there, and every agent continues where it was.',
        todo: ['Open Settings → Backup and make a backup.'],
        anchors: ['v2-backup-now', 'v2-nav-settings'],
        v2Route: '/settings/backup',
        missing: 'Settings → Backup: Back up now, Automatic backups and Restore a backup.',
      },
    ],
  },
  {
    id: 'folder-bound-profile',
    decision: 'D169',
    version: V2_4_43,
    title: 'A folder only one profile uses',
    ui: 'v2',
    steps: [
      {
        id: 'bind',
        title: 'Bind a folder to a profile',
        what: 'In Settings → Advanced → Folders, Bind to profile… keeps a folder for one profile: the other profiles don’t see it and can’t start agents in it, on this computer and from your paired one. Agents of other profiles already working there move to it first (the dialog lists them). With a password, binding and unbinding ask for it.',
        todo: ['Open Settings → Advanced → Folders and bind a folder to a profile.'],
        anchors: ['v2-folder-bind', 'v2-nav-settings'],
        v2Route: '/settings/advanced/workspace',
        missing: 'Settings → Advanced → Folders: each saved folder has Bind to profile….',
      },
    ],
  },
  {
    id: 'terminals',
    decision: 'D170',
    version: V2_4_44,
    title: 'Terminals on this computer and your paired one',
    ui: 'v2',
    steps: [
      {
        id: 'open',
        title: 'Open a terminal',
        what: 'The Terminals page (and ＋ New → New terminal) opens a real terminal (PowerShell, cmd, bash, zsh…) on this computer or on your paired one, in a folder you pick, right in Switchboard, and on your paired phone too, with a key bar for Esc, Tab, Ctrl and the arrows. It keeps running when you leave the page; Close ends it and everything it started.',
        todo: ['Open the Terminals page and start a terminal.'],
        anchors: ['v2-terminals-new', 'v2-tab-more'],
        v2Route: '/terminals',
        missing: 'Terminals: from the command palette (Ctrl+K → Terminals) or ＋ New → New terminal.',
      },
    ],
  },
  // D171: an agent's conversation as the interactive claude in a terminal (docs/terminals.md → CLI mode).
  {
    id: 'cli-mode',
    decision: 'D171',
    version: V2_4_44,
    title: 'An agent in the native Claude Code CLI',
    ui: 'v2',
    steps: [
      {
        id: 'cli-tab',
        title: 'The CLI tab',
        what: 'A Claude Code agent’s page has a CLI tab next to Chat. Opening it switches the agent to CLI mode: the same conversation runs as the interactive claude, its own terminal screen, on the agent’s computer (and on your paired phone). If a turn is running, wait for it or stop it first. Chat keeps following it, and its questions and permissions still come to Needs you. Back to chat mode ends the CLI and Switchboard runs the conversation again.',
        todo: ['Open a Claude Code agent and its CLI tab.', 'Back to chat mode returns it to Switchboard.'],
        anchors: ['v2-agent-cli-tab', 'v2-nav-agents', 'v2-tab-agents'],
        v2Route: '/agents',
        missing: 'Open a Claude Code agent in Agents: the CLI tab is next to Chat. ',
      },
    ],
  },
  {
    id: 'profile-merge',
    decision: 'D172',
    version: V2_4_44,
    title: 'Profiles keep their own identity; merge on purpose',
    ui: 'v2',
    steps: [
      {
        id: 'merge',
        title: 'Each computer’s profiles stay their own',
        what: 'Profiles of paired computers are no longer joined by themselves: each computer’s Default stays its own, even with the same or a new name. To make two profiles one (yours on this PC and yours on the Mac), use Merge… in Settings → Profiles: both passwords, and you pick the name, colour and password it keeps. If a pairing renamed your Default before this update, give it its name back in Settings → Profiles.',
        todo: ['Open Settings → Profiles.', 'Merge… joins two profiles on purpose.'],
        anchors: ['v2-profile-merge', 'v2-nav-settings', 'v2-tab-more'],
        v2Route: '/settings/profiles',
        missing: 'Settings → Profiles: Merge… is on each profile once there are two.',
      },
    ],
  },
  {
    id: 'profile-access',
    decision: 'D173',
    version: V2_4_46,
    title: 'Admins decide which computers each profile uses',
    ui: 'v2',
    steps: [
      {
        id: 'access',
        title: 'Which computers a profile may use',
        what: 'Mark admin profiles in Settings → Profiles (the first: a profile with a password makes itself admin). An admin picks, per profile, Computers…: all of them or only some. On a computer it may not use, a profile can’t be switched to and its agents there stay hidden from it (they keep running). It organises; it is not a lock on the computer.',
        todo: ['Open Settings → Profiles.', 'Each profile shows the computers it may use; an admin changes them with Computers….'],
        anchors: ['v2-profile-access', 'v2-nav-settings', 'v2-tab-more'],
        v2Route: '/settings/profiles',
        missing: 'Settings → Profiles: each profile lists the computers it may use.',
      },
    ],
  },
  {
    id: 'review-diff',
    decision: 'D174',
    version: V2_4_47,
    title: 'For review shows everything to review, side by side if you like',
    ui: 'v2',
    steps: [
      {
        id: 'layout',
        title: 'For review, and a side-by-side diff',
        what: 'While an agent waits for your review, its Changes tab opens on For review: everything its turns changed since you last reviewed, even work it already committed (before, a committed change could leave the tab empty). Side by side shows the file before and after in two columns; Unified is the single column. Your pick is remembered in this browser; narrow screens show one column.',
        todo: ['Open an agent that changed files and its Changes tab.', 'Switch Unified / Side by side above the diff.'],
        anchors: ['v2-agent-diff-layout', 'v2-agent-review'],
        v2Route: '/agents',
        missing: 'An agent’s Changes tab shows the Unified / Side by side switch once it has changed files.',
      },
    ],
  },
  // D175: a conversation pinned to the sidebar like an agent (docs/sidebar.md → Pinned conversations (D175)).
  {
    id: 'pinned-conversations',
    decision: 'D175',
    version: V2_4_47,
    title: 'Pin a conversation to the sidebar',
    ui: 'v2',
    steps: [
      {
        id: 'pin',
        title: 'Pin a conversation',
        what: 'A conversation’s ⋯ menu (on its page, or its row in Agents) has Pin to sidebar, like an agent’s. It sits in the sidebar’s Pinned list with a chat mark and leaves Recent while pinned. Unpin from the same menu; Undo puts it back.',
        todo: ['Open a conversation, then ⋯ › Pin to sidebar.'],
        anchors: ['v2-pin-conversation', 'v2-agent-menu', 'v2-rail-pins', 'v2-nav-agents', 'v2-tab-more'],
        v2Route: '/agents',
        missing: 'Start a conversation first (+ New › Conversation), then pin it from its ⋯ menu.',
      },
    ],
  },
  // D176: a checklist decides only for the computers it lists; computers known through a paired one are listed (docs/profiles.md).
  {
    id: 'profile-access-through',
    decision: 'D176',
    version: V2_4_48,
    title: 'Computer access never locks out a computer you can’t see',
    ui: 'v2',
    steps: [
      {
        id: 'through',
        title: 'Computers paired through another one',
        what: 'Computers… now also lists the computers paired only with one of yours (“through Mac Studio”). A list decides only for the computers it showed: a computer not on it, like a colleague’s laptop paired only with a shared computer, stays allowed, so no one is locked out of their own Switchboard. One paired later reads “not decided yet: allowed” until you save.',
        todo: ['Open Settings → Profiles, then Computers… on a profile (as an admin).'],
        anchors: ['v2-profile-access', 'v2-nav-settings', 'v2-tab-more'],
        v2Route: '/settings/profiles',
        missing: 'Settings → Profiles: an admin opens Computers… on a profile.',
      },
    ],
  },
  // D179: the shared layout (D71) is each profile's own (docs/sidebar.md → Shared layout (D71) → Per profile (D179)).
  {
    id: 'shared-layout-profiles',
    decision: 'D179',
    version: V2_4_50,
    title: 'Each profile shares its own folders',
    ui: 'v2',
    steps: [
      {
        id: 'per-profile',
        title: 'Shared layout, per profile',
        what: 'Settings → Computers → Shared layout now switches for the profile you are in: each profile shares its own folders and pins with a computer, and turns it on there too. Another person’s folders never mix into yours, a new folder or agent shows on the other computer at once, and an agent never hides in a folder of another profile.',
        todo: ['Open Settings → Computers and turn Shared layout on for a computer in your profile.'],
        anchors: ['v2-shared-layout', 'v2-nav-settings', 'v2-tab-more'],
        v2Route: '/settings/computers',
        missing: 'Settings → Computers lists Shared layout once a computer is paired.',
      },
    ],
  },
  // D180: the agent view's side panel: Changes | Files | Helpers | ⓘ (docs/v2.md → The agent view's side panel).
  {
    id: 'side-panel',
    decision: 'D180',
    version: V2_5_1,
    title: 'Changes, files and helpers beside the chat',
    ui: 'v2',
    steps: [
      {
        id: 'tabs',
        title: 'The side panel’s tabs',
        what: 'An agent’s side panel shows its Changes, its Files and its Helpers next to the chat; its details are behind the ⓘ. Changes opens on For review while a review waits; a turn’s “N files changed” chip under its last reply opens what that turn changed.',
        todo: ['Open an agent and switch between Changes, Files and Helpers in its side panel.'],
        anchors: ['v2-side-tabs', 'v2-agent-details'],
        v2Route: 'agent',
        missing: 'Start an agent from Home to see its side panel.',
      },
      {
        id: 'list',
        title: 'The list and the width',
        what: 'From 760 px wide the panel shows the list on its right and the file or diff beside the chat; narrower, the list button at the far right of a file’s header pops the list over it. ⟷ switches the panel between narrow and wide.',
        todo: ['Press ⟷ next to ⓘ, then the list button in a diff’s or file’s header.'],
        anchors: ['v2-side-width', 'v2-side-list', 'v2-side-changes'],
        v2Route: 'agent',
        missing: 'Open an agent that changed files to see the list button.',
      },
      {
        id: 'reader',
        title: 'Files and the reader',
        what: 'Files lists what the agent touched, newest first, then its folders, each file with one sign: what changed, new, deleted, or read. A file opens with what the agent did to it (“Edited by the agent at 10:21 · View changes”), its new lines marked, code in colours.',
        todo: ['Open Files and a file the agent wrote; press View changes.'],
        anchors: ['v2-side-info', 'v2-side-tabs'],
        v2Route: 'agent',
        missing: 'Open a file the agent wrote to see its info line.',
      },
      {
        id: 'helpers',
        title: 'Helpers',
        what: 'Helpers lists what needs you first, then what is working with what each helper does now, then the finished ones folded under one row, and the apps the agent left running. A red dot on the tab means a helper failed.',
        todo: ['Open an agent with helpers and its Helpers tab.'],
        anchors: ['v2-side-helpers', 'v2-side-tabs'],
        v2Route: 'agent',
        missing: 'An agent that uses helpers shows the Helpers tab.',
      },
    ],
  },
  // D170 follow-up (2.5.2): the rail's Terminals item, back to a terminal you left (docs/terminals.md → Getting back to a terminal).
  {
    id: 'terminals-rail',
    decision: 'D170',
    version: V2_5_2,
    title: 'Terminals in the sidebar',
    ui: 'v2',
    steps: [
      {
        id: 'rail',
        title: 'Back to your terminals',
        what: 'Terminals has its own item in the sidebar, between Tasks and Settings, with the number of terminals open on this computer. A terminal keeps running when you leave it; open Terminals to get back to it, or close it there. On a phone it is under More.',
        todo: ['Click Terminals in the sidebar.'],
        anchors: ['v2-nav-terminals', 'v2-tab-more'],
        v2Route: '/terminals',
        missing: 'Terminals is in the sidebar on a computer, and under More on a phone.',
      },
    ],
  },
  // D181 (2.5.4): the sidebar as icons; Pinned and Recent open beside it; Artifacts; where pinned agents run; Recent's number (docs/v2.md → Rail).
  {
    id: 'icon-rail',
    decision: 'D181',
    version: V2_5_4,
    title: 'A slimmer sidebar',
    ui: 'v2',
    steps: [
      {
        id: 'icons',
        title: 'The pages as icons, with their names on hover',
        what: 'The sidebar’s pages are two rows of icons, so Pinned and Recent get the room under them. Point at an icon (or tab to it) to see its name and what its number counts. Results is now called Artifacts.',
        todo: ['Point at an icon in the sidebar.'],
        anchors: ['v2-nav-home', 'v2-nav-results'],
        v2Route: '/',
        missing: 'The sidebar shows on a computer or a tablet.',
      },
      {
        id: 'lists',
        title: 'Pinned and Recent, with their computer',
        what: 'Under the icons, Pinned lists your pinned agents, crews and projects, and Recent the agents you used last. Each agent says which computer it runs on once computers are paired. Choose how many agents Recent lists in Settings › Appearance.',
        todo: ['Look at Pinned and Recent in the sidebar.'],
        anchors: ['v2-rail-pins', 'v2-recent'],
        v2Route: '/',
        missing: 'Pinned and Recent are in the sidebar on a computer.',
      },
    ],
  },
  // D182: a terminal at the bottom of an agent's conversation (docs/terminals.md → The agent's terminal).
  {
    id: 'agent-terminal',
    decision: 'D182',
    version: V2_5_4,
    title: 'A terminal inside the conversation',
    ui: 'v2',
    steps: [
      {
        id: 'dock',
        title: 'Message, Terminal, or Both',
        what: 'Under an agent’s conversation, switch between the message box and a terminal in the agent’s folder, or show Both at once (drag the line between them). Ctrl+` switches too. The terminal closes when you leave the conversation. Changes and Helpers are in the side panel now, not in the tabs above the chat.',
        todo: ['Open an agent and pick Terminal under its conversation.'],
        anchors: ['v2-agent-dock-terminal'],
        v2Route: '/agents',
        missing: 'Open one of your agents: the switch is under its conversation.',
      },
    ],
  },
  // D183: Don't ask again for an MCP sign-in; the claude.ai connectors in Settings (docs/mcp.md → Don't ask again).
  {
    id: 'mcp-mute',
    decision: 'D183',
    version: V2_5_6,
    title: 'Stop a sign-in request you don’t need',
    ui: 'v2',
    steps: [
      {
        id: 'mute',
        title: 'Don’t ask again',
        what: 'An agent asks you to sign in to an MCP server, such as a claude.ai connector like Google Drive? Don’t ask again stops the request on this computer: no notice, no Needs-you item, no phone message. Settings › Advanced › Connections lists the claude.ai connectors (managed on claude.ai, not here) with “Ask me to sign in” to turn it back on.',
        todo: ['Open Settings › Advanced › Connections.'],
        anchors: ['v2-mcp-connectors', 'v2-mcp-signin-mute'],
        v2Route: '/settings/advanced/connections',
        missing: 'Open Settings › Advanced › Connections to see the claude.ai connectors.',
      },
    ],
  },
  // D181 (2026-11-20): the desktop sidebar is resizable; an agent's computer under its name (docs/v2.md → Shell).
  {
    id: 'sidebar-resize',
    decision: 'D181',
    version: V2_5_7,
    title: 'Make the sidebar wider',
    ui: 'v2',
    steps: [
      {
        id: 'handle',
        title: 'Drag the sidebar’s edge',
        what: 'Drag the sidebar’s right edge to make it wider or narrower (200–400 px); this browser remembers it. With the edge focused, ← and → resize it too; double-click puts it back. Pinned and recent agents now show the computer they run on under their name, so the name keeps the room.',
        todo: ['Drag the line on the sidebar’s right edge.'],
        anchors: ['v2-rail-handle', 'v2-rail-pins'],
        v2Route: '/',
        missing: 'The sidebar can be resized on a computer screen (1280 px wide or more).',
      },
    ],
  },
  // D184: the MCP sign-in mutes and the claude.ai connectors, shared with the paired computers (docs/mcp.md → Synced with paired computers).
  {
    id: 'mcp-mute-sync',
    decision: 'D184',
    version: V2_5_8,
    title: 'Sign-in requests: one list for all your computers',
    ui: 'v2',
    steps: [
      {
        id: 'everywhere',
        title: 'Every computer’s connectors, one switch',
        what: 'Settings › Advanced › Connections now lists the claude.ai connectors of all your paired computers, with how each one is doing on each computer (“needs a sign-in on PC · connected on MacBook”). Turning off “Ask me to sign in”, or Don’t ask again in an agent, stops the request on every computer at once. A computer that hasn’t been updated yet is named, so you know to update it.',
        todo: ['Open Settings › Advanced › Connections.'],
        anchors: ['v2-mcp-connectors'],
        v2Route: '/settings/advanced/connections',
        missing: 'Open Settings › Advanced › Connections to see the claude.ai connectors.',
      },
    ],
  },
  // D185: a project before Start (docs/plans.md → Jira import and status sync; plans-ui.md → Edit step).
  {
    id: 'plan-before-start',
    decision: 'D185',
    version: V2_5_11,
    title: 'Shape a project before it starts',
    ui: 'v2',
    steps: [
      {
        id: 'edit',
        title: 'Handoffs, order and statuses',
        what: 'Before you start a project, a step’s ⋯ › Edit step… lets you change what its agent gets (its handoff), its place in the list and the steps it runs after. A Jira import brings each ticket’s status: a ticket already Done is done here and never runs, one in progress says so. After Create, the import shows how far it is.',
        todo: ['Open a project that hasn’t started and pick ⋯ › Edit step… on a step.'],
        anchors: ['v2-nav-projects', 'v2-edit-step-handoff'],
        v2Route: '/projects',
        missing: 'Open a project that hasn’t started, then ⋯ › Edit step… on one of its steps.',
      },
    ],
  },
  // D186: a pin is a shortcut, not a place (docs/sidebar.md → Pinned).
  {
    id: 'pins-stay-in-folders',
    decision: 'D186',
    version: V2_5_11,
    title: 'Pinned agents stay in their folders',
    ui: 'v2',
    steps: [
      {
        id: 'both',
        title: 'In Pinned and in its folder',
        what: 'Pinning an agent no longer takes it out of its folder: it shows in Pinned and stays where it was, with a small pin in its folder. Unpin takes it out of Pinned only.',
        todo: ['Pin an agent from its ⋯ menu and look in its folder.'],
        anchors: ['v2-rail-pins', 'v2-tree-folders'],
        v2Route: '/agents',
        missing: 'Pin an agent first (its ⋯ menu › Pin to sidebar).',
      },
    ],
  },
  // 2026-11-23: a plan's Max agents at once, changeable on an existing plan (docs/plans.md → Max agents at once).
  {
    id: 'plan-parallel',
    decision: 'D99',
    version: V2_5_13,
    title: 'Change how many agents a project runs at once',
    ui: 'v2',
    steps: [
      {
        id: 'max',
        title: 'Max agents at once',
        what: 'A project’s page has Max agents at once (1–16) in its header, before Start and while it runs. Raising it starts waiting steps right away; lowering it never stops a running one. Agents can change it too.',
        todo: ['Open a project and pick a number in Max agents at once.'],
        anchors: ['v2-project-parallel'],
        v2Route: '/projects',
        missing: 'Open one of your projects: the choice is in its header.',
      },
    ],
  },
  // D188: the Tasks page by agent (docs/todos.md → The Tasks page).
  {
    id: 'tasks-by-agent',
    decision: 'D188',
    version: V2_5_14,
    title: 'See one agent’s tasks',
    ui: 'v2',
    steps: [
      {
        id: 'filter',
        title: 'Pick the agents, or group by agent',
        what: 'On Tasks, the agents button shows only the agents you pick (find one by name or computer); Group by agent splits the board into a section per agent. Both are remembered in this browser, and an agent’s ⋯ › Its tasks opens the page on that agent.',
        todo: ['Open Tasks and pick an agent with the agents button.'],
        anchors: ['v2-tasks-agents'],
        v2Route: '/tasks',
        missing: 'The button shows once an agent has a task.',
      },
    ],
  },
  // D189: a phone paired on one computer works on every paired computer (docs/devices.md → One pairing for all your computers).
  {
    id: 'phone-everywhere',
    decision: 'D189',
    version: V2_5_14,
    title: 'One phone pairing for all your computers',
    ui: 'v2',
    steps: [
      {
        id: 'computers',
        title: 'Switch computers on the phone',
        what: 'A phone paired with one of your computers now works with all of them. On the phone, Settings › Phones lists your computers: Switch opens another one, signed in, for example when the one you use is off. When one can’t be reached, the phone offers the others.',
        todo: ['On a paired phone, open Settings › Phones and look at Your computers.'],
        anchors: ['v2-phone-computers', 'v2-phone-reach'],
        v2Route: '/settings/phones',
        missing: 'Pair a phone first (Settings › Phones › Pair a phone): the list shows on the phone, and which computers phones can reach shows here.',
      },
    ],
  },
  {
    id: 'profile-github',
    decision: 'D190',
    version: V2_5_15,
    title: 'A GitHub account per profile',
    ui: 'v2',
    steps: [
      {
        id: 'connect',
        title: 'Connect a profile to GitHub',
        what: 'Each profile can have its own GitHub account. Connect GitHub signs in with a one-time code on GitHub; then that profile’s agents and terminals use the account for gh and pull requests, commit as it, and push with it. Connect once: the sign-in reaches the other computers the profile may use.',
        todo: ['Open Settings › Profiles and press Connect GitHub on a profile.'],
        anchors: ['v2-profile-github'],
        v2Route: '/settings/profiles',
        missing: 'Open Settings › Profiles: every profile has Connect GitHub.',
      },
    ],
  },
  // D191: stray worktrees and leftovers, suggested once no agent runs (docs/worktrees.md → Stray worktrees).
  {
    id: 'stray-worktrees',
    decision: 'D191',
    version: V2_5_15,
    title: 'Clean up stray worktrees',
    ui: 'v2',
    steps: [
      {
        id: 'find',
        title: 'Find leftovers',
        what: 'Worktrees no open agent uses (Claude Code’s helper worktrees under .claude too), stale worktree records, leftover agent branches and old temporary folders. Once no agent has run for 30 minutes, Switchboard suggests a clean-up in Needs you. Safe ones are ticked; ones with work found nowhere else are not, and a deleted branch can be restored for 7 days.',
        todo: ['Open Settings › Advanced › Clean-up and press Find leftovers now.'],
        anchors: ['v2-stray-worktrees'],
        v2Route: '/settings/advanced/cleanup',
        missing: 'Open Settings › Advanced › Clean-up: the card is there on a computer.',
      },
    ],
  },
  // D192: AI accounts bound to a profile (docs/accounts.md → Accounts bound to a profile).
  {
    id: 'profile-accounts',
    decision: 'D192',
    version: V2_5_19,
    title: 'AI accounts per profile',
    ui: 'v2',
    steps: [
      {
        id: 'bind',
        title: 'Bind an account to a profile',
        what: 'Each Claude Code, Codex or OpenCode account can belong to one profile: only that profile’s agents use it (new agents, automatic switching, Switch account, schedules), and the other profiles don’t see it. Everyone keeps it shared. A Claude Code account follows its login to the paired computers; a Codex or OpenCode one is bound on this computer only.',
        todo: ['As an admin, open Settings › Advanced › Accounts and pick a Profile on an account.'],
        anchors: ['accounts-profile'],
        v2Route: '/settings/advanced/accounts',
        missing: 'Open Settings › Advanced › Accounts: every account has a Profile choice. ',
      },
      {
        id: 'profiles',
        title: 'A profile’s own accounts',
        what: 'Settings › Profiles lists each profile’s accounts. Accounts… unbinds one, or adds a new account already bound to that profile; sign it in under Accounts. Only an admin binds and unbinds accounts; the other profiles see theirs.',
        todo: ['Open Settings › Profiles and press Accounts… on a profile.'],
        anchors: ['v2-profile-accounts'],
        v2Route: '/settings/profiles',
        missing: 'Open Settings › Profiles: every profile lists its accounts.',
      },
    ],
  },
  // D193: agents and conversations every profile shares (docs/profiles.md → Everyone).
  {
    id: 'everyone-agents',
    decision: 'D193',
    version: V2_5_19,
    title: 'Agents for everyone',
    ui: 'v2',
    steps: [
      {
        id: 'start',
        title: 'Start one for Everyone',
        what: 'In + New, an agent or a conversation can be For: Everyone instead of you. Every profile on your paired computers then sees it and works with it: reads it, writes to it, answers its questions, stops or archives it. It runs only on accounts bound to no profile. An agent you have can be shared too: ⋯ › Move to profile › Everyone.',
        todo: ['Open + New, pick Agent or Conversation, and choose For: Everyone.'],
        anchors: ['v2-new-for'],
        missing: 'Open + New and pick Agent or Conversation: the For choice is there once you work in a profile.',
      },
      {
        id: 'rail',
        title: 'The Everyone group',
        what: 'The shared agents have their own group in the rail, under Pinned, in every profile; their questions show in every profile’s Needs you. Only an admin moves a shared agent back to one profile.',
        todo: ['Look under Pinned in the rail.'],
        anchors: ['v2-everyone'],
        v2Route: '/',
        missing: 'The Everyone group shows in the rail once an agent is shared.',
      },
      {
        id: 'crew',
        title: 'Share a crew',
        what: 'A whole crew can be shared too: ⋯ › Move crew to profile › Everyone. Every profile then sees the crew (marked Everyone) and works with its teammates, whose agents become shared agents on accounts bound to no profile. Only an admin moves a shared crew back to one profile.',
        todo: ['Open Crews and a crew’s ⋯ menu.'],
        anchors: ['v2-crew-menu'],
        v2Route: '/crews',
        missing: 'Open Crews: each crew’s ⋯ menu has Move crew to profile once Crews is on.',
      },
    ],
  },
  // 2026-12-09: agents pause and resume a project (docs/plans.md → Pause and resume by an agent).
  {
    id: 'plan-pause-tool',
    decision: 'D99',
    version: V2_5_21,
    title: 'Agents can pause a project',
    ui: 'v2',
    steps: [
      {
        id: 'pause',
        title: 'Pause and resume from a chat',
        what: 'Ask any agent to pause or resume a project: it does what the Pause and Resume buttons do (no new step starts; the running ones go on). The project’s activity says which agent did it.',
        todo: ['Open a project and look at its activity after an agent paused it.'],
        anchors: ['v2-project-parallel'],
        v2Route: '/projects',
        missing: 'Open one of your projects: its header has the project’s controls.',
      },
    ],
  },
  // 2026-12-11 · D192 follow-up: bind an existing AI account to a profile in v2 (docs/accounts.md → Accounts bound to a profile).
  {
    id: 'bind-existing-account',
    decision: 'D192',
    version: V2_5_23,
    title: 'Bind an account you already have',
    ui: 'v2',
    steps: [
      {
        id: 'card',
        title: 'Each account’s Profile',
        what: 'Every account card in Settings › Usage & accounts now has a Profile choice: Everyone (shared) or one Switchboard profile, whose agents alone then use it. Only an admin changes it; the other profiles see who it belongs to.',
        todo: ['As an admin, open Settings › Usage & accounts and pick a Profile on an account card.'],
        anchors: ['v2-account-bind'],
        v2Route: '/settings/usage',
        missing: 'Open Settings › Usage & accounts: every account card has its Profile once you work in a profile.',
      },
      {
        id: 'profile',
        title: 'Bind from the profile',
        what: 'A profile’s Accounts… can bind an account you already have, not only add a new one: pick it under Bind an existing account and press Bind. An account bound to another profile moves to this one.',
        todo: ['Open Settings › Profiles, press Accounts… on a profile and pick an account to bind.'],
        anchors: ['v2-profile-accounts'],
        v2Route: '/settings/profiles',
        missing: 'Open Settings › Profiles: an admin has Accounts… on every profile.',
      },
    ],
  },
  // 2026-12-11: after a Jira import the project's agent interviews you so the plan runs without you (docs/plans.md → Jira import and status sync).
  {
    id: 'jira-interview',
    decision: 'D99',
    version: V2_5_27,
    title: 'Answer once, then let the project run',
    ui: 'v2',
    steps: [
      {
        id: 'interview',
        title: 'The agent asks first',
        what: 'After you import a project from a Jira epic, its agent now asks you every question the steps’ agents would otherwise need: requirements, decisions, edge cases, test accounts and access, what done means. It records your answers in the project’s notes and the steps’ tasks, so once you start the project it runs to the end without you and you only test the result.',
        todo: ['Open + New › Project › Import from Jira, then answer the agent’s questions in its chat before you start the project.'],
        anchors: ['v2-new-jira'],
        missing: 'Open + New and pick Project: Import from Jira is there.',
      },
    ],
  },
  // D194 (docs/plugins.md): Claude Code plugins installed from Switchboard, on every account and paired computer.
  {
    id: 'plugins-everywhere',
    decision: 'D194',
    version: V2_5_29,
    title: 'Install a plugin once, have it everywhere',
    ui: 'v2',
    steps: [
      {
        id: 'add',
        title: 'Add a plugin from Switchboard',
        what: 'Settings › Plugins adds Claude Code plugins: give a marketplace (owner/repo or a URL), pick one of its plugins, see what it contains and the command it runs when it installs (you approve that command once, with its checksum), then Install everywhere.',
        todo: ['Open Settings › Plugins and add a marketplace.'],
        anchors: ['v2-plugins-add', 'v2-nav-settings'],
        v2Route: '/settings/plugins',
        missing: 'Settings › Plugins: Add a plugin.',
      },
      {
        id: 'everywhere',
        title: 'Every account, every computer',
        what: 'Switchboard installs the plugins on the list on every signed-in Claude Code account here and on every paired computer, and shows each computer’s "installed on N of M accounts" with what went wrong and Retry. Remove one and it is uninstalled everywhere. Running agents pick a change up when they restart (Pause + Start).',
        todo: ['Look at a plugin’s line for each computer in Settings › Plugins.'],
        anchors: ['v2-plugins-list'],
        v2Route: '/settings/plugins',
        missing: 'Settings › Plugins: the plugins installed everywhere.',
      },
    ],
  },
  // D195: a head dev per project answers the steps' questions; plan_create asks for the interview first (docs/plans.md → The head dev (D195)).
  {
    id: 'head-dev',
    decision: 'D195',
    version: V2_5_29,
    title: 'One head dev answers for the whole project',
    ui: 'v2',
    steps: [
      {
        id: 'card',
        title: 'The head dev',
        what: 'Every project now has a head dev: an agent that knows the plan, its notes and the interview. When a step asks a question or stops for you, the head dev answers it from what you already said, and names the source. It never guesses: what it does not know it asks you once, in its own chat, for all the waiting steps together, and passes your answer on. Every answer goes into the project’s notes. Projects that were already running got one too.',
        todo: ['Open a project and look at its Head dev card: Open chat shows what it asked and answered.'],
        anchors: ['v2-project-head-dev'],
        v2Route: '/projects',
        missing: 'Open one of your projects: the Head dev card is under its header.',
      },
      {
        id: 'switch',
        title: 'Questions go to the head dev',
        what: 'The switch in the project’s header sends the steps’ questions to the head dev (on by default). Turn it off and they come to you again, as before. Tool permissions, merges and failed steps always come to you.',
        todo: ['Turn Questions go to the head dev off and on in a running project’s header.'],
        anchors: ['v2-project-head-dev-switch'],
        v2Route: '/projects',
        missing: 'Open a project that is not finished: the switch is in its header.',
      },
      {
        id: 'interview',
        title: 'The interview comes first',
        what: 'An agent that makes a plan must interview you first: requirements, decisions, edge cases, test data, access and what done means. Without it Switchboard refuses the plan and puts an Interview first item in your Needs you, where Skip interview lets that agent go ahead once.',
        todo: ['Ask an agent to plan some work and answer its questions before it makes the plan.'],
        anchors: ['v2-needs'],
        missing: 'Needs you is the bell at the top.',
      },
    ],
  },
  // D197: the head dev reads every step in full, edits the plan, messages steps and hears of each step's outcome (docs/plans.md → The head dev (D195)).
  {
    id: 'head-dev-access',
    decision: 'D197',
    version: V2_5_31,
    title: 'The head dev runs the whole project',
    ui: 'v2',
    steps: [
      {
        id: 'card',
        title: 'It sees and steers every step',
        what: 'The head dev now reads every step in full (its brief, handover, answers and last message) and the project’s artifacts, and it is responsible for delivery: it may change steps, their order and the notes, tell a running step what changed, and it tells you in its chat what it changed. When a step finishes, stops, fails, gets red checks or is ready to merge, Switchboard tells the head dev, which checks the result against the notes and your decisions and asks you about any conflict. It never edits code or merges.',
        todo: ['Open a project’s head dev chat (Open chat on its Head dev card) to see what it checked and changed.'],
        anchors: ['v2-project-head-dev'],
        v2Route: '/projects',
        missing: 'Open one of your projects: the Head dev card is under its header.',
      },
    ],
  },
  // D198: a move ticks only the repos the agent edited and leaves a repo with a problem out instead of blocking (docs/peers.md → A complete move (D152) → Repos to carry).
  {
    id: 'move-fewer-blockers',
    decision: 'D198',
    version: V2_5_34,
    title: 'Moves stop blocking on repos you do not need',
    ui: 'v2',
    steps: [
      {
        id: 'carry',
        title: 'Only the repos the agent edited are ticked',
        what: 'The move dialog now ticks only the repos the agent edited (and the one it runs in). Repos it only read or only ran commands in are listed unticked: tick one to carry it. A repo with a problem on the other computer (an unreachable remote, a folder in the way, a diverged branch, uncommitted changes) is left out with "Can’t carry: the reason" instead of blocking the whole move; tick it to see what it needs.',
        todo: ['Open an agent’s ⋯ › Move to computer… and look at the Repos to carry list.'],
        anchors: ['move-carry'],
        v2Route: '/agents',
        missing: 'Open an agent in Agents and choose ⋯ › Move to computer… to see the repos it would carry. ',
      },
    ],
  },
  // D199: a plan whose GitHub Actions can't run switches to local tests (docs/plans.md → Green checks first).
  {
    id: 'plan-local-tests',
    decision: 'D199',
    version: V2_5_35,
    title: 'Plans keep going when GitHub Actions can’t run',
    ui: 'v2',
    steps: [
      {
        id: 'tests',
        title: 'The Tests switch',
        what: 'When GitHub never starts a project’s checks (out of Actions minutes, a spending limit), Switchboard switches the project to local tests: its agents run the repository’s tests in their own worktree and merge when they pass, with an admin merge if branch protection insists on the checks. A check that really ran and failed still blocks. The Tests switch in the project’s header shows where tests run and lets you change it yourself; Switchboard never switches back on its own.',
        todo: ['Open a project and look at Tests in its header: GitHub Actions or Local (agents run them).'],
        anchors: ['v2-project-tests'],
        v2Route: '/projects',
        missing: 'Open one of your projects with a target branch: the Tests switch is in its header.',
      },
    ],
  },
  // D200: when an artifact was last opened and read, and artifacts by agent (docs/artifacts.md → Last opened and last read).
  {
    id: 'artifact-access',
    decision: 'D200',
    version: V2_5_37,
    title: 'Artifacts say when they were last used',
    ui: 'v2',
    steps: [
      {
        id: 'dates',
        title: 'Last opened, last read, and by agent',
        what: 'Every artifact now says when you last opened it and when an agent last read it (hover for the exact times). Sort the page by Last opened, or switch on Group by agent to see each agent’s artifacts in a section of its own that you can fold. Artifacts you opened before this version say never until you open them again.',
        todo: ['Switch on Group by agent.', 'Open an artifact, close it, and look at its card.'],
        anchors: ['v2-results-group'],
        v2Route: '/results',
        missing: 'Open Artifacts: the switch is next to the type filters.',
      },
    ],
  },
  // D201: the rail's Pinned in any order, and Open above Recent (docs/v2.md → Shell).
  {
    id: 'sidebar-open',
    decision: 'D201',
    version: V2_5_37,
    title: 'Order your pins, and see what you have open',
    ui: 'v2',
    steps: [
      {
        id: 'pins',
        title: 'Pinned, in your order',
        what: 'Drag a pinned agent, crew or project above or below another one; a line shows where it goes. With the keyboard: Alt+↑ or Alt+↓ on a focused pin.',
        todo: ['Drag one of your pins to another place.'],
        anchors: ['v2-rail-pins'],
        missing: 'Pinned is in the sidebar of a wide window.',
      },
      {
        id: 'open',
        title: 'Open, above Recent',
        what: 'Every agent you open joins Open, like a browser tab, and stays until you press its ×. The × only takes it off the list: the agent keeps running. Recent works as before.',
        todo: ['Open an agent, then press × next to it in Open.'],
        anchors: ['v2-open', 'v2-rail-pins'],
        missing: 'Open is in the sidebar of a wide window, once you have opened an agent.',
      },
    ],
  },
  // D202: the agents' agent_find tool (docs/mcp.md → Finding another agent).
  {
    id: 'agent-find',
    decision: 'D202',
    version: V2_5_37,
    title: 'Agents find each other by crew name',
    ui: 'v2',
    steps: [
      {
        id: 'ask',
        title: 'Name a teammate, and the agent finds it',
        what: 'Agents can now look up another agent by its crew name, its crew or its own name, small typing mistakes included, and see whether it is running and what it is working on. So you can say “tell the QA teammate the build is ready”. When two agents fit, the agent asks you which one. An agent that is already running gets the tool when it is started again.',
        todo: ['Ask an agent which other agents are running and what they are working on.'],
        anchors: ['v2-nav-agents', 'v2-tab-agents'],
        missing: 'Open Agents, then any agent, and ask it.',
      },
    ],
  },
  // D204: working memory always shown, on the size the session compacts at (docs/chat.md → Context bar).
  {
    id: 'memory-scale',
    decision: 'D204',
    version: V2_5_39,
    title: 'Working memory, always in view',
    ui: 'v2',
    steps: [
      {
        id: 'bar',
        title: 'How full its memory is, and of what',
        what: 'The row above the message box always shows how full the agent’s working memory is, and the size it is measured against, such as “45% of 400k”. That is the size this agent is set to summarize its conversation at: Claude Code’s own default is 400k; /autocompact in a terminal changes it. At 100% it summarizes.',
        todo: ['Open an agent and find Memory above the message box.'],
        anchors: ['v2-agent-memory', 'v2-tab-agents'],
        missing: 'Open an agent: it is in the row above the message box.',
      },
    ],
  },
  // D211: an agent asks before it saves an artifact (docs/artifacts.md → Asking first).
  {
    id: 'artifact-ask',
    decision: 'D211',
    version: V2_5_42,
    title: 'Agents ask before saving an artifact',
    ui: 'v2',
    steps: [
      {
        id: 'ask',
        title: 'Keep it, or not',
        what: 'When an agent wants to save an artifact, Needs you shows its title and how it starts, with Keep and Don’t keep. The agent carries on meanwhile, and the artifact is in no list until you keep it. Routines, loops and new versions of an artifact you kept do not ask. Agents are also told to save fewer of them. The switch is in Settings, with the other agent settings.',
        todo: ['Ask an agent to save a short document as an artifact.', 'Open Needs you and choose Keep or Don’t keep.'],
        anchors: ['v2-nav-home'],
        v2Route: '/needs-you',
        missing: 'Open Needs you: the question shows there once an agent wants to save an artifact.',
      },
    ],
  },
  // D216: a project's folder in Agents, chosen on its page (docs/plans.md → The project's folder).
  {
    id: 'project-folder',
    decision: 'D216',
    version: V2_5_46,
    title: 'Choose a project’s folder',
    ui: 'v2',
    steps: [
      {
        id: 'folder',
        title: 'One folder for all its agents',
        what: 'A project’s page has a folder button. Pick any folder in Agents, or name a new one inside it. The head dev moves there with the steps’ agents that run now, and every later agent of the project starts there. You can change it before the project starts and while it runs.',
        todo: ['Open a project and choose its folder.'],
        anchors: ['v2-project-folder'],
        v2Route: '/projects',
        missing: 'Open a project: the button is in its header.',
      },
    ],
  },
  // D217: the head dev watches the long-running steps (docs/plans.md → The step watch).
  {
    id: 'step-watch',
    decision: 'D217',
    version: V2_5_47,
    title: 'Head devs keep steps moving',
    ui: 'v2',
    steps: [
      {
        id: 'watch',
        title: 'No step stays stuck in progress',
        what: 'While a project runs, its head dev is asked to check any step that stopped, went quiet for half an hour or runs past its estimate, and again every half hour until it moves. It gets the step’s agent to finish and mark its task done, or tells you in its chat what is stuck. The project’s Activity lists each check. Nothing to switch on: it works while questions go to the head dev.',
        todo: ['Open a running project and find its Head dev card.'],
        anchors: ['v2-project-head-dev'],
        v2Route: '/projects',
        missing: 'Open a running project: the Head dev card is under its steps.',
      },
    ],
  },
  // D218: the step watch's status at the top of the project (docs/plans.md → The step watch).
  {
    id: 'watch-status',
    decision: 'D218',
    version: V2_5_48,
    title: 'See what is being watched',
    ui: 'v2',
    steps: [
      {
        id: 'status',
        title: 'The step watch, at the top of the project',
        what: 'A running project shows which steps are watched, how each is doing (moving, quiet, over its estimate or stopped), when the head dev was asked to check it and when it is asked next. Below that is what the head dev did last: its checks, its messages to the steps and its answers.',
        todo: ['Open a running project and read its Step watch.'],
        anchors: ['v2-project-watch'],
        v2Route: '/projects',
        missing: 'Open a running project: the Step watch is above its steps.',
      },
    ],
  },
];
/** A tour's id: {@link MAIN_TOUR_ID} or a {@link WhatsNewFeature.id}. */
export function isTourId(id: string, registry: readonly WhatsNewFeature[] = WHATS_NEW): boolean {
  return id === MAIN_TOUR_ID || registry.some((feature) => feature.id === id);
}

/** The steps of a tour (`null` for an unknown id). */
export function tourSteps(id: string, registry: readonly WhatsNewFeature[] = WHATS_NEW): readonly TourStep[] | null {
  if (id === MAIN_TOUR_ID) return MAIN_TOUR;
  return registry.find((feature) => feature.id === id)?.steps ?? null;
}

/** `true` for a tour of the v2 theme ({@link WhatsNewFeature.ui} `'v2'`); the main tour and every other tour are classic. */
export function isV2Tour(id: string, registry: readonly WhatsNewFeature[] = WHATS_NEW): boolean {
  return registry.some((feature) => feature.id === id && feature.ui === 'v2');
}

/** The ids among `ids` a UI can run: the v2 tours in v2, every other tour in classic. */
export function toursForUi(ids: readonly string[], ui: 'v2' | 'classic', registry: readonly WhatsNewFeature[] = WHATS_NEW): string[] {
  return ids.filter((id) => isV2Tour(id, registry) === (ui === 'v2'));
}

/** `-1` / `0` / `1`; an unparseable version sorts before every parseable one. */
export function compareVersions(a: string, b: string): number {
  const x = parseSemVer(a);
  const y = parseSemVer(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  return compareSemVer(x, y);
}

/**
 * The version the tutorial system counts as "seen" after it ran on this build:
 * the app's own, or the newest feature's when the registry is ahead of
 * `package.json` (a build before the version bump), so a feature is never
 * offered again as new on the same build.
 */
export function tutorialVersion(appVersion: string, registry: readonly WhatsNewFeature[] = WHATS_NEW): string {
  return registry.reduce((top, feature) => (compareVersions(feature.version, top) > 0 ? feature.version : top), appVersion);
}

/** The features introduced after `lastVersion` (in registry order): an existing install's What's-new mini-tours. */
export function featuresAfter(lastVersion: string, registry: readonly WhatsNewFeature[] = WHATS_NEW): WhatsNewFeature[] {
  return registry.filter((feature) => compareVersions(feature.version, lastVersion) > 0);
}

// ── the API (contracts/local-api.md → Tutorial (D85)) ────────────────────

/** Where a tour stands on this machine. `pending` = it opens by itself; `null` = never queued (a replay still works). */
export type TourStatus = 'pending' | 'completed' | 'skipped';

/** One tour's stored state. */
export interface TourRecord {
  readonly status: TourStatus | null;
  /** When it was queued, finished or skipped; `null` = never. */
  readonly updatedAt: string | null;
}

/** One What's-new feature as `GET /api/tutorial` reports it. */
export interface WhatsNewEntry extends TourRecord {
  readonly id: string;
  readonly title: string;
  readonly version: string;
}

/** `GET /api/tutorial`. */
export interface TutorialState {
  /**
   * Open a tour by itself when the UI loads: the main tour when it is pending,
   * else the pending What's-new mini-tours. `false` in demo mode and with
   * `SWITCHBOARD_TUTORIAL=off` (tests), whatever is pending.
   */
  readonly autoOpen: boolean;
  /** `new`: the database was empty when migration 0037 ran; `existing`: it had data (it gets What's-new, not the main tour). */
  readonly install: 'new' | 'existing';
  /** The version the tutorial system last ran on (after this read: {@link tutorialVersion} of the app). */
  readonly lastVersion: string;
  readonly main: TourRecord;
  /** Every feature of the registry, in its order. */
  readonly whatsNew: readonly WhatsNewEntry[];
}

/** `PUT /api/tutorial/tours/{id}` body. */
export interface TourOutcome {
  readonly status: 'completed' | 'skipped';
}

/** Parses a {@link TourOutcome}; `null` when it is not one. */
export function parseTourOutcome(body: unknown): TourOutcome | null {
  if (!body || typeof body !== 'object') return null;
  const status = (body as Record<string, unknown>)['status'];
  return status === 'completed' || status === 'skipped' ? { status } : null;
}

/**
 * D131 · the tours that open by themselves in the v2 theme: its pending tours,
 * and the welcome tour on any install where it was never shown (a brand-new
 * install queues only the classic main tour, so the welcome stands in for it in
 * v2; the main tour stays pending for a switch to Classic). Once finished or
 * skipped it never opens again (one state per machine, like every tour).
 */
export function v2AutoTours(state: TutorialState, registry: readonly WhatsNewFeature[] = WHATS_NEW): string[] {
  if (!state.autoOpen) return [];
  return state.whatsNew.filter((entry) => isV2Tour(entry.id, registry) && (entry.status === 'pending' || (entry.id === V2_WELCOME_ID && entry.status === null))).map((entry) => entry.id);
}

/** D131 · the classic tours ({@link V2_COVERS}) to record with the v2 welcome's outcome: those still pending. */
export function coveredByWelcome(state: TutorialState): string[] {
  return state.whatsNew.filter((entry) => V2_COVERS.includes(entry.id) && entry.status === 'pending').map((entry) => entry.id);
}

/** The tours that open by themselves now, in order (the main tour first; it is never mixed with What's-new). */
export function pendingTours(state: TutorialState): string[] {
  if (!state.autoOpen) return [];
  if (state.main.status === 'pending') return [MAIN_TOUR_ID];
  return state.whatsNew.filter((entry) => entry.status === 'pending').map((entry) => entry.id);
}
