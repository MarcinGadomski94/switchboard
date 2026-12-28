import { describe, expect, it } from 'vitest';
import {
  MAIN_TOUR_ID,
  MAX_V2_TOUR_STEPS,
  type TourStatus,
  type TutorialState,
  V2_COVERS,
  V2_WELCOME_ID,
  WHATS_NEW,
  coveredByWelcome,
  isV2Tour,
  pendingTours,
  toursForUi,
  v2AutoTours,
} from '../../src/core/tutorial.ts';
import { endV2Tours, missingMove, nextLabel, startV2Tours, v2Features, v2KickerOf, v2PathOf, v2StepsOf, v2TourRunning, v2ToursOf } from '../../src/web/v2/tour/tour-model.ts';
import { TOUR_WORDS } from '../../src/web/v2/glossary.ts';

/** D131 · lane X · the v2 tour's pure rules (docs/tutorial.md → Two themes). */

function stateOf(statuses: Readonly<Record<string, TourStatus | null>>, options: { readonly main?: TourStatus | null; readonly autoOpen?: boolean } = {}): TutorialState {
  return {
    autoOpen: options.autoOpen ?? true,
    install: 'existing',
    lastVersion: '2.0.0',
    main: { status: options.main ?? null, updatedAt: null },
    whatsNew: WHATS_NEW.map((feature) => ({ id: feature.id, title: feature.title, version: feature.version, status: statuses[feature.id] ?? null, updatedAt: null })),
  };
}

const welcome = WHATS_NEW.find((feature) => feature.id === V2_WELCOME_ID);

