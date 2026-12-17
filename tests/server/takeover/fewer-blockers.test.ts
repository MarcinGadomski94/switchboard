import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Session } from '../../../src/core/api.ts';
import type { TakeoverPreview, TakeoverRun } from '../../../src/core/takeover.ts';
import type { SessionWorksIn } from '../../../src/core/workspace-move.ts';
import { makeTempDir } from '../../helpers/net.ts';
import { waitFor } from '../../helpers/peers.ts';
import { type TakeoverWorld, removeWorld, settle, startWorkspaceSession, takeoverWorld } from '../../helpers/takeover.ts';

/**
 * D198 (`docs/peers.md` → *A complete move (D152)*), two real Switchboards (the pc
 * "a" and the mac "b"), fake CLIs, temp repos and local bare remotes: a repo whose
 * remote the target cannot read is left out with its reason and the move goes ahead
 * with the others (ticking it again brings the blocker back); a repo the agent only
 * read is left out by default; every repo blocked blocks with the reasons.
 */

let tmp: string;
let world: TakeoverWorld;

beforeAll(async () => {
  tmp = await makeTempDir('takeover-fewer-blockers');
  world = await takeoverWorld(tmp, { aRepos: { workspace: true }, bRepos: { workspace: true } });
}, 120_000);

afterAll(async () => {
  if (world) await Promise.all([world.a.server.stop(), world.b.server.stop()]);
  await removeWorld(tmp);
});

afterEach(async () => {
  // Each repo talks to its real remote again.
  for (const name of ['front', 'back'] as const) {
    for (const node of ['a', 'b'] as const) await world.git(world.paths[node][name], 'remote', 'set-url', 'origin', world.remotes[name]);
  }
});

/** Both machines' `name` point at a bare repo that does not exist (the same URL: the keys still match): neither can read it. */
async function breakRemote(name: 'front' | 'back'): Promise<void> {
  const gone = path.join(tmp, 'gone', `${name}.git`);
  for (const node of ['a', 'b'] as const) await world.git(world.paths[node][name], 'remote', 'set-url', 'origin', gone);
}

