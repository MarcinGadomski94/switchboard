/**
 * D195 · a plan's head dev and the interview gate: the pure rules (`src/core/plan-head-dev.ts`).
 */
import { describe, expect, it } from 'vitest';
import {
  HEAD_DEV_ROUTED_KINDS,
  INTERVIEW_REQUIRED_MESSAGE,
  type PlanStepAskKind,
  batchAnswers,
  headDevAnswerNote,
  headDevAskMessage,
  headDevFallsBack,
  headDevInstruction,
  headDevStepCheckMessage,
  headDevStepCheckReason,
  headDevLiveness,
  headDevReplyText,
  headDevRoute,
  headDevSeedMessage,
  headDevStepEventMessage,
  headDevStepEvents,
  headDevStatus,
  headDevTitle,
  interviewNotesText,
  notesWithInterview,
  readInterview,
} from '../../src/core/plan-head-dev.ts';
import { PLAN_TOOLS } from '../../src/core/plans.ts';

describe('D195 · the head dev\'s standing instruction', () => {
  const text = headDevInstruction({ planId: 'p1', planTitle: 'Acme checkout' });
  it('never assumes, cites the source, asks the developer in its own chat (batched) and relays to every step', () => {
    expect(text).toContain('Never assume');
    expect(text).toContain('explicitly known');
    expect(text).toContain('Cite the source');
    expect(text).toContain('in your own chat, with AskUserQuestion');
    expect(text).toContain('batch the open questions of several steps');
    expect(text).toContain('plan_answer_step (plan_id p1');
    expect(text).toContain('relayed to each of them');
    expect(text).toContain("appends every answer to the plan's notes");
    expect(text).toContain('"Acme checkout" [p1]');
  });
});

describe('D195 · the interview record', () => {
  it('is required, non-empty, with text in both fields (trimmed)', () => {
    expect(readInterview(undefined)).toMatchObject({ ok: false, kind: 'missing' });
    expect(readInterview(null)).toMatchObject({ ok: false, kind: 'missing' });
    expect(readInterview([])).toMatchObject({ ok: false, kind: 'missing' });
    expect(readInterview('asked')).toMatchObject({ ok: false, kind: 'invalid' });
    expect(readInterview([{ question: 'Which DB?', answer: ' ' }])).toMatchObject({ ok: false, kind: 'invalid', problem: expect.stringContaining('answer is empty') });
    expect(readInterview([{ question: '', answer: 'x' }])).toMatchObject({ ok: false, kind: 'invalid' });
    expect(readInterview([{ question: 'q', answer: 'a'.repeat(20_001) }])).toMatchObject({ ok: false, kind: 'invalid' });
    expect(readInterview([{ question: ' Which DB? ', answer: ' Postgres ' }])).toEqual({ ok: true, interview: [{ question: 'Which DB?', answer: 'Postgres' }] });
  });

  it('starts the plan\'s notes, before the notes the agent gave', () => {
    const interview = [{ question: 'Which DB?', answer: 'Postgres' }, { question: 'Test account?', answer: 'qa@example.com' }];
    expect(interviewNotesText(interview)).toBe('Interview with the developer (before the plan was made):\n1. Q: Which DB?\n   A: Postgres\n2. Q: Test account?\n   A: qa@example.com');
    expect(notesWithInterview(interview, null)).toBe(interviewNotesText(interview));
    expect(notesWithInterview(interview, 'Run the e2e suite.')).toBe(`${interviewNotesText(interview)}\n\nRun the e2e suite.`);
  });

  it('the refusal tells the agent to interview first, what to ask, and that only the developer can skip it', () => {
    for (const topic of ['requirements', 'decisions', 'edge cases', 'test data', 'environments', 'access', 'what "done" means']) expect(INTERVIEW_REQUIRED_MESSAGE).toContain(topic);
    expect(INTERVIEW_REQUIRED_MESSAGE).toMatch(/^Interview the developer first/);
    expect(INTERVIEW_REQUIRED_MESSAGE).toContain('Skip interview');
    expect(INTERVIEW_REQUIRED_MESSAGE).toContain('only they can');
  });

  it('plan_create takes it; plan_answer_step and plan_record_interview are plan tools', () => {
    const create = PLAN_TOOLS.find((tool) => tool.name === 'plan_create');
    expect(Object.keys((create?.inputSchema['properties'] ?? {}) as object)).toContain('interview');
    expect(create?.description).toContain('interview the developer');
    expect(PLAN_TOOLS.find((tool) => tool.name === 'plan_answer_step')?.inputSchema['required']).toEqual(['plan_id', 'question_id', 'answers', 'source']);
    expect(PLAN_TOOLS.find((tool) => tool.name === 'plan_record_interview')?.inputSchema['required']).toEqual(['plan_id', 'interview']);
  });
});

