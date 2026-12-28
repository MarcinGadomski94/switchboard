/**
 * D195 · a plan's head dev and the interview gate, through the real app's routes (agent tokens and the
 * developer's cookie, `inject`) over a PlanService with a fake environment: runs and head devs are
 * stored sessions, messages are recorded, and the real question pipeline answers through a fake
 * supervisor that records each `control_response`. A step's question is the pipeline's own
 * `can_use_tool` path; a needs-you stop is D124's "Waiting for you" path (`sessionUpdated`).
 */
import { access, rm } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { InboxItem } from '../../../src/core/api.ts';
import type { JsonRecord } from '../../../src/core/stream-json.ts';
import type { Plan } from '../../../src/core/plans.ts';
import type { SidebarLayout } from '../../../src/core/sidebar-layout.ts';
import type { ToolDecision } from '../../../src/core/stdin.ts';
import type { AgentApi } from '../../../src/hook/sb-mcp.ts';
import { planCreate, planGetArtifact, planGetItem, planMessageStep, planSetNotes, planStatus, planUpdateItem } from '../../../src/hook/sb-plan-tools.ts';
import { buildApp } from '../../../src/server/app.ts';
import { loadConfig } from '../../../src/server/config.ts';
import type { Store } from '../../../src/server/db/store.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { QuestionPipeline } from '../../../src/server/inbox/pipeline.ts';
import { SystemItemService } from '../../../src/server/inbox/system-items.ts';
import { PLANS_MIGRATIONS, PlansDb } from '../../../src/server/plans/db.ts';
import type { PlanGitPort, PlanRepoInput, PlanRepoState } from '../../../src/server/plans/git.ts';
import { answerThrough } from '../../../src/server/plans/install.ts';
import { type PlanEnvironment, type PlanMergePort, type PlanRunInput, PlanService } from '../../../src/server/plans/service.ts';
import { toSession } from '../../../src/server/sessions/wire.ts';
import { agentTokenFor } from '../../../src/server/todos/agent-token.ts';
import { TodoService } from '../../../src/server/todos/service.ts';
import { generateToken } from '../../../src/server/token.ts';
import type { BranchMergeInput, BranchMergePlan } from '../../../src/server/worktrees/branch-merge.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { openTempStore } from '../../helpers/store.ts';
import { until } from '../../helpers/supervisor.ts';

const PORT = 4983; // inject() opens no socket; the port feeds the Host check only
const HOST = `127.0.0.1:${PORT}`;

class QuietGit implements PlanGitPort {
  async prepareTarget(_repoPath: string, target: string): Promise<{ ok: true; ref: string; created: boolean }> {
    return { ok: true, ref: target, created: false };
  }
  async targetFacts(): Promise<{ defaultBranches: string[]; protectedBranches: string[] }> {
    return { defaultBranches: ['main'], protectedBranches: [] };
  }
  async tip(): Promise<string> {
    return 'cafe000';
  }
  async inspect(input: PlanRepoInput): Promise<PlanRepoState> {
    return { repo: input.repo, hasWork: false, merged: false, pr: null, ghAvailable: true, conflict: false };
  }
}

const NO_MERGE: PlanMergePort = {
  async check(input: BranchMergeInput): Promise<BranchMergePlan> {
    return { input, head: 'beef', targetTip: 'cafe', targetLocal: true, checkedOutAt: null, kind: 'fast-forward', tree: null };
  },
  async merge(): Promise<string> {
    return 'merged';
  },
  async openPullRequest(input: BranchMergeInput): Promise<string> {
    return `https://example.test/pr/${input.branch}`;
  },
};

