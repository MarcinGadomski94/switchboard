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
