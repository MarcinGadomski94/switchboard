import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type PluginsView, pluginProgress } from '../../../src/core/plugins.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { type PeerNode, pairedNodes, waitFor } from '../../helpers/peers.ts';

/**
 * D194 × D48 with two real Switchboard processes on loopback: a plugin added on one
 * computer reaches the other through `POST /api/plugins/shared` and is installed on its
 * account there; each reports its status to the other ("installed on N of M accounts");
 * removing it on the other computer uninstalls it on both. One computer against the fake
 * CLI: `tests/server/plugins/reconcile.test.ts`.
 */

let tmp: string;
let nodes: PeerNode[] = [];

beforeEach(async () => {
  tmp = await makeTempDir('peers-plugins');
});
afterEach(async () => {
  await Promise.all(nodes.map((node) => node.server.stop()));
  nodes = [];
  await removeTempDir(tmp);
});

const view = async (node: PeerNode): Promise<PluginsView> => (await node.call('GET', '/api/plugins')).body as PluginsView;

async function installedIn(dir: string): Promise<string[]> {
  try {
    return Object.keys((JSON.parse(await readFile(path.join(dir, 'plugins', 'fake-plugins.json'), 'utf8')) as { installed: Record<string, unknown> }).installed);
  } catch {
    return [];
  }
}

describe('D194 · plugins kept in sync on paired computers', () => {
  it('a plugin added on one computer is installed on the other; each sees the other\'s status; a removal on either uninstalls everywhere', async () => {
    const catalog = path.join(tmp, 'catalog.json');
    await writeFile(catalog, JSON.stringify({ 'DietrichGebert/ponytail': { name: 'ponytail', plugins: [{ name: 'ponytail', version: '5.4.0' }] } }));
    const { a, b, bId } = await pairedNodes(tmp, { FAKE_CLAUDE_PLUGIN_CATALOG: catalog });
    nodes.push(a, b);

    // The exchange is the paired computers' only.
    expect((await a.call('POST', '/api/plugins/shared', { v: 1 })).status).toBe(403);

    const added = await a.call('POST', '/api/plugins', { id: 'ponytail@ponytail', source: 'DietrichGebert/ponytail' });
    expect(added.status).toBe(201);
    await waitFor('A installs it on its account', async () => (await installedIn(a.configDir)).includes('ponytail@ponytail'), 30_000);
    await waitFor('B installs it on its account', async () => (await installedIn(b.configDir)).includes('ponytail@ponytail'), 30_000);

    // B lists it; A shows B's own status (installed on 1 of 1 accounts there).
    expect((await view(b)).plugins.map((p) => p.id)).toEqual(['ponytail@ponytail']);
    const onA = await waitFor('A sees B installed', async () => {
      const machine = (await view(a)).machines.find((m) => m.id === bId);
      return machine?.status && pluginProgress(machine.status, 'claude:ponytail@ponytail').installed === 1 ? machine : null;
    }, 30_000);
    expect(onA.online).toBe(true);
    expect(pluginProgress(onA.status!, 'claude:ponytail@ponytail')).toMatchObject({ installed: 1, total: 1 });

    // Removed on B: uninstalled on both.
    expect((await b.call('DELETE', '/api/plugins/ponytail%40ponytail')).status).toBe(204);
    await waitFor('B uninstalls it', async () => !(await installedIn(b.configDir)).includes('ponytail@ponytail'), 30_000);
    await waitFor('A uninstalls it', async () => !(await installedIn(a.configDir)).includes('ponytail@ponytail'), 30_000);
    expect((await view(a)).plugins).toEqual([]);
  }, 120_000);
});
