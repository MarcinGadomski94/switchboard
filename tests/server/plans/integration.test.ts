/**
 * D99 · Plans on the real path: fake-claude sessions, temp git repos, the real worktree
 * manager, TodoService, SystemItemService and PlanService (its real git / gh adapter and,
 * D102, its real Merge step with the fake gh), driven through the REST API. The test plays the
 * agents: it commits in an item's worktree, merges into the target branch (agent modes), marks
 * the todo done and sends the session a message so its turn ends; the developer Merges a
 * ready-to-merge item through the plan's route or its Inbox item.
 */
import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { Folder, Session } from '../../../src/core/api.ts';
import type { SidebarLayout } from '../../../src/core/sidebar-layout.ts';
import { type Plan, type PlanItem, type PlanMergeMode } from '../../../src/core/plans.ts';
import { buildApp } from '../../../src/server/app.ts';
import { loadConfig } from '../../../src/server/config.ts';
import { FolderService } from '../../../src/server/folders/service.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { SystemItemService } from '../../../src/server/inbox/system-items.ts';
import { planEnvironment } from '../../../src/server/plans/environment.ts';
import { PlanGit } from '../../../src/server/plans/git.ts';
import { PlanService } from '../../../src/server/plans/service.ts';
import type { AgentApi } from '../../../src/hook/sb-mcp.ts';
import { planAddItem, planCreate, planStart, planUpdateItem } from '../../../src/hook/sb-plan-tools.ts';
import { agentTokenFor } from '../../../src/server/todos/agent-token.ts';
import { BranchMergeGit } from '../../../src/server/worktrees/branch-merge.ts';
import { TodoService } from '../../../src/server/todos/service.ts';
import { generateToken } from '../../../src/server/token.ts';
import type { WorktreeManager } from '../../../src/server/worktrees/manager.ts';
import { fakeGhCommand } from '../../../tools/fake-gh/command.ts';
import { type GitWorld, makeGitWorld } from '../../helpers/git.ts';
import { type SupervisorWorld, makeSupervisorWorld, readFakeLog, until } from '../../helpers/supervisor.ts';

const PORT = 4879; // inject() opens no socket; the port feeds the Host check only
const HOST = `127.0.0.1:${PORT}`;
const TARGET = 'feature/PROJ-100-acme-epic';

interface Rig {
  readonly s: SupervisorWorld;
  readonly g: GitWorld;
  readonly bus: HubBus;
  readonly repoPath: string;
  readonly folder: Folder;
  readonly source: Session;
  readonly systemItems: SystemItemService;
  readonly todos: TodoService;
  readonly worktrees: WorktreeManager;
  readonly folders: FolderService;
  plans: PlanService;
}

let rig: Rig | undefined;
let app: FastifyInstance | undefined;
let token = '';

afterEach(async () => {
  await app?.close();
  await rig?.plans.close();
  await rig?.systemItems.close();
  await rig?.s.cleanup();
  app = undefined;
  rig = undefined;
});

function makePlans(r: Omit<Rig, 'plans'>, options: { stoppedGraceMs?: number } = {}): PlanService {
  return new PlanService({
    dataDir: r.s.root,
    store: r.s.store,
    bus: r.bus,
    todos: r.todos,
    git: new PlanGit({ gh: fakeGhCommand(), env: r.g.env }),
    merger: new BranchMergeGit({ gh: fakeGhCommand(), env: r.g.env }),
    env: planEnvironment({
      context: { store: r.s.store, providers: { diff: r.worktrees }, supervisor: r.s.supervisor, worktrees: r.worktrees, folders: r.folders, todos: r.todos },
      accounts: r.s.accounts,
      systemItems: r.systemItems,
      send: async (sessionId, text) => {
        await r.s.supervisor.sendMessage(sessionId, text, 'service');
      },
    }),
    pollMs: 3_600_000,
    ...(options.stoppedGraceMs !== undefined ? { stoppedGraceMs: options.stoppedGraceMs } : {}),
    onError: (error) => r.s.errors.push(error),
  });
}

async function setup(options: { origin?: boolean; stoppedGraceMs?: number } = {}): Promise<Rig> {
  const s = await makeSupervisorWorld({ scenario: 'handoff-start' });
  const g = await makeGitWorld({ root: s.root, workspace: s.workspace, store: s.store, baseEnv: s.env });
  const repoPath = await g.makeRepo(path.join(s.root, 'acme'));
  if (options.origin) await g.addOrigin(repoPath);
  const worktrees = g.manager({ sessions: s.supervisor });
  const bus = new HubBus();
  const folders = await FolderService.open({ store: s.store });
  const todos = new TodoService({ store: s.store, bus });
  const systemItems = new SystemItemService({ store: s.store, bus });
  const partial = { s, g, bus, repoPath, systemItems, todos, worktrees, folders } as unknown as Rig;
  partial.plans = makePlans(partial, options.stoppedGraceMs !== undefined ? { stoppedGraceMs: options.stoppedGraceMs } : {});
  token = generateToken();
  await openApp(partial);
  await partial.plans.start();
  const folder = (await call('POST', '/api/folders', { path: repoPath })).json() as Folder;
  const started = await call('POST', '/api/sessions', { simple: true, name: 'source', title: 'Source', task: 'Hello', folder: folder.id, worktrees: false });
  expect(started.statusCode, started.body).toBe(201);
  Object.assign(partial, { folder, source: started.json() as Session });
  rig = partial;
  return partial;
}

