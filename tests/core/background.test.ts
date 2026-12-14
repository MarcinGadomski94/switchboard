import { describe, expect, it } from 'vitest';
import type { BackgroundTask } from '../../src/core/api.ts';
import { ActivityTracker } from '../../src/core/derive/activity.ts';
import { PLAN_BACKGROUND_HOLD_MS, planBackgroundWait } from '../../src/core/plans.ts';
import {
  BACKGROUND_QUIET_MS,
  BACKGROUND_SHELL_WAIT_MS,
  BACKGROUND_WAIT_MS,
  BackgroundTracker,
  type TaskStart,
  backgroundSummary,
  backgroundWait,
  backgroundAppCount,
  backgroundAppsText,
  isLongRunningCommand,
  isFinishingCommand,
  isLeftRunning,
  isShellTask,
  isWaitTask,
  endsTask,
  githubCommand,
  isGithubWait,
  parseTaskNotification,
  startedSummary,
  taskKind,
  workflowSummary,
} from '../../src/core/derive/background.ts';

/**
 * D30 background work (`src/core/derive/background.ts`, `docs/derivations.md` →
 * *Background work*): which calls start a background task, when it ends, and how
 * the live activity shows it while no turn runs.
 */

const T0 = Date.parse('2026-09-28T10:00:00.000Z');
const iso = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString();

/** The CLI's texts (the D30 probe and CLI 2.1.283's code). */
const BASH_STARTED = (id: string): string =>
  `Command running in background with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output. You will be notified when it completes. To check interim output, use Read on that file path.`;
const AGENT_LAUNCHED = (id: string): string =>
  `Async agent launched successfully. (This tool result is internal metadata — never quote or paste any part of it, including the agentId below, into a user-facing reply.) agentId: ${id} (internal ID - do not mention to user.)`;
const MONITOR_STARTED = (id: string): string =>
  `Monitor started (task ${id}, timeout 300000ms). You will be notified on each event. Keep working — do not poll or sleep.`;
const GH_WAIT = 'cd /work/repo && for i in $(seq 1 60); do gh run view 4242 --json status --jq .status | grep -qx completed && break; sleep 20; done';

function world() {
  let clock = T0;
  const tracker = new BackgroundTracker({ now: () => new Date(clock) });
  return {
    tracker,
    tick(seconds: number) {
      clock += seconds * 1000;
    },
  };
}

describe('GitHub waits and summaries', () => {
  it('a command that uses gh run, gh pr checks or gh workflow is a GitHub wait', () => {
    expect(isGithubWait('gh run view 42')).toBe(true);
    expect(isGithubWait('gh run watch 42 --exit-status')).toBe(true);
    expect(isGithubWait(GH_WAIT)).toBe(true);
    expect(isGithubWait('until gh pr checks 17; do sleep 30; done')).toBe(true);
    expect(isGithubWait('gh  pr   checks 17 --watch')).toBe(true);
    expect(isGithubWait('gh workflow run deploy.yml')).toBe(true);
    expect(isGithubWait('gh pr view 17')).toBe(false);
    expect(isGithubWait('npm run dev')).toBe(false);
    expect(isGithubWait('sigh run')).toBe(false);
    expect(isGithubWait('echo "high runway"')).toBe(false);
  });

  it('the summary of a GitHub wait is its gh command, cut at the next shell separator', () => {
    expect(githubCommand(GH_WAIT)).toBe('gh run view 4242 --json status --jq .status');
    expect(githubCommand('cd x && for i in $(seq 1 60); do gh run view 42 --json status; sleep 20; done')).toBe('gh run view 42 --json status');
    expect(githubCommand('gh pr checks 17 --watch && echo ok')).toBe('gh pr checks 17 --watch');
    expect(githubCommand('$(gh run list --limit 1)')).toBe('gh run list --limit 1');
    expect(githubCommand('npm test')).toBeNull();
    expect(githubCommand(`gh run view ${'9'.repeat(200)}`)).toHaveLength(80);
  });

  it('backgroundSummary: D19 summaries, the gh command for a GitHub wait, a monitor\'s description, a wake-up\'s reason', () => {
    expect(backgroundSummary('Bash', { command: 'npm run dev\n# later' })).toBe('npm run dev');
    expect(backgroundSummary('Bash', { command: GH_WAIT, run_in_background: true })).toBe('gh run view 4242 --json status --jq .status');
    expect(backgroundSummary('Agent', { description: 'Review the diff', run_in_background: true })).toBe('Review the diff');
    expect(backgroundSummary('Task', {})).toBe('Task');
    expect(backgroundSummary('Monitor', { description: 'Deploy log', command: 'tail -f deploy.log' })).toBe('Deploy log');
    expect(backgroundSummary('Monitor', { command: 'tail -f deploy.log\nmore' })).toBe('tail -f deploy.log');
    expect(backgroundSummary('Monitor', { command: 'gh run watch 42' })).toBe('gh run watch 42');
    expect(backgroundSummary('Monitor', {})).toBe('Monitor');
    expect(backgroundSummary('ScheduleWakeup', { delaySeconds: 600, reason: 'Check the CI run again' })).toBe('Check the CI run again');
    expect(backgroundSummary('ScheduleWakeup', { delaySeconds: 600 })).toBe('ScheduleWakeup');
  });
});

describe('task notifications as text', () => {
  it('parses <task-notification> with its task id, tool use id and status; other text is not one', () => {
    const text = [
      '<task-notification>',
      '<task-id>b6kg3qgya</task-id>',
      '<tool-use-id>toolu_01AB</tool-use-id>',
      '<output-file>/tmp/tasks/b6kg3qgya.output</output-file>',
      '<status>completed</status>',
      '<summary>Background command "sleep 5; echo done" completed (exit code 0)</summary>',
      '</task-notification>',
    ].join('\n');
    const parsed = parseTaskNotification(text);
    expect(parsed).toEqual({ taskId: 'b6kg3qgya', toolUseId: 'toolu_01AB', status: 'completed' });
    expect(endsTask(parsed!)).toBe(true);
    expect(parseTaskNotification('<task-notification> <task-id>t1</task-id> <status>killed</status> </task-notification>')).toEqual({ taskId: 't1', toolUseId: null, status: 'killed' });
    expect(endsTask({ taskId: 'm1', toolUseId: null, status: null })).toBe(false);
    expect(parseTaskNotification('Please check <task-notification>')).toBeNull();
    expect(parseTaskNotification('<task-notification></task-notification>')).toBeNull();
    expect(parseTaskNotification('hello')).toBeNull();
  });
});