const COLOR = [{ question: 'Which color should the button be?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'brand' }] }];
const SIZE = [{ question: 'Which size should it be?', header: 'Size', multiSelect: false, options: [{ label: 'Small' }, { label: 'Large' }] }];
const INTERVIEW = [{ question: 'Which database do the steps use?', answer: 'Postgres 16, the local docker one.' }];

interface Rig {
  readonly dir: string;
  readonly store: Store;
  readonly bus: HubBus;
  readonly env: PlanEnvironment;
  plans: PlanService;
  readonly app: FastifyInstance;
  readonly token: string;
  readonly sourceId: string;
  readonly questions: QuestionPipeline;
  /** Every message Plans sent (to steps and head devs). */
  readonly sent: Array<{ sessionId: string; text: string }>;
  /** Each head dev start: its first message. */
  readonly headDevStarts: Array<{ planId: string; sessionId: string; task: string }>;
  /** Each `control_response` the pipeline wrote. */
  readonly responses: Array<{ sessionId: string; requestId: string; decision: ToolDecision }>;
  readonly errors: unknown[];
}

let rig: Rig | undefined;
const extraServices: PlanService[] = [];

afterEach(async () => {
  for (const service of extraServices.splice(0)) await service.close();
  await rig?.app.close();
  await rig?.plans.close();
  await rig?.store.close();
  if (rig) await removeTempDir(rig.dir);
  rig = undefined;
});

interface SetupOptions {
  readonly timeoutMs?: number;
  readonly stepCheckMs?: number;
  /** A data folder prepared beforehand (a plans.db from before D195) and its store. */
  readonly dir?: string;
  readonly store?: Store;
  readonly sourceId?: string;
}

function makeEnv(store: Store, systemItems: SystemItemService, sent: Rig['sent'], headDevStarts: Rig['headDevStarts'], answer: () => PlanEnvironment['answerQuestion']): PlanEnvironment {
  let runs = 0;
  let heads = 0;
  return {
    async repos() {
      return { kind: 'plain', repos: [] };
    },
    async run(input: PlanRunInput) {
      runs += 1;
      const session = await store.sessions.create({ name: `run-${runs}`, title: `Step agent ${runs}`, claudeSessionId: `c-run-${runs}`, status: 'run', cwd: '/w', root: '/w', worktrees: false });
      return { ok: true, sessionId: session.id, branch: input.branch };
    },
    async usageHeld() {
      return null;
    },
    async send(sessionId, text) {
      sent.push({ sessionId, text });
    },
    async notice() {},
    async mergeNotice() {},
    async closeMergeNotice() {},
    async startHeadDev(input) {
      heads += 1;
      const session = await store.sessions.create({ name: `head-dev-${heads}`, title: input.title, claudeSessionId: `c-head-${heads}`, status: 'idle', cwd: '/w', root: '/w', worktrees: false });
      headDevStarts.push({ planId: input.plan.id, sessionId: session.id, task: input.task });
      return { ok: true, sessionId: session.id };
    },
    answerQuestion: (batchId, body) => (answer() as NonNullable<PlanEnvironment['answerQuestion']>)(batchId, body),
    async needsYouAgain(input) {
      await systemItems.turnWaitingNotice({ sessionId: input.sessionId, title: 'Waiting for you', source: 'step', detail: input.ask ?? '', dedupe: `turn-waiting:${input.sessionId}:${input.at}`, at: input.at, detected: false });
    },
    async interviewNotice(input) {
      await systemItems.planInterviewNotice(input);
    },
    async closeInterviewNotices(sessionId, outcome) {
      await systemItems.closePlanInterviewNotices(sessionId, outcome);
    },
  };
}

async function setup(options: SetupOptions = {}): Promise<Rig> {
  const dir = options.dir ?? (await makeTempDir('plan-head-dev'));
  const store = options.store ?? (await openTempStore(dir));
  const bus = new HubBus();
  const todos = new TodoService({ store, bus });
  const sourceId = options.sourceId ?? (await store.sessions.create({ name: 'source', title: 'Planner', claudeSessionId: 'c-source', status: 'idle', cwd: '/w', root: '/w', worktrees: false })).id;
  const sent: Rig['sent'] = [];
  const headDevStarts: Rig['headDevStarts'] = [];
  const responses: Rig['responses'] = [];
  const errors: unknown[] = [];
  const systemItems = new SystemItemService({ store, bus });
  const questions = new QuestionPipeline({ store, bus });
  const env = makeEnv(store, systemItems, sent, headDevStarts, () => answerThrough(questions));
  const plans = new PlanService({ dataDir: dir, store, bus, todos, git: new QuietGit(), merger: NO_MERGE, env, pollMs: 3_600_000, ...(options.timeoutMs !== undefined ? { headDevTimeoutMs: options.timeoutMs } : {}), ...(options.stepCheckMs !== undefined ? { headDevStepCheckMs: options.stepCheckMs } : {}), onError: (error) => errors.push(error) });
  const token = generateToken();
  const config = { ...loadConfig({ env: { SWITCHBOARD_DATA_DIR: dir }, platform: 'linux', home: dir, cwd: dir }), port: PORT };
  const app = await buildApp({ config, token, store, webRoot: dir, bus, todos, plans, questions, systemItems, agentTools: false });
  await app.ready();
  // The steps' answers go to a fake supervisor that records each control_response.
  questions.bind({
    async respond(sessionId, requestId, decision) {
      responses.push({ sessionId, requestId, decision });
    },
    async sendToLive() {
      return false;
    },
  });
  await plans.start();
  await plans.headDevsIdle();
  rig = { dir, store, bus, env, plans, app, token, sourceId, questions, sent, headDevStarts, responses, errors };
  return rig;
}

function helperApi(r: Rig, sessionId: string): AgentApi {
  return async (method, url, body) => {
    const answer = await r.app.inject({
      method,
      url,
      headers: { host: HOST, 'x-switchboard-session': sessionId, authorization: `Bearer ${agentTokenFor(r.token, sessionId)}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return { status: answer.statusCode, body: answer.body ? (answer.json() as unknown) : null };
  };
}

async function call(r: Rig, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; body: unknown }> {
  const answer = await r.app.inject({ method, url, headers: { host: HOST, cookie: `sb_token=${r.token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
  return { status: answer.statusCode, body: answer.body ? (answer.json() as unknown) : null };
}

async function plan(r: Rig, planId: string): Promise<Plan> {
  return (await call(r, 'GET', `/api/plans/${planId}`)).body as Plan;
}

async function inbox(r: Rig): Promise<InboxItem[]> {
  return (await call(r, 'GET', '/api/inbox')).body as InboxItem[];
}

/** A plan made by the agent with the interview, two items, started without a merge step; answers it with its head dev and run sessions. */
async function runningPlan(r: Rig): Promise<{ planId: string; headDev: string; run1: string; run2: string }> {
  const created = await helperApi(r, r.sourceId)('POST', '/agent/v1/plans', { title: 'Acme checkout', interview: INTERVIEW });
  expect(created.status).toBe(201);
  const planId = (created.body as Plan).id;
  for (const key of ['PROJ-1', 'PROJ-2']) expect((await call(r, 'POST', `/api/plans/${planId}/items`, { key, todo: { title: `${key} work`, estimateMinutes: 10 } })).status).toBe(201);
  expect((await call(r, 'POST', `/api/plans/${planId}/start`, { mergeMode: 'none' })).status).toBe(200);
  await r.plans.idle();
  await r.plans.headDevsIdle();
  const view = await plan(r, planId);
  const [run1, run2] = view.items.map((item) => item.runSessionId);
  expect(run1 && run2).toBeTruthy();
  expect(view.headDev?.sessionId).toBeTruthy();
  return { planId, headDev: view.headDev?.sessionId as string, run1: run1 as string, run2: run2 as string };
}

/** The step's AskUserQuestion, through the pipeline's own path. */
async function ask(r: Rig, sessionId: string, requestId: string, questions: readonly JsonRecord[] = COLOR): Promise<void> {
  const session = await r.store.sessions.get(sessionId);
  if (!session) throw new Error('no session');
  await r.questions.canUseTool({ session, request: { kind: 'can-use-tool', requestId, toolName: 'AskUserQuestion', input: { questions: questions as JsonRecord[] }, toolUseId: `tu-${requestId}`, agentId: null, description: null, decisionReason: null, raw: {}, uuid: null, sessionId: null } });
}

/** The question_id of the newest message the head dev got. */
async function questionIdFor(r: Rig, headDev: string, contains: string): Promise<string> {
  await until(async () => r.sent.some((entry) => entry.sessionId === headDev && entry.text.includes(contains)), `the ask "${contains}" sent to the head dev`);
  const message = [...r.sent].reverse().find((entry) => entry.sessionId === headDev && entry.text.includes(contains));
  const id = message?.text.match(/question_id (q[0-9a-f]+)/)?.[1];
  if (!id) throw new Error(`no ask "${contains}" sent to the head dev`);
  return id;
}

function heldIn(items: readonly InboxItem[], batchId: string): boolean {
  return !items.some((item) => item.id === batchId);
}

describe('D195 · the interview gate', () => {
  it('plan_create without an interview is refused with the Needs-you item; Skip interview lets one through; an interview seeds the notes and starts the head dev', async () => {
    const r = await setup();
    const agent = helperApi(r, r.sourceId);
    const refused = await planCreate(agent, { title: 'No interview' });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain('Interview the developer first');
    const items = await inbox(r);
    const notice = items.find((item) => item.kind === 'system' && item.label === 'Interview first');
    expect(notice?.sessionId).toBe(r.sourceId);
    expect(notice?.actions?.map((action) => action.label)).toEqual(['Skip interview', 'Open chat', 'Dismiss']);
    // A second refusal raises no second item.
    expect((await agent('POST', '/agent/v1/plans', { title: 'Again' })).status).toBe(422);
    expect((await inbox(r)).filter((item) => item.label === 'Interview first')).toHaveLength(1);
    // The agent cannot skip it itself: the Inbox action is the developer's (an agent token is no cookie).
    const byAgent = await r.app.inject({ method: 'POST', url: `/api/inbox/${notice?.id}/actions/plan-skip-interview`, headers: { host: HOST, 'x-switchboard-session': r.sourceId, authorization: `Bearer ${agentTokenFor(r.token, r.sourceId)}` } });
    expect(byAgent.statusCode).toBeGreaterThanOrEqual(400);
    expect((await call(r, 'POST', `/api/inbox/${notice?.id}/actions/plan-skip-interview`)).status).toBeLessThan(300);
    expect(r.sent.some((entry) => entry.sessionId === r.sourceId && entry.text.includes('Skip interview'))).toBe(true);
    const skipped = await agent('POST', '/agent/v1/plans', { title: 'Skipped' });
    expect(skipped.status).toBe(201);
    expect((skipped.body as Plan).answers?.notes ?? null).toBeNull();
    // Used once.
    expect((await agent('POST', '/agent/v1/plans', { title: 'Skipped twice' })).status).toBe(422);
    // An empty record or empty answer is refused too (422 invalid).
    expect((await agent('POST', '/agent/v1/plans', { title: 'Bad', interview: [{ question: 'Q?', answer: '' }] })).status).toBe(422);
    const created = await agent('POST', '/agent/v1/plans', { title: 'Interviewed', interview: INTERVIEW, answers: { notes: 'Run the e2e suite.' } });
    expect(created.status).toBe(201);
    const planId = (created.body as Plan).id;
    expect((created.body as Plan).answers?.notes).toBe('Interview with the developer (before the plan was made):\n1. Q: Which database do the steps use?\n   A: Postgres 16, the local docker one.\n\nRun the e2e suite.');
    await r.plans.headDevsIdle();
    const start = r.headDevStarts.find((entry) => entry.planId === planId);
    expect(start?.task).toContain('You are the head dev of the plan "Interviewed"');
    expect(start?.task).toContain('A: Postgres 16, the local docker one.');
    expect(start?.task).not.toContain('made before Switchboard had head devs');
    const view = await plan(r, planId);
    expect(view.headDev).toMatchObject({ sessionId: start?.sessionId, routing: true, status: 'idle', interviewed: true });
    // The developer's own plans need no interview (and get a head dev too).
    const mine = await call(r, 'POST', '/api/plans', { sourceSessionId: r.sourceId, title: 'Developer plan' });
    expect(mine.status).toBe(201);
    expect(r.errors).toEqual([]);
  });
});

describe('D195 · routing to the head dev', () => {
  it('a step\'s question is held for the head dev, answered from a source: the step goes on and the answer is in the notes', async () => {
    const r = await setup();
    const { planId, headDev, run1 } = await runningPlan(r);
    await ask(r, run1, 'b-1');
    expect(heldIn(await inbox(r), 'b-1')).toBe(true);
    const view = await plan(r, planId);
    expect(view.items.find((item) => item.runSessionId === run1)?.askedHeadDev).toBe(true);
    expect(view.headDev?.held).toBe(1);
    const id = await questionIdFor(r, headDev, 'Which color should the button be?');
    const message = r.sent.find((entry) => entry.sessionId === headDev && entry.text.includes(id))?.text ?? '';
    expect(message).toContain('step PROJ-1');
    expect(message).toContain('Step agent 1');
    expect(message).toContain('- Blue: brand');
    // Only the head dev answers.
    expect((await helperApi(r, r.sourceId)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: ['Blue'], source: 'x' })).status).toBe(403);
    // A source is required.
    expect((await helperApi(r, headDev)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: ['Blue'] })).status).toBe(422);
    const answered = await helperApi(r, headDev)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: ['blue'], source: 'plan notes: brand colors' });
    expect(answered.status).toBe(200);
    expect(r.responses).toEqual([{ sessionId: run1, requestId: 'b-1', decision: { behavior: 'allow', updatedInput: { questions: COLOR, answers: { 'Which color should the button be?': 'Blue' } } } }]);
    const after = await plan(r, planId);
    expect(after.answers?.notes).toContain('Answered for PROJ-1 by the head dev (source: plan notes: brand colors):\nQ: Which color should the button be?\nA: blue');
    expect(after.headDevLog?.[0]).toMatchObject({ stepLabel: 'PROJ-1', state: 'answered', answer: 'blue', source: 'plan notes: brand colors', byDeveloper: false });
    expect(after.items.find((item) => item.runSessionId === run1)?.askedHeadDev).toBeUndefined();
    // Answered once.
    expect((await helperApi(r, headDev)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: ['Red'], source: 'x' })).status).toBe(409);
    expect(r.errors).toEqual([]);
  });

  it('the head dev asks the developer: one Needs-you item (its own); the answer is relayed to two waiting steps', async () => {
    const r = await setup();
    const { planId, headDev, run1, run2 } = await runningPlan(r);
    await ask(r, run1, 'b-1');
    await ask(r, run2, 'b-2', SIZE);
    const first = await questionIdFor(r, headDev, 'Which color');
    const second = await questionIdFor(r, headDev, 'Which size');
    // The head dev batches both into one card of its own.
    await ask(r, headDev, 'b-head', [...COLOR, ...SIZE]);
    const waiting = (await inbox(r)).filter((item) => item.kind === 'questions');
    expect(waiting.map((item) => item.id)).toEqual(['b-head']);
    expect(waiting[0]?.sessionId).toBe(headDev);
    expect((await plan(r, planId)).headDev?.status).toBe('asking-you');
    const batch = await r.store.questions.getBatchWithQuestions('b-head');
    expect((await call(r, 'POST', '/api/questions/batch/b-head/answers', { answers: batch?.questions.map((question, index) => ({ questionId: question.id, answerIndex: index === 0 ? 0 : 1 })) })).status).toBe(204);
    for (const [id, answer] of [[first, 'Red'], [second, 'Large']] as const) {
      expect((await helperApi(r, headDev)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: [answer], source: 'developer, in my chat', fromDeveloper: true })).status).toBe(200);
    }
    expect(r.responses.filter((entry) => entry.sessionId !== headDev).map((entry) => [entry.sessionId, entry.requestId])).toEqual([[run1, 'b-1'], [run2, 'b-2']]);
    const view = await plan(r, planId);
    expect(view.headDevLog?.filter((entry) => entry.byDeveloper)).toHaveLength(2);
    expect(view.answers?.notes).toContain('Answered for PROJ-2 by the developer (source: developer, in my chat)');
    expect((await inbox(r)).filter((item) => item.kind === 'questions')).toEqual([]);
  });

  it('a needs-you stop goes to the head dev (no "Waiting for you" item) and its reply is sent to the step', async () => {
    const r = await setup();
    const { planId, headDev, run2 } = await runningPlan(r);
    const at = new Date().toISOString();
    await r.store.sessions.update(run2, { status: 'need', turnWait: { status: 'waiting_for_you', ask: 'Which payment gateway should I use?', source: 'declared', at } });
    const record = await r.store.sessions.get(run2);
    r.bus.publish('sessionUpdated', await toSession(r.store, record as NonNullable<typeof record>, null));
    await until(async () => r.sent.some((entry) => entry.sessionId === headDev && entry.text.includes('payment gateway')), 'the stop sent to the head dev');
    expect((await inbox(r)).some((item) => item.label === 'Waiting for you')).toBe(false);
    const id = await questionIdFor(r, headDev, 'payment gateway');
    expect((await helperApi(r, headDev)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: ['Stripe, test mode.'], source: 'interview: payments' })).status).toBe(200);
    const reply = r.sent.find((entry) => entry.sessionId === run2);
    expect(reply?.text).toContain("Answer from the plan's head dev");
    expect(reply?.text).toContain('Stripe, test mode.');
    expect(reply?.text).toContain('Source: interview: payments');
    expect((await plan(r, planId)).answers?.notes).toContain('Which payment gateway should I use?');
  });

  it('a tool-permission prompt is not routed: it goes straight to the developer', async () => {
    const r = await setup();
    const { run1 } = await runningPlan(r);
    const session = await r.store.sessions.get(run1);
    await r.questions.canUseTool({ session: session as NonNullable<typeof session>, request: { kind: 'can-use-tool', requestId: 'perm-1', toolName: 'Bash', input: { command: 'rm -rf build' }, toolUseId: 'tu-perm', agentId: null, description: null, decisionReason: null, raw: {}, uuid: null, sessionId: null } });
    const items = await inbox(r);
    expect(items.some((item) => item.kind === 'permission' && item.sessionId === run1)).toBe(true);
    expect(r.sent.some((entry) => entry.text.includes('rm -rf'))).toBe(false);
  });

  it('the switch off: a step\'s question goes straight to the developer (and held ones come back)', async () => {
    const r = await setup();
    const { planId, run1, run2 } = await runningPlan(r);
    await ask(r, run1, 'b-1');
    expect(heldIn(await inbox(r), 'b-1')).toBe(true);
    const off = await call(r, 'PUT', `/api/plans/${planId}`, { headDevRouting: false });
    expect(off.status).toBe(200);
    expect((off.body as Plan).headDev).toMatchObject({ routing: false, status: 'off' });
    expect(heldIn(await inbox(r), 'b-1')).toBe(false);
    await ask(r, run2, 'b-2', SIZE);
    expect(heldIn(await inbox(r), 'b-2')).toBe(false);
    expect((await plan(r, planId)).activity?.some((line) => line.text.includes('Questions go to you'))).toBe(true);
    expect((await call(r, 'PUT', `/api/plans/${planId}`, { headDevRouting: 'yes' })).status).toBe(422);
  });
});

