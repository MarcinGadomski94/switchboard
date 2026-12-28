/**
 * D195 · the project page's head dev: the "Head dev" card and the "Questions answered (N)" log
 * (`src/web/v2/projects/project-model.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { PlanHeadDevEntry, PlanHeadDevView } from '../../src/core/plan-head-dev.ts';
import type { Plan, PlanItem } from '../../src/core/plans.ts';
import { clock } from '../../src/web/v2/shared/time.ts';
import { PROJECT_WORDS } from '../../src/web/v2/glossary.ts';
import { headDevAnsweredCount, headDevCard, headDevLogRows, stepWatch } from '../../src/web/v2/projects/project-model.ts';

const HEAD: PlanHeadDevView = { sessionId: 'h1', routing: true, status: 'idle', held: 0, interviewed: true, problem: null };

function card(head: Partial<PlanHeadDevView> | null, patch: Partial<Pick<Plan, 'state' | 'machine'>> = {}) {
  return headDevCard({ headDev: head === null ? undefined : { ...HEAD, ...head }, state: 'running', machine: null, ...patch });
}

function entry(patch: Partial<PlanHeadDevEntry>): PlanHeadDevEntry {
  return { id: 'q1', itemId: 'i1', stepLabel: 'PROJ-1', kind: 'question', question: 'Which color?', state: 'held', answer: null, source: null, byDeveloper: false, at: '2026-12-14T10:00:00.000Z', answeredAt: null, fallbackReason: null, ...patch };
}

describe('D195 · the Head dev card', () => {
  it('is absent without a head dev (an older computer)', () => {
    expect(card(null)).toBeNull();
  });

  it('says what it does, how many questions wait on it, and offers Open chat', () => {
    const shown = card({ status: 'working', held: 2 });
    expect(shown).toMatchObject({ statusText: PROJECT_WORDS.headDevStatus.working, heldText: '2 questions waiting on it', canOpen: true, canRestart: false, openId: 'h1' });
    expect(card({ held: 1 })?.heldText).toBe('1 question waiting on it');
    expect(card({})?.heldText).toBeNull();
  });

  it('offers Start again only when it is gone (or its start failed), its switch is on and the project is not over', () => {
    expect(card({ sessionId: null, status: 'starting', problem: 'the title must be text of 1–80 characters' })?.canRestart).toBe(true);
    expect(card({ sessionId: null, status: 'starting' })?.canRestart).toBe(false);
    expect(card({ status: 'gone' })?.canRestart).toBe(true);
    expect(card({ status: 'gone', routing: false })?.canRestart).toBe(false);
    expect(card({ status: 'gone' }, { state: 'done' })?.canRestart).toBe(false);
    expect(card({ status: 'idle' })?.canRestart).toBe(false);
  });

  it('a paired computer\'s project opens the remote session id; no session, no Open chat', () => {
    expect(card({}, { machine: { id: 'm2', name: 'Acme laptop', state: 'online' } })?.openId).toBe('r~m2~h1');
    expect(card({ sessionId: null, status: 'starting', problem: 'No account' })).toMatchObject({ canOpen: false, openId: null, problem: 'No account' });
  });
});

describe('D195 · the "Questions answered (N)" log', () => {
  const log = [
    entry({ id: 'a', state: 'answered', answer: 'Blue', source: 'the interview', at: '2026-12-14T10:00:00.000Z', answeredAt: '2026-12-14T10:01:00.000Z' }),
    entry({ id: 'b', state: 'answered', answer: 'Postgres', source: 'the developer', byDeveloper: true }),
    entry({ id: 'c', state: 'fallback', fallbackReason: 'timeout' }),
    entry({ id: 'd', state: 'held' }),
    entry({ id: 'e', state: 'closed' }),
  ];

  it('lists every ask but the closed ones, with who answered and the source', () => {
    const rows = headDevLogRows({ headDevLog: log });
    expect(rows.map((row) => row.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(rows[0]).toMatchObject({ step: 'PROJ-1', answer: 'Blue', source: 'the interview', who: 'head dev', at: '2026-12-14T10:01:00.000Z' });
    expect(rows[1]).toMatchObject({ who: 'you answered', answer: 'Postgres' });
    expect(rows[2]).toMatchObject({ who: 'came to you', answer: '', source: null });
    expect(rows[3]).toMatchObject({ who: 'waiting', answer: '…' });
  });

  it('counts the answered ones (none without a log)', () => {
    expect(headDevAnsweredCount({ headDevLog: log })).toBe(2);
    expect(headDevAnsweredCount({})).toBe(0);
    expect(headDevLogRows({})).toEqual([]);
    expect(PROJECT_WORDS.questionsAnswered(2)).toBe('Questions answered (2)');
  });
});

describe('D218 · the step watch at the top of the project', () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const ago = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();
  const at = (minutes: number): string => clock(new Date(now + minutes * 60_000).toISOString());
  const step = (id: string, patch: Partial<PlanItem> = {}): PlanItem => ({ id, key: id, title: 'Work', state: 'running', estimateMinutes: 60, startedAt: ago(20), stoppedSince: null, ...patch }) as PlanItem;
  const seen = (itemId: string, activity: number, next: number, checked: number | null = null) => ({ itemId, lastActivityAt: ago(activity), checkedAt: checked === null ? null : ago(checked), nextAt: ago(-next) });
  const view = (items: PlanItem[], steps: ReturnType<typeof seen>[], patch: Partial<Plan> = {}, head: Partial<PlanHeadDevView> = {}) =>
    stepWatch({ state: 'running', items, headDev: { ...HEAD, watch: { everyMinutes: 30, steps }, ...head }, ...patch }, now);

  it('says how each step is doing and when the head dev is asked next', () => {
    const items = [
      step('A'),
      step('B', { startedAt: ago(50) }),
      step('C', { startedAt: ago(90) }),
      step('D', { state: 'stopped', startedAt: ago(90), stoppedSince: ago(10) }),
      step('E', { state: 'question' }),
    ];
    const shown = view(items, [seen('A', 2, 10), seen('B', 35, 5, 25), seen('C', 1, -1), seen('D', 10, -5), seen('E', 5, 10)]);
    expect(shown?.headline).toBe('Watching 4 steps: 3 not moving as expected.');
    expect(shown?.rows.map((row) => [row.tone, row.text])).toEqual([
      ['ok', `Working, active 2 min ago · 20 of ~60 min · next check ${at(28)} if nothing changes`],
      ['look', `Quiet for 35 min · head dev asked ${at(-25)} · next check ${at(5)} if nothing changes`],
      ['look', 'Over its estimate: 90 of ~60 min · check due: as soon as the head dev is free'],
      ['look', `Stopped 10 min ago · next check ${at(20)} if nothing changes`],
      ['yours', PROJECT_WORDS.watchYours],
    ]);
  });

  it('says when nothing is watched, and is absent for a draft, a finished project and an older computer', () => {
    const one = [step('A')];
    expect(view(one, [seen('A', 1, 10)])?.headline).toBe('Watching 1 step: it is moving.');
    expect(view([], [])?.headline).toBe(PROJECT_WORDS.watchNone);
    const off = view(one, [seen('A', 1, 10)], {}, { routing: false, status: 'off' });
    expect(off).toMatchObject({ on: false, headline: PROJECT_WORDS.watchOff });
    expect(off?.rows[0]?.text).not.toContain('next check');
    expect(view(one, [], {}, { status: 'gone' })?.headline).toBe(PROJECT_WORDS.watchNoHeadDev);
    expect(view(one, [], { state: 'draft' })).toBeNull();
    expect(view(one, [], { state: 'done' })).toBeNull();
    expect(view(one, [], {}, { watch: undefined })).toBeNull();
  });

  it('lists the head dev\'s five newest actions: its activity lines and its answers', () => {
    const activity = [1, 3, 5, 7, 9].map((m) => ({ at: ago(m), kind: 'head-dev' as const, text: `line ${m}` }));
    const shown = view([], [], { activity: [...activity, { at: ago(0), kind: 'settings', text: 'not it' }], headDevLog: [entry({ state: 'answered', answeredAt: ago(2) }), entry({ id: 'q2', state: 'held' })] });
    expect(shown?.actions.map((line) => line.text)).toEqual(['line 1', 'Head dev answered PROJ-1', 'line 3', 'line 5', 'line 7']);
  });
});
