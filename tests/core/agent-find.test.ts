import { describe, expect, it } from 'vitest';
import { type AgentNames, bestMatch, matchScore, suggestions } from '../../src/core/agent-find.ts';

const agent = (names: Partial<AgentNames>): AgentNames => ({ crew_name: null, team: null, session_name: null, title: null, ...names });

describe('D202 · matchScore', () => {
  it('is 1 for the same name whatever its case, accents and punctuation', () => {
    expect(matchScore('tech-debt HANDLER', 'Tech debt handler')).toBe(1);
    expect(matchScore('Zoe', 'Zoé')).toBe(1);
  });

  it('orders exact, beginning, words, typing mistakes', () => {
    const scores = ['Tech debt handler', 'Tech debt', 'handler debt', 'tech dbt handler', 'tech dbt handlr'].map((query) => matchScore(query, 'Tech debt handler'));
    expect(scores).toEqual([1, 0.9, 0.8, 0.7, 0.65]);
  });

  it('forgives up to two wrong letters in a word, fewer in a short one, no more', () => {
    expect(matchScore('hamdlar', 'Handler')).toBeGreaterThan(0);
    expect(matchScore('hxmdlar', 'Handler')).toBe(0);
    expect(matchScore('qb', 'QA')).toBe(0);
    expect(matchScore('designer', 'Tech debt handler')).toBe(0);
    expect(matchScore('  ', 'QA')).toBe(0);
  });
});

describe('D202 · bestMatch and suggestions', () => {
  it('reports the name that matched best, the crew name first on a tie', () => {
    expect(bestMatch('acme qa', agent({ crew_name: 'Acme QA', session_name: 'acme-qa' }))).toEqual({ field: 'crew_name', score: 1 });
    expect(bestMatch('checkout', agent({ crew_name: 'QA', title: 'Checkout' }))).toEqual({ field: 'title', score: 1 });
    expect(bestMatch('checkout', agent({ crew_name: 'QA' }))).toBeNull();
  });

  it('suggests at most three agents, the most alike first, and none when nothing is alike', () => {
    const agents = ['Debt collector', 'Tech lead', 'Tech writer', 'Tech support', 'Zzz'].map((crew_name) => agent({ crew_name, team: 'Acme' }));
    const found = suggestions('Tech debt handler', agents);
    expect(found.length).toBe(3);
    expect(found.map((entry) => entry.name)).not.toContain('Zzz');
    expect(suggestions('qqqqqqqq', agents)).toEqual([]);
  });
});