describe('D195 · the routing decision', () => {
  const ready = { planState: 'running', routing: true, headDev: 'ready' as const };
  it('a step\'s questions and needs-you stops go to the head dev; everything else to the developer', () => {
    expect(HEAD_DEV_ROUTED_KINDS).toEqual(['question', 'needs-you']);
    const kinds: PlanStepAskKind[] = ['question', 'needs-you', 'permission', 'merge', 'stopped', 'failed', 'account'];
    expect(kinds.map((kind) => headDevRoute({ kind, ...ready }).to)).toEqual(['head-dev', 'head-dev', 'developer', 'developer', 'developer', 'developer', 'developer']);
    expect(headDevRoute({ kind: 'permission', ...ready })).toEqual({ to: 'developer', reason: 'kind' });
  });

  it('to the developer when the switch is off, the plan is not running or paused, or the head dev cannot take it', () => {
    expect(headDevRoute({ kind: 'question', ...ready, routing: false })).toEqual({ to: 'developer', reason: 'off' });
    expect(headDevRoute({ kind: 'question', ...ready, planState: 'paused' }).to).toBe('head-dev');
    for (const state of ['draft', 'done', 'cancelled']) expect(headDevRoute({ kind: 'question', ...ready, planState: state })).toEqual({ to: 'developer', reason: 'plan-state' });
    expect(headDevRoute({ kind: 'question', ...ready, headDev: 'none' })).toEqual({ to: 'developer', reason: 'no-head-dev' });
    expect(headDevRoute({ kind: 'needs-you', ...ready, headDev: 'gone' })).toEqual({ to: 'developer', reason: 'head-dev-gone' });
    expect(headDevRoute({ kind: 'needs-you', ...ready, headDev: 'failed' })).toEqual({ to: 'developer', reason: 'head-dev-failed' });
  });

  it('the head dev\'s liveness and when a held ask falls back', () => {
    expect(headDevLiveness(null, false)).toBe('none');
    expect(headDevLiveness(null, true)).toBe('gone');
    expect(headDevLiveness({ status: 'idle', closedAt: '2026-12-14T10:00:00Z' }, true)).toBe('gone');
    expect(headDevLiveness({ status: 'fail', closedAt: null }, true)).toBe('failed');
    expect(headDevLiveness({ status: 'idle', closedAt: null }, true)).toBe('ready');
    const base = { heldAt: 0, now: 1_000, timeoutMs: 1_000, headDev: 'ready' as const, headDevWorking: false, headDevAsking: false };
    expect(headDevFallsBack(base)).toBe('timeout');
    expect(headDevFallsBack({ ...base, now: 999 })).toBeNull();
    expect(headDevFallsBack({ ...base, headDevWorking: true })).toBeNull();
    expect(headDevFallsBack({ ...base, headDevAsking: true })).toBeNull();
    expect(headDevFallsBack({ ...base, now: 0, headDev: 'gone' })).toBe('gone');
    expect(headDevFallsBack({ ...base, now: 0, headDev: 'failed' })).toBe('gone');
  });
});