describe('BackgroundTracker (pure)', () => {
  it('a background Bash is added from its tool_use + the confirming tool_result, and removed by its task notification (tool use id)', () => {
    const w = world();
    w.tracker.called('toolu_1', 'Bash', { command: 'sleep 5; echo done', run_in_background: true });
    w.tick(1);
    expect(w.tracker.list()).toEqual([]);
    expect(w.tracker.resulted('toolu_1', { text: BASH_STARTED('b6kg3qgya'), isError: false, detail: { backgroundTaskId: 'b6kg3qgya' } })).toBe(true);
    expect(w.tracker.list()).toEqual([
      { id: 'b6kg3qgya', toolUseId: 'toolu_1', kind: 'bash', summary: 'sleep 5; echo done', startedAt: iso(0), github: false, waiting: true },
    ]);
    // A notification of something else changes nothing.
    expect(w.tracker.notified('other', 'toolu_9')).toBe(false);
    expect(w.tracker.list()).toHaveLength(1);
    expect(w.tracker.notified('b6kg3qgya', 'toolu_1')).toBe(true);
    expect(w.tracker.list()).toEqual([]);
  });

  it('the task id alone ends a task when the notification has no tool use id; the id comes from the text without tool_use_result', () => {
    const w = world();
    w.tracker.called('toolu_1', 'Bash', { command: GH_WAIT, run_in_background: true });
    w.tracker.resulted('toolu_1', { text: BASH_STARTED('bx1'), isError: false });
    expect(w.tracker.list()[0]).toMatchObject({ id: 'bx1', github: true, summary: 'gh run view 4242 --json status --jq .status' });
    expect(w.tracker.notified('bx1', null)).toBe(true);
    expect(w.tracker.list()).toEqual([]);
  });

  it('only confirmed starts count: a foreground Bash, an error, a command the CLI ends with the turn, other tools', () => {
    const w = world();
    w.tracker.called('t1', 'Bash', { command: 'npm test' });
    w.tracker.resulted('t1', { text: 'ok\n2 passed', isError: false });
    w.tracker.called('t2', 'Bash', { command: 'sleep 99', run_in_background: true });
    w.tracker.resulted('t2', { text: 'Blocked: sleep', isError: true });
    w.tracker.called('t3', 'Bash', { command: 'npm run dev', run_in_background: true });
    w.tracker.resulted('t3', {
      text: `${BASH_STARTED('b3')} If it exits while you are still working you will be notified, but it is terminated when you give your final response and no notification can follow that.`,
      isError: false,
    });
    w.tracker.called('t4', 'Read', { file_path: 'a.ts' });
    w.tracker.resulted('t4', { text: BASH_STARTED('b4'), isError: false });
    w.tracker.called('t5', 'Agent', { description: 'Foreground', subagent_type: 'general-purpose' });
    w.tracker.resulted('t5', { text: 'The agent found 3 files.', isError: false });
    // A result without its call (e.g. a subagent's) adds nothing.
    expect(w.tracker.resulted('t6', { text: BASH_STARTED('b6'), isError: false })).toBe(false);
    expect(w.tracker.list()).toEqual([]);
  });

  it('a command moved to the background after its timeout counts too (the CLI notifies it the same way)', () => {
    const w = world();
    w.tracker.called('t1', 'Bash', { command: 'npm run e2e' });
    w.tracker.resulted('t1', { text: 'Command did not complete within its 120s timeout and was moved to the background (ID: bmv1). Output is being written to: /tmp/x.', isError: false });
    expect(w.tracker.list()).toMatchObject([{ id: 'bmv1', kind: 'bash', summary: 'npm run e2e', github: false }]);
  });

  it('an async Agent, a Monitor (pending until its own notification) and a wake-up; several tasks oldest first', () => {
    const w = world();
    w.tracker.called('ta', 'Agent', { description: 'Review the diff', subagent_type: 'general-purpose', run_in_background: true });
    w.tracker.resulted('ta', { text: AGENT_LAUNCHED('a8d1'), isError: false, detail: { status: 'async_launched', agentId: 'a8d1' } });
    w.tick(10);
    w.tracker.called('tm', 'Monitor', { command: 'gh run watch 42', description: 'CI run 42' });
    w.tracker.resulted('tm', { text: MONITOR_STARTED('mon7'), isError: false });
    w.tick(5);
    w.tracker.called('tw', 'ScheduleWakeup', { delaySeconds: 600, reason: 'Check CI again', prompt: '/loop check CI' });
    w.tracker.resulted('tw', { text: 'Next wake-up scheduled.', isError: false });
    expect(w.tracker.list()).toEqual([
      { id: 'a8d1', toolUseId: 'ta', kind: 'agent', summary: 'Review the diff', startedAt: iso(0), github: false, waiting: true },
      // A monitor's GitHub wait reads like a Bash one: its gh command.
      { id: 'mon7', toolUseId: 'tm', kind: 'monitor', summary: 'gh run watch 42', startedAt: iso(10), github: true, waiting: true },
      { id: 'tw', toolUseId: 'tw', kind: 'wakeup', summary: 'Check CI again', startedAt: iso(15), wakeAt: iso(615), github: false, waiting: true },
    ]);
    // The agent ends (its notification carries the Agent call's id).
    expect(w.tracker.notified('a8d1', 'ta')).toBe(true);
    // The next turn starts: the wake-up has fired; the monitor stays.
    w.tracker.turnStarted();
    expect(w.tracker.list().map((t) => t.kind)).toEqual(['monitor']);
    expect(w.tracker.notified('mon7', null)).toBe(true);
    expect(w.tracker.list()).toEqual([]);
  });

  it('a wake-up with stop: true, a missing delay or an error schedules nothing; an async agent without its id keeps the tool use id', () => {
    const w = world();
    w.tracker.called('w1', 'ScheduleWakeup', { stop: true });
    w.tracker.resulted('w1', { text: 'Loop stopped.', isError: false });
    w.tracker.called('w2', 'ScheduleWakeup', { reason: 'x' });
    w.tracker.resulted('w2', { text: 'ok', isError: false });
    w.tracker.called('w3', 'ScheduleWakeup', { delaySeconds: 60 });
    w.tracker.resulted('w3', { text: 'Scheduling a /loop wakeup requires classifier review.', isError: true });
    expect(w.tracker.list()).toEqual([]);
    w.tracker.called('a1', 'Task', { description: 'Old-style task', run_in_background: true });
    w.tracker.resulted('a1', { text: 'Async agent launched successfully.', isError: false });
    expect(w.tracker.list()).toMatchObject([{ id: 'a1', toolUseId: 'a1', kind: 'agent', summary: 'Old-style task' }]);
  });

  it('a notification that comes before the confirming result: the start adds nothing', () => {
    const w = world();
    w.tracker.called('t1', 'Bash', { command: 'true', run_in_background: true });
    expect(w.tracker.notified('bq', 't1')).toBe(false);
    expect(w.tracker.resulted('t1', { text: BASH_STARTED('bq'), isError: false })).toBe(false);
    expect(w.tracker.list()).toEqual([]);
  });

  it('the process ending (exit, pause) clears every task', () => {
    const w = world();
    w.tracker.called('t1', 'Bash', { command: 'npm run dev', run_in_background: true });
    w.tracker.resulted('t1', { text: BASH_STARTED('b1'), isError: false });
    w.tracker.called('t2', 'Monitor', { command: 'tail -f x' });
    w.tracker.resulted('t2', { text: MONITOR_STARTED('m2'), isError: false });
    w.tracker.called('t3', 'Bash', { command: 'sleep 1', run_in_background: true });
    expect(w.tracker.list()).toHaveLength(2);
    w.tracker.clear();
    expect(w.tracker.list()).toEqual([]);
    // A call cut off by the exit adds nothing later.
    expect(w.tracker.resulted('t3', { text: BASH_STARTED('b3'), isError: false })).toBe(false);
  });
});