describe('the v2 welcome tour', () => {
  it('is a v2 tour of 2.0.0 with Home, the start box, Agents, the agent view, Projects and Crews, and Appearance', () => {
    expect(welcome?.ui).toBe('v2');
    expect(welcome?.version).toBe('2.0.0');
    expect(welcome?.title).toBe('Welcome to Switchboard 2');
    expect(welcome?.steps.map((step) => step.id)).toEqual(['home', 'start', 'agents', 'agent', 'projects-crews', 'appearance']);
    expect(welcome?.steps.length).toBeLessThanOrEqual(MAX_V2_TOUR_STEPS);
    for (const step of welcome?.steps ?? []) {
      // Every step goes to its v2 page, names anchors and never vanishes silently.
      expect(step.v2Route, step.id).toBeTruthy();
      expect(step.anchors.length, step.id).toBeGreaterThan(0);
      expect(step.missing, step.id).not.toBeNull();
      expect(step.route, step.id).toBeUndefined();
    }
    expect(welcome?.steps.find((step) => step.id === 'appearance')?.anchors).toEqual(['v2-theme']);
  });

  it('the v2 tours are the welcome, the redrawn Project graph, its full screen, D140\'s remote update, Bring in a terminal conversation, pinned crews, D142\'s account hint, Model and Effort, D145\'s clean-up, D147\'s working time, D150\'s Done projects, moving folders (2.4.16), D152\'s complete move (2.4.21) and D154\'s move status (2.4.23); the classic What’s new gains the theme switch', () => {
    expect(isV2Tour(V2_WELCOME_ID)).toBe(true);
    expect(isV2Tour('graduated')).toBe(false);
    expect(isV2Tour(MAIN_TOUR_ID)).toBe(false);
    expect(v2Features().map((feature) => feature.id)).toEqual([V2_WELCOME_ID, 'project-graph', 'project-graph-fullscreen', 'remote-update', 'bring-in-terminal', 'crews-pin', 'account-hint', 'v2-model-effort', 'auto-clean-worktrees', 'working-time', 'projects-done', 'v2-move-folders', 'complete-move', 'move-status', 'chat-move', 'move-cleanup', 'conversation-only-move', 'pinned-projects', 'peer-computer-stats', 'mcp-sign-in', 'user-profiles', 'to-review', 'self-correcting-estimates', 'backup-restore', 'folder-bound-profile', 'terminals', 'cli-mode', 'profile-merge', 'profile-access', 'review-diff', 'pinned-conversations', 'profile-access-through', 'shared-layout-profiles', 'side-panel', 'terminals-rail', 'icon-rail', 'agent-terminal', 'mcp-mute', 'sidebar-resize', 'mcp-mute-sync', 'plan-before-start', 'pins-stay-in-folders', 'plan-parallel', 'tasks-by-agent', 'phone-everywhere', 'profile-github', 'stray-worktrees', 'profile-accounts', 'everyone-agents', 'plan-pause-tool', 'bind-existing-account', 'jira-interview', 'plugins-everywhere', 'head-dev', 'head-dev-access', 'move-fewer-blockers', 'plan-local-tests', 'artifact-access', 'sidebar-open', 'agent-find', 'memory-scale', 'artifact-ask', 'project-folder', 'step-watch', 'watch-status']);
    // D154 (2.4.23): Home's Moves card, the Moving to… badge, a failed move in Needs you.
    const status = WHATS_NEW.find((feature) => feature.id === 'move-status');
    expect(status).toMatchObject({ version: '2.4.23', ui: 'v2', decision: 'D154' });
    expect(status?.steps.map((step) => step.anchors)).toEqual([['v2-home-moves', 'v2-nav-home'], ['v2-move-badge'], ['v2-home-needs', 'v2-needs']]);
    expect(status?.steps[0]?.v2Route).toBe('/');
    // D152 (2.4.21): Works in in the Details, the Move dialog, a crew's Move crew to computer….
    const complete = WHATS_NEW.find((feature) => feature.id === 'complete-move');
    expect(complete).toMatchObject({ version: '2.4.21', ui: 'v2', decision: 'D152' });
    expect(complete?.steps.map((step) => step.anchors)).toEqual([['v2-agent-works-in', 'v2-agent-details'], ['v2-agent-details'], ['v2-crew-menu', 'v2-nav-crews', 'v2-tab-more']]);
    // 2.4.16: one step on Agents' Folders heading (a folder drop target), else Agents in the rail or the phone's tab.
    const moveFolders = WHATS_NEW.find((feature) => feature.id === 'v2-move-folders');
    expect(moveFolders).toMatchObject({ version: '2.4.16', ui: 'v2', decision: 'D131' });
    expect(moveFolders?.steps.map((step) => step.anchors)).toEqual([['v2-tree-folders', 'v2-nav-agents', 'v2-tab-agents']]);
    expect(moveFolders?.steps[0]?.v2Route).toBe('/agents');
    // D150 (2.4.14): one step on Projects, the Done section's toggle.
    const done = WHATS_NEW.find((feature) => feature.id === 'projects-done');
    expect(done).toMatchObject({ version: '2.4.14', ui: 'v2', decision: 'D150' });
    expect(done?.steps.map((step) => step.anchors)).toEqual([['v2-projects-done', 'v2-nav-projects', 'v2-tab-more']]);
    expect(done?.steps[0]?.v2Route).toBe('/projects');
    // D147 (2.4.11): one step on Tasks, the estimates' accuracy and a card's estimate line.
    const working = WHATS_NEW.find((feature) => feature.id === 'working-time');
    expect(working).toMatchObject({ version: '2.4.11', ui: 'v2', decision: 'D147' });
    expect(working?.steps.map((step) => step.anchors)).toEqual([['v2-tasks-accuracy', 'v2-todo-estimate', 'v2-nav-tasks', 'v2-tab-more']]);
    expect(working?.steps[0]?.v2Route).toBe('/tasks');
    // D145 (2.4.8): one step, on the clean-up switch in Advanced › Agents & separate copies.
    const autoClean = WHATS_NEW.find((feature) => feature.id === 'auto-clean-worktrees');
    expect(autoClean?.version).toBe('2.4.8');
    expect(autoClean?.ui).toBe('v2');
    expect(autoClean?.steps.map((step) => step.anchors)).toEqual([['setting-auto-clean']]);
    expect(autoClean?.steps[0]?.v2Route).toBe('/settings/advanced/sessions');
    // Fixes after 2.0 (2.4.7): Model and Effort instead of Smart / Fast, on Home's model picker, else + New.
    const modelEffort = WHATS_NEW.find((feature) => feature.id === 'v2-model-effort');
    expect(modelEffort?.version).toBe('2.4.7');
    expect(modelEffort?.ui).toBe('v2');
    expect(modelEffort?.steps.map((step) => step.anchors)).toEqual([['v2-start-model', 'v2-new']]);
    expect(modelEffort?.steps[0]?.v2Route).toBe('/');
    // D142 (2.4.7): one step, on the "can't switch accounts" line in Advanced › Accounts, else the Claude Code accounts.
    const hint = WHATS_NEW.find((feature) => feature.id === 'account-hint');
    expect(hint?.version).toBe('2.4.7');
    expect(hint?.ui).toBe('v2');
    expect(hint?.steps.map((step) => step.anchors)).toEqual([['account-hint', 'accounts-list']]);
    expect(hint?.steps[0]?.v2Route).toBe('/settings/advanced/accounts');
    // D16 in v2 (2.4.4): one step, on Agents' "Bring in from a terminal", else the + New button.
    const bringIn = WHATS_NEW.find((feature) => feature.id === 'bring-in-terminal');
    expect(bringIn?.version).toBe('2.4.4');
    expect(bringIn?.ui).toBe('v2');
    expect(bringIn?.steps.map((step) => step.anchors)).toEqual([['v2-tree-bring-in', 'v2-new']]);
    expect(bringIn?.steps[0]?.v2Route).toBe('/agents');
    // Pinned crews (2.4.4): one step, on the rail's Pinned list, else Crews in the rail or More.
    const crews = WHATS_NEW.find((feature) => feature.id === 'crews-pin');
    expect(crews?.version).toBe('2.4.4');
    expect(crews?.ui).toBe('v2');
    expect(crews?.steps.map((step) => step.anchors)).toEqual([['v2-rail-pins', 'v2-nav-crews', 'v2-tab-more']]);
    expect(crews?.steps[0]?.v2Route).toBe('/crews');
    // D140 (2.4.3): one step, on a paired computer's update line in Settings › Computers.
    const remote = WHATS_NEW.find((feature) => feature.id === 'remote-update');
    expect(remote?.version).toBe('2.4.3');
    expect(remote?.steps.map((step) => step.anchors)).toEqual([['v2-computer-update']]);
    expect(remote?.steps[0]?.v2Route).toBe('/settings/computers');
    // The redrawn Project graph (2.4.2): one step, on the graph when it is on screen, else on Projects in the rail or More.
    const graph = WHATS_NEW.find((feature) => feature.id === 'project-graph');
    expect(graph?.version).toBe('2.4.2');
    expect(graph?.steps.map((step) => step.anchors)).toEqual([['v2-project-graph', 'v2-nav-projects', 'v2-tab-more']]);
    expect(graph?.steps[0]?.v2Route).toBe('/projects');
    // Its full screen (2.4.3): a tour of its own (a tour once seen never opens again, whatever its version).
    const full = WHATS_NEW.find((feature) => feature.id === 'project-graph-fullscreen');
    expect(full?.version).toBe('2.4.3');
    expect(full?.ui).toBe('v2');
    expect(full?.steps.map((step) => step.anchors)).toEqual([['v2-graph-fullscreen', 'v2-project-graph', 'v2-nav-projects', 'v2-tab-more']]);
    const themes = WHATS_NEW.find((feature) => feature.id === 'two-themes');
    expect(themes?.ui).toBeUndefined();
    expect(themes?.steps[0]?.anchors).toEqual(['theme-switch']);
    expect(themes?.steps[0]?.route).toEqual({ view: 'settings', section: 'appearance' });
    // The welcome covers only classic tours that exist.
    for (const id of V2_COVERS) expect(WHATS_NEW.some((feature) => feature.id === id && feature.ui !== 'v2'), id).toBe(true);
  });

  it('each UI runs only its own tours', () => {
    expect(toursForUi([MAIN_TOUR_ID, 'graduated', V2_WELCOME_ID, 'two-themes'], 'classic')).toEqual([MAIN_TOUR_ID, 'graduated', 'two-themes']);
    expect(toursForUi([MAIN_TOUR_ID, 'graduated', V2_WELCOME_ID], 'v2')).toEqual([V2_WELCOME_ID]);
    expect(v2ToursOf(['graduated', 'nope', V2_WELCOME_ID])).toEqual([V2_WELCOME_ID]);
  });
});

