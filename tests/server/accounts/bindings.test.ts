import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { type BindingProfile, accountOwner, filterBoundAccounts, identityOwnerOf, readBoundIdentities } from '../../../src/core/account-bindings.ts';
import type { AccountProfile } from '../../../src/core/accounts.ts';
import type { AccountsOverview } from '../../../src/core/api.ts';
import { readSharedAccount } from '../../../src/core/shared-accounts.ts';
import type { SystemInfo } from '../../../src/core/api.ts';
import type { Providers, SystemProvider } from '../../../src/server/providers.ts';
import { withAccountUsage } from '../../../src/server/usage/wire.ts';
import { runInProfileScope } from '../../../src/server/user-profiles/context.ts';
import type { UserProfile } from '../../../src/core/user-profiles.ts';
import { AutoSwitcher } from '../../../src/server/accounts/auto-switch.ts';
import { AccountError, type AccountService } from '../../../src/server/accounts/service.ts';
import { buildApp } from '../../../src/server/app.ts';
import { loadConfig } from '../../../src/server/config.ts';
import { generateToken } from '../../../src/server/token.ts';
import { SupervisorError } from '../../../src/server/supervisor/supervisor.ts';
import { seedFolder } from '../../helpers/folders.ts';
import { type SupervisorWorld, makeSupervisorWorld, newSession, waitForStatus } from '../../helpers/supervisor.ts';

/**
 * D192 (`docs/accounts.md` → *Accounts bound to a profile*): a CLI account bound to a Switchboard
 * profile is used only by that profile's agents (the pick, the automatic switch, a manual switch) and
 * seen only by it (and an admin); a Claude Code account is bound by identity (synced with the profile),
 * a Codex / OpenCode account on this computer only.
 */

let world: SupervisorWorld | undefined;
let app: FastifyInstance | undefined;
let switcher: AutoSwitcher | undefined;

afterEach(async () => {
  await switcher?.stop();
  await app?.close();
  await world?.cleanup();
  switcher = undefined;
  app = undefined;
  world = undefined;
});

/** A fake profiles service: two profiles, their bound identities in memory. */
function fakeBindings(accounts: AccountService, ids: readonly string[] = ['default', 'claudiu']) {
  const profiles = new Map<string, string[]>(ids.map((id) => [id, []]));
  const calls: Array<{ identity: string; to: string | null }> = [];
  accounts.useBindings({
    snapshot: async () => ({
      profiles: [...profiles.entries()].map(([id, list]): BindingProfile => ({ id, accounts: list.length > 0 ? list.map((identity) => ({ identity, at: '1', bound: true })) : null })),
      liveOf: (id: string) => (profiles.has(id) ? id : null),
    }),
    nameOf: async (id) => (profiles.has(id) ? id.toUpperCase() : null),
    bindIdentity: async (identity, to) => {
      calls.push({ identity, to });
      for (const [id, list] of profiles) profiles.set(id, id === to ? [...new Set([...list, identity])] : list.filter((entry) => entry !== identity));
    },
  });
  return { profiles, calls };
}

describe("2026-12-11 · the computer's pick (the footer's active account, the usage meter)", () => {
  it("takes no profile's default account, also inside that profile's request, so the page and the hub agree", async () => {
    const w = (world = await makeSupervisorWorld());
    const work = await w.accounts.create({ cli: 'claude', name: 'Work' });
    await w.store.settings.set('userProfiles.defaultAccounts', { claudiu: { claude: work.id } });
    // The profile's own pick prefers its default account …
    expect(await runInProfileScope('claudiu', () => w.accounts.pick('claude', { check: false }))).toBe(work.id);
    // … the computer's pick does not, in a request or outside one (the hub's `system`).
    const outside = await w.accounts.pick('claude', { check: false, userProfile: null });
    expect(outside).not.toBe(work.id);
    expect(await runInProfileScope('claudiu', () => w.accounts.pick('claude', { check: false, userProfile: null }))).toBe(outside);
  });
});

