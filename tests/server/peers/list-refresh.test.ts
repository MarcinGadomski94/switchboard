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
/** Reads of the archived agents: `sent` whole, or answered 304. */
let archive: { sent: number; same: number };

beforeEach(async () => {
  schedules = [];
  reads = 0;
  gate = null;
  archive = { sent: 0, same: 0 };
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
      if (request.url === '/peer/v1/api/sessions?closed=only') {
        const etag = '"archive-1"';
        if (request.headers['if-none-match'] === etag) {
          archive.same += 1;
          return response.writeHead(304, { etag }).end();
        }
        archive.sent += 1;
        return response.writeHead(200, { 'content-type': 'application/json', etag }).end(JSON.stringify([{ id: 'old', name: 'Old', status: 'closed', closedAt: '2026-12-01T00:00:00.000Z', archivedAt: '2026-12-01T00:00:00.000Z' }]));
      }
      if (route === 'POST /peer/v1/api/slow') {
        response.writeHead(200, { 'content-type': 'application/json' }).write('{"half":');
        return;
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

it('D203 · a list the peer has not changed is not sent again, and a lookup never fetches it', async () => {
  await peers.start();
  await waitFor('the archived agents', async () => peers.remoteArchived({ refresh: false }).length === 1);
  expect(archive).toEqual({ sent: 1, same: 0 });

  expect(await peers.refreshList(PEER, 'archived')).toBe(false);
  expect(archive).toEqual({ sent: 1, same: 1 });
  expect(peers.remoteArchived({ refresh: false })).toHaveLength(1);

  // The copy is old now: a page's read fetches it again, a lookup does not.
  const now = Date.now;
  Date.now = () => now() + 60_000;
  try {
    peers.remoteArchived({ refresh: false });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(archive.same).toBe(1);
    peers.remoteArchived();
    await waitFor('the page\'s read', async () => archive.same === 2);
  } finally {
    Date.now = now;
  }
  expect(archive.sent).toBe(1);
});

it('D203 · an answer that stops halfway counts as an unreachable computer, not as an error', async () => {
  await peers.start();
  await waitFor('the peer online', async () => (await peers.machines())[0]?.state === 'online');
  expect(await peers.ask(PEER, 'POST', '/api/slow', {}, { timeoutMs: 300 })).toMatchObject({ status: null, reason: expect.stringContaining('could not be reached') });
});
