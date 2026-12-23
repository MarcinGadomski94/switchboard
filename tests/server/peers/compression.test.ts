import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../../../src/server/config.ts';
import type { MachineRecord } from '../../../src/server/db/repos/machines.ts';
import type { Store } from '../../../src/server/db/store.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { type PeerHandlers, buildPeerApp } from '../../../src/server/peers/listener.ts';
import { PeerService } from '../../../src/server/peers/service.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { openTempStore } from '../../helpers/store.ts';

/** D203 · what goes to a paired computer (`docs/peers.md` → *Traffic*): compressed, and not at all when unchanged. */

const MACHINE = { id: 'abcdefghijkl', name: 'studio-pc' } as MachineRecord;
const LIST = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, name: 'An agent' })));

let app: FastifyInstance;
let answer: { status: number; body: string };

beforeEach(() => {
  answer = { status: 200, body: LIST };
  const handlers = { authenticate: async () => MACHINE, api: async () => ({ ...answer, contentType: 'application/json; charset=utf-8' }) } as unknown as PeerHandlers;
  app = buildPeerApp({ host: '127.0.0.1', port: 1, handlers });
});
afterEach(() => app.close());

const get = (headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: '/peer/v1/api/sessions', headers: { host: '127.0.0.1:1', authorization: 'Bearer test-token-0123456789', ...headers } });

it('a list goes compressed when the caller reads gzip, and as it is otherwise', async () => {
  const plain = await get();
  expect([plain.headers['content-encoding'], plain.body]).toEqual([undefined, LIST]);
  const packed = await get({ 'accept-encoding': 'gzip, deflate' });
  expect(packed.headers['content-encoding']).toBe('gzip');
  expect(packed.rawPayload.length).toBeLessThan(LIST.length / 5);
});

it('a list the caller has already is answered 304 without a body; a changed one and an error are sent', async () => {
  const etag = String((await get()).headers['etag']);
  const same = await get({ 'if-none-match': etag });
  expect([same.statusCode, same.body]).toEqual([304, '']);
  answer = { status: 200, body: LIST.replace('An agent', 'Renamed') };
  expect((await get({ 'if-none-match': etag })).statusCode).toBe(200);
  answer = { status: 500, body: LIST };
  const failed = await get({ 'if-none-match': etag });
  expect([failed.statusCode, failed.headers['etag']]).toEqual([500, undefined]);
});

it('the compressed event stream delivers each event at once', async () => {
  const dir = await makeTempDir('peer-gzip-events');
  const store: Store = await openTempStore(dir);
  const bus = new HubBus();
  const config = loadConfig({ env: { SWITCHBOARD_DATA_DIR: dir }, platform: 'linux', home: dir, cwd: dir });
  const peers = new PeerService({ config, store, bus, token: 'test', log: () => undefined });
  const server = http.createServer((_request, response) => peers.events(MACHINE, response, { gzip: true }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    expect(response.headers.get('content-encoding')).toBe('gzip');
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    let text = '';
    for (const id of ['one', 'two']) {
      bus.publish('schedulesChanged', { scheduleId: id } as never);
      // The connection stays open: the event must arrive without another one after it.
      while (!text.includes(id)) text += new TextDecoder().decode((await reader.read()).value);
    }
    await reader.cancel();
  } finally {
    await peers.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    await removeTempDir(dir);
  }
}, 10_000);