describe('the live activity with background tasks (ActivityTracker.snapshot)', () => {
  it('while a turn runs: the turn\'s state, the list rides along; after the turn: `background` since the oldest task; null once none is left', () => {
    let clock = T0;
    const now = () => new Date(clock);
    const activity = new ActivityTracker({ mainAgentId: 'main', now });
    const background = new BackgroundTracker({ now });
    activity.startTurn();
    activity.toolStarted('main', 't1', 'Bash', { command: GH_WAIT, run_in_background: true });
    background.called('t1', 'Bash', { command: GH_WAIT, run_in_background: true });
    clock += 1_000;
    activity.toolEnded('t1');
    background.resulted('t1', { text: BASH_STARTED('b1'), isError: false });
    const during = activity.snapshot(background.list());
    expect(during).toMatchObject({ state: 'thinking', turnStartedAt: iso(0), thinkingTokens: null });
    expect(during?.background).toEqual([
      { id: 'b1', toolUseId: 't1', kind: 'bash', summary: 'gh run view 4242 --json status --jq .status', startedAt: iso(0), github: true, waiting: true },
    ]);
    clock += 2_000;
    activity.endTurn();
    const after = activity.snapshot(background.list());
    expect(after).toEqual({
      turnStartedAt: iso(0),
      state: 'background',
      since: iso(0),
      tool: 'Bash',
      summary: 'gh run view 4242 --json status --jq .status',
      thinkingTokens: null,
      agents: { main: { state: 'background', since: iso(0), startedAt: iso(0), tool: 'Bash', summary: 'gh run view 4242 --json status --jq .status' } },
      background: during?.background,
    });
    background.notified('b1', 't1');
    expect(activity.snapshot(background.list())).toBeNull();
    // Without background tasks nothing changes (D19): idle is null, a turn has an empty list.
    expect(activity.snapshot()).toBeNull();
    activity.startTurn();
    expect(activity.snapshot()?.background).toEqual([]);
  });
});

/**
 * D43: background workflows and every other background task the CLI reports
 * (`system/task_started`), CLI 2.1.284's wordings (read in its code).
 */