describe('opening by itself in v2', () => {
  it('an existing install whose welcome is pending opens it (and only it)', () => {
    const state = stateOf({ graduated: 'pending', 'two-themes': 'pending', [V2_WELCOME_ID]: 'pending', drafts: 'pending' });
    expect(v2AutoTours(state)).toEqual([V2_WELCOME_ID]);
    // The classic gate never opens the welcome.
    expect(toursForUi(pendingTours(state), 'classic')).toEqual(['drafts', 'graduated', 'two-themes']);
    expect(coveredByWelcome(state)).toEqual(['graduated', 'two-themes']);
  });

  it('a brand-new install (only the main tour queued) opens the welcome in v2 and keeps the main tour for Classic', () => {
    const state = stateOf({}, { main: 'pending' });
    expect(v2AutoTours(state)).toEqual([V2_WELCOME_ID]);
    expect(pendingTours(state)).toEqual([MAIN_TOUR_ID]);
    expect(coveredByWelcome(state)).toEqual([]);
  });

  it('once seen or skipped, never again; never with auto-open off (tests, demo)', () => {
    expect(v2AutoTours(stateOf({ [V2_WELCOME_ID]: 'completed' }))).toEqual([]);
    expect(v2AutoTours(stateOf({ [V2_WELCOME_ID]: 'skipped' }))).toEqual([]);
    expect(v2AutoTours(stateOf({ [V2_WELCOME_ID]: 'pending' }, { autoOpen: false }))).toEqual([]);
    expect(coveredByWelcome(stateOf({ graduated: 'completed', 'two-themes': null }))).toEqual([]);
  });
});

