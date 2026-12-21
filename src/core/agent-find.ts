/**
 * D202 · the `agent_find` tool of the built-in `switchboard` MCP server (`docs/mcp.md`): another
 * agent by its crew name, crew, session name or title, with the address `SendMessage` takes. Its
 * definition and the matching (pure; `tests/core/agent-find.test.ts`) live here; the helper
 * (`src/hook/sb-mcp.ts`) calls `GET /agent/v1/agents` (`src/server/api/agent-find.ts`).
 */
import { editDistance, normalizeTitle } from './text-match.ts';
import type { TodoToolDefinition } from './todos.ts';

export const AGENT_FIND_TOOL_NAME = 'agent_find';
export const AGENT_FIND_CREW = ['any', 'assigned', 'unassigned'] as const;
export const AGENT_FIND_STATES = ['any', 'running', 'stopped'] as const;
export const AGENT_FIND_LIMIT = 20;
export const AGENT_FIND_LIMIT_MAX = 100;
/** The longest query or team name read. */
export const AGENT_FIND_TEXT_MAX = 200;
/** Open todos listed per agent, and suggestions given when nothing matched. */
export const AGENT_FIND_TODOS = 5;
export const AGENT_FIND_SUGGESTIONS = 3;

/** What a query is compared with, in the order a tie is reported. */
export type AgentMatchField = 'crew_name' | 'team' | 'session_name' | 'title';
export type AgentFindState = 'running_idle' | 'running_busy' | 'stopped';

/** One agent `agent_find` found. */
export interface AgentFindRow {
  /** What `SendMessage` takes; `null` when a message cannot be addressed by name ({@link AgentFindRow.address_note} says why). */
  readonly address: string | null;
  readonly address_note: string | null;
  readonly session_name: string;
  readonly title: string | null;
  readonly crew: { readonly name: string; readonly team: string; readonly role: string | null } | null;
  readonly state: AgentFindState;
  readonly location: 'this_machine' | 'paired_computer';
  /** The paired computer's name; `null` on this one. */
  readonly computer: string | null;
  /** Only on a stopped agent. */
  readonly how_to_start: string | null;
  readonly is_self: boolean;
  /** When its process started, as `ListAgents` counts it; `null` when it is not in the caller's list. */
  readonly started_at: string | null;
  readonly last_active_at: string | null;
  /** `null`: not known here (a paired computer's agent). Left out with `include_work: false`. */
  readonly open_todos?: ReadonlyArray<{ readonly id: string; readonly title: string; readonly status: string; readonly priority: string }> | null;
  readonly loops?: ReadonlyArray<{ readonly id: string; readonly label: string; readonly schedule: string; readonly next_run: string | null }>;
  readonly matched_on: AgentMatchField | null;
  /** 1 = the exact name; `null` without a query. */
  readonly match_score: number | null;
}

/** The answer of `agent_find`. */
export interface AgentFindResult {
  readonly results: readonly AgentFindRow[];
  /** Only when nothing matched: names that look alike. Never message one without asking the user. */
  readonly did_you_mean: ReadonlyArray<{ readonly name: string; readonly matched_on: AgentMatchField; readonly session_name: string; readonly team: string | null }>;
  readonly total: number;
  readonly next_cursor: string | null;
}

