import type { FastifyInstance, FastifyReply } from 'fastify';
import { isPluginId } from '../../core/plugins.ts';
import { PEER_REQUEST_HEADER } from '../peers/service.ts';
import { PluginError } from '../plugins/service.ts';
import type { ApiContext } from '../routes.ts';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function refuse(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof PluginError) {
    if (error.status === 422) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'body', message: error.message }], code: error.code, message: error.message });
    return reply.code(error.status).send({ error: error.code, message: error.message });
  }
  throw error;
}

/**
 * D194 routes (`docs/plugins.md`, `docs/handoff/contracts/local-api.md` → *Plugins (D194)*):
 * - `GET /api/plugins` → `PluginsView`: the list, this computer's and each paired computer's status, the hand-installed extras;
 * - `POST /api/plugins/catalog { source }` → `PluginCatalog` (a marketplace added to look at, and its plugins);
 * - `POST /api/plugins/preview { id, source? }` → `PluginPreview` (details, the install-time command and its sha256);
 * - `POST /api/plugins { id, source?, approvedSha?, approvedCommand? }` → 201 the entry ("Install everywhere");
 * - `DELETE /api/plugins/{id}` → 204 (uninstalled everywhere); `POST /api/plugins/{id}/approve { sha256, command? }`;
 * - `POST /api/plugins/retry` → 202 (a reconcile run now);
 * - `POST /api/plugins/shared` → the paired computers' exchange (peer requests only; on the peer allow-list).
 * Every route but the exchange is local-only for devices (`src/server/devices/local-only.ts`).
 */
export async function registerPluginRoutes(app: FastifyInstance, context: ApiContext): Promise<void> {
  const plugins = context.plugins ?? null;
  const missing = (reply: FastifyReply): FastifyReply => reply.code(404).send({ error: 'not-found', message: 'plugins are not managed in this Switchboard' });

  app.get('/api/plugins', async (_request, reply) => (plugins ? plugins.view() : missing(reply)));

  app.post('/api/plugins/catalog', async (request, reply) => {
    if (!plugins) return missing(reply);
    try {
      return await plugins.catalog(record(request.body)['source']);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post('/api/plugins/preview', async (request, reply) => {
    if (!plugins) return missing(reply);
    const body = record(request.body);
    try {
      return await plugins.preview({ id: body['id'], source: body['source'] });
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post('/api/plugins', async (request, reply) => {
    if (!plugins) return missing(reply);
    const body = record(request.body);
    try {
      return reply.code(201).send(await plugins.add({ id: body['id'], source: body['source'], approvedSha: body['approvedSha'], approvedCommand: body['approvedCommand'] }));
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post('/api/plugins/retry', async (_request, reply) => {
    if (!plugins) return missing(reply);
    plugins.retry();
    return reply.code(202).send({});
  });

  app.delete<{ Params: { id: string } }>('/api/plugins/:id', async (request, reply) => {
    if (!plugins) return missing(reply);
    if (!isPluginId(request.params.id)) return reply.code(404).send({ error: 'not-found', message: 'not a plugin id' });
    try {
      await plugins.remove(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/plugins/:id/approve', async (request, reply) => {
    if (!plugins) return missing(reply);
    if (!isPluginId(request.params.id)) return reply.code(404).send({ error: 'not-found', message: 'not a plugin id' });
    const body = record(request.body);
    try {
      return await plugins.approve(request.params.id, { sha256: body['sha256'], command: body['command'] });
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // The exchange of a paired computer (its list and status in, this computer's out); like D98's, peer requests only.
  app.post('/api/plugins/shared', async (request, reply) => {
    if (!plugins) return missing(reply);
    const from = request.headers[PEER_REQUEST_HEADER];
    if (typeof from !== 'string' || from === '') return reply.code(403).send({ error: 'peer-only', message: 'the plugins exchange is for paired computers' });
    const machine = (await context.peers.machines()).find((m) => m.id === from);
    if (!(await plugins.receive(from, machine?.name ?? from, request.body))) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'body', message: 'not a plugins message' }] });
    return plugins.message();
  });
}