describe('D192 · who uses a bound account', () => {
  it('the pick never lands on another profile’s account; with none left it says so', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const work = await w.accounts.create({ cli: 'claude', name: 'Work' });
    const theirs = await w.accounts.create({ cli: 'claude', name: 'Theirs' });
    await w.accounts.bind(theirs.id, 'claudiu');
    // The Default and Work are spent: Theirs is the only one with allowance, but not this profile's.
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await w.store.profiles.update('default-claude', { exhaustedUntil: until });
    await w.store.profiles.update(work.id, { exhaustedUntil: until });
    expect(await w.accounts.pick('claude', { check: false, userProfile: 'default' })).not.toBe(theirs.id);
    expect(await w.accounts.pick('claude', { check: false, userProfile: 'claudiu' })).toBe(theirs.id);
    // A preferred account (a Project's or the overall choice) of another profile is skipped.
    expect(await w.accounts.pick('claude', { check: false, userProfile: 'default', preferred: theirs.id })).not.toBe(theirs.id);
    // Every account bound elsewhere, the Default too: 409 no-account (never the Default by fallback).
    await w.accounts.bind('default-claude', 'claudiu');
    await w.accounts.bind(work.id, 'claudiu');
    await expect(w.accounts.pick('claude', { check: false, userProfile: 'default' })).rejects.toMatchObject({ status: 409, code: 'no-account' });
    await expect(w.accounts.pick('claude', { check: false, userProfile: 'default' })).rejects.toBeInstanceOf(AccountError);
    // No profile in question (Switchboard's own work): every account.
    expect(await w.accounts.usableBy(work.id, 'claude', undefined)).toBe(true);
  });

  it('a new agent starts on an account its profile may use; a manual switch onto another profile’s account is refused', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const theirs = await w.accounts.create({ cli: 'claude', name: 'Theirs' });
    await w.accounts.bind(theirs.id, 'claudiu');
    // Asked for Theirs (an explicit choice that slipped past the route): the session's profile can't, so the rule picks.
    const session = await w.supervisor.start(newSession({ task: 'first task', profileId: theirs.id }), w.place);
    expect((await w.store.sessions.get(session.id))?.profileId ?? 'default-claude').not.toBe(theirs.id);
    await waitForStatus(w.store, session.id, ['done']);
    await expect(w.supervisor.switchAccount(session.id, theirs.id, { reason: 'switched by you', handoverDir: path.join(w.root, 'handovers') })).rejects.toMatchObject({ code: 'bound-elsewhere' });
    await expect(w.supervisor.switchAccount(session.id, theirs.id, { reason: 'switched by you', handoverDir: path.join(w.root, 'handovers') })).rejects.toBeInstanceOf(SupervisorError);
  });

  it('the limit error never switches onto another profile’s account (every one of its own spent: the exhausted notice)', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const notices: Array<{ kind: string }> = [];
    switcher = new AutoSwitcher({
      store: w.store,
      supervisor: w.supervisor,
      accounts: w.accounts,
      dataDir: w.root,
      systemItems: { accountNotice: async (input) => (notices.push(input), null) },
      clis: { refusal: async () => null },
      intervalMs: 3_600_000,
      onError: (error) => w.errors.push(error),
    });
    switcher.start();
    const theirs = await w.accounts.create({ cli: 'claude', name: 'Theirs' });
    await w.accounts.bind(theirs.id, 'claudiu');
    const session = await w.supervisor.start(newSession({ task: 'first task' }), w.place);
    await waitForStatus(w.store, session.id, ['done']);
    expect((await w.store.sessions.get(session.id))?.profileId ?? 'default-claude').toBe('default-claude');
    await switcher.onFailedTurn(session.id, "You've hit your session limit · resets 11:59pm");
    expect((await w.store.sessions.get(session.id))?.profileId ?? 'default-claude').toBe('default-claude');
    expect(notices.map((n) => n.kind)).toEqual(['account-exhausted']);
  });
});