describe('every background task counts (D43)', () => {
  const SUMMARY = 'Read-only audit of CRM contacts and deals';
  /** The Workflow tool's result text for a background launch (its `mapToolResultToToolResultBlockParam`). */
  const WORKFLOW_LAUNCHED = (id: string, summary: string | null = SUMMARY): string =>
    `Workflow launched in background. Task ID: ${id}${summary ? `\nSummary: ${summary}` : ''}\nTranscript dir: /tmp/wf/transcripts\nScript file: /tmp/wf/crm-audit.js\n(Edit this file with Write/Edit and re-invoke Workflow with {scriptPath: "/tmp/wf/crm-audit.js"} to iterate without resending the script.)\n\nYou will be notified when it completes. Use /workflows to watch live progress.`;
  const LAUNCH_DETAIL = (id: string) => ({ status: 'async_launched', taskId: id, taskType: 'local_workflow', workflowName: 'crm-audit', runId: 'wf_0123456789ab', summary: SUMMARY });
  const SCRIPT = { script: "export const meta = { name: 'crm-audit', description: 'Read-only audit of CRM contacts and deals', phases: [] }" };
  const start = (fields: Partial<TaskStart> & { taskId: string }): TaskStart => ({ toolUseId: null, taskType: null, description: null, backgrounded: null, ...fields });

  it('taskKind maps the CLI\'s task types; startedSummary reads the description (a workflow\'s name, else the type, without one)', () => {
    expect(taskKind('local_bash')).toBe('bash');
    expect(taskKind('local_agent')).toBe('agent');
    expect(taskKind('local_workflow')).toBe('workflow');
    for (const other of ['remote_agent', 'monitor_mcp', 'monitor_ws', 'mcp_task', 'dream', 'in_process_teammate', 'fake_task', null]) expect(taskKind(other)).toBe('task');
    expect(startedSummary(start({ taskId: 'k1', taskType: 'mcp_task', description: 'Export the report\nsecond line' }))).toBe('Export the report');
    expect(startedSummary(start({ taskId: 'w1', taskType: 'local_workflow', workflowName: 'nightly-audit' }))).toBe('nightly-audit');
    expect(startedSummary(start({ taskId: 'd1', taskType: 'dream' }))).toBe('dream');
    expect(startedSummary(start({ taskId: 'b1', taskType: 'local_bash', description: 'cd x && gh run watch 42; echo ok' }))).toBe('gh run watch 42');
    expect(startedSummary(start({ taskId: 'x1', description: 'y'.repeat(200) }))).toHaveLength(80);
  });

  it('workflowSummary: the result\'s Summary line, else its structured summary, the task_started description, the call\'s description or name', () => {
    expect(workflowSummary({ text: WORKFLOW_LAUNCHED('w1'), isError: false }, SCRIPT)).toBe(SUMMARY);
    // The developer's evidence, as it read on screen (one line): the summary still comes from the text.
    expect(workflowSummary({ text: `Workflow launched in background. Task ID: wbetnz0pi Summary: ${SUMMARY}`, isError: false }, SCRIPT)).toBe(SUMMARY);
    expect(workflowSummary({ text: WORKFLOW_LAUNCHED('w1', null), isError: false, detail: { summary: 'From the detail' } }, SCRIPT)).toBe('From the detail');
    expect(workflowSummary({ text: WORKFLOW_LAUNCHED('w1', null), isError: false }, SCRIPT, 'From task_started')).toBe('From task_started');
    expect(workflowSummary({ text: WORKFLOW_LAUNCHED('w1', null), isError: false }, { description: 'Audit the CRM', script: 'x' })).toBe('Audit the CRM');
    expect(workflowSummary({ text: WORKFLOW_LAUNCHED('w1', null), isError: false }, { name: 'deep-research' })).toBe('deep-research');
    expect(workflowSummary({ text: WORKFLOW_LAUNCHED('w1', null), isError: false }, SCRIPT)).toBe('Workflow');
    expect(backgroundSummary('Workflow', { name: 'deep-research', args: 'x' })).toBe('deep-research');
  });

  it('a workflow launch: held while the call runs, pending from its confirming result (id and summary from the text), gone on its notification', () => {
    const w = world();
    w.tracker.called('tw', 'Workflow', SCRIPT);
    w.tick(1);
    // The CLI registers the task during the call: its task_started comes before the result and is held for it.
    expect(w.tracker.started(start({ taskId: 'wbetnz0pi', toolUseId: 'tw', taskType: 'local_workflow', description: SUMMARY, workflowName: 'crm-audit' }))).toBe(false);
    expect(w.tracker.list()).toEqual([]);
    expect(w.tracker.resulted('tw', { text: WORKFLOW_LAUNCHED('wbetnz0pi'), isError: false, detail: LAUNCH_DETAIL('wbetnz0pi') })).toBe(true);
    expect(w.tracker.list()).toEqual([{ id: 'wbetnz0pi', toolUseId: 'tw', kind: 'workflow', summary: SUMMARY, startedAt: iso(0), github: false, waiting: true }]);
    // A progress update (no terminal status) changes nothing; the notification ends it.
    expect(w.tracker.updated('wbetnz0pi', 'running', null)).toBe(false);
    expect(w.tracker.list()).toHaveLength(1);
    expect(w.tracker.notified('wbetnz0pi', 'tw')).toBe(true);
    expect(w.tracker.list()).toEqual([]);
  });

  it('a workflow without its task_started (the text alone), a remote launch, a terminal task_updated ends it; a failed compile or an error launches nothing', () => {
    const w = world();
    w.tracker.called('t1', 'Workflow', { name: 'nightly' });
    expect(w.tracker.resulted('t1', { text: WORKFLOW_LAUNCHED('wa1', null), isError: false })).toBe(true);
    w.tracker.called('t2', 'Workflow', SCRIPT);
    const remote = `Workflow launched in a remote CCR session. Task ID: rq2\nSession: https://claude.ai/code/s\nSummary: ${SUMMARY}\n\nThe workflow runs against a fresh clone of the pushed branch; …`;
    expect(w.tracker.resulted('t2', { text: remote, isError: false, detail: { status: 'remote_launched', taskId: 'rq2', taskType: 'remote_agent' } })).toBe(true);
    expect(w.tracker.list()).toMatchObject([
      { id: 'wa1', kind: 'workflow', summary: 'nightly' },
      { id: 'rq2', kind: 'workflow', summary: SUMMARY },
    ]);
    // `system/task_updated` with a terminal status ends a task like its notification (by task id).
    expect(w.tracker.updated('wa1', 'completed', null)).toBe(true);
    expect(w.tracker.updated('rq2', 'killed', null)).toBe(true);
    expect(w.tracker.list()).toEqual([]);

    w.tracker.called('t3', 'Workflow', SCRIPT);
    expect(w.tracker.resulted('t3', { text: 'Workflow script has a syntax error and was not launched:\nUnexpected token', isError: true, detail: { ...LAUNCH_DETAIL('wx3'), error: 'Unexpected token' } })).toBe(false);
    w.tracker.called('t4', 'Workflow', { runId: 'wf_0123456789ab' });
    expect(w.tracker.resulted('t4', { text: 'Workflow wf_0123456789ab: 3 of 5 agents done', isError: false })).toBe(false);
    expect(w.tracker.list()).toEqual([]);
  });

  it('a task_started with an unknown type is pending (kind task, its description) until its notification; without a tool use id its task id stands in', () => {
    const w = world();
    expect(w.tracker.started(start({ taskId: 'k7', taskType: 'fake_task', description: 'Export the quarterly report' }))).toBe(true);
    w.tick(5);
    expect(w.tracker.started(start({ taskId: 'k8', toolUseId: 'toolu_mcp', taskType: 'mcp_task', description: 'mcp__drive__export' }))).toBe(true);
    expect(w.tracker.list()).toEqual([
      { id: 'k7', toolUseId: 'k7', kind: 'task', summary: 'Export the quarterly report', startedAt: iso(0), github: false, waiting: true },
      { id: 'k8', toolUseId: 'toolu_mcp', kind: 'task', summary: 'mcp__drive__export', startedAt: iso(5), github: false, waiting: true },
    ]);
    // The same task reported again is no second entry.
    expect(w.tracker.started(start({ taskId: 'k7', taskType: 'fake_task', description: 'again' }))).toBe(false);
    expect(w.tracker.list()).toHaveLength(2);
    expect(w.tracker.notified('k7', null)).toBe(true);
    expect(w.tracker.notified(null, 'toolu_mcp')).toBe(true);
    expect(w.tracker.list()).toEqual([]);
    // A shell or a subagent the CLI reports without a known call: bash (with D30's GitHub flag) and agent.
    w.tracker.started(start({ taskId: 'b9', toolUseId: 'toolu_sub', taskType: 'local_bash', description: 'gh run watch 42 --exit-status', backgrounded: true }));
    w.tracker.started(start({ taskId: 'a9', toolUseId: 'toolu_sub2', taskType: 'local_agent', description: 'Review the diff', backgrounded: true }));
    expect(w.tracker.list()).toMatchObject([
      { id: 'b9', kind: 'bash', summary: 'gh run watch 42 --exit-status', github: true },
      { id: 'a9', kind: 'agent', summary: 'Review the diff', github: false },
    ]);
  });

  it('no double entry when both the tool result and task_started arrive, in either order', () => {
    const w = world();
    // task_started first (the CLI's order): held, then the result registers the call's task (D30's fields).
    w.tracker.called('t1', 'Bash', { command: GH_WAIT, run_in_background: true });
    w.tracker.started(start({ taskId: 'b1', toolUseId: 't1', taskType: 'local_bash', description: GH_WAIT, backgrounded: true }));
    w.tracker.resulted('t1', { text: BASH_STARTED('b1'), isError: false, detail: { backgroundTaskId: 'b1' } });
    // The result first: the later task_started of the same task (by tool use id, or by task id) adds nothing.
    w.tick(2);
    w.tracker.called('t2', 'Workflow', SCRIPT);
    w.tracker.resulted('t2', { text: WORKFLOW_LAUNCHED('w2'), isError: false });
    expect(w.tracker.started(start({ taskId: 'w2', toolUseId: 't2', taskType: 'local_workflow', description: SUMMARY }))).toBe(false);
    expect(w.tracker.started(start({ taskId: 'w2', taskType: 'local_workflow', description: SUMMARY }))).toBe(false);
    w.tracker.called('t3', 'Agent', { description: 'Review the diff', run_in_background: true });
    w.tracker.resulted('t3', { text: AGENT_LAUNCHED('a3'), isError: false, detail: { status: 'async_launched', agentId: 'a3' } });
    expect(w.tracker.started(start({ taskId: 'a3', toolUseId: 't3', taskType: 'local_agent', description: 'Review the diff', backgrounded: true }))).toBe(false);
    expect(w.tracker.list()).toEqual([
      { id: 'b1', toolUseId: 't1', kind: 'bash', summary: 'gh run view 4242 --json status --jq .status', startedAt: iso(0), github: true, waiting: true },
      { id: 'w2', toolUseId: 't2', kind: 'workflow', summary: SUMMARY, startedAt: iso(2), github: false, waiting: true },
      { id: 'a3', toolUseId: 't3', kind: 'agent', summary: 'Review the diff', startedAt: iso(2), github: false, waiting: true },
    ]);
  });

  it('a reported start whose result wording is unknown still counts (the call\'s kind); an error or a command that ends with the turn does not', () => {
    const w = world();
    w.tracker.called('t1', 'Monitor', { description: 'Deploy log', command: 'tail -f deploy.log' });
    w.tracker.started(start({ taskId: 'bm1', toolUseId: 't1', taskType: 'local_bash', description: 'Deploy log', backgrounded: true }));
    expect(w.tracker.resulted('t1', { text: 'Watching deploy.log (a new wording)', isError: false })).toBe(true);
    w.tracker.called('t2', 'Bash', { command: 'npm run dev', run_in_background: true });
    w.tracker.started(start({ taskId: 'b2', toolUseId: 't2', taskType: 'local_bash', description: 'npm run dev', backgrounded: true }));
    w.tracker.resulted('t2', { text: `${BASH_STARTED('b2')} It is terminated when you give your final response and no notification can follow that.`, isError: false });
    w.tracker.called('t3', 'Bash', { command: 'sleep 9', run_in_background: true });
    w.tracker.started(start({ taskId: 'b3', toolUseId: 't3', taskType: 'local_bash', description: 'sleep 9', backgrounded: true }));
    w.tracker.resulted('t3', { text: 'Blocked', isError: true });
    expect(w.tracker.list()).toEqual([{ id: 'bm1', toolUseId: 't1', kind: 'monitor', summary: 'Deploy log', startedAt: iso(0), github: false, waiting: false }]);
  });

  it('a foreground task counts once the CLI moves it to the background; an ambient one never; its end before the result cancels the start', () => {
    const w = world();
    // A foreground subagent: reported with is_backgrounded false, ended within the turn.
    w.tracker.called('t1', 'Agent', { description: 'Read hello.txt' });
    expect(w.tracker.started(start({ taskId: 'a1', toolUseId: 't1', taskType: 'local_agent', description: 'Read hello.txt', backgrounded: false }))).toBe(false);
    expect(w.tracker.updated('a1', 'completed', null)).toBe(false);
    w.tracker.resulted('t1', { text: '[Subagent hand-back] alpha line one', isError: false });
    expect(w.tracker.list()).toEqual([]);
    // A long foreground shell moved to the background after its timeout: held for the result, which registers it once.
    w.tracker.called('t2', 'Bash', { command: 'npm run e2e' });
    w.tracker.started(start({ taskId: 'b2', toolUseId: 't2', taskType: 'local_bash', description: 'npm run e2e', backgrounded: false }));
    expect(w.tracker.updated('b2', null, true)).toBe(false);
    w.tracker.resulted('t2', { text: 'Command did not complete within its 120s timeout and was moved to the background (ID: b2). Output is being written to: /tmp/x.', isError: false });
    expect(w.tracker.list()).toMatchObject([{ id: 'b2', toolUseId: 't2', kind: 'bash', summary: 'npm run e2e' }]);
    // A foreground task without a pending call moved to the background: pending from then, its start time kept.
    w.tick(3);
    w.tracker.started(start({ taskId: 'a4', toolUseId: 'toolu_sub', taskType: 'local_agent', description: 'Sub-review', backgrounded: false }));
    w.tick(3);
    expect(w.tracker.updated('a4', null, true)).toBe(true);
    expect(w.tracker.list().at(-1)).toEqual({ id: 'a4', toolUseId: 'toolu_sub', kind: 'agent', summary: 'Sub-review', startedAt: iso(3), github: false, waiting: true });
    // Ambient tasks (the CLI's own watchers) never count.
    expect(w.tracker.started(start({ taskId: 's5', taskType: 'monitor_ws', description: 'Artifact comments', ambient: true }))).toBe(false);
    // The end reported before the confirming result (by task id only, a terminal task_updated): nothing is added.
    w.tracker.called('t6', 'Workflow', SCRIPT);
    w.tracker.started(start({ taskId: 'w6', toolUseId: 't6', taskType: 'local_workflow', description: SUMMARY }));
    expect(w.tracker.updated('w6', 'failed', null)).toBe(false);
    expect(w.tracker.resulted('t6', { text: WORKFLOW_LAUNCHED('w6'), isError: false })).toBe(false);
    expect(w.tracker.list().map((t) => t.id)).toEqual(['b2', 'a4']);
  });

  it('the process ending (exit, pause) clears every task, held and foreground ones included', () => {
    const w = world();
    w.tracker.called('t1', 'Workflow', SCRIPT);
    w.tracker.resulted('t1', { text: WORKFLOW_LAUNCHED('w1'), isError: false });
    w.tracker.started(start({ taskId: 'k2', taskType: 'fake_task', description: 'x' }));
    w.tracker.called('t3', 'Workflow', SCRIPT);
    w.tracker.started(start({ taskId: 'w3', toolUseId: 't3', taskType: 'local_workflow', description: SUMMARY }));
    w.tracker.started(start({ taskId: 'a4', toolUseId: 'toolu_x', taskType: 'local_agent', description: 'fg', backgrounded: false }));
    expect(w.tracker.list()).toHaveLength(2);
    w.tracker.clear();
    expect(w.tracker.list()).toEqual([]);
    // Nothing held survives the exit.
    expect(w.tracker.resulted('t3', { text: WORKFLOW_LAUNCHED('w3'), isError: false })).toBe(false);
    expect(w.tracker.updated('a4', null, true)).toBe(false);
    expect(w.tracker.list()).toEqual([]);
  });

  it('the live activity: a workflow shows its tool (Workflow), a reported task none', () => {
    const activity = new ActivityTracker({ mainAgentId: 'main', now: () => new Date(T0) });
    const workflow = { id: 'w1', toolUseId: 't1', kind: 'workflow' as const, summary: SUMMARY, startedAt: iso(0), github: false };
    expect(activity.snapshot([workflow])).toMatchObject({ state: 'background', tool: 'Workflow', summary: SUMMARY, agents: { main: { state: 'background', tool: 'Workflow' } } });
    const task = { id: 'k1', toolUseId: 'k1', kind: 'task' as const, summary: 'Export', startedAt: iso(0), github: false };
    expect(activity.snapshot([task])).toMatchObject({ state: 'background', tool: null, summary: 'Export', agents: { main: { state: 'background', tool: null } } });
  });
});

