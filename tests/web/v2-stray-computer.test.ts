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
    const older = 'Desk runs an older Switchboard: update it, or open Clean-up on Desk itself.';
    // An older computer: the route refused (peer-forbidden) or missing (Fastify's own 404).
    expect(strayFailure(new ApiError(403, 'no', { error: 'peer-forbidden', message: 'no' }), 'Desk')).toBe(older);
    expect(strayFailure(new ApiError(404, 'Route GET:/api/cleanup/strays not found', { error: 'Not Found', message: 'Route GET:/api/cleanup/strays not found', statusCode: 404 }), 'Desk')).toBe(older);
    expect(strayFailure(new ApiError(404, 'no body'), 'Desk')).toBe(older);
    // The server's own answers keep their message.
    expect(strayFailure(new ApiError(404, 'not a branch it deleted', { error: 'not-found', message: 'not a branch it deleted' }), 'Desk')).toBe('not a branch it deleted');
    expect(strayFailure(new ApiError(404, 'no paired machine m1', { error: 'not-found', message: 'no paired machine m1' }), 'Desk')).toBe('no paired machine m1');
    expect(strayFailure(new ApiError(403, 'not allowed on this computer', { error: 'not-allowed-here', message: 'not allowed on this computer' }), 'Desk')).toBe('not allowed on this computer');
    // This computer: always the message.
    expect(strayFailure(new ApiError(404, 'gone', { error: 'Not Found' }), null)).toBe('gone');
    expect(strayFailure(new Error('busy'), 'Desk')).toBe('busy');
  });
});
