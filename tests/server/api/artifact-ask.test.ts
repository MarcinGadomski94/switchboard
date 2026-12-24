import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Artifact, ArtifactListItem, ArtifactSaveResult, InboxItem } from '../../../src/core/api.ts';
import { AGENT_SESSION_HEADER } from '../../../src/core/todos.ts';
import { buildApp } from '../../../src/server/app.ts';
import { loadConfig } from '../../../src/server/config.ts';
import type { Store } from '../../../src/server/db/store.ts';
import { agentTokenFor } from '../../../src/server/todos/agent-token.ts';
import { generateToken } from '../../../src/server/token.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { openTempStore } from '../../helpers/store.ts';

/** D211 · an agent's new artifact waits for the developer's Keep, unless scheduled work saves it. */
const PORT = 13001;
const HOST = `127.0.0.1:${PORT}`;
let tmp: string;
let store: Store;
let app: FastifyInstance;
let token: string;
let session: string;

beforeEach(async () => {
  tmp = await makeTempDir('artifact-ask');
  store = await openTempStore(tmp);
  token = generateToken();
  const config = { ...loadConfig({ env: { SWITCHBOARD_DATA_DIR: tmp }, platform: 'linux', home: tmp, cwd: tmp }), port: PORT };
  app = await buildApp({ config, token, store, webRoot: tmp });
  await app.ready();
  session = (await store.sessions.create({ name: 'writer', claudeSessionId: '00000000-0000-4000-8000-000000000001', root: tmp, cwd: tmp })).id;
});
afterEach(async () => {
  await app.close();
  await store.close();
  await removeTempDir(tmp);
});

const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, headers: Record<string, string>, body?: object) => {
  const answer = await app.inject({ method, url, headers: { host: HOST, ...headers }, ...(body ? { payload: body } : {}) });
  return { status: answer.statusCode, body: (answer.body ? answer.json() : null) as unknown };
};
const ui = (method: 'GET' | 'POST' | 'DELETE', url: string, body?: object) => call(method, url, { cookie: `sb_token=${token}`, ...(method === 'GET' ? {} : { origin: `http://${HOST}` }) }, body);
const agent = (method: 'GET' | 'POST', url: string, body?: object) => call(method, url, { authorization: `Bearer ${agentTokenFor(token, session)}`, [AGENT_SESSION_HEADER]: session }, body);
const save = async (body: object = {}) => (await agent('POST', '/agent/v1/artifacts', { title: 'Release plan', kind: 'markdown', content: '# Zebra plan', ...body })).body as ArtifactSaveResult;
const listed = async () => ((await ui('GET', '/api/artifacts')).body as ArtifactListItem[]).map((a) => a.id);
const asks = async () => ((await ui('GET', '/api/inbox')).body as InboxItem[]).filter((item) => item.systemKind === 'artifact-keep');
const said = (text: string, loop?: object) => store.events.append({ sessionId: session, kind: 'ask', payload: { type: 'user', text, uuid: null, ...(loop ? { loop } : {}) } as never });
const found = () => store.db.prepare("SELECT ref FROM search_items WHERE kind = 'artifact'").all().map((row) => row['ref']);

describe('D211 · asking before an artifact is saved', () => {
  it('Keep: hidden until then, one card per artifact also after a new version; later versions do not ask', async () => {
    await said('write a plan');
    const { artifact } = await save();
    expect(artifact.draft).toBe(true);
    expect([await listed(), (await ui('GET', `/api/sessions/${session}/artifacts`)).body, found()]).toEqual([[], [], []]);
    expect(((await agent('GET', '/agent/v1/artifacts')).body as Artifact[]).map((a) => a.id)).toEqual([artifact.id]);
    await save({ id: artifact.id, title: 'Release plan 2', content: '# Better' });
    const [ask, ...more] = await asks();
    expect(more).toEqual([]);
    expect(ask).toMatchObject({ title: 'Release plan 2', sessionId: session, actions: [{ id: 'artifact-keep' }, { id: 'artifact-discard' }] });
    expect(ask?.detail).toContain('# Better');

    expect((await ui('POST', `/api/inbox/${ask?.id}/actions/artifact-keep`)).status).toBeLessThan(300);
    expect([await listed(), found(), await asks()]).toEqual([[artifact.id], [artifact.id], []]);
    expect((await save({ id: artifact.id, content: '# Third' })).artifact.draft).toBeUndefined();
    expect(await asks()).toEqual([]);
  });

  it('Don’t keep: it is gone, and the agent is told not to save it again', async () => {
    await said('write a plan');
    const { artifact } = await save();
    const [ask] = await asks();
    expect((await ui('POST', `/api/inbox/${ask?.id}/actions/artifact-discard`)).status).toBeLessThan(300);
    expect(await store.artifacts.get(artifact.id)).toBeNull();
    const again = await agent('POST', '/agent/v1/artifacts', { id: artifact.id, title: 'Release plan', kind: 'markdown', content: 'x' });
    expect(again).toMatchObject({ status: 409, body: { error: 'declined' } });
  });

  it('a loop’s firing does not ask; the developer’s next message does again; nor with the setting off, nor the developer’s own', async () => {
    await said('sweep', { id: 'l1', label: 'Sweep', run: 1 });
    const byLoop = (await save()).artifact;
    expect([byLoop.draft, await listed(), await asks()]).toEqual([undefined, [byLoop.id], []]);
    await said('and now a plan');
    expect((await save()).artifact.draft).toBe(true);
    await store.settings.set('artifacts.askFirst', false);
    expect((await save()).artifact.draft).toBeUndefined();
    await store.settings.set('artifacts.askFirst', true);
    expect(((await ui('POST', `/api/sessions/${session}/artifacts`, { title: 'Mine', kind: 'markdown', content: 'x' })).body as ArtifactSaveResult).artifact.draft).toBeUndefined();
  });

  it('a routine’s run does not ask until the developer writes to it', async () => {
    const schedule = await store.schedules.create({ name: 'Nightly', cron: '0 3 * * *', template: 'check' } as never);
    await store.schedules.addRun({ scheduleId: schedule.id, sessionId: session, result: 'running' } as never);
    await said('check');
    expect((await save()).artifact.draft).toBeUndefined();
    await said('thanks, write it up');
    expect((await save()).artifact.draft).toBe(true);
  });

  it('a draft whose session was deleted is listed, so nothing is lost', async () => {
    const { artifact } = await save();
    expect(await listed()).toEqual([]);
    await store.sessions.delete(session);
    expect(await listed()).toEqual([artifact.id]);
  });
});
