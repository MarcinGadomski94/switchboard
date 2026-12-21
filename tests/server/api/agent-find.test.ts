import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentFindResult, AgentFindRow } from '../../../src/core/agent-find.ts';
import { type AgentApi, agentFind } from '../../../src/hook/sb-mcp.ts';
import { buildApp } from '../../../src/server/app.ts';
import { loadConfig } from '../../../src/server/config.ts';
import { agentTokenFor } from '../../../src/server/todos/agent-token.ts';
import { generateToken } from '../../../src/server/token.ts';
import { seedFolder } from '../../helpers/folders.ts';
import { type SupervisorWorld, makeSupervisorWorld, newSession, until, waitForStatus } from '../../helpers/supervisor.ts';

/**
 * D202 · `agent_find` over the real route and live fake-claude sessions (`claude agents --json` is the
 * fake's own): crew names, sessions with no crew, name clashes, other accounts, stopped agents, errors.
 */
const PORT = 4877;
const HOST = `127.0.0.1:${PORT}`;
let world: SupervisorWorld | undefined;
let app: FastifyInstance | undefined;
let token = '';

afterEach(async () => {
  await app?.close();
  await world?.cleanup();
  app = undefined;
  world = undefined;
});

async function setup(): Promise<SupervisorWorld> {
  world = await makeSupervisorWorld();
  token = generateToken();
  const base = loadConfig({ env: { SWITCHBOARD_DATA_DIR: world.root }, platform: 'linux', home: world.root, cwd: world.root });
  await seedFolder(world.store, world.workspace);
  app = await buildApp({ config: { ...base, port: PORT }, token, store: world.store, webRoot: world.root, supervisor: world.supervisor });
  await app.ready();
  return world;
}

async function start(w: SupervisorWorld, name: string, title: string): Promise<string> {
  const { id } = await w.supervisor.start(newSession({ name, title } as never), w.place);
  await waitForStatus(w.store, id, ['done']);
  return id;
}

async function join(sessionId: string, name: string): Promise<void> {
  const answer = await app!.inject({ method: 'POST', url: '/api/team/members', headers: { host: HOST, cookie: `sb_token=${token}`, 'content-type': 'application/json' }, payload: JSON.stringify({ sessionId, name, charter: { owns: 'the backlog' } }) });
  expect(answer.statusCode, answer.body).toBe(201);
}

function apiOf(sessionId: string): AgentApi {
  return async (method, url) => {
    const answer = await app!.inject({ method, url, headers: { host: HOST, 'x-switchboard-session': sessionId, authorization: `Bearer ${agentTokenFor(token, sessionId)}` } });
    return { status: answer.statusCode, body: answer.json() as unknown };
  };
}

async function find(as: string, input: Record<string, unknown> = {}): Promise<AgentFindResult> {
  const answer = await agentFind(apiOf(as), input);
  const text = (answer.content[0] as { text: string }).text;
  expect(answer.isError, text).not.toBe(true);
  return JSON.parse(text) as AgentFindResult;
}
async function refusal(as: string, input: Record<string, unknown>): Promise<string> {
  const answer = await agentFind(apiOf(as), input);
  expect(answer.isError).toBe(true);
  return (answer.content[0] as { text: string }).text;
}
const names = (result: AgentFindResult): string[] => result.results.map((row) => row.session_name);

