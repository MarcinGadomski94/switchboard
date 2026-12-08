import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TerminalInfo } from '../../../src/core/terminals.ts';
import { EVERYONE_USER_PROFILE_ID } from '../../../src/core/user-profiles.ts';
import { registerTerminalRoutes } from '../../../src/server/api/terminals.ts';
import { type PtyProcess, type PtySpawner, TerminalService } from '../../../src/server/terminals/service.ts';

/**
 * D193 review (`docs/security.md` → *Agents for Everyone*): an Everyone agent's terminal (D182)
 * gets no profile's GitHub environment (its folder is every profile's), while a profile's own agent's
 * does; and a terminal owned by Everyone (an Everyone agent's CLI mode) is every profile's, not a
 * browser's in no profile.
 */

describe('D193 · terminals and Everyone', () => {
  let dir: string;
  let app: FastifyInstance;
  let terminals: TerminalService;
  const spawned: Array<Record<string, string>> = [];
  const spawner: PtySpawner = (_file, _args, options) => {
    spawned.push(options.env);
    const quiet = { dispose: () => undefined };
    return { pid: 4242, onData: () => quiet, onExit: () => quiet, write: () => undefined, resize: () => undefined, kill: () => undefined } as unknown as PtyProcess;
  };

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'sb-everyone-terminal-'));
    // The test process's own environment may name a gh folder: left out, so only what the route adds shows.
    const { GH_CONFIG_DIR: _own, ...base } = process.env;
    terminals = new TerminalService({ spawn: spawner, home: dir, idleMs: 0, env: { ...base, SWITCHBOARD_TEST_TERMINAL_ARGV: JSON.stringify([process.execPath, '-e', '0']) } });
    app = Fastify();
    app.decorateRequest('userProfileScope', null);
    app.addHook('onRequest', async (request) => {
      const scope = request.headers['x-scope'];
      request.userProfileScope = typeof scope === 'string' ? scope : null;
    });
    const sessions: Record<string, { cwd: string; root: string; closedAt: null; userProfileId: string }> = {
      shared: { cwd: dir, root: dir, closedAt: null, userProfileId: EVERYONE_USER_PROFILE_ID },
      mine: { cwd: dir, root: dir, closedAt: null, userProfileId: 'ann' },
    };
    await registerTerminalRoutes(app, {
      terminals,
      folders: {} as never,
      peers: {} as never,
      session: async (id) => (sessions[id] ?? null) as never,
      githubEnv: async (profileId) => ({ GH_CONFIG_DIR: path.join(dir, 'gh', profileId) }),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('an Everyone agent’s terminal has no profile’s GitHub environment; a profile’s own agent’s has it', async () => {
    const open = async (id: string) => app.inject({ method: 'POST', url: `/api/sessions/${id}/terminal`, headers: { 'x-scope': 'ann', 'content-type': 'application/json' }, payload: '{}' });
    const shared = await open('shared');
    expect(shared.statusCode, shared.body).toBe(201);
    expect(spawned.at(-1)?.['GH_CONFIG_DIR']).toBeUndefined();
    const mine = await open('mine');
    expect(mine.statusCode, mine.body).toBe(201);
    expect(spawned.at(-1)?.['GH_CONFIG_DIR']).toBe(path.join(dir, 'gh', 'ann'));
  });

  it('a terminal owned by Everyone is every profile’s, never a browser’s in no profile', async () => {
    const info: TerminalInfo = await terminals.create({ program: { file: process.execPath, args: ['-e', '0'], title: 'CLI mode', shell: 'program' }, cwd: dir, owner: EVERYONE_USER_PROFILE_ID, cols: 80, rows: 24, env: {}, unset: [] });
    expect(terminals.get('ann', info.id).id).toBe(info.id);
    expect(terminals.get('bo', info.id).id).toBe(info.id);
    expect(() => terminals.get(null, info.id)).toThrow();
    const annOnly = await terminals.create({ program: { file: process.execPath, args: ['-e', '0'], title: 'Ann', shell: 'program' }, cwd: dir, owner: 'ann', cols: 80, rows: 24, env: {}, unset: [] });
    expect(() => terminals.get('bo', annOnly.id)).toThrow();
  });
});
