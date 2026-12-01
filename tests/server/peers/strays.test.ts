import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StrayRestorable, StrayScan } from '../../../src/core/strays.ts';
import { peerApiAllowed } from '../../../src/server/peers/service.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { type PeerNode, pairedNodes } from '../../helpers/peers.ts';

/**
 * D191 follow-up 2026-12-01: a paired computer's stray worktrees notice opens that computer's
 * Clean-up list, so its scan, clean and restore go through the peer API (`PEER_API_ALLOW`).
 */

let tmp: string;
let nodes: PeerNode[] = [];

beforeEach(async () => {
  tmp = await makeTempDir('peers-strays');
});
afterEach(async () => {
  await Promise.all(nodes.map((node) => node.server.stop()));
  nodes = [];
  await removeTempDir(tmp);
});

describe('D191 stray worktrees on a paired computer (D48 proxy)', () => {
  it('the routes are on the peer API allow-list', () => {
    expect(peerApiAllowed('GET', '/api/cleanup/strays')).toBe(true);
    expect(peerApiAllowed('POST', '/api/cleanup/strays/clean')).toBe(true);
    expect(peerApiAllowed('POST', '/api/cleanup/strays/restore')).toBe(true);
    // The rest of Clean-up stays this computer's.
    expect(peerApiAllowed('GET', '/api/cleanup')).toBe(false);
    expect(peerApiAllowed('POST', '/api/cleanup/runs')).toBe(false);
  });

  it("B scans A's leftovers and cleans there", async () => {
    const world = await pairedNodes(tmp);
    nodes.push(world.a, world.b);
    const { b, aId } = world;
    const scanned = await b.call('GET', `/api/machines/${encodeURIComponent(aId)}/api/cleanup/strays`);
    expect(scanned.status, JSON.stringify(scanned.body)).toBe(200);
    const body = scanned.body as { scan: StrayScan; restorable: StrayRestorable[] };
    expect(Array.isArray(body.scan.items)).toBe(true);
    expect(Array.isArray(body.restorable)).toBe(true);
    // An id A does not know: A answers (skipped), not the proxy's 403.
    const cleaned = await b.call('POST', `/api/machines/${encodeURIComponent(aId)}/api/cleanup/strays/clean`, { ids: ['nope'], force: false });
    expect(cleaned.status, JSON.stringify(cleaned.body)).not.toBe(403);
  });
});