async function preview(body: Record<string, unknown>): Promise<TakeoverPreview> {
  const answer = await world.a.call('POST', '/api/takeover/preview', body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body as TakeoverPreview;
}

async function runOn(body: Record<string, unknown>): Promise<TakeoverRun> {
  const started = await world.a.call('POST', '/api/takeover', body);
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const id = (started.body as TakeoverRun).id;
  return waitFor('the take-over to end', async () => {
    const current = (await world.a.call('GET', `/api/takeover/runs/${id}`)).body as TakeoverRun;
    return current.state === 'running' ? null : current;
  }, 90_000);
}

describe('D198: fewer blockers in a move', () => {
  it('a repo whose remote the target cannot read is left out and the move succeeds', async () => {
    const session = await startWorkspaceSession(world.a, world.folders.a.workspace as string, 'ws-unreachable', ['front', 'back']);
    await writeFile(path.join(world.paths.a.front, 'front-work.txt'), 'work in front\n');
    await writeFile(path.join(world.paths.a.back, 'back-work.txt'), 'work in back\n');
    await breakRemote('back');
    const base = { sessionId: session.id, targetMachine: world.bId };

    const answer = await preview(base);
    expect(answer.blockers, JSON.stringify(answer.blockers)).toEqual([]);
    expect(answer.ok).toBe(true);
    expect(answer.autoExcluded).toEqual([expect.objectContaining({ path: world.paths.a.back, kind: 'blocked', reason: expect.stringContaining("can't reach") })]);
    expect(answer.excluded).toEqual([world.paths.a.back]);
    expect(answer.target.repos.map((repo) => repo.name)).toEqual(['front']);

    const run = await runOn(base);
    expect(run.error, JSON.stringify(run)).toBeNull();
    expect(run.state).toBe('done');
    expect(await readFile(path.join(world.paths.b.front, 'front-work.txt'), 'utf8')).toBe('work in front\n');
    expect(await stat(path.join(world.paths.b.back, 'back-work.txt')).catch(() => null)).toBeNull();
    // The move log's outcome line counts what was left out by default.
    const outcome = await waitFor('the outcome in the move log', async () =>
      world.a.server.output().split('\n').filter((line) => line.startsWith('{') && line.includes('"msg":"move: ') && line.includes(run.id) && line.includes('"step":"outcome"'))[0] ?? null);
    expect(JSON.parse(outcome)).toMatchObject({ autoExcluded: 1, blocked: 1 });
    // The next tests start from clean checkouts.
    await world.git(world.paths.b.front, 'clean', '-fdq');
    await world.git(world.paths.a.back, 'clean', '-fdq');
  });

  it('ticking the blocked repo again brings the blocker back', async () => {
    const session = await startWorkspaceSession(world.a, world.folders.a.workspace as string, 'ws-ticked', ['front', 'back']);
    await breakRemote('back');
    const answer = await preview({ sessionId: session.id, targetMachine: world.bId, includeRepos: [world.paths.a.back] });
    expect(answer.ok).toBe(false);
    expect(answer.blockers.some((line) => line.includes("can't reach"))).toBe(true);
    expect(answer.autoExcluded).toEqual([]);
    const bad = await world.a.call('POST', '/api/takeover/preview', { sessionId: session.id, targetMachine: world.bId, includeRepos: 'back' });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('includeRepos must be a list of repo paths');
  });

  it('a repo the agent only read is unticked by default', async () => {
    const session = await startWorkspaceSession(world.a, world.folders.a.workspace as string, 'ws-read-only', ['front']);
    const read = JSON.stringify({ file_path: path.join(world.paths.a.back, 'README.md') });
    const sent = await world.a.call('POST', `/api/sessions/${session.id}/messages`, { text: `Look. [fake:tool Read ${read}]` });
    expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
    await settle(world.a, session.id);
    await waitFor('back to count', async () => {
      const now = (await world.a.call('GET', `/api/sessions/${session.id}/works-in`)).body as SessionWorksIn;
      return now.repos.some((repo) => repo.name === 'back') ? now : null;
    }, 30_000);
    const base = { sessionId: session.id, targetMachine: world.bId };

    const answer = await preview(base);
    expect(answer.autoExcluded).toEqual([expect.objectContaining({ path: world.paths.a.back, kind: 'read-only' })]);
    expect(answer.excluded).toContain(world.paths.a.back);
    expect(answer.target.repos.map((repo) => repo.name)).toEqual(['front']);

    const ticked = await preview({ ...base, includeRepos: [world.paths.a.back] });
    expect(ticked.autoExcluded).toEqual([]);
    expect(ticked.excluded).toEqual([]);
    expect(ticked.target.repos.map((repo) => repo.name).sort()).toEqual(['back', 'front']);
    // An explicit exclusion wins over a tick.
    const both = await preview({ ...base, includeRepos: [world.paths.a.back], excludeRepos: [world.paths.a.back] });
    expect(both.target.repos.map((repo) => repo.name)).toEqual(['front']);
  });

  it('every repo blocked blocks with the reasons', async () => {
    const session = await startWorkspaceSession(world.a, world.folders.a.workspace as string, 'ws-all-blocked', ['front', 'back']);
    await breakRemote('front');
    await breakRemote('back');
    const answer = await preview({ sessionId: session.id, targetMachine: world.bId });
    expect(answer.ok).toBe(false);
    const problem = answer.blockers.find((line) => line.includes('every repo is left out'));
    expect(problem, JSON.stringify(answer.blockers)).toContain("can't reach");
    const run = await runOn({ sessionId: session.id, targetMachine: world.bId });
    expect(run).toMatchObject({ state: 'failed', error: { step: 'checks' } });
    expect(run.error?.message).toContain('every repo is left out');
    expect((await world.a.call('GET', `/api/sessions/${session.id}`)).body as Session).toMatchObject({ movedTo: null });
  });

  it('the repo the agent runs in is never left out: only read, it is carried; blocked, its own blocker stays', async () => {
    const session = await startWorkspaceSession(world.a, world.folders.a.workspace as string, 'ws-run-in', ['front']);
    const read = JSON.stringify({ file_path: path.join(world.paths.a.back, 'README.md') });
    const sent = await world.a.call('POST', `/api/sessions/${session.id}/messages`, { text: `Look. [fake:tool Read ${read}]` });
    expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
    await settle(world.a, session.id);
    await waitFor('back to count', async () => {
      const now = (await world.a.call('GET', `/api/sessions/${session.id}/works-in`)).body as SessionWorksIn;
      return now.repos.some((repo) => repo.name === 'back') ? now : null;
    }, 30_000);
    const base = { sessionId: session.id, targetMachine: world.bId, placement: { roots: [world.paths.b.workspace], runIn: { repo: world.paths.a.back } } };

    const readOnly = await preview(base);
    expect(readOnly.autoExcluded).toEqual([]);
    expect(readOnly.target.repos.map((repo) => repo.name).sort()).toEqual(['back', 'front']);

    await breakRemote('back');
    const blocked = await preview(base);
    expect(blocked.ok).toBe(false);
    expect(blocked.autoExcluded).toEqual([]);
    expect(blocked.blockers.some((line) => line.includes("can't reach back's remote")), JSON.stringify(blocked.blockers)).toBe(true);
    const run = await runOn(base);
    expect(run).toMatchObject({ state: 'failed', error: { step: 'checks' } });
    expect(run.error?.message).toContain("can't reach back's remote");
  });
});
