import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AccountsOverview, Session } from '../../core/api.ts';
import { CLI_PROVIDERS, isCliProviderId } from '../../core/cli-providers.ts';
import { peerOnlyAccounts } from '../../core/shared-accounts.ts';
import { PEER_REQUEST_HEADER } from '../peers/service.ts';
import { AccountError } from '../accounts/service.ts';
import type { ApiContext } from '../routes.ts';
import { toSession } from '../sessions/wire.ts';
import { SupervisorError } from '../supervisor/supervisor.ts';

function refuse(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof AccountError) {
    if (error.status === 422) return reply.code(422).send({ error: 'invalid', errors: [{ field: error.field ?? 'body', message: error.message }] });
    return reply.code(error.status).send({ error: error.code, message: error.message });
  }
  throw error;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * D63 routes (`docs/accounts.md`, `docs/handoff/contracts/local-api.md` → *CLI accounts (D63)*):
 * - `GET /api/accounts[?refresh=1]` → {@link AccountsOverview}: the profiles (status from each CLI's own status command) and the rules;
 * - `PUT /api/accounts/settings` (partial) → the settings;
 * - D138: `POST /api/accounts/choice/preview { cli, profileId, planId? }` → the confirm's counts; `PUT /api/accounts/choice { cli, profileId, move? }` → the overall choice, moving the live sessions;
 * - `POST /api/accounts/profiles { cli, name, shareSettings? }` → 201 profile; `PUT|DELETE /api/accounts/profiles/{id}`; `PUT /api/accounts/order { cli, order }`;
 * - `POST /api/accounts/profiles/{id}/check | sync-settings | signin | signout`; `GET|DELETE /api/accounts/signin/{id}`, `POST …/paste`;
 * - `POST /api/sessions/{id}/account { profileId }` (the Switch account action) and `PUT /api/sessions/{id}/profile-pin { pinned }`.
 * - D192: `PUT /api/accounts/profiles/{id}/profile { userProfileId | null }` binds an account to a profile (admins only, 403 `admin-only` otherwise);
 *   another profile's accounts are left out of the lists and refused (403 `bound-elsewhere`) unless the request's profile is an admin.
 */
export async function registerAccountRoutes(app: FastifyInstance, context: ApiContext): Promise<void> {
  const { accounts, signIn, store, supervisor } = context;
  const sharedAccounts = context.sharedAccounts ?? null;
  const userProfiles = context.userProfiles ?? null;

  // D192: who asks (the request's profile, and whether it is an admin: an admin sees and changes every account).
  const viewerOf = async (request: FastifyRequest): Promise<{ readonly profile: string | null; readonly admin: boolean }> => {
    const scope = request.userProfileScope as string | null | undefined;
    const profile = typeof scope === 'string' && scope !== '*' ? scope : null;
    return { profile, admin: userProfiles ? await userProfiles.isAdmin(scope) : true };
  };
  /**
   * D192: another profile's account is refused (403) unless the request's profile is an admin; answers
   * whether it refused (a boolean: a Fastify reply is thenable, so awaiting one would not answer it).
   */
  const guard = async (request: FastifyRequest, reply: FastifyReply, accountId: string): Promise<boolean> => {
    const viewer = await viewerOf(request);
    if (viewer.admin) return false;
    const owner = await accounts.ownerOf(accountId);
    if (owner === null || owner === viewer.profile) return false;
    void reply.code(403).send({ error: 'bound-elsewhere', message: 'This account belongs to another profile: only that profile (or an admin) can use or change it.' });
    return true;
  };
  /** D192: an account the request's profile may not see is refused as a choice (overall or a Project's). */
  const guardChoice = async (request: FastifyRequest, reply: FastifyReply, accountId: string | null): Promise<boolean> => (accountId ? guard(request, reply, accountId) : false);

  // D98: this machine's accounts merged with the same ones on the paired machines, plus theirs that are not here;
  // a paired machine's request gets this machine's own facts only (it merges them itself; no chains).
  const overview = async (refresh: boolean, fromPeer = false, viewer?: { readonly profile: string | null; readonly admin: boolean }): Promise<AccountsOverview> => {
    const profiles = await accounts.list({ refresh, ...(fromPeer ? { local: true } : {}), ...(viewer ? { viewer } : {}) });
    const settings = await accounts.settings();
    // D142: this machine's own fact, so also in the answer to a paired machine (its Machine picker shows it).
    const hintViews = (await context.accountHint?.views().catch(() => [])) ?? [];
    const hints = hintViews.length > 0 ? { hints: hintViews } : {};
    const shared = fromPeer ? null : accounts.shared;
    if (!shared) return { profiles, settings, ...hints };
    const peers = await shared.peers();
    const now = Date.now();
    const all = CLI_PROVIDERS.flatMap((cli) => peerOnlyAccounts(peers, cli, new Set(profiles.filter((p) => p.cli === cli && p.identity).map((p) => p.identity as string)), now));
    // D192: a paired computer's account bound to another profile (by identity, or bound on its machine) is that profile's to see.
    const others = [];
    for (const other of all) {
      const owner = await accounts.peerOnlyOwner(other);
      if (!viewer || viewer.admin || owner === null || owner === viewer.profile) others.push(other);
    }
    return { profiles, settings, ...(others.length > 0 ? { others } : {}), ...hints };
  };

  app.get<{ Querystring: { refresh?: string } }>('/api/accounts', async (request) => overview(request.query.refresh === '1', request.headers[PEER_REQUEST_HEADER] !== undefined, await viewerOf(request)));

  // D98 (`docs/accounts.md` → *Shared across paired machines*): the exchange of a paired machine (its accounts and
  // shared names / order in, this machine's out). Without the peer header (this machine's own UI) it only answers.
  app.post('/api/accounts/shared', async (request, reply) => {
    const shared = sharedAccounts;
    if (!shared) return reply.code(404).send({ error: 'not-found', message: 'accounts are not shared in this Switchboard' });
    const from = request.headers[PEER_REQUEST_HEADER];
    // D192 review: the exchange is the paired computers' only (it lists every account here, bound ones too).
    if (typeof from !== 'string' || from === '') return reply.code(403).send({ error: 'peer-only', message: 'the accounts exchange is for paired computers' });
    const machine = (await context.peers.machines()).find((m) => m.id === from);
    if (!(await shared.receive(from, machine?.name ?? from, request.body))) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'body', message: 'not a shared-accounts message' }] });
    return shared.message();
  });

  app.put('/api/accounts/settings', async (request, reply) => {
    const asked = record(record(request.body)['choice']);
    for (const id of Object.values(asked)) if (typeof id === 'string' && id !== '' && (await guardChoice(request, reply, id))) return reply;
    try {
      return await accounts.setSettings(request.body);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // D138 (`docs/accounts.md` → *Choosing the account*): the overall choice per CLI, and the confirm's counts first.
  const choice = context.accountChoice ?? null;
  const choiceInput = (body: Record<string, unknown>): { cli: 'claude' | 'codex' | 'opencode'; profileId: string | null } | string => {
    if (!isCliProviderId(body['cli'])) return 'cli must be claude, codex or opencode';
    const id = body['profileId'];
    if (id !== null && id !== undefined && id !== '' && typeof id !== 'string') return 'profileId is an account id, or null for Automatic';
    return { cli: body['cli'], profileId: typeof id === 'string' && id !== '' ? id : null };
  };
  app.post('/api/accounts/choice/preview', async (request, reply) => {
    if (!choice) return reply.code(404).send({ error: 'not-found', message: 'the account choice is not set up in this Switchboard' });
    const body = record(request.body);
    const input = choiceInput(body);
    if (typeof input === 'string') return reply.code(422).send({ error: 'invalid', errors: [{ field: 'cli', message: input }] });
    // D192 review: another profile's account is not previewed either (403, as choosing it).
    if (await guardChoice(request, reply, input.profileId)) return reply;
    const planId = typeof body['planId'] === 'string' && body['planId'] !== '' ? body['planId'] : null;
    try {
      return await choice.preview({ ...input, planId });
    } catch (error) {
      return refuse(reply, error);
    }
  });
  app.put('/api/accounts/choice', async (request, reply) => {
    if (!choice) return reply.code(404).send({ error: 'not-found', message: 'the account choice is not set up in this Switchboard' });
    const body = record(request.body);
    const input = choiceInput(body);
    if (typeof input === 'string') return reply.code(422).send({ error: 'invalid', errors: [{ field: 'cli', message: input }] });
    if (await guardChoice(request, reply, input.profileId)) return reply;
    try {
      return await choice.setOverall(input.cli, input.profileId, { move: body['move'] !== false });
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post('/api/accounts/profiles', async (request, reply) => {
    const body = record(request.body);
    if (!isCliProviderId(body['cli'])) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'cli', message: 'cli must be claude, codex or opencode' }] });
    // D192: Settings › Profiles' Add account binds the new account to that profile: an admin's action only (the ruling).
    const bindTo = typeof body['userProfileId'] === 'string' && body['userProfileId'] !== '' ? body['userProfileId'] : null;
    try {
      if (bindTo !== null && userProfiles) await userProfiles.authorizeAccountBinding(request.userProfileScope, bindTo);
    } catch (error) {
      const e = error as { status?: number; code?: string; message?: string };
      return reply.code(e.status ?? 500).send({ error: e.code ?? 'error', message: e.message ?? String(error) });
    }
    try {
      const created = await accounts.create({ cli: body['cli'], name: body['name'], ...(typeof body['shareSettings'] === 'boolean' ? { shareSettings: body['shareSettings'] } : {}) });
      if (bindTo !== null) await accounts.bind(created.id, bindTo);
      return reply.code(201).send((await accounts.list({ check: false })).find((p) => p.id === created.id));
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>('/api/accounts/profiles/:id', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      const body = record(request.body);
      await accounts.update(request.params.id, { name: body['name'], enabled: body['enabled'], shareSettings: body['shareSettings'] });
      return (await accounts.list({ check: false })).find((p) => p.id === request.params.id);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.delete<{ Params: { id: string }; Querystring: { removeFiles?: string } }>('/api/accounts/profiles/:id', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      await accounts.remove(request.params.id, { removeFiles: request.query.removeFiles === '1', live: (profileId) => supervisor.liveSessions().some((s) => s.profileId === profileId) });
      return reply.code(204).send();
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.put('/api/accounts/order', async (request, reply) => {
    const body = record(request.body);
    if (!isCliProviderId(body['cli'])) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'cli', message: 'cli must be claude, codex or opencode' }] });
    try {
      // D192: a profile that is not an admin sends only the accounts it sees: the others keep their places.
      const viewer = await viewerOf(request);
      let order = body['order'];
      if (!viewer.admin && Array.isArray(order)) {
        const owners = await accounts.owners();
        const all = (await store.profiles.list(body['cli'])).map((p) => p.id);
        const hidden = new Set(all.filter((id) => { const owner = owners.get(id) ?? null; return owner !== null && owner !== viewer.profile; }));
        if ((order as unknown[]).some((id) => typeof id === 'string' && hidden.has(id))) return reply.code(403).send({ error: 'bound-elsewhere', message: 'This account belongs to another profile.' });
        const given = [...(order as unknown[])];
        order = all.map((id) => (hidden.has(id) ? id : given.shift())).concat(given);
      }
      await accounts.reorder(body['cli'], order);
      return overview(false, false, viewer);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/accounts/profiles/:id/check', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      await accounts.check(request.params.id, { refresh: true });
      return (await accounts.list({ check: false })).find((p) => p.id === request.params.id);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/accounts/profiles/:id/sync-settings', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      return await accounts.syncShared(request.params.id);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/accounts/profiles/:id/signin', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    const body = record(request.body);
    const text = (name: string): string | undefined => (typeof body[name] === 'string' && (body[name] as string).trim() !== '' ? (body[name] as string).trim() : undefined);
    try {
      return await signIn.start(request.params.id, {
        ...(text('email') ? { email: text('email') as string } : {}),
        ...(body['deviceCode'] === true ? { deviceCode: true } : {}),
        ...(text('provider') ? { provider: text('provider') as string } : {}),
        ...(typeof body['apiKey'] === 'string' && body['apiKey'] !== '' ? { apiKey: body['apiKey'] } : {}),
      });
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/accounts/profiles/:id/signout', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      const result = await signIn.signOut(request.params.id);
      return { ...result, profile: (await accounts.list({ check: true })).find((p) => p.id === request.params.id) };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/accounts/signin/:id', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      return signIn.get(request.params.id);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/accounts/signin/:id/paste', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      return await signIn.paste(request.params.id, record(request.body)['value']);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/accounts/signin/:id', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    try {
      return await signIn.cancel(request.params.id);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // D192: binds an account to a profile (`userProfileId`: a profile id, or null for Everyone). The developer's ruling
  // (2026-12-08): only an admin binds or unbinds (403 `admin-only` for any other profile; phones never reach it).
  app.put<{ Params: { id: string } }>('/api/accounts/profiles/:id/profile', async (request, reply) => {
    if (await guard(request, reply, request.params.id)) return reply;
    const body = record(request.body);
    const raw = body['userProfileId'];
    if (raw !== null && (typeof raw !== 'string' || raw === '')) return reply.code(422).send({ error: 'invalid', errors: [{ field: 'userProfileId', message: 'userProfileId is a profile id, or null for Everyone' }] });
    const to = raw as string | null;
    try {
      // D192 (the developer's ruling): only an admin binds or unbinds, whichever way.
      if (userProfiles) await userProfiles.authorizeAccountBinding(request.userProfileScope, to);
    } catch (error) {
      const e = error as { status?: number; code?: string; message?: string };
      return reply.code(e.status ?? 500).send({ error: e.code ?? 'error', message: e.message ?? String(error) });
    }
    try {
      await accounts.bind(request.params.id, to);
      return (await accounts.list({ check: false })).find((p) => p.id === request.params.id);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // The session's account: the header's Switch account action (202 once the switch ran; it answers when it is over) and the pin.
  app.post<{ Params: { id: string } }>('/api/sessions/:id/account', async (request, reply): Promise<Session | FastifyReply> => {
    const profileId = record(request.body)['profileId'];
    if (typeof profileId !== 'string' || profileId === '') return reply.code(422).send({ error: 'invalid', errors: [{ field: 'profileId', message: 'profileId must be a profile id' }] });
    const session = await store.sessions.get(request.params.id);
    if (!session) return reply.code(404).send({ error: 'not-found', message: `no session ${request.params.id}` });
    try {
      const updated = await supervisor.switchAccount(session.id, profileId, { reason: 'switched by you', handoverDir: path.join(context.config.dataDir, 'handovers') });
      return await toSession(store, updated, supervisor.activity(updated.id));
    } catch (error) {
      if (error instanceof SupervisorError) {
        const status = error.code === 'not-found' ? 404 : error.code === 'switch-failed' ? 502 : error.code === 'closing' ? 503 : error.code === 'bound-elsewhere' ? 422 : 409;
        return reply.code(status).send({ error: error.code, message: error.message });
      }
      throw error;
    }
  });

  app.put<{ Params: { id: string } }>('/api/sessions/:id/profile-pin', async (request, reply): Promise<Session | FastifyReply> => {
    const pinned = record(request.body)['pinned'];
    if (typeof pinned !== 'boolean') return reply.code(422).send({ error: 'invalid', errors: [{ field: 'pinned', message: 'pinned must be true or false' }] });
    const session = await store.sessions.get(request.params.id);
    if (!session) return reply.code(404).send({ error: 'not-found', message: `no session ${request.params.id}` });
    const updated = await supervisor.setProfilePinned(session.id, pinned);
    return toSession(store, updated, supervisor.activity(updated.id));
  });
}