describe('the v2 host’s rules', () => {
  const step = (over: Partial<Parameters<typeof missingMove>[0]>) => ({ id: 's', title: 't', what: 'w', todo: ['x'], anchors: ['a'], missing: null, ...over });

  it('a step goes to its v2 page; the agent step to the newest open agent, or its card when there is none', () => {
    expect(v2PathOf(step({ v2Route: '/agents' }), null)).toBe('/agents');
    expect(v2PathOf(step({ v2Route: 'agent' }), 'a 1')).toBe('/agents/a%201');
    expect(v2PathOf(step({ v2Route: 'agent' }), null)).toBe('none');
    expect(v2PathOf(step({}), 'x')).toBeNull();
  });

  it('a missing anchor shows the centred card, or skips an optional step in the direction of travel', () => {
    expect(missingMove(step({ missing: 'm' }), 0, 3, 1)).toEqual({ kind: 'centre' });
    expect(missingMove(step({}), 1, 3, 1)).toEqual({ kind: 'step', index: 2 });
    expect(missingMove(step({}), 1, 3, -1)).toEqual({ kind: 'step', index: 0 });
    expect(missingMove(step({}), 2, 3, 1)).toEqual({ kind: 'end' });
  });

  it('the card’s words', () => {
    expect(nextLabel(0, 6, 0, TOUR_WORDS)).toBe('Next');
    expect(nextLabel(5, 6, 0, TOUR_WORDS)).toBe('Done');
    expect(nextLabel(5, 6, 1, TOUR_WORDS)).toBe('Next tour');
    expect(v2KickerOf(V2_WELCOME_ID, 0, 1)).toBe('What’s new · Welcome to Switchboard 2');
    expect(v2KickerOf(V2_WELCOME_ID, 0, 2)).toBe('What’s new · Welcome to Switchboard 2 (1 of 2)');
    expect(v2StepsOf('graduated')).toEqual([]);
    expect(v2StepsOf(V2_WELCOME_ID)).toBe(welcome?.steps);
  });

  it('the run store starts only v2 tours; a replay records nothing it covers', () => {
    startV2Tours(['graduated'], { replay: false });
    expect(v2TourRunning()).toBe(false);
    startV2Tours([V2_WELCOME_ID], { replay: true, covers: ['graduated'] });
    expect(v2TourRunning()).toBe(true);
    endV2Tours();
    expect(v2TourRunning()).toBe(false);
  });
});