describe('async agents in the real CLI shape (2026-10-16)', () => {
  it('an Agent call with run_in_background: true is pending once its result is not an error, whatever the wording; the launch notice names its agentId', () => {
    const tracker = new BackgroundTracker({ now: () => new Date('2026-10-16T10:00:00.000Z') });
    tracker.called('toolu_a', 'Agent', { description: 'Audit', prompt: 'p', run_in_background: true });
    expect(tracker.resulted('toolu_a', { text: 'Started in the background.', isError: false })).toBe(true);
    tracker.called('toolu_b', 'Agent', { description: 'Review', prompt: 'p', run_in_background: true });
    expect(tracker.resulted('toolu_b', { text: 'Async agent launched successfully.\nagentId: a1b2c3d4 (internal ID)', isError: false })).toBe(true);
    tracker.called('toolu_c', 'Agent', { description: 'Failed', prompt: 'p', run_in_background: true });
    expect(tracker.resulted('toolu_c', { text: 'Error', isError: true })).toBe(false);
    // A foreground Agent call is no background work.
    tracker.called('toolu_d', 'Agent', { description: 'Inline', prompt: 'p' });
    expect(tracker.resulted('toolu_d', { text: 'The answer.', isError: false })).toBe(false);
    expect(tracker.list().map((task) => [task.id, task.kind])).toEqual([
      ['toolu_a', 'agent'],
      ['a1b2c3d4', 'agent'],
    ]);
    // Its end by the call's id (a handback, a notification naming the tool use).
    expect(tracker.notified(null, 'toolu_a')).toBe(true);
    expect(tracker.notified('a1b2c3d4', null)).toBe(true);
    expect(tracker.list()).toEqual([]);
  });
});

