import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ATTACHMENT_UPLOAD_BODY_MAX } from '../../core/attachments.ts';
import { wantsDeltas } from '../../core/agent-delta.ts';
import { ARTIFACT_SAVE_BODY_MAX } from '../../core/artifacts.ts';
import { isTailscaleIPv4, parseIPv4 } from '../../core/peers.ts';
import { TODO_BODY_MAX } from '../../core/todos.ts';
import { LOOPBACK_HOST } from '../config.ts';
import type { MachineRecord } from '../db/repos/machines.ts';
import { bearerToken } from './tokens.ts';

/**
 * The optional **peer listener** (D48, `docs/peers.md`, `docs/security.md` → *Peer
 * listener*): a second socket, bound only to this machine's Tailscale address
 * (100.64.0.0/10), serving only the peer API under `/peer/v1`. It is not the UI
 * listener: no page, no cookie, no `/api` of its own. Every request needs
 * `Host: <bound address>:<port>` exactly and no `Origin`; every route but the
 * pairing exchange needs a per-pair bearer token. Off by default.
 */

/** Thrown when the peer listener is asked to bind an address it must not. */
export class PeerBindRefusedError extends Error {
  override name = 'PeerBindRefusedError';
}

/**
 * Refuses every bind address but a Tailscale IPv4 (100.64.0.0/10); with
 * `allowLoopback` (tests only, `SWITCHBOARD_PEER_TEST_LOOPBACK=1`) also 127.0.0.1.
 * @throws {PeerBindRefusedError}
 */
export function assertPeerBind(host: string, allowLoopback: boolean): void {
  if (parseIPv4(host) === null) throw new PeerBindRefusedError(`Refusing to bind the peer listener to "${host}": not an IPv4 address`);
  if (isTailscaleIPv4(host)) return;
  if (allowLoopback && host === LOOPBACK_HOST) return;
  throw new PeerBindRefusedError(`Refusing to bind the peer listener to "${host}": only a Tailscale address (100.64.0.0/10) is allowed`);
}

/** What the peer routes do; the {@link PeerService} implements it. */
export interface PeerHandlers {
  /** The machine presenting `token` (constant-time hash compare), or `null`. */
  authenticate(token: string): Promise<MachineRecord | null>;
  /** `POST /peer/v1/pair` (no token: the one-time code is the credential). */
  pair(body: unknown): Promise<{ readonly status: number; readonly body: unknown }>;
  /** `POST /peer/v1/hello`: who we are; the caller tells its own listener address. */
  hello(machine: MachineRecord, body: unknown): Promise<unknown>;
  /** `DELETE /peer/v1/pair`: the caller removed us; forget it too. */
  unpair(machine: MachineRecord): Promise<void>;
  /** `GET /peer/v1/events`: take over the raw response as an event stream (D95 follow-up: `?delta=1` = agent deltas). */
  events(machine: MachineRecord, res: ServerResponse, options?: { readonly agentDeltas?: boolean; readonly gzip?: boolean }): void;
  /** `/peer/v1/api/*`: the allow-listed local API, answered as the local UI would get it. */
  api(machine: MachineRecord, method: string, url: string, body: unknown, userProfileId?: string | null): Promise<PeerApiAnswer>;
  /** D71 · `POST /peer/v1/sidebar`: the caller's sidebar layout records (the shared layout, when switched on here for it). */
  sidebar(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }>;
  /** D165 · `POST /peer/v1/user-profiles`: the caller's profile records (merged; a full exchange answers every record). */
  userProfiles(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }>;
  /** D184 · `POST /peer/v1/mcp-sign-in`: the caller's MCP sign-in mute records and claude.ai connectors (merged); answers this computer's. */
  mcpSignIn(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }>;
  /** D190 · `POST /peer/v1/github`: the caller's shared GitHub sign-ins (merged); answers this computer's for the caller. */
  githubSync(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }>;
  /** D189 · `POST /peer/v1/devices`: the caller's phones and revokes (no credentials); answers this computer's. */
  devicesSync(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }>;
  /** D189 · `POST /peer/v1/devices/handover`: expect a phone (its record and a one-time token's hash); answers this computer's device origin. */
  deviceHandover(machine: MachineRecord, body: unknown): Promise<{ readonly status: number; readonly body: unknown }>;
  /**
   * D170 · `GET /peer/v1/terminals/{id}/socket` (WebSocket): the caller's browser attaches to a terminal
   * of this computer, in the profile the caller's request works in (`null`: none named, everything).
   * Closes the socket itself when the terminal is not there.
   */
  terminalSocket(machine: MachineRecord, terminalId: string, profile: string | null, socket: import('ws').WebSocket): void;
}

/** D71: body limit of the sidebar exchange (a whole layout's records). */
export const PEER_SIDEBAR_BODY_LIMIT = 8 * 1024 * 1024;