describe('D192 review · moves, take-overs, the footer, a paired computer’s accounts', () => {
  it('an agent whose profile may no longer use its account (moved to another profile) switches to one it may; one it may use stays', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const work = await w.accounts.create({ cli: 'claude', name: 'Work' });
    const session = await w.supervisor.start(newSession({ task: 'first task', profileId: work.id }), w.place);
    expect((await w.store.sessions.get(session.id))?.profileId).toBe(work.id);
    await waitForStatus(w.store, session.id, ['done']);
    const handoverDir = path.join(w.root, 'handovers');
    // Still usable: nothing happens.
    expect((await w.supervisor.keepAccountUsable(session.id, { handoverDir })).profileId).toBe(work.id);
    // Work is now Claudiu's while the agent is Default's (as after Move to profile): it moves off it.
    await w.accounts.bind(work.id, 'claudiu');
    const moved = await w.supervisor.keepAccountUsable(session.id, { handoverDir });
    expect(moved.profileId ?? 'default-claude').not.toBe(work.id);
  });

  it('a take-over asking for another profile’s account starts on one its profile may use', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const theirs = await w.accounts.create({ cli: 'claude', name: 'Theirs' });
    await w.accounts.bind(theirs.id, 'claudiu');
    const taken = await w.supervisor.takeOver(
      {
        name: 'taken-over',
        title: null,
        task: 'carry on',
        provider: 'claude',
        claudeSessionId: crypto.randomUUID(),
        nativeId: null,
        solutions: [],
        worktrees: false,
        branch: null,
        branching: null,
        origin: 'switchboard',
        model: null,
        effort: null,
        ultracode: false,
        profileId: theirs.id,
        transcript: null,
        messages: [],
        movedFrom: { machineId: 'm-other', machineName: 'Other', sessionId: 'abc', at: new Date().toISOString() },
        dividerLabel: 'Taken over from Other',
        firstMessage: 'Continue.',
      } as never,
      w.place,
    );
    expect((await w.store.sessions.get(taken.id))?.profileId ?? 'default-claude').not.toBe(theirs.id);
  });

  it('the footer’s pick never fails for a profile with no usable account; a paired computer’s account bound there keeps its owner', async () => {
    const w = (world = await makeSupervisorWorld());
    const fake = fakeBindings(w.accounts);
    await w.accounts.bind('default-claude', 'claudiu');
    await expect(w.accounts.pick('claude', { check: false, userProfile: 'default' })).rejects.toMatchObject({ code: 'no-account' });
    await expect(w.accounts.pick('claude', { check: false, userProfile: null })).resolves.not.toBeUndefined();
    // A Codex account bound on the paired computer (no identity): its owner comes with the exchange.
    expect(readSharedAccount({ profileId: 'cx', cli: 'codex', name: 'Cx', owner: 'claudiu' })?.owner).toBe('claudiu');
    expect(readSharedAccount({ profileId: 'cx', cli: 'codex', name: 'Cx', owner: 'not an id!' })?.owner).toBeUndefined();
    expect(await w.accounts.peerOnlyOwner({ identity: null, machines: [{ id: 'm-other', name: 'Other', profileId: 'cx', owner: 'claudiu' }] })).toBe('claudiu');
    expect(await w.accounts.peerOnlyOwner({ identity: null, machines: [{ id: 'm-other', name: 'Other', profileId: 'cx' }] })).toBeNull();
    // A profile not here: Everyone.
    expect(await w.accounts.peerOnlyOwner({ identity: null, machines: [{ id: 'm-other', name: 'Other', profileId: 'cx', owner: 'stranger' }] })).toBeNull();
    // By identity first.
    fake.profiles.set('default', ['claude:x@example.test']);
    expect(await w.accounts.peerOnlyOwner({ identity: 'claude:x@example.test', machines: [{ id: 'm-other', name: 'Other', profileId: 'cx', owner: 'claudiu' }] })).toBe('default');
    // This computer's exchange names the owner of an account bound here (its peer-link id).
    expect(w.accounts.linkOf('claudiu')).toBe('claudiu');
  });
});

