import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InboxItem, Session } from '../../../src/core/api.ts';
import type { TeamSummary } from '../../../src/core/team.ts';
import { EVERYONE_USER_PROFILE_ID, isReservedProfileName, scopeSees } from '../../../src/core/user-profiles.ts';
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
let bus: HubBus;
let ann: UserProfile;
let bo: UserProfile;
let ids: { a: string; b: string; e: string };

beforeEach(async () => {
  tmp = await makeTempDir('everyone');
  store = await openTempStore(tmp);
  token = generateToken();
  const config = { ...loadConfig({ env: { SWITCHBOARD_DATA_DIR: tmp }, platform: 'linux', home: tmp, cwd: tmp }), port: PORT };
  bus = new HubBus();
  app = await buildApp({ config, token, store, webRoot: tmp, bus });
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

  it('a crew shared with Everyone: every profile sees it, its teammates’ agents are Everyone’s; only an admin takes it back', async () => {
    const boCookie = await cookieOf(bo.id);
    const annCookie = await cookieOf(ann.id, 'ann-secret');
    const crew = (await call('POST', '/api/team/teams', { name: 'Bo crew' }, boCookie)).json() as TeamSummary;
    expect((await call('POST', '/api/team/members', { sessionId: ids.b, name: 'Bo dev', teamId: crew.id }, boCookie)).statusCode).toBe(201);
    const crewsOf = async (cookie: string): Promise<TeamSummary[]> => ((await call('GET', '/api/team/teams', undefined, cookie)).json() as TeamSummary[]).filter((team) => team.id === crew.id);
    expect(await crewsOf(annCookie)).toEqual([]);
    expect((await call('PUT', `/api/team/teams/${crew.id}/user-profile`, { userProfileId: EVERYONE_USER_PROFILE_ID }, annCookie)).statusCode).toBe(404);
    // Bo shares it (no password): its teammate's agent is an Everyone agent now.
    const shared = await call('PUT', `/api/team/teams/${crew.id}/user-profile`, { userProfileId: EVERYONE_USER_PROFILE_ID }, boCookie);
    expect(shared.json()).toEqual({ teamId: crew.id, userProfileId: EVERYONE_USER_PROFILE_ID, moved: [ids.b] });
    expect((await crewsOf(annCookie)).map((team) => team.userProfileId)).toEqual([EVERYONE_USER_PROFILE_ID]);
    expect((await store.sessions.get(ids.b))?.userProfileId).toBe(EVERYONE_USER_PROFILE_ID);
    expect(await listed(annCookie)).toContain(ids.b);
    expect((await call('GET', `/api/team?teamId=${crew.id}`, undefined, annCookie)).statusCode).toBe(200);
    expect((await call('GET', `/api/team/needs-you?teamId=${crew.id}`, undefined, annCookie)).statusCode).toBe(200);
    // Ann adopts her own agent into it: it becomes an Everyone agent too.
    expect((await call('POST', '/api/team/members', { sessionId: ids.a, name: 'Ann dev', teamId: crew.id }, annCookie)).statusCode).toBe(201);
    expect((await store.sessions.get(ids.a))?.userProfileId).toBe(EVERYONE_USER_PROFILE_ID);
    // Deleting a profile leaves the Everyone crew alone.
    await call('DELETE', `/api/user-profiles/${bo.id}`, undefined, annCookie);
    expect((await crewsOf(annCookie)).map((team) => team.userProfileId)).toEqual([EVERYONE_USER_PROFILE_ID]);
    // Not an admin: taking it back is refused; an admin moves it (and its Everyone teammates) to a profile.
    const refused = await call('PUT', `/api/team/teams/${crew.id}/user-profile`, { userProfileId: ann.id, password: 'ann-secret' }, annCookie);
    expect([refused.statusCode, refused.json()]).toMatchObject([403, { error: 'admin-only' }]);
    expect((await call('PUT', `/api/user-profiles/${ann.id}/admin`, { admin: true, adminPassword: 'ann-secret' }, annCookie)).statusCode).toBe(200);
    const back = (await call('PUT', `/api/team/teams/${crew.id}/user-profile`, { userProfileId: ann.id, password: 'ann-secret' }, annCookie)).json() as { moved: string[] };
    expect(back.moved.sort()).toEqual([ids.a, ids.b].sort());
    expect((await store.sessions.get(ids.b))?.userProfileId).toBe(ann.id);
    expect(await crewsOf(await cookieOf('default'))).toEqual([]);
  });

  it('review: moving another profile’s agent or chat (and a paired runner’s look at it) is not found; an older runner takes an Everyone one for an admin only', async () => {
    const boCookie = await cookieOf(bo.id);
    const chatA = (await store.sessions.create({ name: 'ann-chat', claudeSessionId: randomUUID(), kind: 'chat', userProfileId: ann.id })).id;
    bus.publish('sessionUpdated', { id: chatA, userProfileId: ann.id } as never);
    for (const [route, body] of [
      ['/api/takeover/preview', { sessionId: ids.a, targetMachine: 'elsewhere' }],
      ['/api/takeover', { sessionId: ids.a, targetMachine: 'elsewhere' }],
      ['/api/takeover/source/inspect', { sessionId: ids.a, everyoneAware: true }],
      ['/api/takeover/chat/preview', { chatId: chatA, targetMachine: 'elsewhere' }],
      ['/api/takeover/chat', { chatId: chatA, targetMachine: 'elsewhere' }],
      ['/api/takeover/chat/source/inspect', { chatId: chatA, everyoneAware: true }],
    ] as const) {
      expect((await call('POST', route, body, boCookie)).statusCode, route).toBe(404);
    }
    // An Everyone agent: a runner without `everyoneAware` (before D193) would make it the mover's.
    const older = await call('POST', '/api/takeover/source/inspect', { sessionId: ids.e }, boCookie);
    expect([older.statusCode, older.json()]).toMatchObject([403, { error: 'admin-only' }]);
    expect((await call('POST', '/api/takeover/source/inspect', { sessionId: ids.e, everyoneAware: true }, boCookie)).statusCode).not.toBe(403);
    const sharedChat = (await store.sessions.create({ name: 'shared-chat', claudeSessionId: randomUUID(), kind: 'chat', userProfileId: EVERYONE_USER_PROFILE_ID })).id;
    // (The app notes a new session's profile from its sessionUpdated event.)
    bus.publish('sessionUpdated', { id: sharedChat, userProfileId: EVERYONE_USER_PROFILE_ID } as never);
    expect((await call('POST', '/api/takeover/chat/source/inspect', { chatId: sharedChat }, boCookie)).statusCode).toBe(403);
  });

  it('review: an Everyone chat, agent or crew is deleted for good by an admin only (archiving stays open to all)', async () => {
    const boCookie = await cookieOf(bo.id);
    const annCookie = await cookieOf(ann.id, 'ann-secret');
    const chat = (await store.sessions.create({ name: 'shared-chat', claudeSessionId: randomUUID(), kind: 'chat', userProfileId: EVERYONE_USER_PROFILE_ID })).id;
    await store.sessions.update(chat, { closedAt: new Date().toISOString() });
    const refused = await call('DELETE', `/api/chats/${chat}`, undefined, boCookie);
    expect([refused.statusCode, refused.json()]).toMatchObject([403, { error: 'admin-only' }]);
    const cleanup = await call('POST', '/api/cleanup/runs', { items: [{ id: `ses:${ids.e}`, fingerprint: 'x' }] }, boCookie);
    expect([cleanup.statusCode, cleanup.json()]).toMatchObject([403, { error: 'admin-only' }]);
    // A crew Bo shared: Bo can't delete it; an admin can.
    await call('POST', '/api/team/teams', { name: 'Keep' }, boCookie);
    const crew = (await call('POST', '/api/team/teams', { name: 'Shared' }, boCookie)).json() as TeamSummary;
    expect((await call('PUT', `/api/team/teams/${crew.id}/user-profile`, { userProfileId: EVERYONE_USER_PROFILE_ID }, boCookie)).statusCode).toBe(200);
    const crewRefused = await call('DELETE', `/api/team/teams/${crew.id}`, undefined, boCookie);
    expect([crewRefused.statusCode, crewRefused.json()]).toMatchObject([403, { error: 'admin-only' }]);
    expect((await call('PUT', `/api/user-profiles/${ann.id}/admin`, { admin: true, adminPassword: 'ann-secret' }, annCookie)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/chats/${chat}`, undefined, annCookie)).statusCode).toBe(204);
    expect((await call('DELETE', `/api/team/teams/${crew.id}`, undefined, annCookie)).statusCode).toBe(200);
  });

  it('review: the reserved name survives look-alikes', async () => {
    expect(isReservedProfileName('Everyone')).toBe(true);
    expect(isReservedProfileName('  EVERYONE!! ')).toBe(true);
    expect(isReservedProfileName('Ｅｖｅｒｙｏｎｅ')).toBe(true);
    expect(isReservedProfileName('Every​one')).toBe(true);
    expect(isReservedProfileName('Everyone (2)')).toBe(false);
    expect(isReservedProfileName('Everyone else')).toBe(false);
    expect((await call('POST', '/api/user-profiles', { name: 'Every​one.', color: 'green' })).statusCode).toBe(409);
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