describe('a resumed background agent (SendMessage, 2026-10-16)', () => {
  it('a SendMessage whose result resumes an agent is a pending run under the agent id; a plain message to a teammate is not', () => {
    const tracker = new BackgroundTracker({ now: () => new Date('2026-10-16T10:00:00.000Z') });
    tracker.called('toolu_s1', 'SendMessage', { to: 'a1b2c3d4', message: 'Continue.' });
    expect(tracker.resulted('toolu_s1', { text: 'Resuming agent a1b2c3d4 in the background.', isError: false })).toBe(true);
    tracker.called('toolu_s2', 'SendMessage', { to: 'reviewer', message: 'FYI' });
    expect(tracker.resulted('toolu_s2', { text: 'Message sent to reviewer.', isError: false })).toBe(false);
    tracker.called('toolu_s3', 'SendMessage', { to: 'e5f6a7b8', message: 'Go on.' });
    expect(tracker.resulted('toolu_s3', { text: 'ok', isError: false, detail: { status: 'resumed', agentId: 'e5f6a7b8' } })).toBe(true);
    expect(tracker.list().map((task) => [task.id, task.kind, task.toolUseId])).toEqual([
      ['a1b2c3d4', 'agent', 'toolu_s1'],
      ['e5f6a7b8', 'agent', 'toolu_s3'],
    ]);
  });

  it("the CLI's task_started for the resumed run (the same task id, the SendMessage call) confirms it whatever the result's words", () => {
    const tracker = new BackgroundTracker({ now: () => new Date('2026-10-16T10:00:00.000Z') });
    tracker.called('toolu_s1', 'SendMessage', { to: 'a1b2c3d4', message: 'Continue.' });
    tracker.started({ taskId: 'a1b2c3d4', toolUseId: 'toolu_s1', description: 'Audit', taskType: 'local_agent', backgrounded: true } as never);
    expect(tracker.resulted('toolu_s1', { text: 'Delivered.', isError: false })).toBe(true);
    expect(tracker.list().map((task) => task.id)).toEqual(['a1b2c3d4']);
  });

  describe('D123: a refused SendMessage is no resume (2026-10-20)', () => {
    const at = () => new Date('2026-10-20T10:00:00.000Z');
    const REFUSED = '{"success":false,"message":"Agent a0000000000000001 was stopped by the user and won\'t be resumed. Treat its work as cancelled; only launch a new agent if the user explicitly asks."}';
    const RESUMED = '{"success":true,"message":"Resuming agent a000000","resumedAgentId":"a0000000000000002"}';
    const QUEUED = '{"success":true,"message":"Message queued for delivery to a0000000000000003 at its next tool round. If it finishes first, it is resumed with the message and notifies again, as the agent does."}';

    function launch(tracker: BackgroundTracker, id: string): void {
      tracker.called(`toolu_launch_${id}`, 'Agent', { prompt: 'Audit', run_in_background: true });
      tracker.resulted(`toolu_launch_${id}`, { text: `Async agent launched successfully.\nagentId: ${id}`, isError: false });
    }

    it('the refused shape (JSON text, or its structured detail) adds no run, though its words say "Agent … resumed"', () => {
      const tracker = new BackgroundTracker({ now: at });
      tracker.called('toolu_r1', 'SendMessage', { to: 'a0000000000000001', message: 'Continue.' });
      expect(tracker.resulted('toolu_r1', { text: REFUSED, isError: false })).toBe(false);
      tracker.called('toolu_r2', 'SendMessage', { to: 'a0000000000000001', message: 'Continue.' });
      expect(tracker.resulted('toolu_r2', { text: 'refused', isError: false, detail: JSON.parse(REFUSED) })).toBe(false);
      expect(tracker.list()).toEqual([]);
    });

    it('the wording fallback never counts a negation', () => {
      for (const text of [
        "Agent a0000000000000001 won't be resumed.",
        'Agent a0000000000000001 will not be resumed.',
        'Agent a0000000000000001 was not resumed.',
        'Agent a0000000000000001 was stopped by the user; resuming the agent is not possible.',
      ]) {
        const tracker = new BackgroundTracker({ now: at });
        tracker.called('toolu_w', 'SendMessage', { to: 'a0000000000000001', message: 'Continue.' });
        expect(tracker.resulted('toolu_w', { text, isError: false }), text).toBe(false);
      }
    });

    it('the resumed shape is a run under its resumedAgentId', () => {
      const tracker = new BackgroundTracker({ now: at });
      tracker.called('toolu_m', 'SendMessage', { to: 'worker', message: 'Continue.' });
      expect(tracker.resulted('toolu_m', { text: RESUMED, isError: false })).toBe(true);
      expect(tracker.list().map((task) => [task.id, task.kind, task.toolUseId])).toEqual([['a0000000000000002', 'agent', 'toolu_m']]);
    });

    it('the queued shape adds no run while the agent\'s run is pending (that run goes on, unchanged)', () => {
      const tracker = new BackgroundTracker({ now: at });
      launch(tracker, 'a0000000000000003');
      tracker.called('toolu_q', 'SendMessage', { to: 'a0000000000000003', message: 'Also check X.' });
      expect(tracker.resulted('toolu_q', { text: QUEUED, isError: false })).toBe(false);
      expect(tracker.list().map((task) => [task.id, task.toolUseId])).toEqual([['a0000000000000003', 'toolu_launch_a0000000000000003']]);
      expect(tracker.notified('a0000000000000003', 'toolu_launch_a0000000000000003')).toBe(true);
      expect(tracker.list()).toEqual([]);
    });

    it('the queued shape is a run when the agent\'s run has ended (the CLI resumes it with the message)', () => {
      const tracker = new BackgroundTracker({ now: at });
      launch(tracker, 'a0000000000000003');
      tracker.notified('a0000000000000003', 'toolu_launch_a0000000000000003');
      tracker.called('toolu_q', 'SendMessage', { to: 'a0000000000000003', message: 'Also check X.' });
      expect(tracker.resulted('toolu_q', { text: QUEUED, isError: false })).toBe(true);
      expect(tracker.list().map((task) => [task.id, task.toolUseId])).toEqual([['a0000000000000003', 'toolu_q']]);
    });

    it('an error result is no run, even with resuming words', () => {
      const tracker = new BackgroundTracker({ now: at });
      tracker.called('toolu_e', 'SendMessage', { to: 'a0000000000000001', message: 'Continue.' });
      expect(tracker.resulted('toolu_e', { text: 'Resuming agent a0000000000000001 failed.', isError: true })).toBe(false);
      expect(tracker.list()).toEqual([]);
    });
  });
});