describe('D195 · fallback to the developer', () => {
  it('the head dev does nothing within the timeout: the question comes back to the developer\'s Needs you', async () => {
    const r = await setup({ timeoutMs: 200 });
    const { planId, run1 } = await runningPlan(r);
    await ask(r, run1, 'b-1');
    expect(heldIn(await inbox(r), 'b-1')).toBe(true);
    await until(async () => !heldIn(await inbox(r), 'b-1'), 'the question back in the Inbox', 10_000);
    const view = await plan(r, planId);
    expect(view.headDevLog?.[0]).toMatchObject({ state: 'fallback', fallbackReason: 'timeout' });
    expect(view.activity?.some((line) => line.text.includes("PROJ-1's ask is back in your Needs you"))).toBe(true);
  });

  it('a dead head dev: the held question comes back at once', async () => {
    const r = await setup();
    const { planId, headDev, run1 } = await runningPlan(r);
    await ask(r, run1, 'b-1');
    await r.store.sessions.update(headDev, { status: 'fail' });
    const record = await r.store.sessions.get(headDev);
    r.bus.publish('sessionUpdated', await toSession(r.store, record as NonNullable<typeof record>, null));
    await until(async () => !heldIn(await inbox(r), 'b-1'), 'the question back in the Inbox');
    expect((await plan(r, planId)).headDevLog?.[0]).toMatchObject({ state: 'fallback', fallbackReason: 'gone' });
    // While it is dead, a new question goes straight to the developer.
    await ask(r, run1, 'b-2', SIZE);
    expect(heldIn(await inbox(r), 'b-2')).toBe(false);
  });
});