export const AGENT_FIND_TOOL: TodoToolDefinition = {
  name: AGENT_FIND_TOOL_NAME,
  description:
    'Find another agent session by its Switchboard crew name, team or Claude session name. Sessions with no crew are included. Returns the address to pass to SendMessage, whether the session is running, and what it is working on. Use it before SendMessage whenever the user names an agent by crew or team, or when ListAgents shows no session with that name. When address is null, address_note says why and what to do. Never pick for the user: ask them when another result scores within 0.1 of the best, when the best is not an exact or prefix match (below 0.8), or when only did_you_mean has names. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: AGENT_FIND_TEXT_MAX, description: 'A crew name, team, session name or title. Case, accents and punctuation are ignored and small typing mistakes allowed. Leave out to list every agent.' },
      team: { type: 'string', maxLength: AGENT_FIND_TEXT_MAX, description: 'Only this team (crew), by its name; case is ignored.' },
      crew: { type: 'string', enum: [...AGENT_FIND_CREW], description: 'assigned = only crew members; unassigned = only sessions with no crew; any (default) = both.' },
      state: { type: 'string', enum: [...AGENT_FIND_STATES], description: 'running, stopped, or any (default).' },
      include_work: { type: 'boolean', description: 'Include open todos and loops (default true).' },
      limit: { type: 'integer', minimum: 1, maximum: AGENT_FIND_LIMIT_MAX, description: `How many results (default ${AGENT_FIND_LIMIT}, at most ${AGENT_FIND_LIMIT_MAX}).` },
      cursor: { type: 'string', description: 'next_cursor of the previous answer, for its next page.' },
    },
    additionalProperties: false,
  },
  annotations: { title: 'Find another agent', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** Wrong letters forgiven in a word: two, fewer in a short one (else "qa" would match any two letters). */
function typosAllowed(word: string): number {
  return word.length >= 6 ? 2 : word.length >= 4 ? 1 : 0;
}

/**
 * How well `query` names `text`, 0 to 1: 1 the same (case, accents and punctuation aside), 0.9 its
 * beginning, 0.8 every word is a word of it or starts one, 0.7 and less the same with typing
 * mistakes, 0 no match.
 */
export function matchScore(query: string, text: string): number {
  const wanted = normalizeTitle(query);
  const name = normalizeTitle(text);
  if (wanted === '' || name === '') return 0;
  if (wanted === name) return 1;
  if (name.startsWith(wanted)) return 0.9;
  const words = name.split(' ');
  let typos = 0;
  for (const word of wanted.split(' ')) {
    if (words.some((candidate) => candidate.startsWith(word))) continue;
    const near = words.flatMap((candidate) => {
      const allowed = typosAllowed(word.length > candidate.length ? word : candidate);
      const distance = editDistance(word, candidate, allowed);
      return distance <= allowed ? [distance] : [];
    });
    if (near.length === 0) return 0;
    const nearest = Math.min(...near);
    typos += nearest;
  }
  return typos === 0 ? 0.8 : Math.max(0.4, Math.round((0.75 - 0.05 * typos) * 100) / 100);
}

/** The names an agent goes by. */
export type AgentNames = Readonly<Record<AgentMatchField, string | null>>;
const FIELDS: readonly AgentMatchField[] = ['crew_name', 'team', 'session_name', 'title'];

/** The best of an agent's names for `query`; `null` when none matches. */
export function bestMatch(query: string, names: AgentNames): { readonly field: AgentMatchField; readonly score: number } | null {
  let best: { field: AgentMatchField; score: number } | null = null;
  for (const field of FIELDS) {
    const score = matchScore(query, names[field] ?? '');
    if (score > (best?.score ?? 0)) best = { field, score };
  }
  return best;
}

/** How alike two names are, 0 to 1 (by the letters to change). */
function likeness(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 0 : 1 - editDistance(a, b, longest) / longest;
}

/** The names most like `query` when nothing matched, at most {@link AGENT_FIND_SUGGESTIONS} agents. */
export function suggestions(query: string, agents: readonly AgentNames[]): AgentFindResult['did_you_mean'] {
  const wanted = normalizeTitle(query);
  const wantedWords = wanted.split(' ').filter((word) => word.length > 2);
  return agents
    .flatMap((names) => {
      const scored = FIELDS.map((field) => {
        const name = normalizeTitle(names[field] ?? '');
        const shared = wantedWords.filter((word) => name.split(' ').some((other) => likeness(word, other) >= 0.6)).length / Math.max(1, wantedWords.length);
        return { field, score: name === '' ? 0 : Math.max(likeness(wanted, name), shared > 0 ? 0.4 + shared / 2 : 0) };
      });
      const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
      return best.score >= 0.4 ? [{ names, ...best }] : [];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, AGENT_FIND_SUGGESTIONS)
    .map(({ names, field }) => ({ name: names[field] ?? '', matched_on: field, session_name: names.session_name ?? '', team: names.team }));
}
