import net from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { PeerConnection } from '../../../src/server/peers/client.ts';
import { PEER_KEEP_ALIVE_MS, type PeerHandlers, buildPeerApp } from '../../../src/server/peers/listener.ts';
import { PEER_STALL_MS } from '../../../src/core/peers.ts';

/**
 * D214 · after a network switch or sleep the open connections are dead without either side being told. The next
 * attempt must open a new one, not wait out its time limit on an idle one of before.
 */
const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

const port = (server: net.Server): number => (server.address() as net.AddressInfo).port;

it('D214 · the first attempt after the open connections died silently succeeds', async () => {
  expect(PEER_KEEP_ALIVE_MS).toBeLessThan(PEER_STALL_MS);
  // A proxy in front of the peer's real listener that can lose its open connections: nothing passes, nobody is told.
  const open: Array<{ dead: boolean }> = [];
  let upstream = 0;
  const proxy = net.createServer((socket) => {
    const link = { dead: false };
    open.push(link);
    const peer = net.connect(upstream, '127.0.0.1');
    socket.on('data', (data) => void (link.dead || peer.write(data)));
    peer.on('data', (data) => void (link.dead || socket.write(data)));
    peer.on('close', () => void (link.dead || socket.destroy()));
    socket.on('close', () => peer.destroy());
    for (const end of [socket, peer]) end.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise((resolve) => proxy.close(resolve)));

  const handlers = {
    authenticate: async () => ({ id: 'a' }),
    hello: async () => ({ id: 'b', name: 'b', version: '1' }),
    api: async () => ({ status: 200, body: '[]', contentType: 'application/json' }),
    events: (_machine: unknown, res: import('node:http').ServerResponse) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const beat = setInterval(() => res.write(': keepalive\n\n'), 500);
      res.on('close', () => clearInterval(beat));
    },
  } as unknown as PeerHandlers;
  const app = buildPeerApp({ host: '127.0.0.1', port: port(proxy), handlers });
  await app.listen({ host: '127.0.0.1', port: 0 });
  upstream = port(app.server);
  cleanup.push(() => app.close());

  const failures: string[] = [];
  const connection = new PeerConnection({
    target: async () => ({ id: 'b', address: `127.0.0.1:${port(proxy)}`, token: 'x'.repeat(43) }),
    ownAddress: () => null,
    onEvent: () => undefined,
    onState: () => undefined,
    onCache: () => undefined,
    onSeen: () => undefined,
    onStatus: (status) => {
      if (!status.trying && status.attempt > 0) failures.push(status.lastFailure?.message ?? '');
    },
    connectTimeoutMs: 2_000,
    stallMs: PEER_KEEP_ALIVE_MS + 1_000,
    jitter: 0,
  });
  cleanup.push(() => connection.close());
  connection.start();
  await expect.poll(() => connection.state, { timeout: 5_000 }).toBe('online');
  // A few calls at once leave idle connections behind.
  await Promise.all(Array.from({ length: 6 }, () => connection.request('GET', '/peer/v1/api/sessions')));
  for (const link of open) link.dead = true;

  await expect.poll(() => connection.state, { timeout: 10_000 }).toBe('reconnecting');
  await expect.poll(() => connection.state, { timeout: 10_000 }).toBe('online');
  expect(failures).toEqual([]);
}, 30_000);