describe('D192 · where a binding lives', () => {
  it('a Claude Code account with an identity is bound by identity (synced); a Codex account on this computer only', async () => {
    const w = (world = await makeSupervisorWorld());
    const fake = fakeBindings(w.accounts);
    const work = await w.accounts.create({ cli: 'claude', name: 'Work' });
    await writeFile(path.join(work.dir as string, '.fake-auth.json'), JSON.stringify({ loggedIn: true, email: 'Work@Example.test' }));
    await w.accounts.check(work.id, { refresh: true });
    expect(await w.accounts.identityOf(work.id)).toBe('claude:work@example.test');
    await w.accounts.bind(work.id, 'claudiu');
    expect(fake.calls).toEqual([{ identity: 'claude:work@example.test', to: 'claudiu' }]);
    expect(await w.accounts.ownerOf(work.id)).toBe('claudiu');
    expect(await w.accounts.boundTo(work.id)).toEqual({ id: 'claudiu', name: 'CLAUDIU', synced: true });
    // Codex has no identity: this computer only.
    const cx = await w.accounts.create({ cli: 'codex', name: 'Cx' });
    await w.accounts.bind(cx.id, 'claudiu');
    expect(fake.calls).toHaveLength(1);
    expect(await w.accounts.boundTo(cx.id)).toEqual({ id: 'claudiu', name: 'CLAUDIU', synced: false });
    // Everyone again.
    await w.accounts.bind(cx.id, null);
    await w.accounts.bind(work.id, null);
    expect(await w.accounts.ownerOf(cx.id)).toBeNull();
    expect(await w.accounts.ownerOf(work.id)).toBeNull();
  });

  it('bound before its identity was known: the binding moves to the identity once a status check learns it', async () => {
    const w = (world = await makeSupervisorWorld());
    const fake = fakeBindings(w.accounts);
    const work = await w.accounts.create({ cli: 'claude', name: 'Work' });
    await w.accounts.bind(work.id, 'claudiu');
    expect(fake.calls).toEqual([]);
    await writeFile(path.join(work.dir as string, '.fake-auth.json'), JSON.stringify({ loggedIn: true, email: 'later@example.test' }));
    await w.accounts.check(work.id, { refresh: true });
    expect(fake.calls).toEqual([{ identity: 'claude:later@example.test', to: 'claudiu' }]);
    expect((await w.accounts.boundTo(work.id))?.synced).toBe(true);
  });

  it('the owner lookup: by identity first, else this computer’s binding; a removed profile’s goes to its successor, none: Everyone', () => {
    const A = 'claude:a@example.test';
    const profiles: BindingProfile[] = [
      { id: 'default', accounts: null },
      { id: 'ann', accounts: [{ identity: A, at: '2', bound: true }] },
    ];
    expect(accountOwner({ accountId: 'x', identity: A, profiles, local: { x: 'default' } })).toBe('ann');
    expect(accountOwner({ accountId: 'x', identity: null, profiles, local: { x: 'default' } })).toBe('default');
    expect(accountOwner({ accountId: 'x', identity: null, profiles, local: { x: 'gone' }, liveOf: (id) => (id === 'gone' ? 'ann' : id) })).toBe('ann');
    expect(accountOwner({ accountId: 'x', identity: null, profiles, local: { x: 'gone' }, liveOf: () => null })).toBeNull();
    // The newest entry wins wherever it sits; a newer tombstone = Everyone; the newest on a removed profile = Everyone.
    expect(identityOwnerOf([...profiles, { id: 'bo', accounts: [{ identity: A, at: '3', bound: true }] }], A)).toBe('bo');
    expect(identityOwnerOf([...profiles, { id: 'bo', accounts: [{ identity: A, at: '1', bound: true }] }], A)).toBe('ann');
    expect(identityOwnerOf([...profiles, { id: 'bo', accounts: [{ identity: A, at: '3', bound: false }] }], A)).toBeNull();
    expect(identityOwnerOf([...profiles, { id: 'bo', live: false, accounts: [{ identity: A, at: '3', bound: true }] }], A)).toBeNull();
    // Two claims of the same clock: the same owner on every computer (the smaller id), whatever the order.
    const twins: BindingProfile[] = [{ id: 'zed', accounts: [{ identity: A, at: '5', bound: true }] }, { id: 'amy', accounts: [{ identity: A, at: '5', bound: true }] }];
    expect(identityOwnerOf(twins, A)).toBe('amy');
    expect(identityOwnerOf([...twins].reverse(), A)).toBe('amy');
    expect(identityOwnerOf(profiles, 'claude:none@example.test')).toBeUndefined();
    expect(readBoundIdentities([A, A, 'nope', 7])).toEqual([{ identity: A, at: '', bound: true }]);
    expect(readBoundIdentities([{ identity: A, at: '1', bound: true }, { identity: A, at: '2', bound: false }])).toEqual([{ identity: A, at: '2', bound: false }]);
    expect(readBoundIdentities([])).toBeNull();
  });

  it('a signed-out account keeps its owner on this computer (hidden, refused); signed in again its binding follows the identity', async () => {
    const w = (world = await makeSupervisorWorld());
    const fake = fakeBindings(w.accounts);
    const work = await w.accounts.create({ cli: 'claude', name: 'Work' });
    const auth = path.join(work.dir as string, '.fake-auth.json');
    await writeFile(auth, JSON.stringify({ loggedIn: true, email: 'work@example.test' }));
    await w.accounts.check(work.id, { refresh: true });
    await w.accounts.bind(work.id, 'claudiu');
    await writeFile(auth, JSON.stringify({ loggedIn: false }));
    await w.accounts.check(work.id, { refresh: true });
    expect(await w.accounts.identityOf(work.id)).toBeNull();
    expect(await w.accounts.ownerOf(work.id)).toBe('claudiu');
    expect(await w.accounts.usableBy(work.id, 'claude', 'default')).toBe(false);
    // Signed in to the same login again: still Claudiu's, by identity (no new bind).
    await writeFile(auth, JSON.stringify({ loggedIn: true, email: 'work@example.test' }));
    await w.accounts.check(work.id, { refresh: true });
    expect(await w.accounts.ownerOf(work.id)).toBe('claudiu');
    expect(fake.calls).toEqual([{ identity: 'claude:work@example.test', to: 'claudiu' }]);
  });
});

