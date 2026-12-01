import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/web/api/client.ts';
import { strayFailure, strayMachineOf } from '../../src/web/v2/settings/stray-model.ts';

/** D191 follow-up 2026-12-01: Clean-up's stray worktrees card on a paired computer (`?machine=<id>`). */
describe('stray worktrees card: the computer', () => {
  it('reads the computer from the address (none = this one)', () => {
    expect(strayMachineOf('?machine=abc')).toBe('abc');
    expect(strayMachineOf('')).toBeNull();
    expect(strayMachineOf('?machine=')).toBeNull();
  });

  it('says a paired computer without the route is older; other failures as they are', () => {
    expect(strayFailure(new ApiError(403, 'no'), 'Desk')).toBe('Desk runs an older Switchboard: update it, or open Clean-up on Desk itself.');
    expect(strayFailure(new ApiError(404, 'no'), 'Desk')).toContain('older Switchboard');
    expect(strayFailure(new ApiError(404, 'gone'), null)).toBe('gone');
    expect(strayFailure(new Error('busy'), 'Desk')).toBe('busy');
  });
});
