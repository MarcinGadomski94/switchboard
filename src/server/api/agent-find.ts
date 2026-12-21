import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AGENT_FIND_CREW,
  AGENT_FIND_LIMIT,
  AGENT_FIND_LIMIT_MAX,
  AGENT_FIND_STATES,
  AGENT_FIND_TEXT_MAX,
  AGENT_FIND_TODOS,
  type AgentFindResult,
  type AgentFindRow,
  type AgentNames,
  bestMatch,
  suggestions,
} from '../../core/agent-find.ts';
import { type TerminalAgentRow, parseTerminalAgents } from '../../core/hooks.ts';
import { parseRemoteId } from '../../core/peers.ts';
import { normalizeTitle } from '../../core/text-match.ts';
import { AGENT_SESSION_HEADER } from '../../core/todos.ts';
import { type ProfileScope, scopeSees } from '../../core/user-profiles.ts';
import type { SessionRecord } from '../db/repos/sessions.ts';
import { runCommand, succeeded } from '../exec.ts';
import { toOwnedLoop } from '../loops/owned-wire.ts';
import type { ApiContext } from '../routes.ts';
import { childEnv } from '../supervisor/argv.ts';

/**
 * D202 · `GET /agent/v1/agents` (`docs/mcp.md` → *Finding another agent*): the `agent_find` tool's
 * answer. Reads only: nothing is started, woken or messaged, and no conversation text is given.
 *
 * `SendMessage` reaches the live Claude Code sessions of the caller's own account (its config
 * folder), by the names `claude agents --json` prints there: an address is given only for those,
 * and only while the name is one session's.
 */

type Query = Readonly<Record<string, string | undefined>>;
type Crew = NonNullable<AgentFindRow['crew']>;

/** What the lookup needs of the crews (`TeamService`). */
export interface AgentFindCrews {
  /** The crew membership of session `sessionId` on machine `machineId` (`null`: this one). */
  crewOf(machineId: string | null, sessionId: string): Crew | null;
  crewNames(): ReadonlyArray<{ readonly name: string; readonly profileId: string }>;
}

/** One candidate before matching and paging. */
interface Candidate {
  /** Its Switchboard session on this computer (todos, loops); `null` for a paired computer's or a terminal's. */
  readonly localId: string | null;
  readonly row: Omit<AgentFindRow, 'matched_on' | 'match_score'>;
}

class BadQuery extends Error {}

function oneOf<T extends string>(query: Query, key: string, allowed: readonly T[]): T {
  const value = query[key] ?? allowed[0];
  if (!allowed.includes(value as T)) throw new BadQuery(`${key} must be one of: ${allowed.join(', ')}`);
  return value as T;
}

function whole(query: Query, key: string, fallback: number, min: number, max: number): number {
  const value = query[key] === undefined ? fallback : Number(query[key]);
  if (!Number.isInteger(value) || value < min || value > max) throw new BadQuery(key === 'cursor' ? 'cursor must be the next_cursor of an earlier answer' : `${key} must be a whole number from ${min} to ${max}`);
  return value;
}

function text(query: Query, key: string): string {
  const value = (query[key] ?? '').trim();
  if (value.length > AGENT_FIND_TEXT_MAX) throw new BadQuery(`${key} must be at most ${AGENT_FIND_TEXT_MAX} characters`);
  return value;
}