describe('D195 · messages and notes', () => {
  it('the seed lists the plan, notes, interview and context; the catch-up asks once, in one batch, and records with plan_set_notes', () => {
    const seed = headDevSeedMessage({ planId: 'p1', planTitle: 'Acme', items: [{ label: 'PROJ-1', id: 'i1', title: 'Cart', state: 'running', brief: 'Build the cart.' }], notes: 'Use Postgres.', interview: [{ question: 'Q?', answer: 'A.' }], context: 'Epic context: PROJ-10', catchUp: false });
    expect(seed).toContain(headDevInstruction({ planId: 'p1', planTitle: 'Acme' }));
    expect(seed).toContain('- PROJ-1 [i1] Cart (running)\n  Build the cart.');
    expect(seed).toContain('Use Postgres.');
    expect(seed).toContain('1. Q: Q?\n   A: A.');
    expect(seed).toContain('Epic context: PROJ-10');
    expect(seed).toContain("wait for the steps' asks");
    expect(seed).not.toContain('made before Switchboard had head devs');
    const catchUp = headDevSeedMessage({ planId: 'p1', planTitle: 'Acme', items: [], notes: null, interview: null, context: '', catchUp: true });
    expect(catchUp).toContain('made before Switchboard had head devs');
    expect(catchUp).toContain('Ask the developer once, in one batch');
    expect(catchUp).toContain('plan_set_notes (plan_id p1, append: true)');
    expect(catchUp).toContain('The steps keep running meanwhile');
    expect(catchUp).toContain('There is no interview record');
  });

  it('an ask names the plan, the step, its agent, the question with options, and the question_id', () => {
    const text = headDevAskMessage({ planId: 'p1', planTitle: 'Acme', questionId: 'qabc', step: { label: 'PROJ-2', title: 'Checkout', sessionId: 's2', agent: 'Checkout agent' }, kind: 'question', questions: [{ text: 'Which color?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue', description: 'brand' }], multiSelect: false }], ask: null });
    for (const part of ['"Acme" [p1]', 'step PROJ-2 "Checkout"', 'Checkout agent', 'session s2', 'question_id qabc', '[Color] Which color?', '- Red', '- Blue: brand', 'plan_answer_step']) expect(text).toContain(part);
    const stop = headDevAskMessage({ planId: 'p1', planTitle: 'Acme', questionId: 'qdef', step: { label: 'PROJ-3', title: 'Pay', sessionId: 's3', agent: 's3' }, kind: 'needs-you', questions: [], ask: 'Which gateway?' });
    expect(stop).toContain('ended its turn waiting for the developer');
    expect(stop).toContain('Which gateway?');
    expect(stop).toContain('sends the step your reply');
  });

  it('every answer is a line of the notes with its source and who answered', () => {
    expect(headDevAnswerNote({ stepLabel: 'PROJ-2', questions: ['Which color?'], answers: ['Blue'], source: 'plan notes: brand colors', fromDeveloper: false })).toBe('Answered for PROJ-2 by the head dev (source: plan notes: brand colors):\nQ: Which color?\nA: Blue');
    expect(headDevAnswerNote({ stepLabel: 'PROJ-3', questions: ['Which gateway?'], answers: ['Stripe test mode'], source: 'developer, in my chat', fromDeveloper: true })).toContain('by the developer');
    expect(headDevReplyText({ answer: 'Use Stripe test mode.', source: 'interview', fromDeveloper: true })).toContain('the developer decided it');
  });
});

describe('D195 · mapping the head dev\'s answers onto a batch', () => {
  const questions = [
    { id: 'a', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false },
    { id: 'b', options: [{ label: 'Small' }, { label: 'Large' }], multiSelect: true },
  ];
  it('an option\'s label (any case) is that option, joined labels several, anything else an own answer', () => {
    expect(batchAnswers(questions, ['blue', 'Small, Large'])).toEqual({ ok: true, answers: [{ questionId: 'a', answerIndex: 1 }, { questionId: 'b', answerIndexes: [0, 1] }] });
    expect(batchAnswers(questions, ['Teal', 'Large'])).toEqual({ ok: true, answers: [{ questionId: 'a', text: 'Teal' }, { questionId: 'b', answerIndexes: [1] }] });
  });
  it('one answer per question, none empty', () => {
    expect(batchAnswers(questions, ['Red'])).toMatchObject({ ok: false, problem: expect.stringContaining('one answer per question') });
    expect(batchAnswers(questions, ['Red', ' '])).toMatchObject({ ok: false, problem: 'answer 2 is empty' });
  });
});

