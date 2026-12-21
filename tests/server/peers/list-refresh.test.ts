import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Store } from '../../../src/server/db/store.ts';
import { loadConfig } from '../../../src/server/config.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { PeerService } from '../../../src/server/peers/service.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { waitFor } from '../../helpers/peers.ts';
import { openTempStore } from '../../helpers/store.ts';

/**
 * A change on a paired machine while its list is already being fetched
 * (`docs/peers.md` → *Lists, as last known*): the running fetch may have read the
 * list before the change, so one more follows it. The peer is a scripted loopback
 * server whose schedule list the test can hold back.
 */

const PEER = 'abcdefghijkl';

let dir: string;
let store: Store;
let server: http.Server;
let peers: PeerService;
/** The scripted peer's schedules, and how often they were read. */
let schedules: Array<{ id: string; name: string; runs: never[] }>;
let reads: number;
/** Set: a read of the schedules takes the list now and answers once this resolves. */
let gate: Promise<void> | null;

beforeEach(async () => {
  schedules = [];
  reads = 0;
  gate = null;
  dir = await makeTempDir('peer-list-refresh');
  store = await openTempStore(dir);
  server = http.createServer((request, response) => {
    void (async () => {
      const route = `${request.method} ${request.url?.split('?')[0]}`;
      const json = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      request.resume();
      if (route === 'POST /peer/v1/hello') return json(200, { id: PEER, name: 'studio-pc', version: 'test' });
      if (route === 'GET /peer/v1/events') return response.writeHead(200, { 'content-type': 'text/event-stream' }).write(':\n\n');
      if (route === 'GET /peer/v1/api/schedules') {
        reads += 1;
        const body = [...schedules];
        await gate;
        return json(200, body);
      }
      if (route === 'POST /peer/v1/api/schedules') {
        const created = { id: `s${schedules.length + 1}`, name: 'kept', runs: [] };
        schedules.push(created);
        return json(201, created);
      }
      return json(200, []);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  await store.machines.upsert({ id: PEER, name: 'studio-pc', address: `127.0.0.1:${(server.address() as AddressInfo).port}`, outboundToken: 'test', inboundTokenHash: 'test' });
  const config = loadConfig({ env: { SWITCHBOARD_DATA_DIR: dir }, platform: 'linux', home: dir, cwd: dir });
  peers = new PeerService({ config, store, bus: new HubBus(), token: 'test', log: () => undefined });
});

afterEach(async () => {
  await peers.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await store.close();
  await removeTempDir(dir);
});

it('a schedule made while the list is being fetched is listed (and stored) once the save answers; waiting refreshes share one fetch', async () => {
  let release: () => void = () => undefined;
  gate = new Promise<void>((resolve) => (release = resolve));
  await peers.start();
  // The fetch of the (re)connection has read the empty list and is not answered yet.
  await waitFor('the first read of the schedules', async () => reads === 1);

  const saves = [1, 2, 3].map(() => peers.forward(PEER, 'POST', '/api/schedules', {}));
  await waitFor('the schedules on the peer', async () => schedules.length === 3);
  // The saves' answers reach this machine and ask for the list before the held one is let go.
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  expect((await Promise.all(saves)).map((answer) => answer.status)).toEqual([201, 201, 201]);

  expect(peers.remoteSchedules().map((schedule) => schedule.name)).toEqual(['kept', 'kept', 'kept']);
  expect(await store.peerSnapshots.get(PEER, 'schedules', '')).toHaveLength(3);
  expect(reads).toBe(2);
});
