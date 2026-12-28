import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Plan } from '../../core/plans.ts';
import { AGENT_SESSION_HEADER, TODO_BODY_MAX } from '../../core/todos.ts';
import { ArtifactError } from '../artifacts/service.ts';
import { PEER_REQUEST_HEADER } from '../peers/service.ts';
import type { ApiContext } from '../routes.ts';
import { PlanError, type PlanService } from './service.ts';

function sendPlanError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof PlanError) return reply.code(error.status).send(error.body());
  if (error instanceof ArtifactError) return reply.code(error.status).send(error.body());
  throw error;
}

/** The session the agent token was checked for (`security.ts` refused the request without a valid one). */
function agentSession(request: FastifyRequest): string {
  const value = request.headers[AGENT_SESSION_HEADER];
  return typeof value === 'string' ? value : '';
}

function body(request: FastifyRequest): Record<string, unknown> {
  const value = request.body;
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

type Control = 'start' | 'pause' | 'resume' | 'cancel';

/**
 * D99 · Plans (`docs/plans.md`; contract → *Plans (D99)* in `docs/handoff/contracts/local-api.md`).
 *
 * The UI's routes (the `sb_token` cookie; a paired machine's plan id `r~<machine>~<id>` is
 * forwarded to its machine like every `:id` route; item ids stay raw):
 * - `GET /api/plans` → `Plan[]` (this machine's, then the paired machines' as last known);
 *   `POST /api/plans` → 201 `Plan` (a draft); `GET|PUT|DELETE /api/plans/{id}` (D117 follow-up: `DELETE …?stop=1`
 *   cancels a running or paused plan and stops its running item sessions first, → 200 `{ cancelled, stopped }`);
 * - `POST /api/plans/{id}/items` → 201 `{ plan, itemId }`; `PUT|DELETE /api/plans/{id}/items/{itemId}`;
 *   `POST /api/plans/{id}/items/{itemId}/retry | done | reopen` (D121) | `restart` (D139); `POST /api/plans/{id}/restart-stopped` (D139); D102, the Merge step of a ready-to-merge item:
 *   `POST /api/plans/{id}/items/{itemId}/merge | open-pr | send-back` (`{ comment }`);
 * - `POST /api/plans/{id}/edges` `{ from, to }`; `DELETE /api/plans/{id}/edges/{from}/{to}`;
 * - `POST /api/plans/{id}/start` `{ mergeMode }` (required), `…/pause`, `…/resume`, `…/cancel`;
 *   `PUT /api/plans/{id}/mode` `{ mergeMode }`, `PUT /api/plans/{id}/holds` `{ holds }`,
 *   `PUT /api/plans/{id}/tests` `{ tests: 'actions' | 'local' }`.
 *
 * The agent's (the `plan_*` MCP tools), only with the session's agent token. D159: over any plan
 * of this machine (before D159, only the plans whose source is that session; `POST` still makes a
 * plan from the agent's own session, and `GET /agent/v1/plans` without `?all=1` still lists only
 * its own); a change by an agent that is not the source adds an `agent-edit` activity line:
 * `GET /agent/v1/plans[?all=1]` (`all`: `AgentPlanSummary[]`, `plan_list`), `POST /agent/v1/plans`, `GET /agent/v1/plans/{planId}`,
 * `POST /agent/v1/plans/{planId}/items | edges | start`; D115: `POST /agent/v1/plans/{planId}/solutions`
 * `{ items: [{ item, solutions }] }` → `{ plan, set }`. D129: `PUT|DELETE /agent/v1/plans/{planId}/items/{item}`
 * (`item` an id or a key), `DELETE /agent/v1/plans/{planId}/edges/{from}/{to}`, `PUT /agent/v1/plans/{planId}/mode`:
 * the developer's `updateItem` (as the agent), `removeItem`, `removeEdge` and `setMode`. D115 follow-ups: in a plan whose repositories
 * are picked per item, `POST /agent/v1/plans` and an item added without solutions also answer
 * `solutionChoices` (the workspace's writable solutions).
 *
 * D195: `POST /agent/v1/plans` needs an interview record (or the developer's Skip interview; else 422
 * `interview-required`); `POST /agent/v1/plans/{planId}/head-dev/answers` (the plan's head dev only,
 * `plan_answer_step`), `POST /agent/v1/plans/{planId}/interview` (`plan_record_interview`); the UI's
 * `PUT /api/plans/{id}` takes `headDevRouting`, and `POST /api/plans/{id}/head-dev` starts a gone head dev again.
 *
 * D197: `GET /agent/v1/plans/{planId}` also answers `interview` and `artifacts` (`plan_status`);
 * `GET /agent/v1/plans/{planId}/items/{item}` → `{ text }` (`plan_get_item`);
 * `GET /agent/v1/plans/{planId}/artifacts/{artifactId}` → `ArtifactDetail` of the plan's own, head dev
 * or run sessions (`plan_get_artifact`, else 404); `POST /agent/v1/plans/{planId}/items/{item}/message`
 * `{ message }` → `{ step, sessionId }` (`plan_message_step`; 409 without an open run session).
 *
 * D132: always on since 2.0 (no switch; `GET /api/plans/state` answers `enabled: true`); while
 * `plans.db` is broken, every route but the state answers 503 `plans-unavailable`. Registered by `installPlans` (`install.ts`), the one hook in `app.ts`.
 */
export async function registerPlanRoutes(app: FastifyInstance, plans: PlanService, context: Pick<ApiContext, 'peers'> & Partial<Pick<ApiContext, 'artifacts'>>): Promise<void> {
  // The state (always answered: the Plans page reads it; `enabled` is always true since D132).
  app.get('/api/plans/state', async () => plans.state());

  app.get('/api/plans', async (request, reply) => {
    try {
      const own: Plan[] = await plans.list();
      return [...own, ...(request.headers[PEER_REQUEST_HEADER] !== undefined ? [] : context.peers.remotePlans())];
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.post('/api/plans', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      return reply.code(201).send(await plans.create(request.body));
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/plans/:id', async (request, reply) => {
    try {
      return await plans.get(request.params.id);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/plans/:id', async (request, reply) => {
    try {
      return await plans.update(request.params.id, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D117 follow-up: `?stop=1` cancels a running or paused plan, stops its running item sessions, then deletes (200 `PlanDeleteResult`); plain DELETE is unchanged (204).
  app.delete<{ Params: { id: string }; Querystring: { stop?: string } }>('/api/plans/:id', async (request, reply) => {
    try {
      const stop = request.query.stop === '1' || request.query.stop === 'true';
      const result = await plans.remove(request.params.id, { stop });
      if (stop) return reply.code(200).send(result);
      return reply.code(204).send();
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/plans/:id/items', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      return reply.code(201).send(await plans.addItem(request.params.id, request.body, 'developer'));
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.put<{ Params: { id: string; itemId: string } }>('/api/plans/:id/items/:itemId', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      return await plans.updateItem(request.params.id, request.params.itemId, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.delete<{ Params: { id: string; itemId: string } }>('/api/plans/:id/items/:itemId', async (request, reply) => {
    try {
      return await plans.removeItem(request.params.id, request.params.itemId);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D121: reopen a done item (a running or paused plan). D139: restart a stopped item (its run session failed).
  for (const action of ['retry', 'restart', 'done', 'reopen'] as const) {
    app.post<{ Params: { id: string; itemId: string } }>(`/api/plans/:id/items/:itemId/${action}`, async (request, reply) => {
      try {
        if (action === 'reopen') return await plans.reopenItem(request.params.id, request.params.itemId);
        if (action === 'restart') return await plans.restartItem(request.params.id, request.params.itemId);
        return action === 'retry' ? await plans.retryItem(request.params.id, request.params.itemId) : await plans.markItemDone(request.params.id, request.params.itemId);
      } catch (error) {
        return sendPlanError(reply, error);
      }
    });
  }

  // D195: start the plan's head dev again (it is gone) → `Plan`.
  app.post<{ Params: { id: string } }>('/api/plans/:id/head-dev', async (request, reply) => {
    try {
      return await plans.restartHeadDev(request.params.id);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D139: every stopped step of a plan starts again → `{ plan, restarted, waiting }`.
  app.post<{ Params: { id: string } }>('/api/plans/:id/restart-stopped', async (request, reply) => {
    try {
      return await plans.restartStopped(request.params.id);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D102: the developer's Merge step (merge locally into the target, open a PR, send it back).
  for (const action of ['merge', 'open-pr', 'send-back'] as const) {
    app.post<{ Params: { id: string; itemId: string } }>(`/api/plans/:id/items/:itemId/${action}`, async (request, reply) => {
      const { id, itemId } = request.params;
      try {
        if (action === 'merge') return await plans.mergeItem(id, itemId);
        if (action === 'open-pr') return await plans.openItemPullRequest(id, itemId);
        return await plans.sendBackItem(id, itemId, body(request));
      } catch (error) {
        return sendPlanError(reply, error);
      }
    });
  }

  app.post<{ Params: { id: string } }>('/api/plans/:id/edges', async (request, reply) => {
    try {
      return await plans.addEdge(request.params.id, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.delete<{ Params: { id: string; from: string; to: string } }>('/api/plans/:id/edges/:from/:to', async (request, reply) => {
    try {
      return await plans.removeEdge(request.params.id, request.params.from, request.params.to);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  const control = (action: Control, planId: string, payload: unknown): Promise<Plan> =>
    action === 'start' ? plans.startPlan(planId, payload) : action === 'pause' ? plans.pause(planId) : action === 'resume' ? plans.resume(planId) : plans.cancel(planId);
  for (const action of ['start', 'pause', 'resume', 'cancel'] as const) {
    app.post<{ Params: { id: string } }>(`/api/plans/:id/${action}`, async (request, reply) => {
      try {
        return await control(action, request.params.id, request.body);
      } catch (error) {
        return sendPlanError(reply, error);
      }
    });
  }

  app.put<{ Params: { id: string } }>('/api/plans/:id/mode', async (request, reply) => {
    try {
      return await plans.setMode(request.params.id, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/plans/:id/tests', async (request, reply) => {
    try {
      return await plans.setTests(request.params.id, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/plans/:id/folder', async (request, reply) => {
    try {
      return await plans.setFolder(request.params.id, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/plans/:id/holds', async (request, reply) => {
    try {
      return await plans.setHolds(request.params.id, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // ── the agent's routes (the `switchboard` MCP helper) ──────────────────

  // The helper's probe and `plan_status` without an id: this session's plans. D159: `?all=1` (`plan_list`): every plan of this machine.
  app.get<{ Querystring: { all?: string } }>('/agent/v1/plans', async (request, reply) => {
    try {
      if (request.query.all === '1') return await plans.agentList(agentSession(request));
      return await plans.listOf(agentSession(request));
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.post('/agent/v1/plans', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      // D195: the interview gate (an interview record, or the developer's Skip interview), then the plan and its head dev.
      const plan = await plans.agentCreate(agentSession(request), body(request));
      // D115 follow-ups: a plan whose agent picks each item's repositories names the workspace's solutions (the tool's answer tells the agent).
      return reply.code(201).send(plan.reposPerItem === true ? { ...plan, solutionChoices: await plans.solutionChoices(plan.id) } : plan);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.get<{ Params: { planId: string } }>('/agent/v1/plans/:planId', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      // D197 (plan_status): the interview record and the artifacts of the plan's sessions come with it.
      return { ...(await plans.get(request.params.planId)), ...(await plans.agentExtras(request.params.planId)) };
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D197 (plan_get_item): one item in full, from any session.
  app.get<{ Params: { planId: string; item: string } }>('/agent/v1/plans/:planId/items/:item', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      return await plans.itemDetail(request.params.planId, request.params.item);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D197 (plan_get_artifact): an artifact of the plan's own, head dev or run sessions, from any session.
  app.get<{ Params: { planId: string; artifactId: string } }>('/agent/v1/plans/:planId/artifacts/:artifactId', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const sessionId = await plans.artifactSession(request.params.planId, request.params.artifactId);
      if (!context.artifacts) return reply.code(503).send({ error: 'unavailable', message: 'artifacts are not available on this Switchboard' });
      const detail = await context.artifacts.detail(sessionId, request.params.artifactId.trim().replace(/^\[|\]$/g, ''));
      await context.artifacts.accessed(sessionId, detail.id, 'agent');
      return detail;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D197 (plan_message_step): a message to a step's run session; the activity names the sender.
  app.post<{ Params: { planId: string; item: string } }>('/agent/v1/plans/:planId/items/:item/message', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      return await plans.messageStep(agentSession(request), request.params.planId, request.params.item, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.post<{ Params: { planId: string } }>('/agent/v1/plans/:planId/items', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      const plan = await plans.agentPlan(agentSession(request), request.params.planId);
      await plans.agentItemCheck(agentSession(request), plan, request.body);
      const added = await plans.addItem(request.params.planId, request.body, 'agent');
      // D115 follow-ups: an item added without repositories in such a plan: the answer names the solutions to pick from.
      const item = added.plan.items.find((candidate) => candidate.id === added.itemId);
      await plans.noteAgentEdit(agentSession(request), request.params.planId, `added ${item?.key ?? `"${item?.title ?? added.itemId}"`}`);
      const waits = added.plan.reposPerItem === true && item !== undefined && item.solutions.length === 0;
      return reply.code(201).send(waits ? { ...added, solutionChoices: await plans.solutionChoices(request.params.planId) } : added);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.post<{ Params: { planId: string } }>('/agent/v1/plans/:planId/edges', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const plan = await plans.addEdge(request.params.planId, request.body);
      const edge = body(request);
      await plans.noteAgentEdit(agentSession(request), request.params.planId, `made ${String(edge['to'])} run after ${String(edge['from'])}`);
      return plan;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D115: the plan's agent picks its items' repositories (the `plan_set_solutions` tool), applied at once.
  app.post<{ Params: { planId: string } }>('/agent/v1/plans/:planId/solutions', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const answer = await plans.setSolutions(request.params.planId, request.body);
      await plans.noteAgentEdit(agentSession(request), request.params.planId, 'set the repositories of its items');
      return answer;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.post<{ Params: { planId: string } }>('/agent/v1/plans/:planId/start', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const plan = await plans.startPlan(request.params.planId, request.body);
      await plans.noteAgentEdit(agentSession(request), request.params.planId, 'started the plan');
      return plan;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D129: the agent edits items already in its plan through the developer's service methods (the same checks and refusals).
  app.put<{ Params: { planId: string; item: string } }>('/agent/v1/plans/:planId/items/:item', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const itemId = await plans.resolveItem(request.params.planId, request.params.item);
      const plan = await plans.updateItem(request.params.planId, itemId, request.body, 'agent');
      await plans.noteAgentEdit(agentSession(request), request.params.planId, `changed ${request.params.item} (${Object.keys(body(request)).filter((key) => key !== 'mode').join(', ')})`);
      return plan;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.delete<{ Params: { planId: string; item: string } }>('/agent/v1/plans/:planId/items/:item', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const plan = await plans.removeItem(request.params.planId, await plans.resolveItem(request.params.planId, request.params.item));
      await plans.noteAgentEdit(agentSession(request), request.params.planId, `removed ${request.params.item}`);
      return plan;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.delete<{ Params: { planId: string; from: string; to: string } }>('/agent/v1/plans/:planId/edges/:from/:to', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const plan = await plans.removeEdge(request.params.planId, request.params.from, request.params.to);
      await plans.noteAgentEdit(agentSession(request), request.params.planId, `${request.params.to} no longer waits for ${request.params.from}`);
      return plan;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // 2026-12-09 (plan_pause / plan_resume): the page's Pause and Resume, by any agent (D159); the activity names the agent.
  for (const action of ['pause', 'resume'] as const) {
    app.post<{ Params: { planId: string } }>(`/agent/v1/plans/:planId/${action}`, async (request, reply) => {
      try {
        const session = agentSession(request);
        await plans.agentPlan(session, request.params.planId);
        const who = (await plans.agentName(session, request.params.planId)) ?? 'an agent';
        return await (action === 'pause' ? plans.pause(request.params.planId, who) : plans.resume(request.params.planId, who));
      } catch (error) {
        return sendPlanError(reply, error);
      }
    });
  }

  // 2026-11-23 (plan_set_parallel): how many items run at once, on an existing plan; only that field, by any agent (D159).
  app.put<{ Params: { planId: string } }>('/agent/v1/plans/:planId/parallel', async (request, reply) => {
    try {
      const session = agentSession(request);
      await plans.agentPlan(session, request.params.planId);
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (body['maxConcurrency'] === undefined) return reply.code(422).send({ error: 'invalid', message: 'give maxConcurrency (1–16)' });
      const who = (await plans.agentName(session, request.params.planId)) ?? 'an agent';
      return await plans.update(request.params.planId, { maxConcurrency: body['maxConcurrency'] }, who);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // 2026-12-11 (plan_set_notes): the plan's notes (every item's brief), replaced or appended, by any agent (D159); the activity names the agent.
  app.put<{ Params: { planId: string } }>('/agent/v1/plans/:planId/notes', async (request, reply) => {
    try {
      const session = agentSession(request);
      await plans.agentPlan(session, request.params.planId);
      const who = (await plans.agentName(session, request.params.planId)) ?? 'an agent';
      return await plans.setNotes(request.params.planId, request.body, who);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D195 (plan_answer_step): the plan's head dev answers a step's held ask (403 for any other session).
  app.post<{ Params: { planId: string } }>('/agent/v1/plans/:planId/head-dev/answers', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      return await plans.answerStep(agentSession(request), request.params.planId, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  // D195 (plan_record_interview): the interview record made after the plan (a Jira import's), by any agent (D159).
  app.post<{ Params: { planId: string } }>('/agent/v1/plans/:planId/interview', { bodyLimit: TODO_BODY_MAX }, async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      return await plans.recordInterview(agentSession(request), request.params.planId, request.body);
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });

  app.put<{ Params: { planId: string } }>('/agent/v1/plans/:planId/mode', async (request, reply) => {
    try {
      await plans.agentPlan(agentSession(request), request.params.planId);
      const plan = await plans.setMode(request.params.planId, request.body);
      await plans.noteAgentEdit(agentSession(request), request.params.planId, `changed the merge mode to ${plan.mergeMode ?? 'none'}`);
      return plan;
    } catch (error) {
      return sendPlanError(reply, error);
    }
  });
}
