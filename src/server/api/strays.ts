import type { FastifyInstance, FastifyReply } from 'fastify';
import { type StrayCleanResult, type StrayRestorable, type StrayScan, readStrayCleanRequest, readStrayRestoreRequest } from '../../core/strays.ts';
import { StrayError, type StrayService } from '../cleanup/strays.ts';

/**
 * D191 · stray worktrees and leftovers (`docs/worktrees.md` → *Stray worktrees*). A paired computer
 * reaches them through the peer API (2026-12-01: its Inbox notice's Review opens that computer's
 * list); a paired phone is refused by the device allow-list (`/api/cleanup/*` is local-only there).
 * - `GET /api/cleanup/strays` → `{ scan: StrayScan, restorable }` (read-only: nothing changes).
 * - `POST /api/cleanup/strays/clean` `{ ids, force }` → `StrayCleanResult` (409 `busy`).
 * - `POST /api/cleanup/strays/restore` `{ repo, branch, sha }` → `{ restorable }` (404 when not one it deleted).
 */
export async function registerStrayRoutes(app: FastifyInstance, strays: StrayService): Promise<void> {
  app.get('/api/cleanup/strays', async (): Promise<{ scan: StrayScan; restorable: StrayRestorable[] }> => ({ scan: await strays.scan(), restorable: await strays.restorable() }));

  app.post('/api/cleanup/strays/clean', async (request, reply): Promise<StrayCleanResult | FastifyReply> => {
    const parsed = readStrayCleanRequest(request.body);
    if (!parsed) return reply.code(422).send({ error: 'invalid', message: 'the body must be { ids: [item ids], force?: boolean }' });
    try {
      return await strays.clean(parsed);
    } catch (error) {
      if (error instanceof StrayError) return reply.code(error.status).send({ error: error.code, message: error.message });
      throw error;
    }
  });

  app.post('/api/cleanup/strays/restore', async (request, reply): Promise<{ restorable: StrayRestorable[] } | FastifyReply> => {
    const parsed = readStrayRestoreRequest(request.body);
    if (!parsed) return reply.code(422).send({ error: 'invalid', message: 'the body must be { repo, branch, sha }' });
    try {
      return { restorable: await strays.restore(parsed) };
    } catch (error) {
      if (error instanceof StrayError) return reply.code(error.status).send({ error: error.code, message: error.message });
      throw error;
    }
  });
}
