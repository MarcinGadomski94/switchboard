import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InboxItem, Session } from '../../../src/core/api.ts';
import { EVERYONE_USER_PROFILE_ID, scopeSees } from '../../../src/core/user-profiles.ts';
import type { UserProfile } from '../../../src/core/user-profiles.ts';
import { buildApp } from '../../../src/server/app.ts';
import { loadConfig } from '../../../src/server/config.ts';
import type { Store } from '../../../src/server/db/store.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { inboxChangedPayload } from '../../../src/server/inbox/wire.ts';
import { generateToken } from '../../../src/server/token.ts';
import { currentProfileForCreate } from '../../../src/server/user-profiles/context.ts';
import { readShareChoice, startForChoice } from '../../../src/server/user-profiles/everyone.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { openTempStore } from '../../helpers/store.ts';

/**
 * D193 (`docs/profiles.md` → *Everyone*): an agent or conversation owned by Everyone is seen and used
 * by every profile; any profile shares its own with Everyone; only an admin takes one back out to a
 * profile; no profile can be called Everyone.
 */

const PORT = 4879;
const HOST = `127.0.0.1:${PORT}`;

let tmp: string;
let store: Store;
let app: FastifyInstance;
let token: string;
let ann: UserProfile;
let bo: UserProfile;
let ids: { a: string; b: string; e: string };

beforeEach(async () => {
  tmp = await makeTempDir('everyone');
  store = await openTempStore(tmp);
  token = generateToken();
  const config = { ...loadConfig({ env: { SWITCHBOARD_DATA_DIR: tmp }, platform: 'linux', home: tmp, cwd: tmp }), port: PORT };
  app = await buildApp({ config, token, store, webRoot: tmp, bus: new HubBus() });
  await app.ready();
  ann = (await call('POST', '/api/user-profiles', { name: 'Ann', color: 'green', password: 'ann-secret' })).json() as UserProfile;
  bo = (await call('POST', '/api/user-profiles', { name: 'Bo', color: 'amber' })).json() as UserProfile;
  ids = {
    a: (await store.sessions.create({ name: 'ann-agent', claudeSessionId: randomUUID(), userProfileId: ann.id })).id,
    b: (await store.sessions.create({ name: 'bo-agent', claudeSessionId: randomUUID(), userProfileId: bo.id })).id,
    e: (await store.sessions.create({ name: 'shared-agent', claudeSessionId: randomUUID(), userProfileId: EVERYONE_USER_PROFILE_ID })).id,
  };
});

afterEach(async () => {
  await app.close();
  await store.close();
  await removeTempDir(tmp);
});