export async function registerAgentFindRoutes(app: FastifyInstance, context: ApiContext, crews: AgentFindCrews): Promise<void> {
  const { store, supervisor, accounts, peers, hooks } = context;

  /** The live Claude Code sessions of the caller's account, as `ListAgents` names them; `null` when the CLI did not answer. */
  async function liveOf(profileId: string | null): Promise<TerminalAgentRow[] | null> {
    try {
      const env = { ...childEnv(supervisor.environment), ...(await accounts.envFor(profileId, 'claude')) };
      const result = await runCommand(await supervisor.cliRegistry.command('claude'), ['agents', '--json'], { cwd: context.config.dataDir, env, timeoutMs: 10_000 });
      return succeeded(result) ? parseTerminalAgents(result.stdout) : null;
    } catch {
      return null;
    }
  }

  async function candidates(callerId: string, scope: ProfileScope): Promise<Candidate[]> {
    const sees = (id: string, hint?: string | null): boolean => context.userProfiles?.sees(scope, id, hint) ?? true;
    const running = new Map(supervisor.liveSessions().map((live) => [live.id, live]));
    const caller = await store.sessions.get(callerId);
    const callerOnClaude = (caller?.provider ?? 'claude') === 'claude';
    const [records, listed, terminals] = await Promise.all([
      store.sessions.list({ closed: false }),
      callerOnClaude ? liveOf(running.get(callerId)?.profileId ?? caller?.profileId ?? null) : null,
      hooks.listTerminals({ fresh: false }).catch(() => []),
    ]);
    const rows = new Map((listed ?? []).map((row) => [row.sessionId, row]));
    const names = new Map<string, number>();
    for (const row of rows.values()) if (row.name) names.set(row.name.toLowerCase(), (names.get(row.name.toLowerCase()) ?? 0) + 1);

    const addressOf = (row: TerminalAgentRow | undefined, record: SessionRecord | null, stopped: boolean): Pick<AgentFindRow, 'address' | 'address_note'> => {
      const none = (note: string) => ({ address: null, address_note: note });
      if (stopped) return none('It is not running, so SendMessage cannot reach it.');
      if (record && record.provider !== 'claude') return none(`It runs on ${record.provider}, not Claude Code: SendMessage cannot reach it. Ask the user to pass the message on in Switchboard.`);
      if (!callerOnClaude) return none('This session does not run on Claude Code, so it has no SendMessage.');
      if (listed === null) return none('The list of live sessions could not be read just now: use ListAgents for its address.');
      if (!row?.name) return none('It is not in this account’s list of live sessions (it probably runs under another account): SendMessage cannot reach it. Ask the user to pass the message on in Switchboard.');
      if ((names.get(row.name.toLowerCase()) ?? 0) > 1) return none('Another live session has the same name: call ListAgents and take the name with its [ref], telling them apart by started_at.');
      return { address: row.name, address_note: null };
    };

    const out: Candidate[] = [];
    const known = new Set<string>();
    for (const record of records) {
      if (supervisor.isStarting(record.id) || !sees(record.id)) continue;
      known.add(record.claudeSessionId);
      const row = rows.get(record.claudeSessionId);
      const live = running.get(record.id);
      const terminal = terminals.find((entry) => entry.id === record.claudeSessionId);
      const status = live ? (live.idle ? 'idle' : 'busy') : (row?.status ?? terminal?.status ?? null);
      const stopped = !live && !row && !terminal;
      out.push({
        localId: record.id,
        row: {
          ...addressOf(row, record, stopped),
          session_name: row?.name ?? terminal?.name ?? record.title ?? record.name,
          title: record.title,
          crew: crews.crewOf(null, record.id),
          state: stopped ? 'stopped' : status === 'busy' ? 'running_busy' : 'running_idle',
          location: 'this_machine',
          computer: null,
          how_to_start: !stopped ? null : record.hooked ? 'It was started in a terminal: ask the user to start it again there.' : 'Ask the user to open it in Switchboard and send it a message: that starts it again.',
          is_self: record.id === callerId,
          started_at: row?.startedAt ? new Date(row.startedAt).toISOString() : null,
          last_active_at: record.lastActivityAt,
        },
      });
    }
    // Sessions of the caller's account started outside Switchboard (ListAgents shows them too); one Switchboard holds but the caller may not see, or an archived one, stays out.
    for (const row of rows.values()) {
      if (known.has(row.sessionId) || (await store.sessions.getByClaudeSessionId(row.sessionId))) continue;
      out.push({
        localId: null,
        row: {
          ...addressOf(row, null, false),
          session_name: row.name ?? row.sessionId,
          title: null,
          crew: null,
          state: row.status === 'busy' ? 'running_busy' : 'running_idle',
          location: 'this_machine',
          computer: null,
          how_to_start: null,
          is_self: false,
          started_at: row.startedAt ? new Date(row.startedAt).toISOString() : null,
          last_active_at: null,
        },
      });
    }
    for (const session of peers.remoteSessions()) {
      const remote = parseRemoteId(session.id);
      if (!remote || session.closedAt || !sees(session.id, session.userProfileId ?? null)) continue;
      const computer = session.machine?.name ?? 'another computer';
      out.push({
        localId: null,
        row: {
          address: null,
          address_note: `It is on the paired computer ${computer}: Switchboard cannot tell whether SendMessage reaches it. Look for it in ListAgents, else ask the user to pass the message on in Switchboard.`,
          session_name: session.title ?? session.name,
          title: session.title ?? null,
          crew: crews.crewOf(remote.machineId, remote.id),
          state: !session.live ? 'stopped' : session.activity ? 'running_busy' : 'running_idle',
          location: 'paired_computer',
          computer,
          how_to_start: session.live ? null : `Ask the user to open it in Switchboard and send it a message: that starts it again on ${computer}.`,
          is_self: false,
          started_at: null,
          last_active_at: session.lastActivityAt,
          open_todos: null,
          loops: (session.ownedLoops ?? []).filter((loop) => loop.state !== 'ended').map((loop) => ({ id: loop.id, label: loop.title, schedule: loop.scheduleText, next_run: loop.nextFireAt })),
        },
      });
    }
    return out;
  }

  /** The open todos and loops of a page's rows. */
  async function withWork(page: readonly (Candidate & { readonly row: AgentFindRow })[]): Promise<AgentFindRow[]> {
    const todos = await store.todos.listFor(page.flatMap(({ localId }) => (localId ? [localId] : [])));
    return Promise.all(
      page.map(async ({ localId, row }) => {
        if (!localId) return { open_todos: null, loops: [], ...row };
        const open = (todos.get(localId) ?? []).filter((todo) => todo.state !== 'done').sort((a, b) => Number(b.state === 'in_progress') - Number(a.state === 'in_progress'));
        const loops = (await store.sessionLoops.list(localId)).map(toOwnedLoop).filter((loop) => loop.state !== 'ended');
        return {
          ...row,
          open_todos: open.slice(0, AGENT_FIND_TODOS).map((todo) => ({ id: todo.id, title: todo.title, status: todo.state, priority: todo.priority })),
          loops: loops.map((loop) => ({ id: loop.id, label: loop.title, schedule: loop.scheduleText, next_run: loop.nextFireAt })),
        };
      }),
    );
  }

  async function find(request: FastifyRequest, query: Query): Promise<AgentFindResult> {
    const wanted = text(query, 'query');
    const teamName = text(query, 'team');
    const crew = oneOf(query, 'crew', AGENT_FIND_CREW);
    const state = oneOf(query, 'state', AGENT_FIND_STATES);
    const limit = whole(query, 'limit', AGENT_FIND_LIMIT, 1, AGENT_FIND_LIMIT_MAX);
    const from = whole(query, 'cursor', 0, 0, 1_000_000);
    const scope = request.userProfileScope;
    if (teamName !== '') {
      const teams = crews.crewNames().filter((entry) => scopeSees(scope, entry.profileId)).map((entry) => entry.name);
      if (!teams.some((name) => normalizeTitle(name) === normalizeTitle(teamName))) throw new BadQuery(`No team named '${teamName}'. ${teams.length > 0 ? `Teams: ${teams.join(', ')}.` : 'There are no teams.'}`);
    }
    const header = request.headers[AGENT_SESSION_HEADER];
    const all = (await candidates(typeof header === 'string' ? header : '', scope)).filter(
      ({ row }) =>
        (teamName === '' || (row.crew !== null && normalizeTitle(row.crew.team) === normalizeTitle(teamName))) &&
        (crew === 'any' || (row.crew !== null) === (crew === 'assigned')) &&
        (state === 'any' || (row.state === 'stopped') === (state === 'stopped')),
    );
    const namesOf = ({ row }: Candidate): AgentNames => ({ crew_name: row.crew?.name ?? null, team: row.crew?.team ?? null, session_name: row.session_name, title: row.title });
    const found = all
      .flatMap((candidate) => {
        const match = wanted === '' ? null : bestMatch(wanted, namesOf(candidate));
        return wanted !== '' && !match ? [] : [{ ...candidate, row: { ...candidate.row, matched_on: match?.field ?? null, match_score: match?.score ?? null } satisfies AgentFindRow }];
      })
      .sort(
        (a, b) =>
          (b.row.match_score ?? 0) - (a.row.match_score ?? 0) ||
          Number(a.row.state === 'stopped') - Number(b.row.state === 'stopped') ||
          (b.row.last_active_at ?? '').localeCompare(a.row.last_active_at ?? ''),
      );
    const page = found.slice(from, from + limit);
    const results = query['include_work'] === 'false' ? page.map(({ row: { open_todos: _todos, loops: _loops, ...row } }) => row) : await withWork(page);
    return {
      results,
      did_you_mean: found.length === 0 && wanted !== '' ? suggestions(wanted, all.map(namesOf)) : [],
      total: found.length,
      next_cursor: from + limit < found.length ? String(from + limit) : null,
    };
  }

  app.get<{ Querystring: Record<string, string | undefined> }>('/agent/v1/agents', async (request, reply) => {
    try {
      return await find(request, request.query);
    } catch (error) {
      if (error instanceof BadQuery) return reply.code(422).send({ error: 'invalid', message: error.message });
      throw error;
    }
  });
}
