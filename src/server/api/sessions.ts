import type { FastifyInstance, FastifyReply } from 'fastify';
import { withoutAgents } from '../../core/session-list.ts';
import { DIFF_SCOPES, type DiffCount, type DiffScope, type DiffTargets, offeredDiffScope } from '../../core/api.ts';
import type { AttachRequest, AttachWarning, FileDiff, FreshContinueResult, FullEventAnswer, InterruptResult, StopBackgroundResult, ResumeCommand, Session, SessionCloseInput, SessionListItem, SessionDetail, SessionEvent, SessionModelInput, WorkflowAgentChat } from '../../core/api.ts';
import { MODEL_VALUE_MAX } from '../../core/model-choice.ts';
import { CLOSED_FILTERS, parseClosedFilter } from '../../core/session-close.ts';
import { ARCHIVE_PEER_LIMIT } from '../../core/session-archive.ts';
import { checkTitle } from '../../core/session-title.ts';
import { FRESH_HOOKED_REASON } from '../../core/fresh-session.ts';
import type { InstructionReloadResult } from '../../core/standing-instruction.ts';
import type { ApiContext } from '../routes.ts';
import { isPeerRequest } from './machines.ts';
import { HookError } from '../hooks/service.ts';
import { HookedContinuer } from '../hooks/continue.ts';
import { AttachmentError, NO_ATTACHMENTS, parseAttachmentIds } from '../attachments/service.ts';
import { toEvent, toSession, toSessionDetail } from '../sessions/wire.ts';
import { restoreFullEvent } from '../sessions/full-event.ts';
import { startNewSession } from '../sessions/start.ts';
import { readShareChoice, startForChoice } from '../user-profiles/everyone.ts';
import { EVERYONE_USER_PROFILE_ID } from '../../core/user-profiles.ts';
import { closeSession } from '../sessions/close.ts';
import { deleteChat, resolveLookAt, startChat } from '../chats/start.ts';
import { isCliProviderId, supports } from '../../core/cli-providers.ts';
import { outgoingCapacity } from '../cli/capacity.ts';
import path from 'node:path';
import { SessionTeleporter } from '../sessions/teleport.ts';
import { rememberModelChoice } from '../settings/models.ts';
import { AttachWarningError, ModelChoiceError, SupervisorError, type SupervisorErrorCode } from '../supervisor/supervisor.ts';
import { type PendingRoute, registerPending } from './not-implemented.ts';
// Plans (D99) hook (docs/plans-removal.md).
import { plansFollowContinuation } from '../plans/hooks.ts';
// Team (D100) hook (docs/team-removal.md): a member's saved model follows a choice made in its session header.
import { teamSessionModelChanged } from '../team/hooks.ts';

/** Session routes (contract → REST, `/api/sessions*`) not implemented yet. */
export const SESSION_ROUTES_PENDING: readonly PendingRoute[] = [];

/** HTTP status of each supervisor refusal. */
const ERROR_STATUS: Record<SupervisorErrorCode, number> = {
  'not-found': 404,
  'folder-missing': 409,
  detached: 409,
  'already-running': 409,
  'request-not-open': 409,
  closing: 503,
  'attach-warning': 409,
  'not-live': 409,
  'remote-unavailable': 409,
  // D24: the CLI refused or failed the `remote_control` request; `message` is its text, verbatim.
  'remote-failed': 502,
  // D25 (POST /api/sessions/teleport): the CLI refused the teleport, or never reported the local copy.
  'teleport-failed': 502,
  'teleport-timeout': 504,
  // D31 (PUT /api/sessions/{id}/model): a model / effort not on offer (sent as 422 `invalid` with its field); the CLI refused the change.
  'invalid-model': 422,
  'model-failed': 502,
  // D62
  'cli-unavailable': 409,
  'not-available': 409,
  switching: 409,
  'switch-failed': 502,
  // D83: a fresh session is offered once the running turn ends.
  'turn-running': 409,
  // D91: the restart with the current standing instruction failed.
  'reload-failed': 502,
  // D103: Edit / Remove of a message that no longer waits for an account with allowance.
  'not-held': 409,
  // D106
  'not-a-chat': 409,
  chat: 409,
  // D171: the CLI tab's refusals (in CLI mode already, a hooked terminal session, a moved one).
  'cli-mode': 409,
  hooked: 409,
  moved: 409,
  // D192: an account bound to another profile (422: an explicit choice); none here this profile may use.
  'bound-elsewhere': 422,
  'no-account': 409,
  // D33: closing a live / running / waiting session needs `{ confirm: true }`; a closed session takes no message, Resume or Attach.
  'close-needs-confirm': 409,
  closed: 409,
};

interface IdParams {
  readonly id: string;
}

/** Sends a supervisor refusal as `{ error: <code>, message }` (+ `reasons` for an attach warning), rethrows anything else. */
function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ModelChoiceError) {
    return reply.code(422).send({ error: 'invalid', errors: [{ field: error.field, message: error.message }] });
  }
  if (error instanceof AttachWarningError) {
    const body: AttachWarning = { error: 'attach-warning', message: error.message, reasons: error.reasons };
    return reply.code(ERROR_STATUS[error.code]).send(body);
  }
  if (error instanceof SupervisorError) {
    return reply.code(ERROR_STATUS[error.code]).send({ error: error.code, message: error.message });
  }
  throw error;
}

