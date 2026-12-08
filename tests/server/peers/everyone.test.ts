import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InboxItem, Session } from '../../../src/core/api.ts';
import type { TeamSummary } from '../../../src/core/team.ts';
import type { UserProfile, UserProfilesView } from '../../../src/core/user-profiles.ts';
import { TOKEN_FILE } from '../../../src/server/token.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { type PeerNode, pairedNodes, waitFor } from '../../helpers/peers.ts';

/**
 * D193 with two real Switchboard processes (`docs/peers.md` → *Everyone*): Ann starts an agent for
 * Everyone on A; on B, both Default and Ann list it and get its Needs-you item, and its profile
 * stays Everyone (never translated to a profile on B).
 */

let tmp: string;
let nodes: PeerNode[] = [];

beforeEach(async () => {
  tmp = await makeTempDir('peers-everyone');
});
afterEach(async () => {
  await Promise.all(nodes.map((node) => node.server.stop()));
  nodes = [];
  await removeTempDir(tmp);
});

async function inProfile(node: PeerNode, profile: string): Promise<(method: string, route: string, body?: unknown) => Promise<{ status: number; body: unknown }>> {
  const token = (await readFile(path.join(node.dataDir, TOKEN_FILE), 'utf8')).trim();
  const switched = await fetch(`${node.baseUrl}/api/user-profiles/switch`, { method: 'POST', headers: { cookie: `sb_token=${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: profile }) });
  await switched.text();
  const cookie = `sb_token=${token}; ${String(switched.headers.get('set-cookie')).split(';')[0]}`;
  return async (method, route, body) => {
    const response = await fetch(`${node.baseUrl}${route}`, { method, headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  };
}

describe('D193 · Everyone across paired computers', () => {
  it('an Everyone agent on A is listed and answerable on B in every profile', async () => {
    const { a, b, aId } = await pairedNodes(tmp);
    nodes.push(a, b);
    const ann = (await a.call('POST', '/api/user-profiles', { name: 'Ann' })).body as UserProfile;
    await waitFor('Ann on B', async () => (((await b.call('GET', '/api/user-profiles')).body as UserProfilesView).profiles.some((profile) => profile.id === ann.id) ? true : null), 30_000);
    const annOnA = await inProfile(a, ann.id);
    const created = await annOnA('POST', '/api/sessions', { name: 'shared-asks', task: '[fake:ask-2q] Ask me two questions.', folder: a.folderId, worktrees: false, ultracode: false, userProfileId: 'everyone' });
    expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
    const session = created.body as Session;
    expect(session.userProfileId).toBe('everyone');
    const remote = `r~${aId}~${session.id}`;
    for (const profile of ['default', ann.id]) {
      const onB = await inProfile(b, profile);
      const item = await waitFor(`the item on B in ${profile}`, async () => ((await onB('GET', '/api/inbox')).body as InboxItem[]).find((candidate) => candidate.sessionId === remote) ?? null, 60_000);
      expect(item.userProfileId).toBe('everyone');
      const listed = ((await onB('GET', '/api/sessions')).body as Session[]).find((candidate) => candidate.id === remote);
      expect(listed?.userProfileId).toBe('everyone');
      expect((await onB('GET', `/api/sessions/${encodeURIComponent(remote)}`)).status).toBe(200);
    }
    // A's own Default browser sees it too.
    expect(((await a.call('GET', '/api/sessions')).body as Session[]).some((candidate) => candidate.id === session.id)).toBe(true);
  }, 150_000);

  it('a crew Ann shares with Everyone on A shows, marked Everyone, to B’s Default with its teammate', async () => {
    const { a, b, aId } = await pairedNodes(tmp);
    nodes.push(a, b);
    const ann = (await a.call('POST', '/api/user-profiles', { name: 'Ann' })).body as UserProfile;
    await waitFor('Ann on B', async () => (((await b.call('GET', '/api/user-profiles')).body as UserProfilesView).profiles.some((profile) => profile.id === ann.id) ? true : null), 30_000);
    const annOnA = await inProfile(a, ann.id);
    const created = await annOnA('POST', '/api/sessions', { name: 'ann-dev', task: 'Say hi.', folder: a.folderId, worktrees: false, ultracode: false });
    expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
    const session = created.body as Session;
    const crew = (await annOnA('POST', '/api/team/teams', { name: 'Shared crew' })).body as TeamSummary;
    const adopted = await annOnA('POST', '/api/team/members', { sessionId: session.id, name: 'Ann dev', teamId: crew.id });
    expect(adopted.status, JSON.stringify(adopted.body)).toBe(201);
    const defaultOnB = await inProfile(b, 'default');
    const hidden = ((await defaultOnB('GET', '/api/team/teams')).body as TeamSummary[]).some((team) => team.id === crew.id);
    expect(hidden).toBe(false);
    expect((await annOnA('PUT', `/api/team/teams/${crew.id}/user-profile`, { userProfileId: 'everyone' })).status).toBe(200);
    const seen = await waitFor('the crew on B in Default', async () => ((await defaultOnB('GET', '/api/team/teams')).body as TeamSummary[]).find((team) => team.id === crew.id) ?? null, 60_000);
    expect(seen.userProfileId).toBe('everyone');
    const remote = `r~${aId}~${session.id}`;
    const mate = await waitFor('the teammate on B in Default', async () => ((await defaultOnB('GET', '/api/sessions')).body as Session[]).find((candidate) => candidate.id === remote) ?? null, 60_000);
    expect(mate.userProfileId).toBe('everyone');
  }, 150_000);
});