declare module 'fastify' {
  interface FastifyRequest {
    /** D48: the paired machine a peer-listener request authenticated as. */
    peerMachine?: MachineRecord;
  }
}

/** Largest peer request body (1 MiB). D57: an attachment upload takes {@link ATTACHMENT_UPLOAD_BODY_MAX}. */
export const PEER_BODY_LIMIT = 1024 * 1024;

/**
 * D214: an idle connection of a paired computer is closed after this long (Fastify: 72 s). Well under
 * {@link PEER_STALL_MS}: after a network switch or sleep the caller must not reuse one that died silently,
 * or its next attempt waits out the whole time limit.
 */
export const PEER_KEEP_ALIVE_MS = 5_000;

/** What `/peer/v1/api/*` answers: the local route's answer (D57: an attachment's bytes, with its serving headers). */
export interface PeerApiAnswer {
  readonly status: number;
  readonly body: string | Buffer;
  readonly contentType: string | null;
  /** D57: headers passed on with an attachment (`Content-Disposition`, `X-Content-Type-Options`, CSP). */
  readonly headers?: Readonly<Record<string, string>>;
}

function deny(reply: FastifyReply, status: number, error: string): FastifyReply {
  return reply.code(status).header('cache-control', 'no-store').send({ error });
}

const gzipAsync = promisify(gzip);
/** D203: shorter answers go as they are (compressing them saves nothing). */
const GZIP_MIN = 1024;

/** `true` when the caller reads gzip (Node's `fetch` always says so: older Switchboards too). */
function acceptsGzip(request: FastifyRequest): boolean {
  return /\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''));
}

/** `true` for the pairing exchange (the one route without a token). */
function isPairRoute(request: FastifyRequest): boolean {
  const pathname = request.url.split('?')[0];
  return request.method === 'POST' && pathname === '/peer/v1/pair';
}

/**
 * Builds the peer app (not listening). The guard runs first on every request and
 * every 404: Host exact, no Origin, then the bearer token (the pairing exchange
 * excepted).
 *
 * Closing it drops every connection at once (`forceCloseConnections`): a stopped
 * listener is gone for its peers (connection refused), not draining. Otherwise a
 * peer's keep-alive socket (left by an earlier proxied read, e.g. the session
 * header's `GET /api/clis`, D62) keeps `close()` waiting while that peer's hellos
 * reuse it and get 503 — the stop took ~20 s and the peer saw no clean drop.
 */