/** The app over the rig's services (again after a restart: its routes are the current plan service's). */
async function openApp(r: Rig): Promise<void> {
  await app?.close();
  const base = loadConfig({ env: { SWITCHBOARD_DATA_DIR: r.s.root }, platform: 'linux', home: r.s.root, cwd: r.s.root });
  app = await buildApp({ config: { ...base, port: PORT }, token, store: r.s.store, webRoot: r.s.root, supervisor: r.s.supervisor, worktrees: r.worktrees, providers: { diff: r.worktrees }, bus: r.bus, folders: r.folders, todos: r.todos, systemItems: r.systemItems, plans: r.plans });
  await app.ready();
}

function call(method: InjectOptions['method'], url: string, payload?: unknown) {
  if (!app) throw new Error('no app');
  return app.inject({
    method,
    url,
    headers: { host: HOST, cookie: `sb_token=${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
}

async function plan(id: string): Promise<Plan> {
  const answer = await call('GET', `/api/plans/${id}`);
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json() as Plan;
}

async function itemOf(planId: string, key: string): Promise<PlanItem> {
  const found = (await plan(planId)).items.find((item) => item.key === key);
  if (!found) throw new Error(`no item ${key}`);
  return found;
}

/** A draft plan in the source session with the given items (`key` → after keys). */
async function makePlan(r: Rig, items: Record<string, readonly string[]>, extra: Record<string, unknown> = {}, holds: readonly string[] = []): Promise<Plan> {
  const created = await call('POST', '/api/plans', { sourceSessionId: r.source.id, title: 'Acme epic', targetBranch: TARGET, baseBranch: 'main', ...extra });
  expect(created.statusCode, created.body).toBe(201);
  const id = (created.json() as Plan).id;
  for (const [key, after] of Object.entries(items)) {
    const added = await call('POST', `/api/plans/${id}/items`, { key, todo: { title: `Work ${key}`, plan: `Change ${key}. Acceptance: ${key}.txt exists.`, estimateMinutes: 20 }, after, hold: holds.includes(key) });
    expect(added.statusCode, added.body).toBe(201);
  }
  return plan(id);
}

async function startPlan(id: string, mergeMode: PlanMergeMode): Promise<Plan> {
  const answer = await call('POST', `/api/plans/${id}/start`, { mergeMode });
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json() as Plan;
}

/** Two items' run starts, one after the other (twice {@link settledItem}'s budget for one; real git and sessions are slow under a full run). */
const TWO_STARTS_MS = 40_000;

/** Waits for the item to be in `state`. */
async function settledItem(planId: string, key: string, state: PlanItem['state'], timeoutMs = 20_000): Promise<PlanItem> {
  return until(
    async () => {
      const item = await itemOf(planId, key);
      return item.state === state ? item : undefined;
    },
    `${key} ${state}`,
    timeoutMs,
  );
}

async function runSession(item: PlanItem): Promise<{ id: string; cwd: string }> {
  const record = await rig!.s.store.sessions.get(item.runSessionId as string);
  if (!record?.cwd) throw new Error('no run session');
  return { id: record.id, cwd: record.cwd };
}

/** The target branch checked out in a scratch worktree (where the "agents" merge). */
async function targetCheckout(r: Rig): Promise<string> {
  const dir = path.join(r.s.root, 'target-checkout');
  try {
    await access(dir);
  } catch {
    await mkdir(path.dirname(dir), { recursive: true });
    await r.g.git(r.repoPath, 'worktree', 'add', '-q', dir, TARGET);
  }
  return dir;
}

/** The item's agent: a commit in its worktree; in agent modes it merges into the target; it marks its todo done (the brief's last step); its turn ends. */
async function agentWorks(r: Rig, planId: string, key: string, options: { merge: boolean; file?: string; content?: string }): Promise<void> {
  const item = await settledItem(planId, key, 'running');
  const run = await runSession(item);
  // The run session's first turn (the brief) is over before the agent's "work" lands.
  await until(async () => ((await r.s.store.sessions.get(run.id))?.status !== 'run' ? true : undefined), `${key}'s first turn`);
  await r.g.commit(run.cwd, options.file ?? `${key}.txt`, options.content ?? `${key}\n`, `${key}: work`);
  if (options.merge) await r.g.git(await targetCheckout(r), 'merge', '-q', '--no-edit', item.branch as string);
  const todo = await r.s.store.todos.get(item.todoId);
  await r.todos.update(todo?.sessionId ?? r.source.id, item.todoId, { state: 'done' }, 'agent');
  const sent = await call('POST', `/api/sessions/${run.id}/messages`, { text: 'Finished.' });
  expect(sent.statusCode, sent.body).toBeLessThan(300);
  // That turn is over before the developer acts (a Merge is refused while the item's session works).
  await until(async () => ((await r.s.store.sessions.get(run.id))?.status !== 'run' ? true : undefined), `${key}'s last turn`);
}

/** D102: the developer Merges a ready-to-merge item (`POST /api/plans/{id}/items/{itemId}/merge`). */
async function developerMerges(_r: Rig, planId: string, key: string): Promise<void> {
  const item = await itemOf(planId, key);
  const merged = await call('POST', `/api/plans/${planId}/items/${item.id}/merge`);
  expect(merged.statusCode, merged.body).toBe(200);
}

async function runningKeys(planId: string): Promise<string[]> {
  return (await plan(planId)).items.filter((item) => item.state === 'running' || item.state === 'ready-to-merge').map((item) => item.key as string);
}

describe('D99 · a plan on the real path', () => {
  for (const mode of ['agents', 'agents-with-holds', 'developer'] as const) {
    it(`A → B, A → C, B + C → D in ${mode} mode: A, then B ∥ C, then D; the plan ends with "Plan ready"`, async () => {
      const r = await setup();
      const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'], 'PROJ-3': ['PROJ-1'], 'PROJ-4': ['PROJ-2', 'PROJ-3'] });
      await startPlan(created.id, mode);
      const finish = async (key: string): Promise<void> => {
        await agentWorks(r, created.id, key, { merge: mode !== 'developer' });
        if (mode === 'developer') {
          await settledItem(created.id, key, 'ready-to-merge');
          await developerMerges(r, created.id, key);
        }
        await settledItem(created.id, key, 'done');
      };
      await settledItem(created.id, 'PROJ-1', 'running');
      expect(await runningKeys(created.id)).toEqual(['PROJ-1']);
      // The run: its own worktree on PROJ-1-<slug>, cut from the target branch.
      const first = await itemOf(created.id, 'PROJ-1');
      expect(first.branch).toBe('PROJ-1-work-proj-1');
      expect(await r.g.git(r.repoPath, 'rev-parse', TARGET)).toBe(await r.g.git(r.repoPath, 'rev-parse', 'main'));
      await finish('PROJ-1');
      // Two run starts (a worktree and a session each), one after the other: twice settledItem's budget for one.
      await until(async () => ((await runningKeys(created.id)).length === 2 ? true : undefined), 'B and C running', TWO_STARTS_MS);
      expect(await runningKeys(created.id)).toEqual(['PROJ-2', 'PROJ-3']);
      expect((await itemOf(created.id, 'PROJ-4')).state).toBe('waiting');
      await finish('PROJ-2');
      expect((await itemOf(created.id, 'PROJ-4')).state).toBe('waiting');
      await finish('PROJ-3');
      await finish('PROJ-4');
      await until(async () => ((await plan(created.id)).state === 'done' ? true : undefined), 'the plan done');
      for (const key of ['PROJ-1', 'PROJ-2', 'PROJ-3', 'PROJ-4']) expect(await r.g.git(r.repoPath, 'show', `${TARGET}:${key}.txt`)).toBe(key);
      const ready = (await r.s.store.systemItems.list(['open'])).filter((item) => item.kind === 'plan-ready');
      expect(ready.map((item) => item.title)).toEqual([`Plan ready: ${TARGET} → main`]);
      expect(r.s.errors).toEqual([]);
    }, 120_000);
  }

  it('agents-with-holds: a held item waits for the developer’s Merge', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'] }, {}, ['PROJ-1']);
    await startPlan(created.id, 'agents-with-holds');
    await agentWorks(r, created.id, 'PROJ-1', { merge: false });
    await settledItem(created.id, 'PROJ-1', 'ready-to-merge');
    expect((await itemOf(created.id, 'PROJ-2')).state).toBe('waiting');
    await developerMerges(r, created.id, 'PROJ-1');
    await settledItem(created.id, 'PROJ-1', 'done');
    await settledItem(created.id, 'PROJ-2', 'running');
  }, 60_000);

  it('D99 / D76 follow-up 2026-10-19: item runs land in the source\'s sidebar folder (Acme / Releases), right after it, a later run after the earlier one', async () => {
    const r = await setup();
    const folderId = async (name: string, parentId: string | null): Promise<string> => {
      const answer = await call('POST', '/api/sidebar/folders', { name, parentId });
      expect(answer.statusCode, answer.body).toBe(201);
      return ((answer.json() as SidebarLayout).folders.find((f) => f.name === name) as { id: string }).id;
    };
    const releases = await folderId('Releases', await folderId('Acme', null));
    expect((await call('POST', '/api/sidebar/place', { sessionId: r.source.id, place: 'folder', folderId: releases })).statusCode).toBe(200);
    const holds = async (ids: readonly string[]): Promise<void> => {
      await until(async () => {
        const layout = (await call('GET', '/api/sidebar')).json() as SidebarLayout;
        return JSON.stringify(layout.folders.find((f) => f.id === releases)?.sessionIds) === JSON.stringify(ids) ? true : undefined;
      }, `Releases holds ${ids.join(', ')}`);
    };
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'] });
    await startPlan(created.id, 'agents');
    const first = (await settledItem(created.id, 'PROJ-1', 'running')).runSessionId as string;
    await holds([r.source.id, first]);
    await agentWorks(r, created.id, 'PROJ-1', { merge: true });
    const second = (await settledItem(created.id, 'PROJ-2', 'running')).runSessionId as string;
    await holds([r.source.id, first, second]);
  }, 60_000);

  it('keeps to the concurrency limit, and holds new starts while the account is above the usage threshold', async () => {
    const r = await setup();
    // The source's first turn reports its own (low) reading: the high one comes after it.
    await until(async () => ((await r.s.store.sessions.get(r.source.id))?.status !== 'run' ? true : undefined), "the source's first turn");
    await r.s.store.usage.add({ source: 'get_usage', fiveHourPct: 91, sevenDayPct: 40, profileId: 'default-claude' });
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': [], 'PROJ-3': [] }, { maxConcurrency: 2 });
    const started = await startPlan(created.id, 'agents');
    await r.plans.idle();
    expect((await plan(created.id)).held).toMatch(/at 91% of its 5-hour limit/);
    expect(await runningKeys(created.id)).toEqual([]);
    expect(started.items.map((item) => item.state)).toEqual(['ready', 'ready', 'ready']);
    // The reading drops; a usage update (`system`) lets the plan go on, two at a time.
    await r.s.store.usage.add({ source: 'get_usage', fiveHourPct: 20, sevenDayPct: 40, profileId: 'default-claude' });
    r.bus.publish('system', {} as never);
    await until(async () => ((await runningKeys(created.id)).length === 2 ? true : undefined), 'two running', TWO_STARTS_MS);
    expect((await plan(created.id)).held).toBeNull();
    expect((await itemOf(created.id, 'PROJ-3')).state).toBe('ready');
    await agentWorks(r, created.id, 'PROJ-1', { merge: true });
    await settledItem(created.id, 'PROJ-1', 'done');
    await settledItem(created.id, 'PROJ-3', 'running');
  }, 60_000);

  it('D102 developer mode: the "Ready to merge" Inbox item appears and its Merge resolves it; a conflicting Merge is refused with the files; Send back', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': [] });
    await startPlan(created.id, 'developer');
    await settledItem(created.id, 'PROJ-2', 'running');
    // Both change the same line.
    await agentWorks(r, created.id, 'PROJ-1', { merge: false, file: 'src/app.txt', content: 'one\nTWO from PROJ-1\nthree\n' });
    const one = await settledItem(created.id, 'PROJ-1', 'ready-to-merge');
    // The Inbox item, with Merge / Open plan.
    const inboxItem = await until(async () => ((await call('GET', '/api/inbox')).json() as Array<{ id: string; title: string; label: string; route?: string; actions?: Array<{ id: string }> }>).find((entry) => entry.title === 'Ready to merge: Work PROJ-1 (Acme epic)'), 'the Ready-to-merge item');
    expect(inboxItem).toMatchObject({ label: 'Ready to merge', route: `/plans/${created.id}`, actions: [{ id: 'plan-merge', label: 'Merge' }, { id: 'open-plan', label: 'Open plan' }] });
    // Merge from the Inbox: merged into the target (update-ref: the target is checked out nowhere), the item closes.
    const acted = await call('POST', `/api/inbox/${inboxItem.id}/actions/plan-merge`);
    expect(acted.statusCode, acted.body).toBe(204);
    expect((await itemOf(created.id, 'PROJ-1')).state).toBe('done');
    expect(await r.g.git(r.repoPath, 'show', `${TARGET}:src/app.txt`)).toBe('one\nTWO from PROJ-1\nthree');
    expect((await r.s.store.systemItems.get(inboxItem.id))?.state).toBe('closed');
    expect(one.branch).toBe('PROJ-1-work-proj-1');

    // PROJ-2 now conflicts with the target: Merge is refused with the file, nothing moves.
    await agentWorks(r, created.id, 'PROJ-2', { merge: false, file: 'src/app.txt', content: 'one\nTWO from PROJ-2\nthree\n' });
    const two = await settledItem(created.id, 'PROJ-2', 'ready-to-merge');
    const tip = await r.g.git(r.repoPath, 'rev-parse', TARGET);
    const refused = await call('POST', `/api/plans/${created.id}/items/${two.id}/merge`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'conflicts', conflicts: ['src/app.txt'] });
    expect(await r.g.git(r.repoPath, 'rev-parse', TARGET)).toBe(tip);
    // Send back: the comment reaches the session, the item runs again, its Inbox item closes.
    const back = await call('POST', `/api/plans/${created.id}/items/${two.id}/send-back`, { comment: 'Rebase onto the target, please.' });
    expect(back.statusCode, back.body).toBe(200);
    expect((back.json() as Plan).items.find((entry) => entry.id === two.id)?.state).not.toBe('ready-to-merge');
    const run = await runSession(two);
    await until(async () => ((await r.s.store.events.list(run.id)).some((event) => JSON.stringify(event.payload).includes('Rebase onto the target, please.')) ? true : undefined), 'the comment sent to the session');
    const open = (await r.s.store.systemItems.list(['open'])).filter((entry) => entry.kind === 'plan-ready-to-merge');
    expect(open).toEqual([]);
    expect(r.s.errors).toEqual([]);
  }, 60_000);

  it('red checks (fake gh): the session is told, its dependents wait; green and merged → done', async () => {
    const r = await setup({ origin: true });
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'] });
    await startPlan(created.id, 'agents');
    const item = await settledItem(created.id, 'PROJ-1', 'running');
    const branch = item.branch as string;
    await r.g.setPullRequests({ [branch]: { number: 7, state: 'OPEN', url: 'https://github.com/fake/acme/pull/7', baseRefName: TARGET, headRefOid: 'aaa', mergeable: 'MERGEABLE', statusCheckRollup: [{ __typename: 'CheckRun', name: 'unit-tests', status: 'COMPLETED', conclusion: 'FAILURE' }] } });
    await agentWorks(r, created.id, 'PROJ-1', { merge: false });
    await until(async () => ((await itemOf(created.id, 'PROJ-1')).waitingOn === 'checks' ? true : undefined), 'waiting on checks');
    expect(await itemOf(created.id, 'PROJ-1')).toMatchObject({ state: 'running', note: 'checks failed: unit-tests', prUrl: 'https://github.com/fake/acme/pull/7' });
    const run = await runSession(item);
    await until(async () => ((await r.s.store.events.list(run.id)).some((event) => JSON.stringify(event.payload).includes('failed: unit-tests')) ? true : undefined), 'the failure sent to the session');
    expect((await itemOf(created.id, 'PROJ-2')).state).toBe('waiting');
    // Fixed and merged (gh says MERGED, checks green); the poll sees it.
    await r.g.setPullRequests({ [branch]: { number: 7, state: 'MERGED', url: 'https://github.com/fake/acme/pull/7', baseRefName: TARGET, headRefOid: 'bbb', mergeable: 'UNKNOWN', statusCheckRollup: [{ __typename: 'CheckRun', name: 'unit-tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] } });
    r.plans.pollChecks();
    await settledItem(created.id, 'PROJ-1', 'done');
    await settledItem(created.id, 'PROJ-2', 'running');
  }, 60_000);

  it('a second conflict with the target becomes an Inbox item', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': [] });
    await startPlan(created.id, 'agents');
    await settledItem(created.id, 'PROJ-2', 'running');
    // Both change the same line; PROJ-1 is merged first.
    await agentWorks(r, created.id, 'PROJ-1', { merge: true, file: 'src/app.txt', content: 'one\nTWO from PROJ-1\nthree\n' });
    await settledItem(created.id, 'PROJ-1', 'done');
    await agentWorks(r, created.id, 'PROJ-2', { merge: false, file: 'src/app.txt', content: 'one\nTWO from PROJ-2\nthree\n' });
    // First conflict: the agent is asked to rebase (a message: another turn); it does not, so the second becomes an Inbox item.
    const items = await until(
      async () => {
        const open = (await r.s.store.systemItems.list(['open'])).filter((entry) => entry.kind === 'plan-conflict');
        return open.length > 0 ? open : undefined;
      },
      'the conflict Inbox item',
      30_000,
    );
    expect(items.map((entry) => entry.title)).toEqual([`Plan "Acme epic": PROJ-2 conflicts with ${TARGET} again`]);
    const run = await runSession(await itemOf(created.id, 'PROJ-2'));
    expect((await r.s.store.events.list(run.id)).filter((event) => JSON.stringify(event.payload).includes(`Rebase onto ${TARGET}`))).toHaveLength(1);
    expect(await itemOf(created.id, 'PROJ-2')).toMatchObject({ state: 'blocked', waitingOn: 'conflict' });
  }, 60_000);

  it('refuses a cycle, a start without mergeMode, and an agent-mode plan targeting master', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'] });
    const cycle = await call('POST', `/api/plans/${created.id}/edges`, { from: 'PROJ-2', to: 'PROJ-1' });
    expect(cycle.statusCode).toBe(409);
    // A direct reverse says how to turn it round (D185 follow-up, 2.5.12).
    expect(cycle.json()).toMatchObject({ error: 'cycle' });
    expect((cycle.json() as { message: string }).message).toMatch(/^that dependency would make a cycle: PROJ-2 → PROJ-1 → PROJ-2 \(each waits for the next\)/);
    const noMode = await call('POST', `/api/plans/${created.id}/start`, {});
    expect(noMode.statusCode).toBe(422);
    expect(noMode.json()).toMatchObject({ error: 'merge-mode-required', errors: [{ field: 'mergeMode' }] });
    expect((await plan(created.id)).state).toBe('draft');
    const master = await call('POST', '/api/plans', { sourceSessionId: r.source.id, title: 'Straight to master', targetBranch: 'master', baseBranch: 'main' });
    const masterId = (master.json() as Plan).id;
    await call('POST', `/api/plans/${masterId}/items`, { todo: { title: 'Anything' } });
    const refused = await call('POST', `/api/plans/${masterId}/start`, { mergeMode: 'agents' });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: 'target-forbidden' });
    // The repo's default branch (main) too.
    const main = await call('POST', '/api/plans', { sourceSessionId: r.source.id, title: 'Into main', targetBranch: 'main', baseBranch: 'dev' });
    const mainId = (main.json() as Plan).id;
    await call('POST', `/api/plans/${mainId}/items`, { todo: { title: 'Else' } });
    expect((await call('POST', `/api/plans/${mainId}/start`, { mergeMode: 'agents-with-holds' })).json()).toMatchObject({ error: 'target-forbidden' });
  }, 60_000);

  it('restart: a running plan resumes (work merged while Switchboard was down is picked up)', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'] });
    await startPlan(created.id, 'agents');
    const item = await settledItem(created.id, 'PROJ-1', 'running');
    const run = await runSession(item);
    await until(async () => ((await r.s.store.sessions.get(run.id))?.status !== 'run' ? true : undefined), 'the first turn');
    await r.plans.close();
    // While the scheduler is down, the agent's work lands in the target.
    await r.g.commit(run.cwd, 'PROJ-1.txt', 'PROJ-1\n', 'PROJ-1: work');
    await r.g.git(await targetCheckout(r), 'merge', '-q', '--no-edit', item.branch as string);
    r.plans = makePlans(r);
    await openApp(r);
    await r.plans.start();
    await r.plans.idle();
    await until(async () => ((await itemOf(created.id, 'PROJ-1')).state === 'done' ? true : undefined), 'PROJ-1 done after the restart');
    await settledItem(created.id, 'PROJ-2', 'running');
  }, 60_000);
  it('continue the source in a fresh session (D83): the plan follows it, its pending items keep their todos and still start', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'] });
    await startPlan(created.id, 'agents');
    await settledItem(created.id, 'PROJ-1', 'running');
    await until(async () => ((await r.s.store.sessions.get(r.source.id))?.status !== 'run' ? true : undefined), "the source's first turn");
    const pending = await itemOf(created.id, 'PROJ-2');
    const fresh = await call('POST', `/api/sessions/${r.source.id}/fresh`);
    expect(fresh.statusCode, fresh.body).toBe(202);
    const freshId = await until(async () => {
      const old = await r.s.store.sessions.get(r.source.id);
      return old?.continuedTo && old.closedAt !== null ? old.continuedTo : undefined;
    }, 'the fresh session', 30_000);
    const moved = await plan(created.id);
    expect(moved.sourceSessionId).toBe(freshId);
    expect((await r.s.store.todos.get(pending.todoId))?.sessionId).toBe(freshId);
    expect(moved.items.find((item) => item.key === 'PROJ-2')).toMatchObject({ todoId: pending.todoId, state: 'waiting' });
    await agentWorks(r, created.id, 'PROJ-1', { merge: true });
    await settledItem(created.id, 'PROJ-1', 'done');
    const second = await settledItem(created.id, 'PROJ-2', 'running');
    expect(second.reason).toBeNull();
    expect((await r.s.store.sessions.get(second.runSessionId as string))?.todoLink?.sourceSessionId).toBe(freshId);
    expect(r.s.errors).toEqual([]);
  }, 90_000);

  // ── D99 follow-up 2026-10-15: plans for anything ──

  it('the MCP tools: a plan without a target (plan_start without a mode is none); its items finish when their todos are done, with no PR or merge', async () => {
    const r = await setup();
    const api = helperApi(r.source.id);
    const created = await planCreate(api, { title: 'Research', interview: [{ question: 'What does done mean?', answer: 'The todos are done.' }] });
    const text = (created.content[0] as { text: string }).text;
    expect(created.isError, text).toBeFalsy();
    expect(text).toContain('without a target branch');
    const id = /\[([0-9a-f]+)\]/.exec(text)?.[1] as string;
    expect((await plan(id)).targetBranch).toBeNull();
    expect((await planAddItem(api, { plan_id: id, key: 'RES-1', title: 'Read A' })).isError).toBeFalsy();
    expect((await planAddItem(api, { plan_id: id, key: 'RES-2', title: 'Read B', after: ['RES-1'] })).isError).toBeFalsy();
    // Only none fits: a merging mode is refused with the reason.
    const refused = await planStart(api, { plan_id: id, merge_mode: 'agents' });
    expect(refused.isError).toBe(true);
    expect((refused.content[0] as { text: string }).text).toContain('no target branch');
    const startedText = (await planStart(api, { plan_id: id })).content[0] as { text: string };
    expect(startedText.text).toContain('Started.');
    expect((await plan(id)).mergeMode).toBe('none');
    await agentWorks(r, id, 'RES-1', { merge: false });
    await settledItem(id, 'RES-1', 'done');
    await agentWorks(r, id, 'RES-2', { merge: false });
    await settledItem(id, 'RES-2', 'done');
    const finished = await until(async () => {
      const current = await plan(id);
      return current.state === 'done' ? current : undefined;
    }, 'the plan done');
    expect(finished.items.map((item) => [item.key, item.prUrl, item.mergedAt])).toEqual([
      ['RES-1', null, null],
      ['RES-2', null, null],
    ]);
    // Nothing was merged anywhere: no target branch was made.
    expect(await r.g.git(r.repoPath, 'branch', '--list', TARGET)).toBe('');
    expect(r.s.errors).toEqual([]);
  }, 90_000);

  it('PUT /tests: a plan switches to local tests (reason null, switched-at set); a bad value is 400; a cancelled plan 409', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [] });
    expect(created).toMatchObject({ tests: 'actions', testsSwitchedAt: null, testsReason: null });
    const bad = await call('PUT', `/api/plans/${created.id}/tests`, { tests: 'x' });
    expect(bad.statusCode).toBe(400);
    const set = await call('PUT', `/api/plans/${created.id}/tests`, { tests: 'local' });
    expect(set.statusCode, set.body).toBe(200);
    const local = set.json() as Plan;
    expect(local).toMatchObject({ tests: 'local', testsReason: null });
    expect(typeof local.testsSwitchedAt).toBe('string');
    expect((await plan(created.id)).tests).toBe('local');
    expect((await call('POST', `/api/plans/${created.id}/cancel`)).statusCode).toBe(200);
    expect((await call('PUT', `/api/plans/${created.id}/tests`, { tests: 'actions' })).statusCode).toBe(409);
  }, 60_000);

  it('the MCP tools: an agent mode into the default branch needs allow_protected_target; the plan stores the acknowledgement', async () => {
    const r = await setup();
    const api = helperApi(r.source.id);
    const created = await planCreate(api, { title: 'Hotfixes', target_branch: 'main', base_branch: 'main', interview: [{ question: 'What does done mean?', answer: 'The todos are done.' }] });
    const id = /\[([0-9a-f]+)\]/.exec((created.content[0] as { text: string }).text)?.[1] as string;
    await planAddItem(api, { plan_id: id, title: 'Fix the footer' });
    const refused = await planStart(api, { plan_id: id, merge_mode: 'agents' });
    expect(refused.isError).toBe(true);
    expect((refused.content[0] as { text: string }).text).toContain('allowProtectedTarget: true');
    expect((await plan(id)).state).toBe('draft');
    const started = await planStart(api, { plan_id: id, merge_mode: 'agents', allow_protected_target: true });
    expect(started.isError, (started.content[0] as { text: string }).text).toBeFalsy();
    expect((started.content[0] as { text: string }).text).toContain('(agents merge: acknowledged)');
    expect(await plan(id)).toMatchObject({ state: 'running', mergeMode: 'agents', allowProtectedTarget: true, targetBranch: 'main' });
    expect((await call('POST', `/api/plans/${id}/cancel`)).statusCode).toBe(200);
  }, 60_000);

  it('D69 / D185 follow-up 2026-12-01: a 100,000-character brief (todo route, plan_update_item) is stored whole and reaches the run whole', async () => {
    const r = await setup();
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': [] });
    const long = (tag: string): string => `Brief ${tag} begins. ${'lorem ipsum '.repeat(8_400)}Brief ${tag} ends.`;
    const viaTodo = long('one');
    const viaTool = long('two');
    expect(viaTodo.length).toBeGreaterThan(100_000);
    const one = await itemOf(created.id, 'PROJ-1');
    const put = await call('PUT', `/api/sessions/${r.source.id}/todos/${one.todoId}`, { description: viaTodo });
    expect(put.statusCode, put.body.slice(0, 200)).toBe(200);
    const updated = await planUpdateItem(helperApi(r.source.id), { plan_id: created.id, item: 'PROJ-2', description: viaTool });
    expect(updated.isError, (updated.content[0] as { text: string }).text.slice(0, 200)).toBeFalsy();
    const two = await itemOf(created.id, 'PROJ-2');
    expect((await r.s.store.todos.get(one.todoId))?.description).toBe(viaTodo);
    expect((await r.s.store.todos.get(two.todoId))?.description).toBe(viaTool);
    await startPlan(created.id, 'agents');
    await settledItem(created.id, 'PROJ-1', 'running');
    await settledItem(created.id, 'PROJ-2', 'running', TWO_STARTS_MS);
    // Each run's first message (fake claude's stdin) carries its description whole.
    for (const text of [viaTodo, viaTool]) {
      await until(async () => ((await readFakeLog(r.s.logFile)).some((line) => line.kind === 'stdin' && typeof line.line === 'string' && line.line.includes(text)) ? true : undefined), `${text.slice(0, 16)} in a first message`);
    }
  }, 90_000);

  it('D120: an item whose agent ended its turn without finishing turns stopped: one "Stopped" Inbox item, waiting-you, the slot held, the dependent waiting; a reply makes it run again and closes the item', async () => {
    const r = await setup({ stoppedGraceMs: 300 });
    // No D75 finish reminder: its extra turn would end the episodes this test counts at a time that depends on load.
    await r.s.store.settings.set('sessions.todoReminder', false);
    const created = await makePlan(r, { 'PROJ-1': [], 'PROJ-2': ['PROJ-1'], 'PROJ-3': [] }, { maxConcurrency: 1 });
    await startPlan(created.id, 'agents');
    // The run's first turn ends (fake claude answers the brief) without marking its todo done.
    const stopped = await settledItem(created.id, 'PROJ-1', 'stopped');
    expect(stopped.storedState).toBe('running');
    expect(typeof stopped.reason).toBe('string');
    expect(stopped.reason).not.toBe('');
    expect(stopped.stoppedSince).not.toBeNull();
    // One Inbox item: "Stopped: <item> (<plan>)", Open session (its run session) and Dismiss.
    const listStopped = async () => ((await call('GET', '/api/inbox')).json() as Array<{ id: string; title: string; label: string; detail: string; sessionId: string | null; actions?: Array<{ id: string; label: string }> }>).filter((entry) => entry.label === 'Stopped');
    const inboxItem = await until(async () => (await listStopped())[0], 'the Stopped item');
    expect(inboxItem).toMatchObject({ title: 'Stopped: PROJ-1 Work PROJ-1 (Acme epic)', sessionId: stopped.runSessionId, actions: [{ id: 'open-session', label: 'Open session' }, { id: 'dismiss', label: 'Dismiss' }] });
    expect(inboxItem.detail.startsWith(stopped.reason as string)).toBe(true);
    // More cycles raise no second one; the span is waiting-you; the slot is held (max 1) and the dependent waits.
    r.plans.kick();
    await r.plans.idle();
    expect(await listStopped()).toHaveLength(1);
    const now = await plan(created.id);
    const one = now.items.find((entry) => entry.key === 'PROJ-1') as PlanItem;
    expect(one.spans.at(-1)).toMatchObject({ kind: 'waiting-you', endedAt: null });
    expect(now.items.find((entry) => entry.key === 'PROJ-2')).toMatchObject({ state: 'waiting' });
    expect(now.items.find((entry) => entry.key === 'PROJ-3')).toMatchObject({ state: 'ready' });

    // The developer replies: the session works again → running; the Inbox item closes by itself.
    const sent = await call('POST', `/api/sessions/${stopped.runSessionId as string}/messages`, { text: 'Please re-run the check.' });
    expect(sent.statusCode, sent.body).toBeLessThan(300);
    await until(async () => ((await r.s.store.systemItems.get(inboxItem.id))?.state === 'closed' ? true : undefined), 'the Stopped item closed');
    expect((await r.s.store.systemItems.get(inboxItem.id))?.closedAction).toBe('running');
    // Its turn ends again without the todo: a new episode, a new item; Dismiss closes it and it stays closed.
    const again = await until(async () => (await listStopped()).find((entry) => entry.id !== inboxItem.id), 'a second Stopped item');
    const dismissed = await call('POST', `/api/inbox/${again.id}/actions/dismiss`);
    expect(dismissed.statusCode, dismissed.body).toBe(204);
    r.plans.kick();
    await r.plans.idle();
    expect(await listStopped()).toEqual([]);
    expect((await itemOf(created.id, 'PROJ-1')).state).toBe('stopped');
    expect(r.s.errors).toEqual([]);
  }, 60_000);
});

/** D99 follow-up: the \`switchboard\` MCP helper's API as session \`sessionId\` (its agent token), over \`inject\`. */
function helperApi(sessionId: string): AgentApi {
  return async (method, url, body) => {
    if (!app) throw new Error('no app');
    const answer = await app.inject({
      method,
      url,
      headers: { host: HOST, 'x-switchboard-session': sessionId, authorization: `Bearer ${agentTokenFor(token, sessionId)}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return { status: answer.statusCode, body: answer.body ? (answer.json() as unknown) : null };
  };
}
