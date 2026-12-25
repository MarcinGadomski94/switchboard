import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { TEAM_SYNC_SAME } from '../../core/team-sync.ts';
import { AGENT_SESSION_HEADER, TODO_BODY_MAX } from '../../core/todos.ts';
import { isPeerRequest } from '../api/machines.ts';
import { peerCall } from './peer-call.ts';
import { TeamError, type TeamService } from './service.ts';

/**
 * D100 · Team's routes (contract → *Team (D100)*, `docs/team.md`). D132: always on since
 * 2.0; while `team.db` is broken only `GET /api/team/state` answers, everything else is 503
 * `team-unavailable`. A paired machine's member is acted on through that machine (the
 * service forwards over the peer API); a request that came in through the peer API
 * is never forwarded again (no chains).
 *
 * Every route is classified for devices (`devices/local-only.ts`) and the ones a
 * paired machine calls are on `PEER_API_ALLOW` (`peers/service.ts`).
 */

function fields(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function send(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof TeamError) return reply.code(error.status).send({ ...(error.body ?? {}), error: error.code, message: error.message });
  throw error;
}

function agentSession(request: FastifyRequest): string {
  const value = request.headers[AGENT_SESSION_HEADER];
  return typeof value === 'string' ? value : '';
}

/** Registers the Team routes (one hook in `app.ts`). */
export async function registerTeamRoutes(app: FastifyInstance, team: TeamService): Promise<void> {
  const run = async <T>(request: FastifyRequest, reply: FastifyReply, work: () => Promise<T>, status = 200): Promise<T | FastifyReply> => {
    try {
      const value = await peerCall.run(isPeerRequest(request), work);
      return status === 200 ? value : reply.code(status).send(value);
    } catch (error) {
      return send(reply, error);
    }
  };

  // The switch (always answered: the sidebar's filter reads it).
  app.get('/api/team/state', async () => team.state());

  // D100 follow-up 2026-10-14 (multiple teams): `?teamId=` picks the team; without it, the first team (the routes before it keep working).
  app.get<{ Querystring: { teamId?: string } }>('/api/team', (request, reply) => run(request, reply, () => team.view(request.query.teamId)));
  app.put('/api/team', (request, reply) => run(request, reply, () => team.rename(request.body)));
  app.get('/api/team/teams', (request, reply) => run(request, reply, () => team.teamList()));
  app.post('/api/team/teams', (request, reply) => run(request, reply, () => team.createTeam(fields(request.body)), 201));
  app.put('/api/team/teams/order', (request, reply) => run(request, reply, () => team.reorderTeams(fields(request.body))));
  app.put<{ Params: { teamId: string } }>('/api/team/teams/:teamId', (request, reply) => run(request, reply, () => team.rename(request.body, request.params.teamId)));
  // D100 follow-up 2026-10-16: fold / unfold a team in the sidebar (per install).
  app.put<{ Params: { teamId: string } }>('/api/team/teams/:teamId/sidebar', (request, reply) => run(request, reply, () => team.setSidebarCollapsed(request.params.teamId, fields(request.body))));
  app.delete<{ Params: { teamId: string } }>('/api/team/teams/:teamId', (request, reply) => run(request, reply, () => team.deleteTeam(request.params.teamId)));
  // D100 follow-up 2026-10-14: the members' order (synced; phones may reorder).
  app.put('/api/team/order', (request, reply) => run(request, reply, () => team.reorder(fields(request.body))));
  app.get('/api/team/templates', (request, reply) => run(request, reply, async () => team.templates()));
  app.get('/api/team/suggestions', (request, reply) => run(request, reply, () => team.suggestions()));
  app.get<{ Querystring: { before?: string; limit?: string; teamId?: string } }>('/api/team/activity', (request, reply) =>
    run(request, reply, async () => team.activity(request.query.before, request.query.limit ? Number(request.query.limit) || 100 : 100, request.query.teamId)),
  );
  app.get<{ Querystring: { teamId?: string } }>('/api/team/needs-you', (request, reply) => run(request, reply, () => team.needsYou(request.query.teamId)));

  // Members: adopt (`sessionId`) or create (`session`: a NewSession body).
  app.post('/api/team/members', (request, reply) =>
    run(request, reply, () => {
      const body = fields(request.body);
      if (body['session'] !== undefined && body['sessionId'] === undefined) return team.create(body);
      return team.adopt(body);
    }, 201),
  );
  app.get<{ Params: { memberId: string } }>('/api/team/members/:memberId', (request, reply) => run(request, reply, () => team.member(request.params.memberId)));
  app.put<{ Params: { memberId: string } }>('/api/team/members/:memberId', (request, reply) => run(request, reply, () => team.update(request.params.memberId, fields(request.body))));
  app.delete<{ Params: { memberId: string } }>('/api/team/members/:memberId', (request, reply) =>
    run(request, reply, async () => {
      await team.remove(request.params.memberId);
      return { ok: true };
    }),
  );
  // D100 follow-up 2026-10-14: to another team.
  app.post<{ Params: { memberId: string } }>('/api/team/members/:memberId/team', (request, reply) => run(request, reply, () => team.moveToTeam(request.params.memberId, fields(request.body))));
  app.post<{ Params: { memberId: string } }>('/api/team/members/:memberId/pause', (request, reply) => run(request, reply, () => team.pause(request.params.memberId)));
  app.post<{ Params: { memberId: string } }>('/api/team/members/:memberId/resume', (request, reply) => run(request, reply, () => team.resume(request.params.memberId)));
  app.post<{ Params: { memberId: string } }>('/api/team/members/:memberId/return', (request, reply) => run(request, reply, () => team.returnMember(request.params.memberId)));
  app.post<{ Params: { memberId: string } }>('/api/team/members/:memberId/move/check', (request, reply) => run(request, reply, () => team.moveCheck(request.params.memberId, fields(request.body))));
  app.post<{ Params: { memberId: string } }>('/api/team/members/:memberId/move', (request, reply) => run(request, reply, () => team.move(request.params.memberId, fields(request.body)), 202));
  app.get<{ Params: { runId: string } }>('/api/team/moves/:runId', (request, reply) => run(request, reply, () => team.moveRun(request.params.runId)));
  // D152: move a whole crew (every teammate checked first, then one by one; a failure stops the rest).
  app.post<{ Params: { teamId: string } }>('/api/team/teams/:teamId/move/check', (request, reply) => run(request, reply, () => team.crewMoveCheck(request.params.teamId, fields(request.body))));
  app.post<{ Params: { teamId: string } }>('/api/team/teams/:teamId/move', (request, reply) => run(request, reply, () => team.crewMove(request.params.teamId, fields(request.body)), 202));
  app.get<{ Params: { runId: string } }>('/api/team/crew-moves/:runId', (request, reply) => run(request, reply, () => team.crewMoveRun(request.params.runId)));

  // Hand-offs from the developer, and their state.
  app.post('/api/team/handoffs', (request, reply) =>
    run(request, reply, () => {
      const body = fields(request.body);
      const from = typeof body['from'] === 'string' && body['from'] !== '' ? body['from'] : null;
      return team.createHandoff({ from, to: String(body['to'] ?? ''), brief: body['brief'], expected: body['expected'], links: body['links'], planRef: body['planRef'], team: body['team'], teamId: body['teamId'] });
    }, 201),
  );
  app.put<{ Params: { handoffId: string } }>('/api/team/handoffs/:handoffId', (request, reply) => run(request, reply, () => team.setHandoffState(request.params.handoffId, fields(request.body))));

  // Needs-you requests: approve (runs the action; D105: a charter's Accept, with `{ charter }` when edited), decline, dismiss.
  for (const decision of ['approve', 'decline', 'dismiss'] as const) {
    app.post<{ Params: { requestId: string } }>(`/api/team/requests/:requestId/${decision}`, (request, reply) => run(request, reply, () => team.decide(request.params.requestId, decision, fields(request.body))));
  }

  // D105 · better charters: ask one member's agent (Redraft charter), ask a team's / every team's members (Draft better charters), Not now on the offer.
  app.post<{ Params: { memberId: string } }>('/api/team/members/:memberId/charter/ask', (request, reply) => run(request, reply, () => team.askCharter(request.params.memberId), 201));
  app.post('/api/team/charters/ask', (request, reply) => run(request, reply, () => team.askCharters(fields(request.body))));
  app.post('/api/team/charters/offer/dismiss', (request, reply) => run(request, reply, () => team.dismissCharterOffer()));

  // The exchange of a paired machine (its records in, this machine's out).
  // D212: every record of the crews, well over Fastify's 1 MiB in time; the peer listener's own limit for this route.
  app.post('/api/team/sync', { bodyLimit: TODO_BODY_MAX }, (request, reply) =>
    run(request, reply, async () => {
      // D203: nothing new on either side: the whole records stay home.
      if (isPeerRequest(request) && (await team.unchanged(request.body))) return TEAM_SYNC_SAME;
      if (isPeerRequest(request) && !(await team.receive(request.body))) throw new TeamError(422, 'invalid', 'not a team sync message');
      return team.message();
    }),
  );

  // ── the agent's side (the `switchboard` MCP helper; only member sessions, only while Team is on) ──

  const memberOnly = (request: FastifyRequest): string => {
    const session = agentSession(request);
    if (!team.memberOfSession(session)) throw new TeamError(404, 'not-a-member', "this session is not a team member: the Team tools work only in a member's session");
    return session;
  };

  app.get('/agent/v1/team', (request, reply) =>
    run(request, reply, async () => {
      const member = team.memberOfSession(memberOnly(request));
      return { member: member ? { id: member.id, name: member.name } : null };
    }),
  );
  app.get<{ Querystring: { team?: string } }>('/agent/v1/team/members', (request, reply) => run(request, reply, async () => ({ text: await team.membersText(memberOnly(request), request.query.team) })));
  app.post('/agent/v1/team/handoffs', (request, reply) =>
    run(request, reply, async () => {
      const session = memberOnly(request);
      const me = team.memberOfSession(session);
      const body = fields(request.body);
      return team.createHandoff({ from: me?.id ?? null, to: String(body['to'] ?? ''), brief: body['brief'], expected: body['expected'], links: body['links'], team: body['team'] });
    }, 201),
  );
  // D105: `team_propose_charter`.
  app.post('/agent/v1/team/charter', (request, reply) => run(request, reply, () => team.proposeCharter(memberOnly(request), fields(request.body)), 201));
  app.post('/agent/v1/team/reports', (request, reply) =>
    run(request, reply, async () => {
      await team.report(memberOnly(request), fields(request.body)['text']);
      return { ok: true };
    }, 201),
  );
}