describe('waiting on background work (2026-10-16): which pending tasks keep the session run', () => {
  /** The real case of 2026-10-16: a Team member's background PR-checks watch. */
  const PR_WATCH = 'p=42; gh pr checks $p --watch --interval 60 > /tmp/prstop.txt 2>&1; echo done';
  const MIN = 60;

  function bash(w: ReturnType<typeof world>, id: string, command: string): void {
    w.tracker.called(`t-${id}`, 'Bash', { command, run_in_background: true });
    w.tracker.resulted(`t-${id}`, { text: BASH_STARTED(id), isError: false, detail: { backgroundTaskId: id } });
  }
  const waiting = (w: ReturnType<typeof world>): Record<string, boolean | undefined> => Object.fromEntries(w.tracker.list().map((t) => [t.id, t.waiting]));
  const start = (fields: Partial<TaskStart> & { taskId: string }): TaskStart => ({ toolUseId: null, taskType: null, description: null, backgrounded: null, ...fields });

  it('isLongRunningCommand still names dev servers and watchers (D127 classifies processes with it)', () => {
    for (const command of ['npm run dev', 'pnpm start', 'yarn dev', 'bun run serve', 'cd web && npm run dev -- --port 5173', 'next dev', 'vite', 'npx vite --host', 'dotnet watch run', 'dotnet run --project src/Api', 'docker compose up', 'tail -f /var/log/app.log', 'nodemon server.js', 'uvicorn app:app', 'python3 -m http.server 8000', 'npx jest --watch', 'kubectl --context prod -n production port-forward svc/es 9200:9200', 'kubectl -n prod logs -f deploy/api', 'docker logs --follow web', 'ssh -N -L 5432:db:5432 bastion', 'ngrok http 3000', 'adb logcat']) {
      expect(isLongRunningCommand(command), command).toBe(true);
    }
    for (const command of [PR_WATCH, 'gh run watch 42 --exit-status', 'gh run view 42 --exit-status', 'sleep 300; echo done', 'npm test', 'npm run build', 'npx vite build', 'dotnet build', 'docker compose up -d', 'npm run e2e', 'kubectl get pods -n production', 'kubectl logs deploy/api --tail 50', 'ssh bastion uptime']) {
      expect(isLongRunningCommand(command), command).toBe(false);
    }
  });

  it('D164: a background build, a GitHub wait, a monitor keep the session working; a dev server or watcher never; an agent always', () => {
    const w = world();
    bash(w, 'bdev', 'npm run dev');
    bash(w, 'bwatch', 'cd web && npx jest --watch');
    bash(w, 'bbuild', 'dotnet build -f net10.0-android && adb install -r app.apk');
    bash(w, 'bsleep', 'sleep 3000; echo done');
    bash(w, 'bpr', PR_WATCH);
    w.tracker.called('tm', 'Monitor', { command: 'gh run watch 42', description: 'CI run 42' });
    w.tracker.resulted('tm', { text: MONITOR_STARTED('mon7'), isError: false });
    w.tracker.called('ta', 'Agent', { description: 'Review', run_in_background: true });
    w.tracker.resulted('ta', { text: AGENT_LAUNCHED('a1'), isError: false, detail: { status: 'async_launched', agentId: 'a1' } });
    expect(waiting(w)).toEqual({ bdev: false, bwatch: false, bbuild: true, bsleep: true, bpr: true, mon7: true, a1: true });
    // The GitHub wait keeps its words (`github`) and is waited on.
    expect(w.tracker.list().find((t) => t.id === 'bpr')).toMatchObject({ github: true, waiting: true });
    // Four shells / monitors (the agent is counted as a subagent, not here).
    expect(w.tracker.waitCount()).toBe(4);
    // The shell's end removes it; the agent's end too.
    expect(w.tracker.notified('bsleep', 't-bsleep')).toBe(true);
    expect(w.tracker.notified('a1', 'ta')).toBe(true);
    expect(waiting(w)).toEqual({ bdev: false, bwatch: false, bbuild: true, bpr: true, mon7: true });
  });

  it('D196: a background Bash whose command is not known to finish (a port-forward, a script) is left running at once; a monitor is still waited on', () => {
    const w = world();
    bash(w, 'bpf', 'kubectl --context prod -n production port-forward svc/es 9200:9200');
    bash(w, 'bnode', 'PORT=4000 node server.js');
    bash(w, 'bscript', './scripts/sync-data.sh');
    bash(w, 'bpoll', 'until curl -sf localhost:9200; do sleep 5; done');
    w.tracker.called('tm', 'Monitor', { command: 'node watch-queue.js', description: 'Queue' });
    w.tracker.resulted('tm', { text: MONITOR_STARTED('mon8'), isError: false });
    expect(waiting(w)).toEqual({ bpf: false, bnode: false, bscript: false, bpoll: true, mon8: true });
    expect(w.tracker.waitCount()).toBe(2);
  });

  it('D196: isFinishingCommand names builds, tests, installs, waits and polls; isLeftRunning is its opposite for a Bash', () => {
    for (const command of ['npm ci', 'pnpm install', 'npm test', 'npm run build', 'yarn build:prod', 'npm run test:e2e', 'npx vitest run', 'dotnet test', 'cargo build --release', 'make all', './gradlew assembleDebug', 'pip install -r requirements.txt', 'docker build -t x .', 'kubectl rollout status deploy/api', 'terraform apply -auto-approve', 'git push origin main', 'sleep 300; echo done', 'while ! curl -s x; do sleep 2; done', 'gh run watch 42']) {
      expect(isFinishingCommand(command), command).toBe(true);
      expect(isLeftRunning('bash', command), command).toBe(false);
    }
    for (const command of ['kubectl port-forward svc/x 80:80', 'node server.js', './run.sh', 'python app.py', 'npm run dev']) {
      expect(isLeftRunning('bash', command), command).toBe(true);
    }
    expect(isLeftRunning('monitor', 'node watch-queue.js')).toBe(false);
    expect(isLeftRunning('monitor', 'tail -f app.log')).toBe(true);
  });

  it('D164: a shell is waited on for 2 h after its start (signs of life do not extend it), then reads as left running', () => {
    const w = world();
    bash(w, 'bbuild', 'npm run build');
    w.tick(BACKGROUND_SHELL_WAIT_MS / 1000 - 60);
    w.tracker.touch('bbuild');
    expect(waiting(w)).toEqual({ bbuild: true });
    w.tick(60);
    expect(waiting(w)).toEqual({ bbuild: false });
    expect(w.tracker.waitCount()).toBe(0);
    // The plan rule agrees (D160 uses the same limit and the tracker's verdict).
    expect(PLAN_BACKGROUND_HOLD_MS).toBe(BACKGROUND_SHELL_WAIT_MS);
    expect(planBackgroundWait(w.tracker.list())).toBeNull();
  });

  it('D164: a CLI-reported shell or watcher task (local_bash, monitor_mcp) is waited on for 2 h unless it is a dev server; another task type keeps its window', () => {
    const w = world();
    w.tracker.started(start({ taskId: 'kb', taskType: 'local_bash', description: 'npm start', backgrounded: true }));
    w.tracker.started(start({ taskId: 'km', taskType: 'monitor_mcp', description: 'Watch the deploy', backgrounded: true }));
    w.tracker.started(start({ taskId: 'kt', taskType: 'mcp_task', description: 'Export the report', backgrounded: true }));
    expect(waiting(w)).toEqual({ kb: false, km: true, kt: true });
    expect(w.tracker.waitCount()).toBe(2);
    w.tick(BACKGROUND_WAIT_MS / 1000);
    expect(waiting(w)).toEqual({ kb: false, km: true, kt: false });
    w.tick((BACKGROUND_SHELL_WAIT_MS - BACKGROUND_WAIT_MS) / 1000);
    expect(waiting(w)).toEqual({ kb: false, km: false, kt: false });
  });

  it('isShellTask: bash and monitor kinds, shell task types', () => {
    expect(isShellTask('bash')).toBe(true);
    expect(isShellTask('monitor')).toBe(true);
    expect(isShellTask('task', 'monitor_mcp')).toBe(true);
    expect(isShellTask('task', 'local_bash')).toBe(true);
    expect(isShellTask('task', 'mcp_task')).toBe(false);
    expect(isShellTask('task', 'remote_agent')).toBe(false);
    expect(isShellTask('agent')).toBe(false);
    expect(isShellTask('workflow')).toBe(false);
    expect(isShellTask('wakeup')).toBe(false);
  });

  it('D143: a subagent that started a dev server: the subagent\'s end ends the wait, the server stays a background app', () => {
    const w = world();
    w.tracker.called('ta', 'Agent', { description: 'Start the app', run_in_background: true });
    w.tracker.resulted('ta', { text: AGENT_LAUNCHED('a1'), isError: false, detail: { status: 'async_launched', agentId: 'a1' } });
    // The subagent's own background Bash, reported by the CLI.
    w.tracker.started(start({ taskId: 'bsub', toolUseId: 'toolu_sub_bash', taskType: 'local_bash', description: 'npm run dev', backgrounded: true }));
    expect(waiting(w)).toEqual({ a1: true, bsub: false });
    expect(w.tracker.notified('a1', 'ta')).toBe(true);
    expect(waiting(w)).toEqual({ bsub: false });
    expect(backgroundWait({ state: 'background', background: w.tracker.list() })).toBeNull();
    expect(backgroundAppCount({ background: w.tracker.list() })).toBe(1);
  });

  it('a wake-up counts until the stale guard past its time; the next turn removes it', () => {
    const w = world();
    w.tracker.called('tw', 'ScheduleWakeup', { delaySeconds: 1800, reason: 'Check CI again' });
    w.tracker.resulted('tw', { text: 'Next wake-up scheduled.', isError: false });
    w.tick(1800 + BACKGROUND_QUIET_MS / 1000 - 1);
    expect(waiting(w)).toEqual({ tw: true });
    w.tick(1);
    expect(waiting(w)).toEqual({ tw: false });
    w.tracker.turnStarted();
    expect(w.tracker.list()).toEqual([]);
  });

  it('the window and the guard are options (the supervisor passes its own)', () => {
    let clock = T0;
    const tracker = new BackgroundTracker({ now: () => new Date(clock), waitWindowMs: 1000, quietMs: 5000 });
    tracker.started(start({ taskId: 'k1', taskType: 'mcp_task', description: 'Export', backgrounded: true }));
    tracker.called('t2', 'ScheduleWakeup', { delaySeconds: 1, reason: 'Check again' });
    tracker.resulted('t2', { text: 'Next wake-up scheduled.', isError: false });
    clock += 1000;
    expect(tracker.list().map((t) => t.waiting)).toEqual([false, true]);
    clock += 5000;
    expect(tracker.list().map((t) => t.waiting)).toEqual([false, false]);
  });

  it('backgroundWait: subagents first, then GitHub, then another task, then a wake-up; only while no turn runs', () => {
    const task = (over: Partial<BackgroundTask>): BackgroundTask => ({ id: 'x', toolUseId: 'x', kind: 'bash', summary: 's', startedAt: iso(0), github: false, waiting: true, ...over });
    const at = (background: BackgroundTask[]) => ({ state: 'background' as const, background });
    const gh = task({ id: 'g', github: true, startedAt: iso(20) });
    const plain = task({ id: 'p', startedAt: iso(5) });
    const dev = task({ id: 'd', startedAt: iso(1), waiting: false });
    const wake = task({ id: 'w', kind: 'wakeup', startedAt: iso(2), wakeAt: iso(600) });
    const agent = task({ id: 'a', kind: 'agent', startedAt: iso(30) });
    expect(backgroundWait(at([gh, plain, dev, wake, agent]))).toEqual({ kind: 'subagents', count: 1, since: iso(30) });
    expect(backgroundWait(at([gh, plain, dev, wake]))).toEqual({ kind: 'github', since: iso(20) });
    expect(backgroundWait(at([plain, dev, wake]))).toEqual({ kind: 'background', since: iso(5) });
    expect(backgroundWait(at([dev, wake]))).toEqual({ kind: 'wakeup', since: iso(2), wakeAt: iso(600) });
    expect(backgroundWait(at([dev]))).toBeNull();
    expect(backgroundWait({ state: 'thinking', background: [gh] })).toBeNull();
    expect(backgroundWait(null)).toBeNull();
  });

  it('isWaitTask: an older machine\'s task (no `waiting`) counts by kind: a subagent, a wake-up (D143: not a GitHub wait)', () => {
    expect(isWaitTask({ kind: 'bash', github: true })).toBe(false);
    expect(isWaitTask({ kind: 'wakeup', github: false })).toBe(true);
    expect(isWaitTask({ kind: 'workflow', github: false })).toBe(true);
    expect(isWaitTask({ kind: 'bash', github: false })).toBe(false);
    expect(isWaitTask({ kind: 'bash', github: true, waiting: false })).toBe(false);
  });
});

