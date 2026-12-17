import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TakeoverPreview, TakeoverRun } from '../../../src/core/takeover.ts';
import { makeTempDir } from '../../helpers/net.ts';
import { waitFor } from '../../helpers/peers.ts';
import { type TakeoverWorld, removeWorld, startRepoSession, takeoverWorld } from '../../helpers/takeover.ts';

/**
 * D198 applies to workspace agents only (`docs/peers.md` → *A complete move (D152)*):
 * two real Switchboards, fake CLIs, temp repos and local bare remotes. An agent
 * started in a repo whose branch on the target has a commit of its own is not left
 * out: the preview still offers the overwrite (D157) and the move goes through once
 * it is confirmed.
 */

let tmp: string;
let world: TakeoverWorld;

beforeAll(async () => {
  tmp = await makeTempDir('takeover-fewer-blockers-repo');
  world = await takeoverWorld(tmp);
}, 120_000);

afterAll(async () => {
  if (world) await Promise.all([world.a.server.stop(), world.b.server.stop()]);
  await removeWorld(tmp);
});

describe('D198: a repo agent keeps its repo and choices', () => {
  it('a diverged target branch is an overwrite to confirm, not a left-out repo', async () => {
    const onMac = world.paths.b.alpha;
    await writeFile(path.join(onMac, 'mac-only.txt'), 'only on the mac\n');
    await world.git(onMac, 'add', 'mac-only.txt');
    await world.git(onMac, 'commit', '-q', '-m', 'mac only work');
    const session = await startRepoSession(world.a, world.folders.a.alpha as string, 'repo-diverged');
    const base = { sessionId: session.id, targetMachine: world.bId };

    const blocked = (await world.a.call('POST', '/api/takeover/preview', base)).body as TakeoverPreview;
    expect(blocked.autoExcluded ?? []).toEqual([]);
    expect(blocked.excluded).toEqual([]);
    expect(blocked.target.repos[0]).toMatchObject({ name: 'alpha', action: 'blocked', targetDiverged: { branch: 'main', count: 1 } });
    expect(blocked.blockers.some((line) => line.includes('Overwrite them on mac-laptop')), JSON.stringify(blocked.blockers)).toBe(true);

    const confirmed = { ...base, overwriteTargets: [onMac] };
    const ready = (await world.a.call('POST', '/api/takeover/preview', confirmed)).body as TakeoverPreview;
    expect(ready.blockers, JSON.stringify(ready.blockers)).toEqual([]);
    const started = await world.a.call('POST', '/api/takeover', confirmed);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    const run = await waitFor('the take-over to end', async () => {
      const current = (await world.a.call('GET', `/api/takeover/runs/${(started.body as TakeoverRun).id}`)).body as TakeoverRun;
      return current.state === 'running' ? null : current;
    }, 90_000);
    expect(run.error, JSON.stringify(run)).toBeNull();
    expect(run.state).toBe('done');
    expect(run.overwrites).toHaveLength(1);
    expect(await world.git(onMac, 'rev-parse', 'main')).toBe(await world.git(world.paths.a.alpha, 'rev-parse', 'main'));
  }, 120_000);
});
