import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BindingProfile } from '../../../src/core/account-bindings.ts';
import { EVERYONE_USER_PROFILE_ID } from '../../../src/core/user-profiles.ts';
import type { AccountService } from '../../../src/server/accounts/service.ts';
import { runInProfileScope } from '../../../src/server/user-profiles/context.ts';
import { type SupervisorWorld, makeSupervisorWorld, newSession, waitForStatus } from '../../helpers/supervisor.ts';

/**
 * D193 (`docs/profiles.md` → *Everyone*): an agent every profile shares runs only on an account
 * bound to no profile (D192's Everyone accounts): the pick, a new start in the Everyone scope.
 */

let world: SupervisorWorld | undefined;

afterEach(async () => {
  await world?.cleanup();
  world = undefined;
});

function fakeBindings(accounts: AccountService, ids: readonly string[] = ['default', 'ann']): void {
  const profiles = new Map<string, string[]>(ids.map((id) => [id, []]));
  accounts.useBindings({
    snapshot: async () => ({
      profiles: [...profiles.entries()].map(([id, list]): BindingProfile => ({ id, accounts: list.length > 0 ? list.map((identity) => ({ identity, at: '1', bound: true })) : null })),
      liveOf: (id: string) => (profiles.has(id) ? id : null),
    }),
    nameOf: async (id) => (profiles.has(id) ? id.toUpperCase() : null),
    bindIdentity: async (identity, to) => {
      for (const [id, list] of profiles) profiles.set(id, id === to ? [...new Set([...list, identity])] : list.filter((entry) => entry !== identity));
    },
  });
}

describe('D193 · an Everyone agent’s account', () => {
  it('the pick for Everyone never lands on a bound account; with every account bound it says so', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const anns = await w.accounts.create({ cli: 'claude', name: 'Ann’s' });
    await w.accounts.bind(anns.id, 'ann');
    expect(await w.accounts.pick('claude', { check: false, userProfile: EVERYONE_USER_PROFILE_ID, preferred: anns.id })).not.toBe(anns.id);
    await w.accounts.bind('default-claude', 'default');
    await expect(w.accounts.pick('claude', { check: false, userProfile: EVERYONE_USER_PROFILE_ID })).rejects.toMatchObject({ status: 409, code: 'no-account' });
  });

  it('sharing an agent whose account is bound: refused 409 no-account with no unbound account (nothing moves); else it switches before answering', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const anns = await w.accounts.create({ cli: 'claude', name: 'Ann’s' });
    await w.accounts.bind(anns.id, 'ann');
    // (Every fake account signs in as the same login: the Default is turned off rather than bound, so nothing else is bound by that login.)
    await w.store.profiles.update('default-claude', { enabled: false });
    const session = await runInProfileScope('ann', () => w.supervisor.start(newSession({ task: 'first task', profileId: anns.id }), w.place));
    await waitForStatus(w.store, session.id, ['done']);
    expect((await w.store.sessions.get(session.id))?.profileId).toBe(anns.id);
    let moved = 0;
    const move = () => {
      moved += 1;
      w.store.userProfiles.setSessionProfile([session.id], EVERYONE_USER_PROFILE_ID);
    };
    const undo = () => w.store.userProfiles.setSessionProfile([session.id], 'ann');
    const handoverDir = path.join(w.root, 'handovers');
    await expect(w.supervisor.moveToProfile(session.id, EVERYONE_USER_PROFILE_ID, { handoverDir }, move, undo)).rejects.toMatchObject({ code: 'no-account' });
    expect(moved).toBe(0);
    // An account bound to no profile now exists: the move switches to it before it answers.
    await w.store.profiles.update('default-claude', { enabled: true });
    await w.supervisor.moveToProfile(session.id, EVERYONE_USER_PROFILE_ID, { handoverDir }, move, undo);
    expect(moved).toBe(1);
    const after = await w.store.sessions.get(session.id);
    expect(after?.userProfileId).toBe(EVERYONE_USER_PROFILE_ID);
    expect(after?.profileId ?? 'default-claude').toBe('default-claude');
  });

  it('a shared agent started with a profile’s GitHub environment restarts without it', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const asked: Array<string | null> = [];
    w.supervisor.useGitHubEnv(async (session): Promise<Record<string, string>> => {
      asked.push(session.userProfileId ?? null);
      return session.userProfileId === 'ann' ? { GH_CONFIG_DIR: path.join(w.root, 'gh-ann') } : {};
    });
    const session = await runInProfileScope('ann', () => w.supervisor.start(newSession({ task: 'first task' }), w.place));
    await waitForStatus(w.store, session.id, ['done']);
    expect(asked).toEqual(['ann']);
    await w.supervisor.moveToProfile(session.id, EVERYONE_USER_PROFILE_ID, { handoverDir: path.join(w.root, 'handovers') }, () => w.store.userProfiles.setSessionProfile([session.id], EVERYONE_USER_PROFILE_ID), () => undefined);
    // The restart (a reload, idle now) spawned again as Everyone's: no GitHub environment.
    expect(asked.at(-1)).toBe(EVERYONE_USER_PROFILE_ID);
  });

  it('backstop: an Everyone agent whose account became bound does not resume on it', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const session = await runInProfileScope(EVERYONE_USER_PROFILE_ID, () => w.supervisor.start(newSession({ task: 'shared task' }), w.place));
    await waitForStatus(w.store, session.id, ['done']);
    await w.supervisor.pause(session.id);
    await w.accounts.bind((await w.store.sessions.get(session.id))?.profileId ?? 'default-claude', 'ann');
    await expect(w.supervisor.resume(session.id)).rejects.toMatchObject({ code: 'bound-elsewhere' });
  });

  it('a start in the Everyone scope is Everyone’s and runs on an unbound account', async () => {
    const w = (world = await makeSupervisorWorld());
    fakeBindings(w.accounts);
    const anns = await w.accounts.create({ cli: 'claude', name: 'Ann’s' });
    await w.accounts.bind(anns.id, 'ann');
    const session = await runInProfileScope(EVERYONE_USER_PROFILE_ID, () => w.supervisor.start(newSession({ task: 'shared task', profileId: anns.id }), w.place));
    const saved = await w.store.sessions.get(session.id);
    expect(saved?.userProfileId).toBe(EVERYONE_USER_PROFILE_ID);
    expect(saved?.profileId ?? 'default-claude').not.toBe(anns.id);
    await waitForStatus(w.store, session.id, ['done']);
  });
});
