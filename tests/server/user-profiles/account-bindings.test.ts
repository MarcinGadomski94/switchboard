import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Store } from '../../../src/server/db/store.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { inboxChangedPayload, listInbox, registerInboxAccountOwner } from '../../../src/server/inbox/wire.ts';
import { UserProfileService } from '../../../src/server/user-profiles/service.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { openTempStore } from '../../helpers/store.ts';

/**
 * D192 (`docs/accounts.md` → *Accounts bound to a profile*): a Claude Code account is bound by
 * identity on the profile's record, so the binding travels with the profile over the peer sync
 * (D165): a paired computer's newer record brings it, an older computer's (no field) keeps the one
 * here; one account belongs to one profile; a merge keeps both profiles' accounts.
 */

let tmp: string;
let store: Store;
let service: UserProfileService;
const synced: unknown[][] = [];

beforeEach(async () => {
  tmp = await makeTempDir('account-bindings');
  store = await openTempStore(tmp);
  synced.length = 0;
  service = new UserProfileService({ store, bus: new HubBus(), secret: 'test-secret', synced: (records) => synced.push([...records]) });
});

afterEach(async () => {
  await store.close();
  await removeTempDir(tmp);
});

const A = 'claude:a@example.test';

describe('D192 · account bindings on the profiles', () => {
  it('binding moves the identity to one profile and syncs the records that changed', async () => {
    const ann = await service.create({ name: 'Ann' });
    const bo = await service.create({ name: 'Bo' });
    await service.bindAccountIdentity(A, ann.id);
    expect((await service.bindingProfiles()).find((p) => p.id === ann.id)?.accounts).toEqual([A]);
    expect((synced.at(-1) as Array<{ id: string; accounts?: unknown }>).map((r) => [r.id, r.accounts])).toEqual([[ann.id, [A]]]);
    await service.bindAccountIdentity(A, bo.id);
    const profiles = await service.bindingProfiles();
    expect(profiles.find((p) => p.id === ann.id)?.accounts ?? null).toBeNull();
    expect(profiles.find((p) => p.id === bo.id)?.accounts).toEqual([A]);
    await service.bindAccountIdentity(A, null);
    expect((await service.bindingProfiles()).every((p) => p.accounts === null)).toBe(true);
    await expect(service.bindAccountIdentity(A, 'nobody')).rejects.toMatchObject({ status: 404 });
  });

  it('a paired computer’s newer record brings its bindings; an older computer’s (no field) keeps the ones here', async () => {
    const ann = await service.create({ name: 'Ann' });
    const [wire] = (await service.wire()).filter((p) => p.id === ann.id);
    await service.merge([{ ...wire, accounts: [A, 'not an identity'], clock: `${wire?.clock}z` }]);
    expect((await service.bindingProfiles()).find((p) => p.id === ann.id)?.accounts).toEqual([A]);
    // An older computer renames Ann: its record has no `accounts`.
    const { accounts: _gone, ...older } = { ...(await service.wire()).find((p) => p.id === ann.id) };
    await service.merge([{ ...older, name: 'Ann B', clock: `${older.clock}z` }]);
    const after = (await service.bindingProfiles()).find((p) => p.id === ann.id);
    expect(after?.accounts).toEqual([A]);
    expect((await service.list()).find((p) => p.id === ann.id)?.name).toBe('Ann B');
  });

  it('merging two profiles keeps both one’s accounts on the survivor; an admin may change any profile’s, others need its password', async () => {
    const ann = await service.create({ name: 'Ann', password: 'ann-secret' });
    const bo = await service.create({ name: 'Bo' });
    await service.bindAccountIdentity(A, ann.id);
    await service.bindAccountIdentity('claude:b@example.test', bo.id);
    await expect(service.authorizeAccounts(ann.id, bo.id, undefined)).rejects.toMatchObject({ status: 401 });
    await expect(service.authorizeAccounts(ann.id, bo.id, 'ann-secret')).resolves.toMatchObject({ id: ann.id });
    await expect(service.authorizeAccounts(bo.id, ann.id, undefined)).resolves.toMatchObject({ id: bo.id });
    const { survivor } = await service.mergeProfiles({ a: ann.id, b: bo.id, passwordA: 'ann-secret' });
    expect((await service.bindingProfiles()).find((p) => p.id === survivor.id)?.accounts).toEqual(expect.arrayContaining([A, 'claude:b@example.test']));
  });

  it('deleting a profile frees its accounts (Everyone again; the tombstone carries it to the paired computers)', async () => {
    const ann = await service.create({ name: 'Ann' });
    await service.bindAccountIdentity(A, ann.id);
    await service.remove(ann.id, {});
    const profiles = await service.bindingProfiles();
    expect(profiles.some((p) => p.id === ann.id)).toBe(false);
    expect(profiles.some((p) => p.accounts?.includes(A))).toBe(false);
    expect(await service.liveOrNull(ann.id)).toBeNull();
  });

  it('an account’s Inbox item goes to the profile the account is bound to (the list, the counts, the guard)', async () => {
    const ann = await service.create({ name: 'Ann' });
    const bo = await service.create({ name: 'Bo' });
    const off = registerInboxAccountOwner(store, async (accountId) => (accountId === 'acc-ann' ? ann.id : null));
    try {
      await store.systemItems.create({ kind: 'account-credits', source: 'accounts', status: 'need', title: 'Ann’s account uses credits', detail: '', branches: [], actions: [], sessionId: null, payload: { dedupe: 'a', profileId: 'acc-ann' } });
      await store.systemItems.create({ kind: 'account-credits', source: 'accounts', status: 'need', title: 'Everyone’s account uses credits', detail: '', branches: [], actions: [], sessionId: null, payload: { dedupe: 'b', profileId: 'acc-shared' } });
      const items = await listInbox(store);
      const owned = items.find((item) => item.title.startsWith('Ann'));
      const shared = items.find((item) => item.title.startsWith('Everyone'));
      expect(owned?.userProfileId).toBe(ann.id);
      expect(shared?.userProfileId).toBeUndefined();
      await service.list();
      expect(service.seesInboxItem(ann.id, owned as never)).toBe(true);
      expect(service.seesInboxItem(bo.id, owned as never)).toBe(false);
      expect(service.seesInboxItem(bo.id, shared as never)).toBe(true);
      const counts = await inboxChangedPayload(store);
      expect(counts.count).toBe(2);
      expect(counts.byProfile[ann.id]).toBe(2);
      expect(counts.byProfile[bo.id]).toBe(1);
      // A bound account's toast / push: its profile only.
      expect(service.seesNotice(bo.id, { url: '/inbox', userProfileId: ann.id, accountOnly: true })).toBe(false);
      expect(service.seesNotice(ann.id, { url: '/inbox', userProfileId: ann.id, accountOnly: true })).toBe(true);
    } finally {
      off();
    }
  });
});