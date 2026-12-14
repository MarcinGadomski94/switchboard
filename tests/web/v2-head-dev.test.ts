/**
 * D195 · the project page's head dev: the "Head dev" card and the "Questions answered (N)" log
 * (`src/web/v2/projects/project-model.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { PlanHeadDevEntry, PlanHeadDevView } from '../../src/core/plan-head-dev.ts';
import type { Plan } from '../../src/core/plans.ts';
import { PROJECT_WORDS } from '../../src/web/v2/glossary.ts';
import { headDevAnsweredCount, headDevCard, headDevLogRows } from '../../src/web/v2/projects/project-model.ts';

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
