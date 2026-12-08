import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYONE_USER_PROFILE_ID } from '../../../src/core/user-profiles.ts';
import type { Store } from '../../../src/server/db/store.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { UserProfileService } from '../../../src/server/user-profiles/service.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { openTempStore } from '../../helpers/store.ts';

/**
 * D193 review: a paired computer's profile records never merge anything into Everyone (a tombstone
 * naming `everyone` as its survivor keeps its agents where they are), never make it this computer's
 * Default, and a profile one of them still calls "Everyone" is renamed here.
 */

let tmp: string;
let store: Store;
let service: UserProfileService;

beforeEach(async () => {
  tmp = await makeTempDir('everyone-merge');
  store = await openTempStore(tmp);
  service = new UserProfileService({ store, bus: new HubBus(), secret: 'test-secret' });
});

afterEach(async () => {
  await store.close();
  await removeTempDir(tmp);
});

describe('D193 review · profile records and Everyone', () => {
  it('a tombstone merged into "everyone" moves nothing into Everyone', async () => {
    const ann = await service.create({ name: 'Ann' });
    const agent = (await store.sessions.create({ name: 'ann-agent', claudeSessionId: randomUUID(), userProfileId: ann.id })).id;
    const wire = (await service.wire()).find((p) => p.id === ann.id);
    await service.merge([{ ...wire, deletedAt: new Date().toISOString(), mergedInto: EVERYONE_USER_PROFILE_ID, clock: `${wire?.clock}z` } as never]);
    expect((await store.sessions.get(agent))?.userProfileId).not.toBe(EVERYONE_USER_PROFILE_ID);
    expect((await store.userProfiles.get(ann.id))?.mergedInto ?? null).toBeNull();
    // This computer's Default merged "into Everyone" elsewhere: Default stays Default.
    const self = (await service.wire()).find((p) => p.id === 'default');
    await service.merge([{ ...self, deletedAt: new Date().toISOString(), mergedInto: EVERYONE_USER_PROFILE_ID, clock: `${self?.clock}z` } as never]);
    expect(service.selfWireId()).not.toBe(EVERYONE_USER_PROFILE_ID);
    expect((await service.list()).some((p) => p.id === 'default')).toBe(true);
  });

  it('a paired computer’s profile named Everyone is renamed here; one with the reserved id is dropped', async () => {
    const ann = await service.create({ name: 'Ann' });
    const template = (await service.wire()).find((p) => p.id === ann.id);
    const theirs = randomUUID();
    await service.merge([{ ...template, id: theirs, name: 'Everyone', clock: `${template?.clock}z` } as never]);
    expect((await service.list()).find((p) => p.id === theirs)?.name).toBe('Everyone (2)');
    await service.merge([{ ...template, id: EVERYONE_USER_PROFILE_ID, name: 'Sneaky', clock: `${template?.clock}zz` } as never]);
    expect((await service.list()).some((p) => p.id === EVERYONE_USER_PROFILE_ID)).toBe(false);
  });
});