export function buildPeerApp(options: { readonly host: string; readonly port: number; readonly handlers: PeerHandlers }): FastifyInstance {
  const { handlers } = options;
  const expectedHost = `${options.host}:${options.port}`;
  const app = Fastify({ logger: false, trustProxy: false, bodyLimit: PEER_BODY_LIMIT, forceCloseConnections: true, keepAliveTimeout: PEER_KEEP_ALIVE_MS });
  app.decorateRequest('peerMachine', undefined);
  app.addHook('onRequest', async (request, reply) => {
    if ((request.headers.host ?? '').trim().toLowerCase() !== expectedHost) return deny(reply, 403, 'forbidden-host');
    // A browser page never talks to the peer API: any Origin (a cross-site fetch, a rebinding page) is refused.
    if (request.headers.origin !== undefined) return deny(reply, 403, 'forbidden-origin');
    if (isPairRoute(request)) return undefined;
    const token = bearerToken(request.headers.authorization);
    const machine = token ? await handlers.authenticate(token) : null;
    if (!machine) return deny(reply, 401, 'unauthorized');
    request.peerMachine = machine;
    return undefined;
  });

  app.post('/peer/v1/pair', async (request, reply) => {
    const answer = await handlers.pair(request.body);
    return reply.code(answer.status).header('cache-control', 'no-store').send(answer.body);
  });
  app.post('/peer/v1/hello', async (request) => handlers.hello(request.peerMachine as MachineRecord, request.body));
  app.delete('/peer/v1/pair', async (request, reply) => {
    await handlers.unpair(request.peerMachine as MachineRecord);
    return reply.code(204).send();
  });
  // D71: the shared sidebar layout's exchange (pairing auth like every route here; merged only when switched on for the caller).
  app.post('/peer/v1/sidebar', { bodyLimit: PEER_SIDEBAR_BODY_LIMIT }, async (request, reply) => {
    const answer = await handlers.sidebar(request.peerMachine as MachineRecord, request.body);
    return reply.code(answer.status).header('cache-control', 'no-store').send(answer.body);
  });
  // D165: the profiles exchange (pairing auth like every route here).
  app.post('/peer/v1/user-profiles', async (request, reply) => {
    const answer = await handlers.userProfiles(request.peerMachine as MachineRecord, request.body);
    return reply.code(answer.status).header('cache-control', 'no-store').send(answer.body);
  });
  // D184: the MCP sign-in mutes and claude.ai connectors (pairing auth like every route here).
  app.post('/peer/v1/mcp-sign-in', async (request, reply) => {
    const answer = await handlers.mcpSignIn(request.peerMachine as MachineRecord, request.body);
    return reply.code(answer.status).header('cache-control', 'no-store').send(answer.body);
  });
  // D190: a profile's GitHub sign-in (the token: this route only; pairing auth like every route here).
  app.post('/peer/v1/github', async (request, reply) => {
    const answer = await handlers.githubSync(request.peerMachine as MachineRecord, request.body);
    return reply.code(answer.status).header('cache-control', 'no-store').send(answer.body);
  });
  // D189: the phones (no credentials) and a phone's handover offer (pairing auth like every route here).
  app.post('/peer/v1/devices', async (request, reply) => {
    const answer = await handlers.devicesSync(request.peerMachine as MachineRecord, request.body);
    return reply.code(answer.status).header('cache-control', 'no-store').send(answer.body);
  });
  app.post('/peer/v1/devices/handover', async (request, reply) => {
    const answer = await handlers.deviceHandover(request.peerMachine as MachineRecord, request.body);
    return reply.code(answer.status).header('cache-control', 'no-store').send(answer.body);
  });
  // D170: a terminal's socket for the caller's browser (the same guard ran on the upgrade: Host, no Origin, the bearer).
  app.register(websocket);
  app.register(async (scope) => {
    scope.get<{ Params: { id: string } }>('/peer/v1/terminals/:id/socket', { websocket: true }, (socket, request) => {
      const profile = request.headers['x-switchboard-user-profile'];
      handlers.terminalSocket(request.peerMachine as MachineRecord, request.params.id, typeof profile === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(profile) ? profile : null, socket);
    });
  });
  app.get<{ Querystring: { delta?: string } }>('/peer/v1/events', { exposeHeadRoute: false }, (request, reply) => {
    reply.hijack();
    handlers.events(request.peerMachine as MachineRecord, reply.raw, { agentDeltas: wantsDeltas(request.query), gzip: acceptsGzip(request) });
  });
  const api = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const url = request.url.slice('/peer/v1'.length);
    // D165: the profile the calling computer's request works in (absent: an older computer, or its own work).
    const profile = request.headers['x-switchboard-user-profile'];
    const answer = await handlers.api(request.peerMachine as MachineRecord, request.method, url, request.body, typeof profile === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(profile) ? profile : null);
    reply.code(answer.status).header('cache-control', 'no-store');
    if (answer.contentType) reply.header('content-type', answer.contentType);
    for (const [name, value] of Object.entries(answer.headers ?? {})) reply.header(name, value);
    // D203: a text answer goes compressed, and a list the caller already has is not sent again.
    if (typeof answer.body === 'string' && answer.body.length >= GZIP_MIN) {
      if (request.method === 'GET' && answer.status === 200) {
        const etag = `"${createHash('sha256').update(answer.body).digest('base64url')}"`;
        reply.header('etag', etag);
        if (request.headers['if-none-match'] === etag) return reply.code(304).send();
      }
      if (acceptsGzip(request)) return reply.header('content-encoding', 'gzip').send(await gzipAsync(answer.body));
    }
    return reply.send(answer.body.length === 0 ? undefined : answer.body);
  };
  // D57: uploads carry a file (base64) and get the attachments' own body limit; everything else keeps 1 MiB.
  app.post('/peer/v1/api/sessions/:id/attachments', { bodyLimit: ATTACHMENT_UPLOAD_BODY_MAX }, api);
  app.post('/peer/v1/api/attachments', { bodyLimit: ATTACHMENT_UPLOAD_BODY_MAX }, api);
  // D89: Save as artifact into that machine's session carries up to 2 MB of text.
  app.post('/peer/v1/api/sessions/:id/artifacts', { bodyLimit: ARTIFACT_SAVE_BODY_MAX }, api);
  app.route({
    method: ['GET', 'POST', 'PUT', 'DELETE'],
    url: '/peer/v1/api/*',
    // 2026-12-01: a todo or plan item from a paired computer carries a brief up to 1,000,000 characters per field.
    bodyLimit: TODO_BODY_MAX,
    handler: api,
  });
  return app;
}

/**
 * Listens on `host:port` after {@link assertPeerBind} and checks the address the
 * socket actually bound (closing it when that is anything else).
 */
export async function listenPeer(app: FastifyInstance, host: string, port: number, allowLoopback: boolean): Promise<AddressInfo> {
  assertPeerBind(host, allowLoopback);
  await app.listen({ host, port });
  const address = app.server.address();
  if (address === null || typeof address === 'string' || address.address !== host) {
    await app.close();
    throw new PeerBindRefusedError(`The peer listener bound an unexpected address ${JSON.stringify(address)}; closed`);
  }
  return address;
}
