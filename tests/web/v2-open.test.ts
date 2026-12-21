import { describe, expect, it } from 'vitest';
import { OPEN_KEPT, addOpen, openAgents, parseOpen } from '../../src/web/v2/shared/open-model.ts';
import { pinMoveIndex } from '../../src/web/v2/shared/pinned-model.ts';

describe('D201 · Open', () => {
  it('keeps the order things were opened in; opening one again does not move it; the longest open goes past the cap', () => {
    const ids = ['a', 'b'];
    expect(addOpen(ids, 'c')).toEqual(['a', 'b', 'c']);
    expect(addOpen(ids, 'a')).toBe(ids);
    const full = Array.from({ length: OPEN_KEPT }, (_, n) => `s${n}`);
    expect(addOpen(full, 'new')).toHaveLength(OPEN_KEPT);
    expect(addOpen(full, 'new').at(0)).toBe('s1');
  });

  it('reads anything stored safely', () => {
    expect(parseOpen('["a","a",3,"b"]')).toEqual(['a', 'b']);
    for (const raw of [null, '', '{', '{"a":1}']) expect(parseOpen(raw)).toEqual([]);
  });

  it('shows the listed agents that are there, not archived and not shown by another list', () => {
    const sessions = [{ id: 'a', closedAt: null }, { id: 'b', closedAt: '2026-12-01T00:00:00Z' }, { id: 'c', closedAt: null }, { id: 'd', closedAt: null }];
    expect(openAgents(['d', 'gone', 'b', 'a', 'c'], sessions, ['c']).map((session) => session.id)).toEqual(['d', 'a']);
  });
});

describe('D201 · a pin moved before or after another', () => {
  const pins = ['a', 'hidden', 'b', 'c'];

  it('counts without the moved pin, as the place route does, with the pins not shown here', () => {
    expect(pinMoveIndex(pins, 'c', 'a', 'before')).toBe(0);
    expect(pinMoveIndex(pins, 'a', 'b', 'after')).toBe(2);
    expect(pinMoveIndex(pins, 'a', 'c', 'after')).toBe(3);
    expect(pinMoveIndex(pins, 'c', 'b', 'before')).toBe(2);
  });

  it('is nothing to do on itself, where it already is, or for an unknown pin', () => {
    expect(pinMoveIndex(pins, 'a', 'a', 'after')).toBeNull();
    expect(pinMoveIndex(pins, 'b', 'c', 'before')).toBeNull();
    expect(pinMoveIndex(pins, 'x', 'a', 'before')).toBeNull();
    expect(pinMoveIndex(pins, 'a', 'x', 'before')).toBeNull();
  });
});
