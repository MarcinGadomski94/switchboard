import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountOwner, boundIdentities, identityOwnerOf } from '../../../src/core/account-bindings.ts';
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
  const ownerOfA = async (): Promise<string | null | undefined> => identityOwnerOf(await service.bindingProfiles(), A);
  const boundOn = async (id: string): Promise<string[]> => boundIdentities((await service.bindingProfiles()).find((p) => p.id === id)?.accounts);

  it('binding moves the identity to one profile and syncs the records that changed', async () => {
    const ann = await service.create({ name: 'Ann' });
    const bo = await service.create({ name: 'Bo' });
    await service.bindAccountIdentity(A, ann.id);
    expect(await boundOn(ann.id)).toEqual([A]);
    expect((synced.at(-1) as Array<{ id: string; accounts?: Array<{ identity: string; bound: boolean }> }>).map((r) => [r.id, r.accounts?.map((e) => [e.identity, e.bound])])).toEqual([[ann.id, [[A, true]]]]);
    await service.bindAccountIdentity(A, bo.id);
    expect(await boundOn(ann.id)).toEqual([]);
    expect(await boundOn(bo.id)).toEqual([A]);
    expect(await ownerOfA()).toBe(bo.id);
    await service.bindAccountIdentity(A, null);
    expect(await ownerOfA()).toBeNull();
    await expect(service.bindAccountIdentity(A, 'nobody')).rejects.toMatchObject({ status: 404 });
  });

  it('a paired computer’s newer record brings its bindings; an older computer’s (no field) keeps the ones here', async () => {
    const ann = await service.create({ name: 'Ann' });
    const [wire] = (await service.wire()).filter((p) => p.id === ann.id);
    await service.merge([{ ...wire, accounts: [{ identity: A, at: '1', bound: true }, 'not an identity'] as never, clock: `${wire?.clock}z` }]);
    expect(await boundOn(ann.id)).toEqual([A]);
    // An older computer renames Ann: its record has no `accounts`.
    const { accounts: _gone, ...older } = { ...(await service.wire()).find((p) => p.id === ann.id) };
    await service.merge([{ ...older, name: 'Ann B', clock: `${older.clock}z` }]);
    expect(await boundOn(ann.id)).toEqual([A]);
    expect((await service.list()).find((p) => p.id === ann.id)?.name).toBe('Ann B');
  });

  it('an unrelated later edit of a profile on another computer never brings back a binding moved since (each bind has its own clock)', async () => {
    const ann = await service.create({ name: 'Ann' });
    const bo = await service.create({ name: 'Bo' });
    await service.bindAccountIdentity(A, ann.id);
    // A paired computer still has Ann's record with A bound, and renames her later than the move below.
    const stale = (await service.wire()).find((p) => p.id === ann.id);
    await service.bindAccountIdentity(A, bo.id);
    expect(await ownerOfA()).toBe(bo.id);
    await service.merge([{ ...stale, name: 'Ann R', clock: `${(await service.wire()).find((p) => p.id === ann.id)?.clock}z` } as never]);
    expect((await service.list()).find((p) => p.id === ann.id)?.name).toBe('Ann R');
    expect(await ownerOfA()).toBe(bo.id);
    // And the other way: an older record here takes a paired computer's newer bind even when the record here wins.
    const carol = await service.create({ name: 'Carol' });
    const remote = (await service.wire()).find((p) => p.id === carol.id);
    await service.update(carol.id, { color: 'amber' });
    await service.merge([{ ...remote, accounts: [{ identity: A, at: 'zzzz', bound: true }] } as never]);
    expect((await service.list()).find((p) => p.id === carol.id)?.color).toBe('amber');
    expect(await ownerOfA()).toBe(carol.id);
  });

  it('merging two profiles keeps both one’s accounts on the survivor; only an admin may bind (the ruling)', async () => {
    const ann = await service.create({ name: 'Ann', password: 'ann-secret' });
    const bo = await service.create({ name: 'Bo' });
    await service.bindAccountIdentity(A, ann.id);
    await service.bindAccountIdentity('claude:b@example.test', bo.id);
    // Not an admin: refused, even for its own profile and with a password.
    await expect(service.authorizeAccountBinding(ann.id, ann.id)).rejects.toMatchObject({ status: 403, code: 'admin-only' });
    await expect(service.authorizeAccountBinding(bo.id, null)).rejects.toMatchObject({ status: 403 });
    await expect(service.authorizeAccountBinding(null, ann.id)).rejects.toMatchObject({ status: 403 });
    // Switchboard's own work, an admin: yes; a profile that does not exist: 404.
    await expect(service.authorizeAccountBinding('*', bo.id)).resolves.toBeUndefined();
    await expect(service.authorizeAccountBinding('*', 'nobody')).rejects.toMatchObject({ status: 404 });
    const { survivor } = await service.mergeProfiles({ a: ann.id, b: bo.id, passwordA: 'ann-secret' });
    expect(await boundOn(survivor.id)).toEqual(expect.arrayContaining([A, 'claude:b@example.test']));
    expect(await ownerOfA()).toBe(survivor.id);
    expect(identityOwnerOf(await service.bindingProfiles(), 'claude:b@example.test')).toBe(survivor.id);
  });

  it('deleting a profile frees its accounts (Everyone again; the tombstone carries it); a namesake never inherits them', async () => {
    const ann = await service.create({ name: 'Ann' });
    await service.bindAccountIdentity(A, ann.id);
    await service.remove(ann.id, {});
    expect(await ownerOfA()).toBeNull();
    expect(await service.liveOrNull(ann.id)).toBeNull();
    // A new profile of the same name is another person's: this computer's bindings of the old one don't go to it.
    const twin = await service.create({ name: 'Ann' });
    const snapshot = await service.bindingSnapshot();
    expect(snapshot.liveOf(ann.id)).toBeNull();
    expect(snapshot.liveOf(twin.id)).toBe(twin.id);
    expect(accountOwner({ accountId: 'cx', identity: null, profiles: snapshot.profiles, local: { cx: ann.id }, liveOf: snapshot.liveOf })).toBeNull();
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