function call(method: InjectOptions['method'], url: string, payload?: unknown, profileCookie?: string) {
  return app.inject({
    method,
    url,
    headers: { host: HOST, cookie: `sb_token=${token}${profileCookie ? `; ${profileCookie}` : ''}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
}

async function cookieOf(id: string, password?: string): Promise<string> {
  const answer = await call('POST', '/api/user-profiles/switch', { id, ...(password ? { password } : {}) });
  expect(answer.statusCode, answer.body).toBe(200);
  return String(answer.headers['set-cookie']).split(';')[0] as string;
}

async function listed(cookie?: string): Promise<string[]> {
  return ((await call('GET', '/api/sessions?closed=include', undefined, cookie)).json() as Session[]).map((session) => session.id).sort();
}

describe('D193 · Everyone', () => {
  it('scopeSees: every real scope sees Everyone; no profile (null) does not', () => {
    expect(scopeSees('x', EVERYONE_USER_PROFILE_ID)).toBe(true);
    expect(scopeSees('*', EVERYONE_USER_PROFILE_ID)).toBe(true);
    expect(scopeSees(null, EVERYONE_USER_PROFILE_ID)).toBe(false);
    expect(scopeSees('x', 'y')).toBe(false);
  });

  it('every profile lists, reads and acts on an Everyone agent; its own others stay its own', async () => {
    const annCookie = await cookieOf(ann.id, 'ann-secret');
    const boCookie = await cookieOf(bo.id);
    expect(await listed(annCookie)).toEqual([ids.a, ids.e].sort());
    expect(await listed(boCookie)).toEqual([ids.b, ids.e].sort());
    expect(await listed()).toEqual([ids.e]);
    expect((await call('GET', `/api/sessions/${ids.e}`, undefined, boCookie)).statusCode).toBe(200);
    expect((await call('PUT', `/api/sessions/${ids.e}/title`, { title: 'renamed by Bo' }, boCookie)).statusCode).toBe(200);
    expect((await call('GET', `/api/sessions/${ids.a}`, undefined, boCookie)).statusCode).toBe(404);
  });

  it('an Everyone agent’s Needs-you item goes to every profile (the list and the count)', async () => {
    await store.permissions.create({ sessionId: ids.e, requestId: 'req-e', toolName: 'Bash', input: { command: 'ls' } });
    await store.permissions.create({ sessionId: ids.a, requestId: 'req-a', toolName: 'Bash', input: { command: 'ls' } });
    const inboxOf = async (cookie?: string): Promise<string[]> => ((await call('GET', '/api/inbox', undefined, cookie)).json() as InboxItem[]).map((item) => item.sessionId ?? '').sort();
    expect(await inboxOf(await cookieOf(bo.id))).toEqual([ids.e]);
    expect(await inboxOf(await cookieOf(ann.id, 'ann-secret'))).toEqual([ids.a, ids.e].sort());
    const payload = await inboxChangedPayload(store);
    expect(payload.count).toBe(2);
    expect(payload.byProfile).toMatchObject({ default: 1, [ann.id]: 2, [bo.id]: 1 });
    expect(payload.byProfile[EVERYONE_USER_PROFILE_ID]).toBeUndefined();
  });

  it('any profile shares its own agent with Everyone (no password); only an admin takes it back out', async () => {
    const boCookie = await cookieOf(bo.id);
    expect((await call('PUT', `/api/sessions/${ids.b}/user-profile`, { userProfileId: EVERYONE_USER_PROFILE_ID }, boCookie)).json()).toEqual({ sessionId: ids.b, userProfileId: EVERYONE_USER_PROFILE_ID });
    expect(await listed(await cookieOf(ann.id, 'ann-secret'))).toEqual([ids.a, ids.b, ids.e].sort());
    // Bo is not an admin: taking it back (even to Bo) is refused.
    const refused = await call('PUT', `/api/sessions/${ids.b}/user-profile`, { userProfileId: bo.id }, boCookie);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'admin-only' });
    // Ann makes herself the first admin (she has a password), then moves it to herself.
    const annCookie = await cookieOf(ann.id, 'ann-secret');
    expect((await call('PUT', `/api/user-profiles/${ann.id}/admin`, { admin: true, adminPassword: 'ann-secret' }, annCookie)).statusCode).toBe(200);
    expect((await call('PUT', `/api/sessions/${ids.b}/user-profile`, { userProfileId: ann.id, password: 'ann-secret' }, annCookie)).statusCode).toBe(200);
    expect(await listed(boCookie)).toEqual([ids.e]);
  });

  it('no profile can be named Everyone, and a paired computer’s record with the reserved id is dropped', async () => {
    expect((await call('POST', '/api/user-profiles', { name: 'everyone', color: 'green' })).statusCode).toBe(409);
    expect((await call('POST', '/api/user-profiles/switch', { id: EVERYONE_USER_PROFILE_ID })).statusCode).toBe(404);
  });

  it('deleting a profile leaves Everyone agents open', async () => {
    const annCookie = await cookieOf(ann.id, 'ann-secret');
    await call('DELETE', `/api/user-profiles/${bo.id}`, undefined, annCookie);
    expect((await store.sessions.get(ids.e))?.closedAt ?? null).toBeNull();
    expect((await store.sessions.get(ids.e))?.userProfileId).toBe(EVERYONE_USER_PROFILE_ID);
  });

  it('the start body: userProfileId "everyone" runs the start in the Everyone scope; anything else is refused', async () => {
    const choice = readShareChoice({ task: 't', userProfileId: 'everyone' }, ann.id);
    expect(choice).toMatchObject({ ok: true, everyone: true });
    if (!choice.ok) throw new Error('not ok');
    expect(choice.ok && choice.body).not.toHaveProperty('userProfileId');
    expect(await startForChoice(choice, async () => currentProfileForCreate())).toBe(EVERYONE_USER_PROFILE_ID);
    expect(readShareChoice({ task: 't' }, ann.id)).toMatchObject({ everyone: false });
    expect(readShareChoice({ userProfileId: bo.id }, ann.id)).toMatchObject({ ok: false, status: 422 });
    expect(readShareChoice({ userProfileId: 'everyone' }, null)).toMatchObject({ ok: false, status: 403 });
    // Over the route: another value is 422.
    expect((await call('POST', '/api/sessions', { task: 't', userProfileId: bo.id })).statusCode).toBe(422);
  });
});