describe('background apps of an agent (D143)', () => {
  const task = (over: Partial<BackgroundTask>): BackgroundTask => ({ id: 'x', toolUseId: 'x', kind: 'bash', summary: 's', startedAt: iso(0), github: false, waiting: false, ...over });

  it('counts the pending tasks the agent does not wait on: shells, not subagents or wake-ups', () => {
    expect(backgroundAppCount(null)).toBe(0);
    expect(backgroundAppCount({ background: [] })).toBe(0);
    expect(
      backgroundAppCount({
        background: [task({ id: 'd' }), task({ id: 'g', github: true }), task({ id: 'a', kind: 'agent', waiting: true }), task({ id: 'w', kind: 'wakeup', waiting: true }), task({ id: 'k', kind: 'task', waiting: true })],
      }),
    ).toBe(2);
    // An older machine's payload (no `waiting`): a shell is an app, a subagent is not.
    expect(backgroundAppCount({ background: [{ id: 'o', toolUseId: 'o', kind: 'bash', summary: 's', startedAt: iso(0), github: true }, { id: 'p', toolUseId: 'p', kind: 'agent', summary: 's', startedAt: iso(0), github: false }] })).toBe(1);
  });

  it('D127\'s words', () => {
    expect(backgroundAppsText(0)).toBeNull();
    expect(backgroundAppsText(1)).toBe('1 background app');
    expect(backgroundAppsText(3)).toBe('3 background apps');
  });
});