describe('D195 · the head dev\'s status', () => {
  const session = { status: 'idle', closedAt: null };
  it('off, starting, idle, working, asking you, gone', () => {
    expect(headDevStatus({ routing: false, sessionId: 's', session, asking: false, planOver: false })).toBe('off');
    expect(headDevStatus({ routing: true, sessionId: 's', session, asking: false, planOver: true })).toBe('off');
    expect(headDevStatus({ routing: true, sessionId: null, session: null, asking: false, planOver: false })).toBe('starting');
    expect(headDevStatus({ routing: true, sessionId: 's', session, asking: false, planOver: false })).toBe('idle');
    expect(headDevStatus({ routing: true, sessionId: 's', session: { status: 'run', closedAt: null }, asking: false, planOver: false })).toBe('working');
    expect(headDevStatus({ routing: true, sessionId: 's', session, asking: true, planOver: false })).toBe('asking-you');
    expect(headDevStatus({ routing: true, sessionId: 's', session: null, asking: false, planOver: false })).toBe('gone');
    expect(headDevTitle('Acme')).toBe('Head dev · Acme');
    // An agent title is at most 80 characters: a long plan title is cut (its start failed before).
    const long = headDevTitle('SLIT-1 Remaining: collaboration in the fronts, the notes uploads and the recordings');
    expect(long.length).toBe(80);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('D197 · step events for the head dev', () => {
  const base = { id: 'i1', key: 'PROJ-1', title: 'Cart total', note: null, reason: null, state: 'running', storedState: 'running', waitingOn: null, waitingSince: null, doneAt: null, startedAt: '2026-12-14T10:00:00.000Z', stoppedSince: null, checks: null } as const;

  it('one event per transition, keyed by its time or reading', () => {
    expect(headDevStepEvents([base])).toEqual([]);
    const done = headDevStepEvents([{ ...base, state: 'done', storedState: 'done', doneAt: '2026-12-14T11:00:00.000Z', note: 'merged' }]);
    expect(done.map((event) => event.key)).toEqual(['i1:done:2026-12-14T11:00:00.000Z']);
    expect(headDevStepEvents([{ ...base, state: 'stopped', stoppedSince: 's1' }])[0]?.kind).toBe('stopped');
    expect(headDevStepEvents([{ ...base, state: 'blocked', storedState: 'failed', reason: 'lost its run session' }])[0]?.kind).toBe('failed');
    const red = headDevStepEvents([{ ...base, waitingOn: 'checks', checks: { state: 'red', summary: '1 failing', sha: 'abc' } }]);
    expect(red.map((event) => event.key)).toEqual(['i1:red-checks:abc:1 failing']);
    expect(headDevStepEvents([{ ...base, state: 'ready-to-merge', waitingOn: 'merge', waitingSince: 'w1' }])[0]?.key).toBe('i1:ready-to-merge:w1');
    const first = done[0];
    if (!first) throw new Error('no done event');
    const message = headDevStepEventMessage({ planId: 'p1', planTitle: 'Checkout', event: first });
    expect(message).toContain('step PROJ-1 "Cart total" [i1] is done (merged)');
    expect(message).toContain('plan_get_item (plan_id p1, item PROJ-1)');
  });

  it('the instruction lets the head dev edit the plan and read it back after a compaction', () => {
    const text = headDevInstruction({ planId: 'p1', planTitle: 'Checkout' });
    expect(text).toContain('plan_update_item');
    expect(text).toContain('plan_message_step');
    expect(text).toContain('after any compaction or resume');
    expect(text).not.toContain('Do not change the plan');
  });
});

describe('D217 · the step watch', () => {
  const M = 60_000;
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const ago = (minutes: number): string => new Date(now - minutes * M).toISOString();
  const reason = (item: Partial<Parameters<typeof headDevStepCheckReason>[0]['item']>, quiet: number | null = 1) =>
    headDevStepCheckReason({ item: { state: 'running', estimateMinutes: 60, startedAt: ago(45), stoppedSince: null, ...item }, lastActivityAt: quiet === null ? null : ago(quiet), now, afterMs: 30 * M });

  it('a stopped, quiet or overdue step; not one that works within its estimate or waits for the developer', () => {
    expect(reason({})).toBeNull();
    expect(reason({}, 30)).toBe('quiet');
    expect(reason({}, null)).toBe('quiet');
    expect(reason({ startedAt: ago(61) })).toBe('overdue');
    expect(reason({ estimateMinutes: null, startedAt: ago(59) })).toBeNull();
    expect(reason({ estimateMinutes: null, startedAt: ago(61) })).toBe('overdue');
    expect(reason({ state: 'stopped', stoppedSince: ago(5) }, 5)).toBeNull();
    expect(reason({ state: 'stopped', stoppedSince: ago(31) }, 31)).toBe('stopped');
    expect(reason({ state: 'stopped', stoppedBy: 'account' }, 90)).toBeNull();
    for (const state of ['question', 'needs-you', 'ready-to-merge', 'to-confirm', 'blocked', 'done'] as const) expect(reason({ state, startedAt: ago(300) }, 200)).toBeNull();
  });

  it('the message gives each step\'s facts, and the instruction says what to do with it', () => {
    const text = headDevStepCheckMessage({ planId: 'p1', planTitle: 'Acme', steps: [{ item: { id: 'i1', key: 'PROJ-1', title: 'Cart', estimateMinutes: 20, waitingOn: 'checks', checks: null, reason: null }, reason: 'quiet', runningMinutes: 95, quietMinutes: 40, todoState: 'done' }] });
    expect(text).toContain('PROJ-1 [i1]: nothing has happened in its session for a while (running for 95 min (estimate 20); last activity 40 min ago; its todo: done; waiting on checks)');
    expect(headDevInstruction({ planId: 'p1', planTitle: 'Acme' })).toContain('mark its todo done');
  });
});