describe('D195 · plans that existed before the update', () => {
  it('get a head dev once (a restart starts none), whose first message is the catch-up interview; a question already in Needs you stays, a new one routes', async () => {
    const dir = await makeTempDir('plan-head-dev-old');
    const store = await openTempStore(dir);
    const bus = new HubBus();
    const todos = new TodoService({ store, bus });
    const source = await store.sessions.create({ name: 'source', title: 'Planner', claudeSessionId: 'c-source', status: 'idle', cwd: '/w', root: '/w', worktrees: false });
    const running = await store.sessions.create({ name: 'old-run', title: 'Old step', claudeSessionId: 'c-old-run', status: 'run', cwd: '/w', root: '/w', worktrees: false });
    const one = (await todos.add(source.id, { title: 'Old step one', description: 'Make the cart.' }, 'developer')).todo;
    const two = (await todos.add(source.id, { title: 'Old step two' }, 'developer')).todo;
    // plans.db as the code before D195 wrote it (migrations 1-7): a running plan with one running and one pending step.
    const old = await PlansDb.open(dir, () => new Date().toISOString(), PLANS_MIGRATIONS.slice(0, 7));
    await old.plans.create({ id: 'p-old', title: 'Old epic', sourceSessionId: source.id, targetBranch: null, repos: [], baseBranch: 'dev', maxConcurrency: 3, usageThreshold: 85, answers: null, external: null });
    await old.plans.update('p-old', { state: 'running', mergeMode: 'none', startedAt: new Date().toISOString() });
    const first = await old.plans.addItem({ id: 'i-1', planId: 'p-old', todoId: one.id, key: 'OLD-1', title: one.title, estimateMinutes: 10, hold: false, solutions: [] });
    await old.plans.addItem({ id: 'i-2', planId: 'p-old', todoId: two.id, key: 'OLD-2', title: two.title, estimateMinutes: 10, hold: false, solutions: [] });
    await old.plans.updateItem(first.id, { state: 'running', runSessionId: running.id, startedAt: new Date().toISOString() });
    old.close();
    // A question of the running step already waits in the developer's Needs you at the update.
    await store.questions.createBatch({ id: 'b-before', sessionId: running.id, toolUseId: 'tu-before', input: { questions: COLOR } }, [{ source: 'main', text: COLOR[0]?.question ?? '', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }]);

    const r = await setup({ dir, store, sourceId: source.id });
    expect(r.headDevStarts.map((entry) => entry.planId)).toEqual(['p-old']);
    const task = r.headDevStarts[0]?.task ?? '';
    expect(task).toContain('made before Switchboard had head devs');
    expect(task).toContain('Ask the developer once, in one batch');
    expect(task).toContain('OLD-1 [i-1] Old step one (running)\n  Make the cart.');
    expect(task).toContain('OLD-2 [i-2] Old step two (pending)');
    const view = await plan(r, 'p-old');
    expect(view.headDev).toMatchObject({ routing: true, interviewed: false, sessionId: r.headDevStarts[0]?.sessionId });
    // The question that was already waiting stays with the developer.
    expect(heldIn(await inbox(r), 'b-before')).toBe(false);
    // A new question of the step goes to the head dev.
    await ask(r, running.id, 'b-new', SIZE);
    expect(heldIn(await inbox(r), 'b-new')).toBe(true);
    expect(r.sent.some((entry) => entry.sessionId === r.headDevStarts[0]?.sessionId && entry.text.includes('Which size'))).toBe(true);

    // A restart: the head dev still exists, so none is started again.
    await r.plans.close();
    const again = new PlanService({ dataDir: dir, store, bus: r.bus, todos, git: new QuietGit(), merger: NO_MERGE, env: r.env, pollMs: 3_600_000, onError: (error) => r.errors.push(error) });
    extraServices.push(again);
    await again.start();
    await again.headDevsIdle();
    expect(r.headDevStarts).toHaveLength(1);
    // The held question is still held after the restart.
    expect(again.headDevs.heldBatchIds().has('b-new')).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('closing while a timer\'s repositories check is running: close waits for it, so it never writes to a closed plans.db', async () => {
    const dir = await makeTempDir('plan-close-check');
    const store = await openTempStore(dir);
    const bus = new HubBus();
    const todos = new TodoService({ store, bus });
    const source = await store.sessions.create({ name: 'source', title: 'Planner', claudeSessionId: 'c-source', status: 'idle', cwd: '/w', root: '/w', worktrees: false });
    const todo = (await todos.add(source.id, { title: 'Cart API' }, 'developer')).todo;
    // A plan whose items' repositories are picked per item, asked long ago: the check is due at once.
    const seeded = await PlansDb.open(dir);
    await seeded.plans.create({ id: 'p-ask', title: 'Acme checkout', sourceSessionId: source.id, targetBranch: 'feature/acme', repos: [], baseBranch: 'dev', maxConcurrency: 3, usageThreshold: 85, answers: null, external: null });
    await seeded.plans.addItem({ id: 'i-ask', planId: 'p-ask', todoId: todo.id, key: 'ACME-1', title: todo.title, estimateMinutes: 10, hold: false, solutions: [] });
    await seeded.plans.setReposAsk('p-ask', { askedAt: new Date(Date.now() - 3_600_000).toISOString() });
    seeded.close();
    const errors: unknown[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let raised = 0;
    const env: PlanEnvironment = {
      ...makeEnv(store, new SystemItemService({ store, bus }), [], [], () => undefined),
      async pickReposNotice() {
        raised += 1;
        await gate;
      },
    };
    const service = new PlanService({ dataDir: dir, store, bus, todos, git: new QuietGit(), merger: NO_MERGE, env, pollMs: 3_600_000, pickReposTimeoutMs: 1_000, onError: (error) => errors.push(error) });
    try {
      await service.start();
      await until(async () => (raised === 1 ? true : undefined), 'the late repositories check');
      let closed = false;
      const closing = service.close().then(() => {
        closed = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(closed).toBe(false);
      release();
      await closing;
      // The check finished its write before plans.db closed ("plans.db is not open" would be an error here).
      expect(errors).toEqual([]);
      for (const name of ['plans.db', 'plans.db-wal', 'plans.db-shm']) await rm(path.join(dir, name), { force: true });
      await expect(access(path.join(dir, 'plans.db'))).rejects.toThrow();
    } finally {
      release();
      await service.close();
      await store.close();
      await removeTempDir(dir);
    }
  });

  it('closing while the backfill is starting a head dev: close waits for it, starts no other, and nothing uses plans.db afterwards (the file can be deleted)', async () => {
    const dir = await makeTempDir('plan-head-dev-close');
    const store = await openTempStore(dir);
    const bus = new HubBus();
    const todos = new TodoService({ store, bus });
    const source = await store.sessions.create({ name: 'source', title: 'Planner', claudeSessionId: 'c-source', status: 'idle', cwd: '/w', root: '/w', worktrees: false });
    // Two unfinished plans from before D195: the backfill starts their head devs one at a time.
    const old = await PlansDb.open(dir, () => new Date().toISOString(), PLANS_MIGRATIONS.slice(0, 7));
    for (const id of ['p-a', 'p-b']) {
      await old.plans.create({ id, title: `Epic ${id}`, sourceSessionId: source.id, targetBranch: null, repos: [], baseBranch: 'dev', maxConcurrency: 3, usageThreshold: 85, answers: null, external: null });
      await old.plans.update(id, { state: 'running', mergeMode: 'none', startedAt: new Date().toISOString() });
    }
    old.close();
    const errors: unknown[] = [];
    const starts: Array<{ planId: string; sessionId: string; task: string }> = [];
    const base = makeEnv(store, new SystemItemService({ store, bus }), [], starts, () => undefined);
    // The first start hangs until the test lets it go (a session starting while Switchboard stops).
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    const env: PlanEnvironment = {
      ...base,
      async startHeadDev(input) {
        asked += 1;
        await gate;
        return (base.startHeadDev as NonNullable<PlanEnvironment['startHeadDev']>)(input);
      },
    };
    const service = new PlanService({ dataDir: dir, store, bus, todos, git: new QuietGit(), merger: NO_MERGE, env, pollMs: 3_600_000, onError: (error) => errors.push(error) });
    try {
      await service.start();
      await until(async () => (asked === 1 ? true : undefined), 'the first head dev start');
      let closed = false;
      const closing = service.close().then(() => {
        closed = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The start in flight holds the close (plans.db stays open for its writes).
      expect(closed).toBe(false);
      expect(service.headDevs.closed).toBe(true);
      release();
      await closing;
      // The start that was running finished and was recorded; the next plan's was never begun.
      expect(asked).toBe(1);
      expect(starts.map((entry) => entry.planId)).toEqual(['p-a']);
      // Nothing touched plans.db after it closed ("database is not open" would be an error here).
      expect(errors).toEqual([]);
      // No handle is left: the file and its WAL can be deleted (Windows refuses an open file).
      for (const name of ['plans.db', 'plans.db-wal', 'plans.db-shm']) await rm(path.join(dir, name), { force: true });
      await expect(access(path.join(dir, 'plans.db'))).rejects.toThrow();
    } finally {
      release();
      await service.close();
      await store.close();
      await removeTempDir(dir);
    }
  });
});

describe('2026-12-15 · a head dev already running gets new rules', () => {
  it('a head dev started before its rules were recorded gets the current rules once after a restart; a new head dev and a second restart get none', async () => {
    const r = await setup();
    const { planId, headDev } = await runningPlan(r);
    const rulesSent = (): number => r.sent.filter((entry) => entry.sessionId === headDev && entry.text.startsWith('Switchboard was updated and your rules as head dev changed')).length;
    // A head dev started now has its rules recorded: no update message.
    expect(rulesSent()).toBe(0);
    // As before this change: no rules recorded for it.
    await r.plans.close();
    const db = await PlansDb.open(r.dir, () => new Date().toISOString(), PLANS_MIGRATIONS);
    db.headDevs.update(planId, { rules: null });
    db.close();
    const restart = async (): Promise<void> => {
      const todos = new TodoService({ store: r.store, bus: r.bus });
      const again = new PlanService({ dataDir: r.dir, store: r.store, bus: r.bus, todos, git: new QuietGit(), merger: NO_MERGE, env: r.env, pollMs: 3_600_000, onError: (error) => r.errors.push(error) });
      extraServices.push(again);
      await again.start();
      await again.headDevsIdle();
      await again.close();
    };
    await restart();
    expect(rulesSent()).toBe(1);
    const message = r.sent.find((entry) => entry.sessionId === headDev && entry.text.startsWith('Switchboard was updated'))?.text ?? '';
    expect(message).toContain("You are responsible for the plan's delivery");
    expect(message).toContain(`plan_status with plan_id ${planId}`);
    await restart();
    expect(rulesSent()).toBe(1);
    expect(r.headDevStarts).toHaveLength(1);
    expect(r.errors).toEqual([]);
  });
});

describe('D197 · what the head dev reads, edits and hears', () => {
  const LONG_PLAN = `Handover start. ${'Step detail. '.repeat(400)}Handover end.`;

  /** A running plan whose PROJ-1 has a handover longer than the seed shows. */
  async function longPlan(r: Rig): Promise<{ planId: string; headDev: string; run1: string }> {
    const created = await helperApi(r, r.sourceId)('POST', '/agent/v1/plans', { title: 'Acme checkout', interview: INTERVIEW });
    const planId = (created.body as Plan).id;
    expect((await call(r, 'POST', `/api/plans/${planId}/items`, { key: 'PROJ-1', todo: { title: 'PROJ-1 work', plan: LONG_PLAN, estimateMinutes: 10 } })).status).toBe(201);
    expect((await call(r, 'POST', `/api/plans/${planId}/items`, { key: 'PROJ-2', todo: { title: 'PROJ-2 work', estimateMinutes: 10 } })).status).toBe(201);
    expect((await call(r, 'POST', `/api/plans/${planId}/start`, { mergeMode: 'none' })).status).toBe(200);
    await r.plans.idle();
    await r.plans.headDevsIdle();
    const view = await plan(r, planId);
    return { planId, headDev: view.headDev?.sessionId as string, run1: view.items[0]?.runSessionId as string };
  }

  function text(result: { content: unknown[] }): string {
    return result.content.map((part) => (part as { text?: string }).text ?? '').join('\n');
  }

  it("plan_get_item works from the head dev session: the full handover and the step's asks; the seed points at it", async () => {
    const r = await setup();
    const { planId, headDev, run1 } = await longPlan(r);
    expect(r.headDevStarts.find((entry) => entry.planId === planId)?.task).toContain('plan_get_item');
    await ask(r, run1, 'b-1');
    const id = await questionIdFor(r, headDev, 'Which color');
    expect((await helperApi(r, headDev)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: ['Blue'], source: 'interview: brand' })).status).toBe(200);
    // The todo belongs to the plan's own session: todo_get from the head dev cannot open it, plan_get_item can.
    const result = await planGetItem(helperApi(r, headDev), { plan_id: planId, item: 'PROJ-1' });
    expect(result.isError).toBeUndefined();
    const shown = text(result);
    expect(shown).toContain(LONG_PLAN);
    expect(shown).toContain(`Run session: ${run1}`);
    expect(shown).toContain('A: Blue (source: interview: brand; by the head dev)');
    expect((await planGetItem(helperApi(r, headDev), { plan_id: planId, item: 'PROJ-9' })).isError).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("plan_status gives the interview record, the recorded answers and the plan's artifacts; plan_get_artifact reads only those", async () => {
    const r = await setup();
    const { planId, headDev, run1 } = await longPlan(r);
    await ask(r, run1, 'b-1');
    const id = await questionIdFor(r, headDev, 'Which color');
    await helperApi(r, headDev)('POST', `/agent/v1/plans/${planId}/head-dev/answers`, { questionId: id, answers: ['Red'], source: 'developer, in my chat', fromDeveloper: true });
    const saved = await helperApi(r, run1)('POST', '/agent/v1/artifacts', { title: 'Test report', kind: 'markdown', content: '# All green' });
    expect(saved.status).toBe(201);
    const artifactId = (saved.body as { artifact: { id: string } }).artifact.id;
    const stranger = (await r.store.sessions.create({ name: 'other', title: 'Other agent', claudeSessionId: 'c-other', status: 'idle', cwd: '/w', root: '/w', worktrees: false })).id;
    const foreign = (await helperApi(r, stranger)('POST', '/agent/v1/artifacts', { title: 'Secret', kind: 'markdown', content: "not the plan's" })).body as { artifact: { id: string } };
    const status = text(await planStatus(helperApi(r, headDev), { plan_id: planId }));
    expect(status).toContain('Interview record:\n1. Q: Which database do the steps use?\n   A: Postgres 16, the local docker one.');
    expect(status).toContain('PROJ-1: Q: Which color should the button be?\n  A: Red (source: developer, in my chat; by the developer)');
    expect(status).toContain(`[${artifactId}] Test report (markdown; step PROJ-1)`);
    expect(status).not.toContain(foreign.artifact.id);
    // Any session reads the plan's artifacts; another session's artifact is refused.
    expect(text(await planGetArtifact(helperApi(r, stranger), { plan_id: planId, artifact_id: artifactId }))).toContain('# All green');
    expect((await planGetArtifact(helperApi(r, headDev), { plan_id: planId, artifact_id: foreign.artifact.id })).isError).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("the head dev edits a running item's handover (append) and description, tells the step with plan_message_step; the activity says Head dev", async () => {
    const r = await setup();
    const { planId, headDev, run1 } = await longPlan(r);
    const head = helperApi(r, headDev);
    const updated = await planUpdateItem(head, { plan_id: planId, item: 'PROJ-1', plan: 'Also cover the empty cart.', mode: 'append', description: 'Checkout total' });
    expect(updated.isError).toBeUndefined();
    expect(text(updated)).toContain('does not see this change until you tell it (plan_message_step');
    const item = (await plan(r, planId)).items[0];
    const todo = await r.store.todos.get(item?.todoId as string);
    expect(todo?.plan).toBe(`${LONG_PLAN}\n\nAlso cover the empty cart.`);
    expect(todo?.description).toBe('Checkout total');
    // The title still changes only before the item starts.
    expect((await planUpdateItem(head, { plan_id: planId, item: 'PROJ-1', title: 'New title' })).isError).toBe(true);
    const sent = await planMessageStep(head, { plan_id: planId, item: 'PROJ-1', message: 'Your handover now also covers the empty cart.' });
    expect(sent.isError).toBeUndefined();
    const delivered = r.sent.filter((entry) => entry.sessionId === run1 && entry.text.includes('Your handover now also covers the empty cart.'));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.text).toContain('Message from the head dev');
    await planSetNotes(head, { plan_id: planId, notes: 'Use the sandbox account.', append: true });
    const activity = (await plan(r, planId)).activity?.map((line) => line.text) ?? [];
    expect(activity).toContain('Head dev changed PROJ-1 (description, plan)');
    expect(activity.some((line) => line.startsWith('Head dev messaged PROJ-1'))).toBe(true);
    expect(activity.some((line) => line.startsWith('Notes added to by the head dev'))).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('a step event reaches the head dev once, never twice', async () => {
    const r = await setup();
    const { planId, headDev } = await longPlan(r);
    const first = (await plan(r, planId)).items[0]?.id as string;
    expect((await call(r, 'POST', `/api/plans/${planId}/items/${first}/done`)).status).toBe(200);
    const told = (): string[] => r.sent.filter((entry) => entry.sessionId === headDev && entry.text.includes(`[${first}] is done`)).map((entry) => entry.text);
    await until(async () => (told().length === 1 ? true : undefined), 'the done event sent to the head dev');
    expect(told()[0]).toContain('plan_get_item');
    // More changes to the plan tell it nothing again.
    await planSetNotes(helperApi(r, r.sourceId), { plan_id: planId, notes: 'More notes.', append: true });
    r.plans.kick();
    await r.plans.idle();
    expect(told()).toHaveLength(1);
    expect(r.errors).toEqual([]);
  });
});

describe('D199 · the head dev hears the tests switch', () => {
  it('the head dev hears the tests switch (routing on); the steps get the local line', async () => {
    const r = await setup();
    const { planId, headDev, run1, run2 } = await runningPlan(r);
    expect((await call(r, 'PUT', `/api/plans/${planId}/tests`, { tests: 'local' })).status).toBe(200);
    const told = r.sent.filter((entry) => entry.sessionId === headDev && entry.text.includes('Tests switched to local'));
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toBe(`Plan "Acme checkout" [${planId}]: Tests switched to local: by the developer`);
    for (const run of [run1, run2]) expect(r.sent.some((entry) => entry.sessionId === run && entry.text.includes("Run the repository's tests locally before you mark the todo done"))).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('not when routing is off', async () => {
    const r = await setup();
    const { planId, headDev } = await runningPlan(r);
    expect((await call(r, 'PUT', `/api/plans/${planId}`, { headDevRouting: false })).status).toBe(200);
    expect((await call(r, 'PUT', `/api/plans/${planId}/tests`, { tests: 'local' })).status).toBe(200);
    expect(r.sent.some((entry) => entry.sessionId === headDev && entry.text.includes('Tests switched to local'))).toBe(false);
  });
});

describe('D216 · the head dev in the project\'s folder', () => {
  const folderOf = async (r: Rig, sessionId: string): Promise<string | null> => ((await call(r, 'GET', '/api/sidebar')).body as SidebarLayout).folders.find((f) => f.sessionIds.includes(sessionId))?.name ?? null;

  it('moves there when the folder is chosen on the project, and with one chosen at Start', async () => {
    const r = await setup();
    const { planId, headDev, run1, run2 } = await runningPlan(r);
    expect((await call(r, 'PUT', `/api/plans/${planId}/folder`, { sidebarFolder: 'Acme agents' })).status).toBe(200);
    expect(await Promise.all([headDev, run1, run2, r.sourceId].map((id) => folderOf(r, id)))).toEqual(['Acme agents', 'Acme agents', 'Acme agents', null]);

    const draft = (await call(r, 'POST', '/api/plans', { sourceSessionId: r.sourceId, title: 'Second' })).body as Plan;
    await call(r, 'POST', `/api/plans/${draft.id}/items`, { key: 'PROJ-9', todo: { title: 'More', estimateMinutes: 10 } });
    await r.plans.headDevsIdle();
    const second = (await plan(r, draft.id)).headDev?.sessionId as string;
    expect(await folderOf(r, second)).toBeNull();
    expect((await call(r, 'POST', `/api/plans/${draft.id}/start`, { mergeMode: 'none', sidebarFolder: 'Second folder' })).status).toBe(200);
    expect(await folderOf(r, second)).toBe('Second folder');
  });

  it('a folder chosen while the head dev is starting: it goes there once it is up', async () => {
    const r = await setup();
    const begin = r.env.startHeadDev as NonNullable<PlanEnvironment['startHeadDev']>;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    r.env.startHeadDev = async (input) => {
      await gate;
      return begin(input);
    };
    const draft = (await call(r, 'POST', '/api/plans', { sourceSessionId: r.sourceId, title: 'Slow' })).body as Plan;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await call(r, 'PUT', `/api/plans/${draft.id}/folder`, { sidebarFolder: 'Slow folder' })).status).toBe(200);
    release();
    await r.plans.headDevsIdle();
    expect(await folderOf(r, (await plan(r, draft.id)).headDev?.sessionId as string)).toBe('Slow folder');
  });
});

describe('D217 · the step watch', () => {
  const checks = (r: Rig): Rig['sent'] => r.sent.filter((entry) => entry.text.startsWith('Step check of the plan'));

  it('a quiet step is put to the head dev, again while nothing moves; not while the head dev works, nor once the step is done', async () => {
    const r = await setup({ timeoutMs: 200, stepCheckMs: 400 });
    const { planId, headDev, run1 } = await runningPlan(r);
    await until(async () => checks(r).length >= 2, 'two step checks');
    expect(checks(r)[0]?.sessionId).toBe(headDev);
    expect(checks(r)[0]?.text).toContain('PROJ-1');
    expect(checks(r)[0]?.text).toContain('PROJ-2');
    const view = await plan(r, planId);
    // D218: the page's status of the watch.
    const watched = view.headDev?.watch?.steps ?? [];
    expect(watched.map((step) => step.itemId)).toEqual(view.items.map((item) => item.id));
    expect(Date.parse(watched[0]?.nextAt ?? '') - Date.parse(watched[0]?.checkedAt ?? '')).toBe(400);
    expect(view.activity?.some((line) => line.kind === 'head-dev' && line.text === 'Switchboard asked the head dev to check PROJ-1, PROJ-2')).toBe(true);

    // Its agent's last message is readable while it runs.
    await r.store.events.append({ sessionId: run1, kind: 'text', label: 'x', payload: { type: 'assistant', text: 'All merged, waiting for the build.' } });
    const detail = await planGetItem(helperApi(r, headDev), { plan_id: planId, item: 'PROJ-1' });
    expect((detail.content[0] as { text: string }).text).toContain('All merged, waiting for the build.');

    await r.store.sessions.update(headDev, { status: 'run' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const before = checks(r).length;
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(checks(r)).toHaveLength(before);

    await call(r, 'POST', `/api/plans/${planId}/items/${view.items[0]?.id}/done`);
    expect((await plan(r, planId)).items[0]?.state).toBe('done');
    await r.store.sessions.update(headDev, { status: 'idle' });
    await until(async () => checks(r).length > before, 'a check once the head dev is free');
    expect(checks(r).at(-1)?.text).not.toContain('- PROJ-1 ');
    expect(checks(r).at(-1)?.text).toContain('- PROJ-2 ');
    expect(r.errors).toEqual([]);
  });

  it('none while questions do not go to the head dev', async () => {
    const r = await setup({ timeoutMs: 200, stepCheckMs: 400 });
    const { planId } = await runningPlan(r);
    expect((await call(r, 'PUT', `/api/plans/${planId}`, { headDevRouting: false })).status).toBe(200);
    const before = checks(r).length;
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(checks(r)).toHaveLength(before);
  });
});