function notFound(reply: FastifyReply, id: string): FastifyReply {
  return reply.code(404).send({ error: 'not-found', message: `no session ${id}` });
}

/** D48 P4: what a hooked terminal session cannot do from Switchboard, and why (shown as the refusal's message). */
export const HOOKED_UNAVAILABLE: Readonly<Record<string, string>> = {
  pause: 'Pause and interrupt stay in the terminal: Switchboard never runs this session\'s process, it only follows it through its hooks.',
  resume: 'Resume stays in the terminal: Switchboard never runs this session\'s process.',
  // D50: hooks cannot interrupt a turn (Esc or Ctrl+C in the terminal can), nor stop its background tasks.
  interrupt: 'Stop stays in the terminal (Esc there): hooks cannot interrupt a turn of a process Switchboard does not run.',
  background: 'Background tasks are stopped in the terminal: hooks cannot stop them.',
  model: 'Model and effort changes stay in the terminal (/model there): hooks cannot change them.',
  remote: 'Remote Control is the terminal\'s own (/remote-control there): hooks cannot switch it.',
  detach: 'The session already runs in its terminal.',
  attach: 'Attaching would start a second process on the same conversation while the terminal holds it.',
  // D83: no handover can be asked of a terminal's own claude, and its next session is the terminal's.
  fresh: FRESH_HOOKED_REASON,
};

/** D48 P4: 409 `hooked-unavailable` for an action a hooked session does not take. */
function hookedRefusal(reply: FastifyReply, action: keyof typeof HOOKED_UNAVAILABLE): FastifyReply {
  return reply.code(409).send({ error: 'hooked-unavailable', message: HOOKED_UNAVAILABLE[action] });
}

/** D50 background: the body's `taskIds` (`undefined` = all), or `null` when the body is not `{ taskIds?: string[] }`. */
export function parseStopBackground(body: unknown): readonly string[] | undefined | null {
  if (body === undefined || body === null) return undefined;
  if (typeof body !== 'object' || Array.isArray(body)) return null;
  const taskIds = (body as { taskIds?: unknown }).taskIds;
  if (taskIds === undefined) return undefined;
  if (!Array.isArray(taskIds) || !taskIds.every((id) => typeof id === 'string' && id !== '' && id.length <= 200)) return null;
  return taskIds as string[];
}

/** `true` when the session is a hooked terminal session (D48 P4). */
async function isHooked(context: ApiContext, id: string): Promise<boolean> {
  return (await context.store.sessions.get(id))?.hooked === true;
}

/**
 * Registers the session routes (M2.1: the supervisor's layer; M4.x / M5.x add to
 * the UI side, M4.5 the diff; D22 the additive rename, `PUT /api/sessions/{id}/title`,
 * which publishes `sessionUpdated`; D24 the additive Remote toggle, `PUT
 * /api/sessions/{id}/remote`; D25 the additive `POST /api/sessions/teleport`,
 * a local copy of a remote session, {@link SessionTeleporter}; D31 the additive
 * `PUT /api/sessions/{id}/model`, the model and effort; D33 the additive
 * `POST /api/sessions/{id}/close` and `/reopen`, and `GET /api/sessions` leaving
 * closed sessions out unless `?closed=include`; D42 the additive `model` /
 * `effort` of NewSession, remembered as the last choice). Every route sits
 * behind the security guard.
 */