describe('D202 · agent_find', () => {
  it('finds by crew name, team, session name and title, with the name SendMessage takes, its work, and changes nothing', async () => {
    const w = await setup();
    const me = await start(w, 'caller', 'Caller');
    const debt = await start(w, 'debt', 'Refactor board');
    await join(debt, 'Tech debt handler');
    await w.store.todos.add(debt, { title: 'Split the parser', description: 'd', plan: 'No plan: small', priority: 'high', estimateMinutes: 30 } as never, 'agent');
    // Joining a crew starts its process again: wait until the CLI lists it.
    await until(async () => (await find(me, { query: 'Refactor board' })).results[0]?.address === 'Refactor board', 'the restarted agent in the list');
    const before = await w.store.sessions.get(debt);

    for (const query of ['Tech debt handler', 'tech dept handlr', 'refactor board']) {
      const { results, did_you_mean } = await find(me, { query });
      expect(results, query).toHaveLength(1);
      expect(did_you_mean).toEqual([]);
      expect(results[0]).toMatchObject({ address: 'Refactor board', address_note: null, session_name: 'Refactor board', state: 'running_idle', location: 'this_machine', is_self: false, crew: { name: 'Tech debt handler', role: 'the backlog' }, how_to_start: null, open_todos: [{ title: 'Split the parser', status: 'open', priority: 'high' }], loops: [] });
      expect(results[0]?.started_at).toMatch(/^\d{4}-/);
    }
    expect((await find(me, { query: 'Tech debt handler' })).results[0]).toMatchObject({ matched_on: 'crew_name', match_score: 1 });
    expect((await find(me, { query: 'caller' })).results[0]).toMatchObject({ is_self: true, crew: null });

    const team = (await find(me, { crew: 'assigned' })).results[0]!.crew!.team;
    expect(names(await find(me, { team: team.toUpperCase() }))).toEqual(['Refactor board']);
    expect(names(await find(me, { crew: 'unassigned' }))).toEqual(['Caller']);
    expect((await find(me, { query: 'debt', include_work: false })).results[0]).not.toHaveProperty('open_todos');

    // Nothing written: the agent as it was, no address or conversation text beyond the contract.
    expect(await w.store.sessions.get(debt)).toEqual(before);

    const none = await find(me, { query: 'tech support' });
    expect(none).toMatchObject({ results: [], total: 0, next_cursor: null });
    expect(none.did_you_mean.map((entry) => entry.name)).toEqual(['Tech debt handler']);

    expect(await refusal(me, { team: 'Nobody' })).toContain(`No team named 'Nobody'. Teams: ${team}`);
    expect(await refusal(me, { crew: 'some' })).toBe('crew must be one of: any, assigned, unassigned');
    expect(await refusal(me, { state: 'busy' })).toBe('state must be one of: any, running, stopped');
    expect(await refusal(me, { limit: 0 })).toContain('limit must be');
    expect(await refusal(me, { cursor: 'x' })).toContain('next_cursor');
  }, 60_000);

  it('gives both agents of one name without an address, a stopped one last with how to start it, and never an archived one', async () => {
    const w = await setup();
    const me = await start(w, 'caller', 'Caller');
    await start(w, 'twin-a', 'Acme QA');
    await start(w, 'twin-b', 'Acme QA');
    const idle = (await w.store.sessions.create({ name: 'acme-qa-old', title: 'Acme QA', claudeSessionId: randomUUID(), attached: true })).id;
    const gone = (await w.store.sessions.create({ name: 'acme-qa-gone', title: 'Acme QA', claudeSessionId: randomUUID(), attached: true })).id;
    await w.store.sessions.update(gone, { closedAt: new Date().toISOString() });
    await w.store.sessions.update(idle, { lastActivityAt: '2999-01-01T00:00:00.000Z' });

    const { results, total } = await find(me, { query: 'acme qa' });
    expect(total).toBe(3);
    expect(results.map((row: AgentFindRow) => [row.state, row.address])).toEqual([['running_idle', null], ['running_idle', null], ['stopped', null]]);
    expect(results[0]?.address_note).toContain('ListAgents');
    expect(results[2]?.how_to_start).toContain('open it in Switchboard');
    expect(names(await find(me, { state: 'stopped' }))).toEqual(['Acme QA']);

    const first = await find(me, { query: 'acme qa', limit: 2 });
    expect(first.next_cursor).toBe('2');
    expect((await find(me, { query: 'acme qa', limit: 2, cursor: first.next_cursor })).results.map((row) => row.state)).toEqual(['stopped']);
  }, 60_000);

  it('says when SendMessage cannot reach it: another account; and hides another profile’s agents', async () => {
    const w = await setup();
    const ann = (await app!.inject({ method: 'POST', url: '/api/user-profiles', headers: { host: HOST, cookie: `sb_token=${token}`, 'content-type': 'application/json' }, payload: JSON.stringify({ name: 'Ann', color: 'green' }) })).json() as { id: string };
    const hers = (await w.store.sessions.create({ name: 'private', title: 'Private', claudeSessionId: randomUUID(), attached: true, userProfileId: ann.id })).id;
    const me = await start(w, 'caller', 'Caller');
    const other = await w.accounts.create({ cli: 'claude', name: 'Second' });
    const { id } = await w.supervisor.start(newSession({ name: 'elsewhere', title: 'Elsewhere', profileId: other.id } as never), w.place);
    await waitForStatus(w.store, id, ['done']);
    const [row] = (await find(me, { query: 'elsewhere' })).results;
    expect(row?.state).toBe('running_idle');
    expect(w.supervisor.liveSessions().find((live) => live.id === id)?.profileId).toBe(other.id);
    expect(row?.address).toBeNull();
    expect(row?.address_note).toContain('another account');
    // An agent of another user profile is not there at all, not even as a suggestion.
    expect(await find(me, { query: 'private' })).toMatchObject({ results: [], did_you_mean: [] });
    expect(names(await find(hers))).toContain('Private');
    expect(names(await find(hers))).not.toContain('Elsewhere');
  }, 60_000);

  it('Switchboard not reachable: an error that sends the caller to ListAgents', async () => {
    const answer = await agentFind(async () => Promise.reject(new Error('connect ECONNREFUSED')), { query: 'qa' });
    expect(answer.isError).toBe(true);
    expect((answer.content[0] as { text: string }).text).toContain('ListAgents');
  });
});