describe('D192 · routes: Settings › Accounts and Settings › Profiles', () => {
  const PORT = 4879;
  const HOST = `127.0.0.1:${PORT}`;
  let token = '';

  async function setup(): Promise<SupervisorWorld> {
    const w = (world = await makeSupervisorWorld());
    token = generateToken();
    const base = loadConfig({ env: { SWITCHBOARD_DATA_DIR: w.root }, platform: 'linux', home: w.root, cwd: w.root });
    await seedFolder(w.store, w.workspace);
    app = await buildApp({ config: { ...base, port: PORT }, token, store: w.store, webRoot: w.root, supervisor: w.supervisor });
    await app.ready();
    return w;
  }

  function call(method: InjectOptions['method'], url: string, payload?: unknown, cookie?: string) {
    return (app as FastifyInstance).inject({
      method,
      url,
      headers: { host: HOST, cookie: `sb_token=${token}${cookie ? `; ${cookie}` : ''}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
  }

  async function cookieOf(id: string, password?: string): Promise<string> {
    const answer = await call('POST', '/api/user-profiles/switch', { id, ...(password ? { password } : {}) });
    expect(answer.statusCode, answer.body).toBe(200);
    const raw = answer.headers['set-cookie'];
    const first = (Array.isArray(raw) ? raw[0] : raw) ?? '';
    return first.split(';')[0] as string;
  }

  const ids = (overview: AccountsOverview): string[] => overview.profiles.map((p) => p.id);

  it('the footer’s system info answers inside a profile with no account it may use (every one bound to another)', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const work = await w.accounts.create({ cli: 'claude', name: 'Work' });
    await w.accounts.bind('default-claude', 'claudiu');
    await w.accounts.bind(work.id, 'claudiu');
    const providers = withAccountUsage({ system: { system: async () => ({}) as SystemInfo } } as unknown as Providers, w.accounts);
    const info = await runInProfileScope('default', () => (providers.system as SystemProvider).system());
    // The rows carry their owner; the hub and /api/system leave them out for the other profiles.
    expect(info.accountUsage?.every((row) => row.boundTo === 'claudiu')).toBe(true);
    expect(filterBoundAccounts(info, (owner) => owner === 'default').accountUsage ?? []).toEqual([]);
  });

  it('only an admin binds (403 admin-only otherwise); another profile’s account is hidden and refused (403); its own sees it; an admin sees all', async () => {
    await setup();
    const ann = (await call('POST', '/api/user-profiles', { name: 'Ann', color: 'green', password: 'ann-secret' })).json() as UserProfile;
    const bo = (await call('POST', '/api/user-profiles', { name: 'Bo', color: 'amber' })).json() as UserProfile;
    const asAnn = await cookieOf(ann.id, 'ann-secret');
    const asBo = await cookieOf(bo.id);
    // Ann makes herself the first admin (D173's bootstrap).
    expect((await call('PUT', `/api/user-profiles/${ann.id}/admin`, { admin: true, adminPassword: 'ann-secret' }, asAnn)).statusCode).toBe(200);
    const work = (await call('POST', '/api/accounts/profiles', { cli: 'claude', name: 'Work' }, asBo)).json() as AccountProfile;
    // Its own account (the fake's status reads this file; the Default's is another one).
    await writeFile(path.join(work.dir as string, '.fake-auth.json'), JSON.stringify({ loggedIn: true, email: 'work@example.test' }));
    // The ruling: a non-admin never binds, not even to itself, not even with a password; nor adds an account bound to a profile.
    expect((await call('PUT', `/api/accounts/profiles/${work.id}/profile`, { userProfileId: bo.id }, asBo)).json()).toMatchObject({ error: 'admin-only' });
    expect((await call('PUT', `/api/accounts/profiles/${work.id}/profile`, { userProfileId: ann.id, password: 'ann-secret' }, asBo)).statusCode).toBe(403);
    expect((await call('POST', '/api/accounts/profiles', { cli: 'codex', name: 'Bo codex', userProfileId: bo.id }, asBo)).statusCode).toBe(403);
    expect(await world?.accounts.ownerOf(work.id)).toBeNull();
    // The admin binds Work to herself.
    const bound = await call('PUT', `/api/accounts/profiles/${work.id}/profile`, { userProfileId: ann.id }, asAnn);
    expect(bound.statusCode, bound.body).toBe(200);
    expect((bound.json() as AccountProfile).boundTo).toMatchObject({ id: ann.id, name: 'Ann' });
    // Bo no longer sees it, and can't change, sign out, choose or unbind it.
    expect(ids((await call('GET', '/api/accounts', undefined, asBo)).json() as AccountsOverview)).not.toContain(work.id);
    expect((await call('PUT', `/api/accounts/profiles/${work.id}`, { name: 'Mine' }, asBo)).statusCode).toBe(403);
    expect((await call('POST', `/api/accounts/profiles/${work.id}/signout`, {}, asBo)).statusCode).toBe(403);
    expect((await call('PUT', `/api/accounts/profiles/${work.id}/profile`, { userProfileId: null }, asBo)).statusCode).toBe(403);
    expect((await call('PUT', '/api/accounts/settings', { choice: { claude: work.id } }, asBo)).statusCode).toBe(403);
    expect(await world?.accounts.ownerOf(work.id)).toBe(ann.id);
    // The Default profile (no password) doesn't see it either; Ann does, labelled.
    expect(ids((await call('GET', '/api/accounts')).json() as AccountsOverview)).not.toContain(work.id);
    const annView = (await call('GET', '/api/accounts', undefined, asAnn)).json() as AccountsOverview;
    expect(annView.profiles.find((p) => p.id === work.id)?.boundTo?.name).toBe('Ann');
    // Bo reorders the accounts it sees: Work keeps its place.
    const order = await call('PUT', '/api/accounts/order', { cli: 'claude', order: ['default-claude'] }, asBo);
    expect(order.statusCode, order.body).toBe(200);
    // D192 review · Insights: Bo's rows leave Work out (accounts and their names); Ann's have it.
    const rowsOf = async (url: string, cookie: string): Promise<{ accounts: Array<{ id: string }>; accountNames?: Record<string, string> }> => {
      const answer = await call('GET', url, undefined, cookie);
      expect(answer.statusCode, answer.body).toBe(200);
      return answer.json() as { accounts: Array<{ id: string }>; accountNames?: Record<string, string> };
    };
    const insightsUrl = '/api/insights/rows?from=2026-01-01&to=2026-12-31';
    const usageUrl = `/api/insights/usage/rows?from=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}&to=${encodeURIComponent(new Date().toISOString())}`;
    expect((await rowsOf(insightsUrl, asBo)).accounts.map((a) => a.id)).not.toContain(work.id);
    expect(Object.keys((await rowsOf(insightsUrl, asBo)).accountNames ?? {})).not.toContain(work.id);
    expect((await rowsOf(insightsUrl, asAnn)).accounts.map((a) => a.id)).toContain(work.id);
    expect((await rowsOf(usageUrl, asBo)).accounts.map((a) => a.id)).not.toContain(work.id);
    expect((await rowsOf(usageUrl, asAnn)).accounts.map((a) => a.id)).toContain(work.id);
    // D192 review · the accounts exchange is the paired computers' only (it lists every account).
    expect((await call('POST', '/api/accounts/shared', {}, asBo)).statusCode).toBe(403);
    // D192 review · a choice preview of another profile's account is refused like the choice.
    expect((await call('POST', '/api/accounts/choice/preview', { cli: 'claude', profileId: work.id }, asBo)).statusCode).toBe(403);
    // Settings › Profiles' Add account (the admin): a new account bound to Bo at once.
    const own = await call('POST', '/api/accounts/profiles', { cli: 'codex', name: 'Bo codex', userProfileId: bo.id }, asAnn);
    expect(own.statusCode, own.body).toBe(201);
    expect((own.json() as AccountProfile).boundTo).toEqual({ id: bo.id, name: 'Bo', synced: false });
    // Bo sees its own account (read only), the admin sees it labelled and may change it.
    expect(((await call('GET', '/api/accounts', undefined, asBo)).json() as AccountsOverview).profiles.find((p) => p.name === 'Bo codex')?.boundTo?.name).toBe('Bo');
    expect((await call('PUT', `/api/accounts/profiles/${(own.json() as AccountProfile).id}/profile`, { userProfileId: null }, asBo)).statusCode).toBe(403);
    const adminView = (await call('GET', '/api/accounts', undefined, asAnn)).json() as AccountsOverview;
    expect(adminView.profiles.find((p) => p.cli === 'codex' && p.name === 'Bo codex')?.boundTo?.name).toBe('Bo');
    expect((await call('PUT', `/api/accounts/profiles/${(own.json() as AccountProfile).id}`, { name: 'Renamed' }, asAnn)).statusCode).toBe(200);
    // The admin moves it back to Everyone.
    const unbound = await call('PUT', `/api/accounts/profiles/${(own.json() as AccountProfile).id}/profile`, { userProfileId: null }, asAnn);
    expect(unbound.statusCode, unbound.body).toBe(200);
    expect((unbound.json() as AccountProfile).boundTo).toBeUndefined();
  });
});