export async function registerSessionRoutes(app: FastifyInstance, context: ApiContext): Promise<void> {
  const { store, supervisor, providers } = context;

  // D33: closed sessions are left out unless `?closed=include` (History and the New-session name check list them);
  // D137 follow-up: `?closed=only` lists the closed (archived) ones only.
  app.get<{ Querystring: { closed?: unknown; include?: unknown } }>('/api/sessions', async (request, reply): Promise<Array<Session | SessionListItem> | FastifyReply> => {
    const closed = parseClosedFilter(request.query.closed);
    if (closed === null) {
      return reply.code(422).send({ error: 'invalid', errors: [{ field: 'closed', message: `closed must be one of ${CLOSED_FILTERS.join(', ')}` }] });
    }
    const include = request.query.include;
    if (include !== undefined && include !== 'agents') {
      return reply.code(422).send({ error: 'invalid', errors: [{ field: 'include', message: 'include must be agents' }] });
    }
    // D25: a teleport that has not reported its local session yet is not listed (a refusal deletes it again).
    let records = (await store.sessions.list(closed === 'include' ? {} : closed === 'only' ? { closed: true } : { closed: false })).filter((record) => !supervisor.isStarting(record.id));
    // D137 follow-up 2026-10-26: a paired computer reads this computer's archived sessions for its Archived list,
    // the newest ARCHIVE_PEER_LIMIT only (older ones show here only), without their agents.
    const peer = isPeerRequest(request);
    if (peer && closed === 'only') records = [...records].sort((a, b) => Date.parse(b.closedAt ?? '') - Date.parse(a.closedAt ?? '')).slice(0, ARCHIVE_PEER_LIMIT);
    const local = await Promise.all(records.map((record) => toSession(store, record, supervisor.activity(record.id))));
    if (peer && closed === 'only') return local.map(withoutAgents);
    // D48: the paired machines' open sessions follow (tagged, namespaced); a peer asking gets this machine's only.
    // D95 follow-up 2: a peer always gets the agents (a machine before it reads them from this list); the UI only with `?include=agents`.
    if (peer) return local;
    // D137 follow-up 2026-10-26: with `?closed=include` / `only` the paired computers' archived sessions follow too
    // (as last known, with their own computer's countdown / Kept reason); the open list never carries them.
    const all = closed === 'exclude' ? [...local, ...context.peers.remoteSessions()] : closed === 'only' ? [...local, ...context.peers.remoteArchived()] : [...local, ...mergeRemote(context.peers.remoteSessions(), context.peers.remoteArchived())];
    return include === 'agents' ? all : all.map(withoutAgents);
  });

  app.post('/api/sessions', async (request, reply) => {
    try {
      // Validation, worktrees (M2.2), the first-turn payload (M5.2) and the start: sessions/start.ts (shared with the M7.1 scheduler).
      // D193: `userProfileId: "everyone"` starts an agent every profile shares.
      const choice = readShareChoice(request.body, request.userProfileScope);
      if (!choice.ok) return reply.code(choice.status).send(choice.body);
      const outcome = await startForChoice(choice, () => startNewSession(context, choice.body));
      if (!outcome.ok) return reply.code(outcome.status).send(outcome.body);
      // D42: a start that names a model or effort is the developer's last choice (the form's next default).
      // Scheduled runs start through `startNewSession` too, but not here: they never change it.
      const { model, effort } = outcome.session;
      // D62: the last choice of the session's CLI (each CLI names its models differently).
      if (model !== undefined || effort !== undefined) await rememberModelChoice(store.settings, { model: model ?? null, effort: effort ?? null }, outcome.record.provider);
      return reply.code(201).send(await toSession(store, outcome.record, supervisor.activity(outcome.record.id)));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D25 (additive): continue a remote session locally: `{ remote, folder, title?, task? }` → 201 Session,
  // 422 `invalid`, 409 (folder / worktree refusals), 502 `teleport-failed` / 504 `teleport-timeout` with the CLI's text.
  const teleporter = new SessionTeleporter({ store, supervisor, worktrees: context.worktrees, folders: context.folders });
  app.post('/api/sessions/teleport', async (request, reply) => {
    const outcome = await teleporter.teleport(request.body);
    if (!outcome.ok) return reply.code(outcome.status).send(outcome.body);
    return reply.code(201).send(await toSession(store, outcome.record, supervisor.activity(outcome.record.id)));
  });

  app.get<{ Params: IdParams }>('/api/sessions/:id', async (request, reply): Promise<SessionDetail | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    // D49 ruling D49-backfill: a session from before D49 reads its meter from its transcript once, in the background.
    if (record.context === null) void supervisor.backfillContext(record.id).catch((error: unknown) => request.log.error(error));
    return toSessionDetail(store, providers, record, supervisor.activity(record.id));
  });

  // D22 (additive): rename. Only the title changes (the name, branch and worktree stay); the next spawn passes it as `--name`.
  app.put<{ Params: IdParams }>('/api/sessions/:id/title', async (request, reply): Promise<Session | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    const parsed = parseTitleInput(request.body);
    if (!parsed.ok) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'title', message: parsed.message }] });
    const updated = (await store.sessions.update(record.id, { title: parsed.title })) ?? record;
    const session = await toSession(store, updated);
    context.bus.publish('sessionUpdated', session);
    return session;
  });

  // D24 (additive): Remote Control on the session's live process. The supervisor publishes `sessionUpdated`.
  app.put<{ Params: IdParams }>('/api/sessions/:id/remote', async (request, reply): Promise<Session | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    if (record.hooked) return hookedRefusal(reply, 'remote');
    const enabled = parseRemoteInput(request.body);
    if (enabled === null) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'enabled', message: 'the body must be { enabled: true | false }' }] });
    try {
      const updated = await supervisor.setRemote(record.id, enabled);
      return await toSession(store, updated, supervisor.activity(updated.id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D62 P5 (additive): switch the session to another CLI with a handover (`{ provider }` → 202 `{ session, switchId }`
  // once the switch started; its progress is `Session.providerSwitch` on `sessionUpdated`). 422 for an unknown CLI or
  // one that cannot be chosen now (the reason); 409 `switching` / `detached` / `closed` / `not-available` (hooked).
  app.post<{ Params: IdParams }>('/api/sessions/:id/provider', async (request, reply) => {
    const body = request.body as Record<string, unknown> | null | undefined;
    const provider = body && typeof body === 'object' ? body['provider'] : undefined;
    if (!isCliProviderId(provider)) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'provider', message: 'provider must be claude, codex or opencode' }] });
    const session = await store.sessions.get(request.params.id);
    if (!session) return notFound(reply, request.params.id);
    const refusal = await context.clis.refusal(provider);
    if (refusal) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'provider', message: refusal }] });
    try {
      const capacity = await outgoingCapacity({
        provider: session.provider,
        clis: context.clis,
        supported: supervisor.cliRegistry.hasAdapter(session.provider),
        claudeUsage: await store.usage.latest(),
        providerUsage: supervisor.providerUsage(session.provider),
      });
      const started = await supervisor.switchProvider(session.id, provider, { capacity, handoverDir: path.join(context.config.dataDir, 'handovers') });
      return reply.code(202).send({ session: await toSession(store, started.record, supervisor.activity(started.record.id)), switchId: started.switchRecord.id });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D31 (additive): the model and / or effort. Live: sent to the process (`set_model`, `apply_flag_settings`); else only stored.
  // Every later spawn passes `--model` / `--effort`. The supervisor publishes `sessionUpdated`.
  app.put<{ Params: IdParams }>('/api/sessions/:id/model', async (request, reply): Promise<Session | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    if (record.hooked) return hookedRefusal(reply, 'model');
    const parsed = parseModelInput(request.body);
    if (!parsed.ok) return reply.code(422).send({ error: 'invalid', errors: parsed.errors });
    try {
      const updated = await supervisor.setModel(record.id, parsed.input);
      // Team (D100) hook: the developer's choice here is the member's too (it syncs to the paired machine).
      await teamSessionModelChanged(store, updated.id, updated.model, updated.effort);
      return await toSession(store, updated, supervisor.activity(updated.id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<{ Params: IdParams }>('/api/sessions/:id/messages', async (request, reply) => {
    const body = request.body as { text?: unknown; attachments?: unknown } | undefined;
    const text = body?.text;
    // D57: the ids of attachments uploaded to this session (`POST …/attachments`); with some, the text may be empty.
    const ids = parseAttachmentIds(body?.attachments);
    if (ids === null) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'attachments', message: 'attachments must be a list of distinct attachment ids' }] });
    if (typeof text !== 'string' || (text.trim() === '' && ids.length === 0)) {
      return reply.code(422).send({ error: 'invalid', errors: [{ field: 'text', message: 'the message must be non-empty text' }] });
    }
    try {
      const hooked = await isHooked(context, request.params.id);
      let prepared = NO_ATTACHMENTS;
      if (ids.length > 0) {
        const target = await store.sessions.get(request.params.id);
        if (!target) return notFound(reply, request.params.id);
        // D57 ruling: images and PDFs inline, other files as paths; a hooked session (hooks carry text) gets only paths.
        // D62: a CLI that takes no PDFs (Codex) gets them as paths.
        prepared = await context.attachments.prepare(await context.attachments.resolve(request.params.id, ids), { inline: !hooked, pdfs: supports(target.provider, 'pdfs') });
      }
      // D48 P4: a hooked terminal session's message waits in its mailbox for its next idle waiter.
      if (hooked) await context.hooks.sendMessage(request.params.id, text, prepared);
      else await supervisor.sendMessage(request.params.id, text.trim() === '' ? '' : text, 'user', prepared);
      // D166: the developer's message counts as having reviewed the agent's last turns.
      if (context.review) await context.review.clear(request.params.id, 'replied');
      return reply.code(202).send();
    } catch (error) {
      if (error instanceof AttachmentError) return reply.code(error.status).send(error.body());
      if (error instanceof HookError) return reply.code(error.status).send({ error: error.code, message: error.message });
      return sendError(reply, error);
    }
  });

  app.post<{ Params: IdParams }>('/api/sessions/:id/pause', async (request, reply) => {
    if (await isHooked(context, request.params.id)) return hookedRefusal(reply, 'pause');
    try {
      const record = await supervisor.pause(request.params.id);
      return await toSession(store, record, supervisor.activity(record.id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D50 (additive): Stop the current turn (the process stays alive; the session becomes idle). The reply carries the
  // outcome (`stopped` / `idle` / `timeout`) and the texts of the messages the Stop took back, for the composer.
  app.post<{ Params: IdParams }>('/api/sessions/:id/interrupt', async (request, reply): Promise<InterruptResult | FastifyReply> => {
    // D50 + D48 P4: a hooked terminal session's turn is stopped in its terminal.
    if (await isHooked(context, request.params.id)) return hookedRefusal(reply, 'interrupt');
    try {
      const result = await supervisor.interrupt(request.params.id);
      return {
        session: await toSession(store, result.record, supervisor.activity(result.record.id)),
        outcome: result.outcome,
        withdrawn: result.withdrawn,
        // D57: the withdrawn messages' attachments go back into the composer as chips.
        withdrawnAttachments: result.withdrawnAttachments,
      };
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D50 ruling (additive): stop the session's background tasks (`stop_task` per task). Body: optional `{ taskIds }`.
  app.post<{ Params: IdParams }>('/api/sessions/:id/background/stop', async (request, reply): Promise<StopBackgroundResult | FastifyReply> => {
    const taskIds = parseStopBackground(request.body);
    if (taskIds === null) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'taskIds', message: 'taskIds must be a list of task ids' }] });
    if (await isHooked(context, request.params.id)) return hookedRefusal(reply, 'background');
    try {
      const result = await supervisor.stopBackground(request.params.id, taskIds);
      return { session: await toSession(store, result.record, supervisor.activity(result.record.id)), stopped: result.stopped, failed: result.failed };
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<{ Params: IdParams }>('/api/sessions/:id/resume', async (request, reply) => {
    if (await isHooked(context, request.params.id)) return hookedRefusal(reply, 'resume');
    try {
      const record = await supervisor.resume(request.params.id);
      return await toSession(store, record, supervisor.activity(record.id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D91 (additive): give the session's process the current standing instruction → `{ outcome, session }`
  // (`restarted` idle → `--resume`, no message; `pending` after the turn; `current`; `not-running`). 409 `not-available`
  // (hooked), `detached`, `switching`, `closed`, `folder-missing`, `cli-unavailable`; 502 `reload-failed`.
  app.post<{ Params: IdParams }>('/api/sessions/:id/reload-instruction', async (request, reply): Promise<InstructionReloadResult<Session> | FastifyReply> => {
    try {
      const outcome = await supervisor.reloadInstruction(request.params.id);
      const record = await store.sessions.get(request.params.id);
      if (!record) return notFound(reply, request.params.id);
      return { outcome, session: await toSession(store, record, supervisor.activity(record.id)) };
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D83 (additive): continue the session in a fresh one (its context filled). → 202 `{ session }` once the handover turn
  // started; the rest runs on (`Session.freshContinue` on `sessionUpdated`; the new session's id arrives as `continuedTo`).
  // 409 `hooked-unavailable` (a hooked terminal session), `turn-running` (a turn runs), `switching`, `closed`, `detached`.
  app.post<{ Params: IdParams }>('/api/sessions/:id/fresh', async (request, reply): Promise<FreshContinueResult | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    if (record.hooked) return hookedRefusal(reply, 'fresh');
    try {
      const started = await supervisor.continueFresh(record.id, {
        onStarted: async (from, to) => {
          // The old session's todo list (ids and states kept) and its worktrees become the fresh session's.
          await context.todos.moveAll(from.id, to.id);
          // D94: so do its Switchboard loops (they fire in the fresh session from then on).
          await context.loops.moveAll(from.id, to.id);
          await context.worktrees.assign(await store.worktrees.list({ sessionId: from.id }), to.id);
          // Plans (D99) hook: the plans whose source it was, and the items it ran, follow it (a no-op while Plans is off; docs/plans-removal.md).
          await plansFollowContinuation(store, from.id, to.id);
        },
        beforeClosePublish: (id) => context.questions.closeSession(id),
      });
      void started.done.then((outcome) => {
        if (!outcome.ok) request.log.warn({ sessionId: record.id, reason: outcome.reason }, 'fresh session failed');
      });
      return reply.code(202).send({ session: await toSession(store, started.record, supervisor.activity(started.record.id)) });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D33 (additive): close. `{ confirm: true }` is needed when the process is live or the session runs or waits (else 409
  // `close-needs-confirm`); the stop is Pause's, then its waiting questions and permission requests close ("session closed").
  app.post<{ Params: IdParams }>('/api/sessions/:id/close', async (request, reply): Promise<Session | FastifyReply> => {
    const confirm = parseCloseInput(request.body);
    if (confirm === null) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'confirm', message: 'the body must be empty or { confirm: true | false }' }] });
    try {
      // D48 P4: closing a hooked terminal session unhooks it (the terminal keeps running; its held hook calls get no decision).
      const record = await closeSession(context, request.params.id, confirm);
      return await toSession(store, record, supervisor.activity(record.id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D33 (additive): reopen. Only `closedAt` is cleared: no process starts; the next message resumes the session.
  app.post<{ Params: IdParams }>('/api/sessions/:id/reopen', async (request, reply): Promise<Session | FastifyReply> => {
    try {
      const record = await supervisor.reopen(request.params.id);
      return await toSession(store, record, supervisor.activity(record.id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D72 (additive): Continue in Switchboard: a hooked terminal session becomes a Switchboard-run session in place
  // (`{ confirmStopTerminal? }` → the Session; 409 `not-hooked` / `closed` / `folder-missing` / `terminal-unknown`,
  // 409 `terminal-running` with its pid until the stop is confirmed; 502 `stop-failed` / `agents-unavailable`).
  const continuer = new HookedContinuer({ store, bus: context.bus, hooks: context.hooks, supervisor });
  app.post<{ Params: IdParams }>('/api/sessions/:id/continue-in-switchboard', async (request, reply): Promise<Session | FastifyReply> => {
    const outcome = await continuer.continue(request.params.id, request.body);
    if (!outcome.ok) return reply.code(outcome.status).send(outcome.body);
    return outcome.session;
  });
  // D72 (additive): Resend of a message marked not sent (handed to a terminal that ended first) → 202;
  // 404 `not-found`, 409 `not-resendable` / `hooked-unavailable` / the supervisor's refusals.
  app.post<{ Params: IdParams & { eventId: string } }>('/api/sessions/:id/events/:eventId/resend', async (request, reply) => {
    const outcome = await continuer.resend(request.params.id, request.params.eventId);
    if (!outcome.ok) return reply.code(outcome.status).send(outcome.body);
    return reply.code(202).send();
  });

  // D103 (additive): Edit / Remove of a message held for an account with allowance (`queued: "credits"`) → { text, attachments };
  // it gets `withdrawn` and never goes out. 404 `not-found`, 409 `not-held` (sent or withdrawn already).
  app.post<{ Params: IdParams & { eventId: string } }>('/api/sessions/:id/events/:eventId/withdraw', async (request, reply) => {
    try {
      return await supervisor.withdrawHeld(request.params.id, Number(request.params.eventId));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<{ Params: IdParams }>('/api/sessions/:id/detach', async (request, reply): Promise<ResumeCommand | FastifyReply> => {
    if (await isHooked(context, request.params.id)) return hookedRefusal(reply, 'detach');
    try {
      return await supervisor.detach(request.params.id);
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // M4.1: `{ confirm: true }` (optional body) attaches despite the terminal warning; without it a warning is a 409 `attach-warning`.
  app.post<{ Params: IdParams }>('/api/sessions/:id/attach', async (request, reply): Promise<ResumeCommand | FastifyReply> => {
    const body = request.body as AttachRequest | null | undefined;
    const confirm = typeof body === 'object' && body !== null && body.confirm === true;
    if (await isHooked(context, request.params.id)) return hookedRefusal(reply, 'attach');
    try {
      return await supervisor.attach(request.params.id, { confirm });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // D95 (additive, `docs/performance.md` → *Paged events*): `?limit=` the newest n (oldest first), `?before=<eventId>` older
  // than that event, `?agent=<agentId>` that agent's events and its starting call; without them every event, as before.
  // D97 (additive, `docs/search.md` → *Opening a result*): `?around=<eventId>` a page of `limit` (default 1000) centred on
  // that event; `?after=<eventId>` (with `limit`: the oldest n) newer than that event.
  app.get<{ Params: IdParams; Querystring: { since?: string; limit?: string; before?: string; after?: string; around?: string; agent?: string } }>(
    '/api/sessions/:id/events',
    async (request, reply): Promise<SessionEvent[] | FastifyReply> => {
      const record = await store.sessions.get(request.params.id);
      if (!record) return notFound(reply, request.params.id);
      const { since, limit, before, after, around, agent } = request.query;
      const eventOf = async (field: string, value: string): Promise<{ ts: string; id: number } | FastifyReply> => {
        const anchor = /^[1-9][0-9]{0,15}$/.test(value) ? await store.events.get(Number(value)) : null;
        if (!anchor || anchor.sessionId !== record.id) {
          return reply.code(422).send({ error: 'invalid', errors: [{ field, message: `${field} must be an event of this session` }] });
        }
        return anchor;
      };
      if (since !== undefined && Number.isNaN(Date.parse(since))) {
        return reply.code(422).send({ error: 'invalid', errors: [{ field: 'since', message: 'since must be an ISO timestamp' }] });
      }
      if (limit !== undefined && !/^[1-9][0-9]{0,5}$/.test(limit)) {
        return reply.code(422).send({ error: 'invalid', errors: [{ field: 'limit', message: 'limit must be a whole number from 1 to 999999' }] });
      }
      let cursor: { ts: string; id: number } | undefined;
      if (before !== undefined) {
        const anchor = /^[1-9][0-9]{0,15}$/.test(before) ? await store.events.get(Number(before)) : null;
        if (!anchor || anchor.sessionId !== record.id) {
          return reply.code(422).send({ error: 'invalid', errors: [{ field: 'before', message: 'before must be an event of this session' }] });
        }
        cursor = { ts: anchor.ts, id: anchor.id };
      }
      if (around !== undefined) {
        if (before !== undefined || after !== undefined || agent !== undefined || since !== undefined) {
          return reply.code(422).send({ error: 'invalid', errors: [{ field: 'around', message: 'around takes only limit' }] });
        }
        const anchor = /^[1-9][0-9]{0,15}$/.test(around) ? await store.events.get(Number(around)) : null;
        if (!anchor || anchor.sessionId !== record.id) {
          return reply.code(422).send({ error: 'invalid', errors: [{ field: 'around', message: 'around must be an event of this session' }] });
        }
        return (await store.events.around(record.id, anchor, limit === undefined ? 1000 : Number(limit))).map(toEvent);
      }
      let newer: { ts: string; id: number } | undefined;
      if (after !== undefined) {
        const anchor = await eventOf('after', after);
        if (!('ts' in anchor)) return anchor;
        newer = { ts: anchor.ts, id: anchor.id };
      }
      let owner: { id: string; toolUseId: string | null } | undefined;
      if (agent !== undefined) {
        const found = await store.agents.get(agent);
        if (!found || found.sessionId !== record.id) return [];
        owner = { id: found.id, toolUseId: found.toolUseId };
      }
      const events = await store.events.page(record.id, {
        ...(since === undefined ? {} : { sinceTs: new Date(since).toISOString() }),
        ...(limit === undefined ? {} : { limit: Number(limit) }),
        ...(cursor ? { before: cursor } : {}),
        ...(newer ? { after: newer } : {}),
        ...(owner ? { agent: owner } : {}),
      });
      return events.map(toEvent);
    },
  );

  // Fix · long messages: a cut event with its whole text from the session's CLI transcript (message text is written back).
  app.get<{ Params: IdParams & { eventId: string } }>(
    '/api/sessions/:id/events/:eventId/full',
    async (request, reply): Promise<FullEventAnswer | FastifyReply> => {
      const eventId = /^[1-9][0-9]{0,15}$/.test(request.params.eventId) ? Number(request.params.eventId) : Number.NaN;
      const answer = await restoreFullEvent(
        {
          store,
          findTranscript: (claudeSessionId) => supervisor.findTranscript(claudeSessionId),
          publish: (event) => context.bus.publish('event', { sessionId: event.sessionId, event: toEvent(event) }),
        },
        request.params.id,
        eventId,
      );
      if ('status' in answer) return reply.code(answer.status).send({ error: answer.error, message: answer.message });
      return answer;
    },
  );

  // D51: a Workflow agent's conversation, read from its transcript under the CLI's folder of this session.
  app.get<{ Params: IdParams & { agentId: string } }>(
    '/api/sessions/:id/workflow-agents/:agentId/chat',
    async (request, reply): Promise<WorkflowAgentChat | FastifyReply> => {
      const record = await store.sessions.get(request.params.id);
      if (!record) return notFound(reply, request.params.id);
      const chat = await supervisor.workflowChat(record, request.params.agentId);
      if (!chat) return reply.code(404).send({ error: 'not-found', message: `no workflow agent ${request.params.agentId} with a transcript in session ${request.params.id}` });
      return chat;
    },
  );

  // M4.5 · gap #10: the session's changed files (`providers.diff`: the WorktreeManager, or the demo's), `?file=` narrows to one path;
  // D90: `?scope=head|branch|repo` picks which changes (default `head`: since the last commit, in place only the session's own files).
  app.get<{ Params: IdParams; Querystring: { file?: unknown; scope?: unknown } }>(
    '/api/sessions/:id/diff',
    async (request, reply): Promise<FileDiff[] | FastifyReply> => {
      const record = await store.sessions.get(request.params.id);
      if (!record) return notFound(reply, request.params.id);
      const file = request.query.file;
      if (file !== undefined && !isDiffFilePath(file)) {
        return reply.code(422).send({ error: 'invalid', errors: [{ field: 'file', message: 'file must be one relative path inside a solution' }] });
      }
      const scope = request.query.scope ?? 'head';
      if (!isDiffScope(scope)) {
        return reply.code(422).send({ error: 'invalid', errors: [{ field: 'scope', message: `scope must be one of ${DIFF_SCOPES.join(', ')}` }] });
      }
      if (!providers.diff) return [];
      return providers.diff.diff(record.id, file, scope);
    },
  );

  // D90: the working trees the diff reads (the Diff tab's views and header line).
  app.get<{ Params: IdParams }>('/api/sessions/:id/diff/targets', async (request, reply): Promise<DiffTargets | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    if (!providers.diff?.targets) return { worktrees: [], inPlace: [] };
    return providers.diff.targets(record.id);
  });

  // D152: which repos the session works in (its history: worktrees, solutions, the repos of the files it edited, its cwd's), with their paths.
  app.get<{ Params: IdParams }>('/api/sessions/:id/works-in', async (request, reply) => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    if (!providers.diff?.worksIn) return { repos: [] };
    return providers.diff.worksIn(record.id);
  });

  // D90 ruling: the session tab's "Diff · n": the file count of the view the Diff tab shows (`?scope=`, default `head`), without patches.
  app.get<{ Params: IdParams; Querystring: { scope?: unknown } }>('/api/sessions/:id/diff/count', async (request, reply): Promise<DiffCount | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    const scope = request.query.scope ?? 'head';
    if (!isDiffScope(scope)) {
      return reply.code(422).send({ error: 'invalid', errors: [{ field: 'scope', message: `scope must be one of ${DIFF_SCOPES.join(', ')}` }] });
    }
    if (!providers.diff) return { scope: 'head', files: 0 };
    if (providers.diff.count) return providers.diff.count(record.id, scope);
    // A provider without a count (the demo's): its targets decide the view, its diff the number.
    const targets = providers.diff.targets ? await providers.diff.targets(record.id) : { worktrees: [], inPlace: [] };
    const shown = offeredDiffScope(scope, targets);
    return { scope: shown, files: (await providers.diff.diff(record.id, undefined, shown)).length };
  });

  // ── D106 · chats (contract → *Chats (D106)*, docs/chats.md) ──────────────

  // Start a chat: `{ message, attachments?, provider?, profileId?, model?, effort?, lookAt? }` → 201 Session (`kind: 'chat'`).
  app.post('/api/chats', async (request, reply) => {
    try {
      // D193: `userProfileId: "everyone"` starts a conversation every profile shares.
      const choice = readShareChoice(request.body, request.userProfileScope);
      if (!choice.ok) return reply.code(choice.status).send(choice.body);
      const outcome = await startForChoice(choice, () => startChat({ ...context, dataDir: context.config.dataDir }, choice.body));
      if (!outcome.ok) return reply.code(outcome.status).send(outcome.body);
      // D42: like a session's start, a named model / effort is the form's next default for that CLI.
      if (outcome.named) await rememberModelChoice(store.settings, { model: outcome.model, effort: outcome.effort }, outcome.record.provider);
      return reply.code(201).send(await toSession(store, outcome.record, supervisor.activity(outcome.record.id)));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // The folders a chat may read: `{ lookAt: string[] }` → the Session; its process restarts to read them (idle now, busy after its turn).
  app.put<{ Params: IdParams }>('/api/chats/:id/look-at', async (request, reply): Promise<Session | FastifyReply> => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    const body = request.body;
    const lookAt = await resolveLookAt(typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>)['lookAt'] ?? [] : undefined, 'lookAt', (dir) => context.folders.isHiddenPath(dir));
    if (!lookAt.ok) return reply.code(lookAt.status).send(lookAt.body);
    try {
      const updated = await supervisor.setLookAt(record.id, lookAt.paths);
      return await toSession(store, updated, supervisor.activity(updated.id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  // Delete a chat: it is closed first (its process stops; `{ confirm: true }` while it runs or waits), then its record,
  // its scratch folder, attachments and exports go. 204; 409 `not-a-chat` for a session (sessions go through Clean-up).
  app.delete<{ Params: IdParams }>('/api/chats/:id', async (request, reply) => {
    const record = await store.sessions.get(request.params.id);
    if (!record) return notFound(reply, request.params.id);
    if (record.kind !== 'chat') return reply.code(409).send({ error: 'not-a-chat', message: 'only a chat is deleted here: a session goes through Clean-up' });
    // D193 review: a conversation every profile shares is deleted for good by an admin only (archiving stays open to all).
    if (record.userProfileId === EVERYONE_USER_PROFILE_ID && context.userProfiles && !(await context.userProfiles.isAdmin(request.userProfileScope))) {
      return reply.code(403).send({ error: 'admin-only', message: 'Every profile shares this conversation: only an admin can delete it for good. Archive it instead.' });
    }
    const confirm = parseCloseInput(request.body);
    if (confirm === null) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'confirm', message: 'the body must be empty or { confirm: true | false }' }] });
    try {
      if (record.closedAt === null) await supervisor.close(record.id, { confirm, beforePublish: (id) => context.questions.closeSession(id) });
      await deleteChat(store, context.config.dataDir, record.id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, error);
    }
  });

  registerPending(app, SESSION_ROUTES_PENDING);
}

/**
 * The body of `PUT /api/sessions/{id}/title` (D22, `SessionTitleInput`):
 * `{ title }` where a `null`, empty or blank title clears it (`title: null`: the
 * name is shown again) and any other text must be 1–80 characters once trimmed
 * (the create path's rule, `checkTitle`). A body without a `title` field is refused.
 */
export function parseTitleInput(body: unknown): { readonly ok: true; readonly title: string | null } | { readonly ok: false; readonly message: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || !('title' in body)) {
    return { ok: false, message: 'the body must be { title }: text, or null to clear it' };
  }
  const raw = (body as { title?: unknown }).title;
  if (raw === null || (typeof raw === 'string' && raw.trim() === '')) return { ok: true, title: null };
  const check = checkTitle(raw);
  return check.ok ? { ok: true, title: check.title } : { ok: false, message: check.message };
}

/**
 * The body of `POST /api/sessions/{id}/close` (D33, `SessionCloseInput`): none (or
 * `null`) or `{}` = no confirm, `{ confirm: boolean }` = that; anything else `null`.
 */
export function parseCloseInput(body: unknown): boolean | null {
  if (body === undefined || body === null) return false;
  if (typeof body !== 'object' || Array.isArray(body)) return null;
  const confirm = (body as SessionCloseInput & Record<string, unknown>).confirm;
  if (confirm === undefined) return false;
  return typeof confirm === 'boolean' ? confirm : null;
}

/** The body of `PUT /api/sessions/{id}/remote` (D24, `SessionRemoteInput`): `{ enabled: boolean }`, else `null`. */
export function parseRemoteInput(body: unknown): boolean | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const enabled = (body as { enabled?: unknown }).enabled;
  return typeof enabled === 'boolean' ? enabled : null;
}

/** A field of a refused body (`422 { error: "invalid", errors }`). */
export interface FieldError {
  readonly field: string;
  readonly message: string;
}

/**
 * The body of `PUT /api/sessions/{id}/model` (D31, `SessionModelInput`): an object
 * with `model` and / or `effort`, each text (at most {@link MODEL_VALUE_MAX}
 * characters) or `null`. A field left out keeps its stored value; a body with
 * neither is refused. Whether the values are on offer is the supervisor's check
 * (`checkModelChoice`).
 */
export function parseModelInput(body: unknown): { readonly ok: true; readonly input: SessionModelInput } | { readonly ok: false; readonly errors: FieldError[] } {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || (!('model' in body) && !('effort' in body))) {
    return { ok: false, errors: [{ field: 'model', message: 'the body must be { model?, effort? }: text, or null for the CLI default' }] };
  }
  const errors: FieldError[] = [];
  const input: { model?: string | null; effort?: string | null } = {};
  for (const field of ['model', 'effort'] as const) {
    if (!(field in body)) continue;
    const value = (body as Record<string, unknown>)[field];
    if (value === null || (typeof value === 'string' && value.length <= MODEL_VALUE_MAX)) input[field] = value;
    else errors.push({ field, message: `${field} must be text of at most ${MODEL_VALUE_MAX} characters, or null for the CLI default` });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, input };
}

/** D90: `?scope=` of the diff route (one of {@link DIFF_SCOPES}). */
export function isDiffScope(value: unknown): value is DiffScope {
  return typeof value === 'string' && (DIFF_SCOPES as readonly string[]).includes(value);
}

/**
 * `?file=` of the diff route: one non-empty, solution-relative path (no absolute
 * path, drive letter, `..` segment or NUL), as `FileDiff.path` names it.
 */
export function isDiffFilePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) return false;
  if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) return false;
  return !value.split(/[\\/]/).includes('..');
}

/** D137 follow-up 2026-10-26: a peer's open sessions, then its archived ones not also listed as open (an update in between wins as open). */
function mergeRemote(open: readonly Session[], archived: readonly SessionListItem[]): Array<Session | SessionListItem> {
  const ids = new Set(open.map((session) => session.id));
  return [...open, ...archived.filter((session) => !ids.has(session.id))];
}
