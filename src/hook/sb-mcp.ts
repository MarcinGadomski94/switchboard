/**
 * D68 (`docs/todos.md` → *The agent's tools*): the built-in `switchboard` MCP
 * server, a stdio helper the session's CLI starts:
 * `node sb-mcp.ts --switchboard-mcp <port> <sessionId>`, with the session's agent
 * token in `SWITCHBOARD_TODO_TOKEN` (never on the argv). Node ≥ 24 runs it
 * directly (type stripping); it imports the official MCP TypeScript SDK and zod
 * from the app's own `node_modules` (runtime dependencies, so a release install's
 * `npm ci --omit=dev` brings them).
 *
 * It is built on the SDK's high-level API: one `McpServer` over a
 * `StdioServerTransport`, each of the ten tools registered with `registerTool`
 * next to its own handler: `todo_list`, `todo_get` (D69), `todo_add`,
 * `todo_update` (D70: with priority and estimate), `todo_start` (D75), `todo_done`, `todo_remove`,
 * each one call to the local Switchboard's `/agent/v1/todos` (127.0.0.1 only), and
 * D89's `artifact_save`, `artifact_list`, `artifact_get` (`/agent/v1/artifacts`), and
 * D94's `loop_create`, `loop_list`, `loop_update`, `loop_pause`, `loop_resume`,
 * `loop_cancel` (`/agent/v1/loops`: loops Switchboard fires itself), and D124's `turn_status`
 * (`/agent/v1/turn-status`: how the turn ends, done or waiting for the developer), and D127's
 * `process_keep` (`/agent/v1/processes/keep`: a process the developer needs kept running), and D202's
 * `agent_find` (`/agent/v1/agents`: another agent by crew, team or name).
 * Names, descriptions, annotations and the instructions come from
 * `src/core/todos.ts` ({@link TODO_TOOLS}) and `src/core/artifacts.ts`
 * ({@link ARTIFACT_TOOLS}); the zod input schemas here carry the
 * same types and take their descriptions from there. The token authorizes that one
 * session's list and artifacts and nothing else; the helper never reads any other
 * file or variable (an `artifact_save` `path` is read by Switchboard, which checks
 * it is inside the session's working folders). A failing call answers a tool error the agent can read (Switchboard
 * not running, an unknown id, a missing field), never a crash.
 */
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
// Team (D100), Plans (D99) and Project memory (D107) hooks: their tools, probed and kept in step live (docs/mcp.md → Tools that appear without a restart).
import { FeatureTools, ListedToolsTransport } from './sb-feature-tools.ts';
import type { Artifact, ArtifactDetail, ArtifactSaveResult, OwnedLoop, SessionProcess, SessionTodo, SessionTodoList } from '../core/api.ts';
import { LOOP_EVERY_MAX, LOOP_MAX_RUNS_MAX, LOOP_TOOLS, loopDetailText, loopListText } from '../core/owned-loops.ts';
import { ARTIFACT_KINDS, ARTIFACT_TOOLS, ARTIFACT_VERSIONS_MAX, artifactLine, artifactListText, artifactSizeLabel } from '../core/artifacts.ts';
import { TURN_ASK_MAX, TURN_STATUSES } from '../core/derive/turn-status.ts';
import { TURN_STATUS_TOOL, turnStatusAnswer } from '../core/turn-status.ts';
import { AGENT_FIND_CREW, AGENT_FIND_LIMIT_MAX, AGENT_FIND_STATES, AGENT_FIND_TEXT_MAX, AGENT_FIND_TOOL } from '../core/agent-find.ts';
import { PROCESS_KEEP_REASON_MAX, PROCESS_KEEP_TOOL, processKeepAnswer } from '../core/process-keep.ts';
import {
  AGENT_MCP_INSTRUCTIONS,
  AGENT_MCP_MARKER,
  AGENT_MCP_SERVER,
  AGENT_SESSION_HEADER,
  AGENT_TOKEN_ENV,
  TODO_ESTIMATE_MAX,
  TODO_PRIORITIES,
  TODO_TOOLS,
  type TodoToolDefinition,
  isTodoPriority,
  todoDetailText,
  todoLine,
  todoListText,
} from '../core/todos.ts';

/** An answer of the local API: status and parsed body. */
export interface ApiAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** How the helper reaches Switchboard (tests pass a stand-in). */
export type AgentApi = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<ApiAnswer>;

/** The local API over loopback HTTP, as session `sessionId` with its agent token (`signal` aborts a request in flight). */
export function loopbackApi(port: number, sessionId: string, token: string, timeoutMs = 15_000, signal?: AbortSignal): AgentApi {
  return (method, route, body) =>
    new Promise((resolve, reject) => {
      const text = body === undefined ? '' : JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: route,
          method,
          headers: {
            host: `127.0.0.1:${port}`,
            authorization: `Bearer ${token}`,
            [AGENT_SESSION_HEADER]: sessionId,
            ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }),
          },
          agent: false,
          ...(signal ? { signal } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown = null;
            try {
              parsed = raw ? (JSON.parse(raw) as unknown) : null;
            } catch {
              parsed = raw;
            }
            resolve({ status: res.statusCode ?? 0, body: parsed });
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.setTimeout(timeoutMs, () => req.destroy(new Error('Switchboard did not answer in time')));
      req.end(text);
    });
}

/** The arguments of a tool call as its handler gets them (the schema's fields, plus any extra key such as D68's `text`). */
export type ToolInput = Readonly<Record<string, unknown>>;

function textResult(text: string, isError = false): CallToolResult {
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The refusal's message (`{ message }` of the API), else the status. */
function failure(answer: ApiAnswer): CallToolResult {
  const message = record(answer.body)['message'];
  if (answer.status === 401) return textResult('Switchboard refused the switchboard tools for this session (the session token does not match).', true);
  return textResult(typeof message === 'string' ? message : `Switchboard answered HTTP ${answer.status}.`, true);
}

function listOf(body: unknown): SessionTodoList | null {
  const value = record(body);
  if (Array.isArray(value['todos'])) return value as unknown as SessionTodoList;
  const list = record(value['list']);
  return Array.isArray(list['todos']) ? (list as unknown as SessionTodoList) : null;
}

/** The list an answer carries, as `todo_list` prints it (`''` when none). */
function summaryOf(body: unknown): string {
  const list = listOf(body);
  return list ? todoListText(list) : '';
}

/** D78: the estimate calibration line an answer carries (`calibration`), `''` when none. */
function calibrationOf(body: unknown): string {
  const line = record(body)['calibration'];
  return typeof line === 'string' && line !== '' ? `\n\n${line}` : '';
}

/** D76: a run session's linked item (`linked` of `GET /agent/v1/todos`), as `todo_list` adds it. */
function linkedOf(body: unknown): string {
  const linked = record(body)['linked'];
  if (!isTodo(linked)) return '';
  return `\n\nThe item you run (in the list of the session that started you):\n${todoLine(linked)}\nMark it done with todo_done [${linked.id}] when it is finished.`;
}

/** The item a mutating answer carries (`{ todo }`). */
function todoOf(body: unknown): SessionTodo | undefined {
  return record(body)['todo'] as SessionTodo | undefined;
}

/** D69: the description and plan a call gives (strings only; `''` removes one on update). */
function notes(input: ToolInput): { description?: string; plan?: string } {
  return {
    ...(typeof input['description'] === 'string' ? { description: input['description'] } : {}),
    ...(typeof input['plan'] === 'string' ? { plan: input['plan'] } : {}),
  };
}

/** D70: the priority and estimate a call gives (`estimate_minutes`, the tool's name, becomes the API's `estimateMinutes`). */
function sizing(input: ToolInput): { priority?: unknown; estimateMinutes?: unknown } {
  const estimate = input['estimate_minutes'] ?? input['estimateMinutes'];
  return {
    ...(input['priority'] !== undefined ? { priority: input['priority'] } : {}),
    ...(estimate !== undefined ? { estimateMinutes: estimate } : {}),
  };
}

/**
 * D70: why a `todo_add` call cannot be sent (its tool schema requires a plan, a
 * priority and an estimate), `null` when it can. The server itself still accepts an
 * older shape (ruling D70); the helper is what the agent's tool reaches.
 */
function missingForAdd(input: ToolInput): string | null {
  const missing: string[] = [];
  if (typeof input['plan'] !== 'string' || input['plan'].trim() === '') missing.push('a plan (a handover plan for an agent, or "No plan: <one-line reason>")');
  if (!isTodoPriority(input['priority'])) missing.push(`a priority (${TODO_PRIORITIES.join(', ')})`);
  const estimate = input['estimate_minutes'] ?? input['estimateMinutes'];
  if (typeof estimate !== 'number' || !Number.isInteger(estimate) || estimate < 1 || estimate > TODO_ESTIMATE_MAX) missing.push(`estimate_minutes (whole minutes an AI agent would take, 1–${TODO_ESTIMATE_MAX})`);
  return missing.length ? `Give ${missing.join(', ')}.` : null;
}

function isTodo(body: unknown): body is SessionTodo {
  const value = record(body);
  return typeof value['id'] === 'string' && typeof (value['title'] ?? value['text']) === 'string';
}

/** The item id a call gives (`[abc]`, as `todo_list` prints it, is fine), `''` when none. */
function idOf(input: ToolInput): string {
  return typeof input['id'] === 'string' ? input['id'].trim().replace(/^\[|\]$/g, '') : '';
}

const NEED_ID = 'Give the item id (todo_list shows it in brackets).';

function itemRoute(id: string): string {
  return `/agent/v1/todos/${encodeURIComponent(id)}`;
}

/** One request to the API: a thrown error (Switchboard down) and a non-2xx answer become tool errors; a 2xx answer's body goes to `done`. */
async function request(api: AgentApi, method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string, body: unknown, done: (body: unknown) => CallToolResult): Promise<CallToolResult> {
  let answer: ApiAnswer;
  try {
    answer = await api(method, route, body);
  } catch (error) {
    return textResult(`Switchboard could not be reached: ${error instanceof Error ? error.message : String(error)}`, true);
  }
  if (answer.status < 200 || answer.status >= 300) return failure(answer);
  return done(answer.body);
}

/** `todo_list`: the compact list (D69). */
export function todoList(api: AgentApi): Promise<CallToolResult> {
  return request(api, 'GET', '/agent/v1/todos', undefined, (body) => textResult(`${summaryOf(body) || 'The todo list is empty.'}${linkedOf(body)}${calibrationOf(body)}`));
}

/** `todo_get`: one item in full (D69). */
export async function todoGet(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = idOf(input);
  if (id === '') return textResult(NEED_ID, true);
  return request(api, 'GET', itemRoute(id), undefined, (body) => (isTodo(body) ? textResult(todoDetailText(body)) : textResult('Switchboard did not answer with the item.', true)));
}

/** `todo_add`: a new item. D70: refuses, sending nothing, without a plan, a priority and an estimate. D69: `text` (the D68 field) still names the title. */
export async function todoAdd(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const title = input['title'] ?? input['text'];
  if (typeof title !== 'string') return textResult('Give the item a title (one short line); add a description, a handover plan, a priority and an estimate too.', true);
  const missing = missingForAdd(input);
  if (missing) return textResult(missing, true);
  return request(api, 'POST', '/agent/v1/todos', { title, ...notes(input), ...sizing(input) }, (body) => {
    const todo = todoOf(body);
    const summary = summaryOf(body);
    return textResult(`${todo ? `Added ${todoLine(todo)}\n\n${summary}` : summary}${calibrationOf(body)}`);
  });
}

/** `todo_update`: changes only the fields given (D69 / D70). */
export async function todoUpdate(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = idOf(input);
  if (id === '') return textResult(NEED_ID, true);
  const title = input['title'] ?? input['text'];
  const patch = { ...(typeof title === 'string' ? { title } : {}), ...notes(input), ...sizing(input) };
  if (Object.keys(patch).length === 0) return textResult('Give a new title, description, plan, priority and / or estimate_minutes.', true);
  return request(api, 'PUT', itemRoute(id), patch, (body) => {
    const todo = todoOf(body);
    const summary = summaryOf(body);
    return textResult(`${todo ? `Updated ${todoLine(todo)}\n\n${summary}` : summary}${calibrationOf(body)}`);
  });
}

/** D75 · `todo_start`: marks an item in progress (the agent started it). */
export async function todoStart(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = idOf(input);
  if (id === '') return textResult(NEED_ID, true);
  return request(api, 'PUT', itemRoute(id), { state: 'in_progress' }, (body) => {
    const todo = todoOf(body);
    const summary = summaryOf(body);
    return textResult(todo ? `Started: ${todoLine(todo)}\nMark it done with todo_done when it is finished.\n\n${summary}` : summary);
  });
}

/** `todo_done`: marks an item done (`done: false` reopens it: open, not started). */
export async function todoDone(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = idOf(input);
  if (id === '') return textResult(NEED_ID, true);
  return request(api, 'PUT', itemRoute(id), { state: input['done'] === false ? 'open' : 'done' }, (body) => {
    const todo = todoOf(body);
    const summary = summaryOf(body);
    const word = todo?.state === 'done' ? 'Done' : 'Reopened';
    return textResult(todo ? `${word}: ${todoLine(todo)}\n\n${summary}` : summary);
  });
}

/** `todo_remove`: removes an item. */
export async function todoRemove(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = idOf(input);
  if (id === '') return textResult(NEED_ID, true);
  return request(api, 'DELETE', itemRoute(id), undefined, (body) => textResult(`Removed.\n\n${summaryOf(body)}`));
}

// ── D89: artifacts ──────────────────────────────────────────────────────

const NEED_ARTIFACT_ID = 'Give the artifact id (artifact_list shows it in brackets).';

/** The artifact id a call gives (`[abc]` is fine), `''` when none. */
function artifactIdOf(input: ToolInput): string {
  return typeof input['id'] === 'string' ? input['id'].trim().replace(/^\[|\]$/g, '') : '';
}

/** D89 · `artifact_save`: a new artifact, or with `id` a new version of one. */
export async function artifactSave(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  if (typeof input['title'] !== 'string' || input['title'].trim() === '') return textResult('Give the artifact a title (one short line).', true);
  if (typeof input['kind'] !== 'string' || !(ARTIFACT_KINDS as readonly string[]).includes(input['kind'])) return textResult(`Give a kind: ${ARTIFACT_KINDS.join(', ')}.`, true);
  const hasContent = typeof input['content'] === 'string';
  const hasPath = typeof input['path'] === 'string' && input['path'].trim() !== '';
  if (!hasContent && !hasPath) return textResult('Give content (the text) or path (a file in the session\'s working folders to copy in).', true);
  const id = artifactIdOf(input);
  const body = {
    title: input['title'],
    kind: input['kind'],
    ...(hasContent ? { content: input['content'] } : {}),
    ...(hasPath ? { path: input['path'] } : {}),
    ...(typeof input['language'] === 'string' ? { language: input['language'] } : {}),
    ...(id !== '' ? { id } : {}),
  };
  return request(api, 'POST', '/agent/v1/artifacts', body, (answer) => {
    const saved = record(answer) as unknown as Partial<ArtifactSaveResult>;
    if (!saved.artifact) return textResult('Switchboard did not answer with the artifact.', true);
    const what = saved.created ? 'Saved a new artifact' : `Saved version ${saved.version} of`;
    return textResult(`${what}: ${artifactLine(saved.artifact)}\nid: ${saved.artifact.id} · version: ${saved.version}\nTo revise it, call artifact_save again with id ${saved.artifact.id}.${saved.artifact.draft ? '\nIt waits for the developer’s OK in Switchboard (it shows in their lists once they keep it). Carry on; do not wait or ask about it.' : ''}`);
  });
}

/** D89 · `artifact_list`: this session's artifacts, compact. */
export function artifactList(api: AgentApi): Promise<CallToolResult> {
  return request(api, 'GET', '/agent/v1/artifacts', undefined, (answer) => textResult(artifactListText(Array.isArray(answer) ? (answer as Artifact[]) : [])));
}

/** D89 · `artifact_get`: one artifact's latest (or named) version, with its text. */
export async function artifactGet(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = artifactIdOf(input);
  if (id === '') return textResult(NEED_ARTIFACT_ID, true);
  const version = input['version'];
  const query = typeof version === 'number' && Number.isInteger(version) ? `?version=${version}` : '';
  return request(api, 'GET', `/agent/v1/artifacts/${encodeURIComponent(id)}${query}`, undefined, (answer) => {
    const detail = record(answer) as unknown as Partial<ArtifactDetail>;
    if (!detail.version || typeof detail.id !== 'string') return textResult('Switchboard did not answer with the artifact.', true);
    const head = `${artifactLine(detail as ArtifactDetail)}\nShowing version ${detail.version.n} of ${detail.versions} (${artifactSizeLabel(detail.version.size)}).`;
    return textResult(detail.version.content === null ? `${head}\nAn image: no text (the developer sees it in the Artifacts tab).` : `${head}\n\n${detail.version.content}`);
  });
}

// ── D94: Switchboard-owned loops ────────────────────────────────────────

const NEED_LOOP_ID = 'Give the loop id (loop_list shows it in brackets).';

/** The loop id a call gives (`[abc]` is fine), `''` when none. */
function loopIdOf(input: ToolInput): string {
  return typeof input['id'] === 'string' ? input['id'].trim().replace(/^\[|\]$/g, '') : '';
}

function loopRoute(id: string, action = ''): string {
  return `/agent/v1/loops/${encodeURIComponent(id)}${action ? `/${action}` : ''}`;
}

function isLoop(body: unknown): body is OwnedLoop {
  const value = record(body);
  return typeof value['id'] === 'string' && typeof value['prompt'] === 'string';
}

/** The loop fields a call gives, as the API takes them (snake_case stays: the server reads both). */
function loopFields(input: ToolInput): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['prompt', 'cron', 'every_minutes', 'at', 'expires_at', 'max_runs', 'label']) {
    if (input[key] !== undefined) out[key] = input[key];
  }
  return out;
}

/** D94 · `loop_create`: a new loop in this session. */
export async function loopCreate(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  if (typeof input['prompt'] !== 'string' || input['prompt'].trim() === '') return textResult('Give the prompt: the message Switchboard sends into this session at each firing.', true);
  const schedules = ['cron', 'every_minutes', 'at'].filter((key) => input[key] !== undefined && input[key] !== null && input[key] !== '');
  if (schedules.length !== 1) return textResult('Give exactly one of cron (a cron expression), every_minutes (an interval in minutes) or at (one ISO 8601 time).', true);
  return request(api, 'POST', '/agent/v1/loops', loopFields(input), (body) =>
    isLoop(body) ? textResult(`${loopDetailText(body, 'Created')}\nSwitchboard sends the prompt into this session at each firing; manage it with loop_list, loop_update, loop_pause, loop_resume and loop_cancel.`) : textResult('Switchboard did not answer with the loop.', true),
  );
}

/** D94 · `loop_list`: this session's loops. */
export function loopList(api: AgentApi): Promise<CallToolResult> {
  return request(api, 'GET', '/agent/v1/loops', undefined, (body) => textResult(loopListText(Array.isArray(body) ? (body as OwnedLoop[]) : [])));
}

/** D94 · `loop_update`: changes only the fields given. */
export async function loopUpdate(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = loopIdOf(input);
  if (id === '') return textResult(NEED_LOOP_ID, true);
  const fields = loopFields(input);
  if (Object.keys(fields).length === 0) return textResult('Give what to change: prompt, a schedule (cron, every_minutes or at), expires_at, max_runs or label.', true);
  return request(api, 'PUT', loopRoute(id), fields, (body) => (isLoop(body) ? textResult(loopDetailText(body, 'Updated')) : textResult('Switchboard did not answer with the loop.', true)));
}

/** D94 · `loop_pause` / `loop_resume`. */
export async function loopAction(api: AgentApi, input: ToolInput, action: 'pause' | 'resume'): Promise<CallToolResult> {
  const id = loopIdOf(input);
  if (id === '') return textResult(NEED_LOOP_ID, true);
  return request(api, 'POST', loopRoute(id, action), {}, (body) =>
    isLoop(body) ? textResult(loopDetailText(body, action === 'pause' ? 'Paused' : 'Resumed')) : textResult('Switchboard did not answer with the loop.', true),
  );
}

/** D94 · `loop_cancel`: the loop is removed. */
export async function loopCancel(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const id = loopIdOf(input);
  if (id === '') return textResult(NEED_LOOP_ID, true);
  return request(api, 'DELETE', loopRoute(id), undefined, () => textResult(`Cancelled loop ${id}: it will not fire again.`));
}

// ── D124: how the turn ends ─────────────────────────────────────────────

/** D124 · `turn_status`: done / waiting_for_you / blocked, with a one-line ask for the last two. */
export async function turnStatus(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const status = input['status'];
  if (typeof status !== 'string' || !(TURN_STATUSES as readonly string[]).includes(status)) return textResult(`Give status: ${TURN_STATUSES.join(', ')}.`, true);
  const ask = typeof input['ask'] === 'string' ? input['ask'].trim() : '';
  if (status !== 'done' && ask === '') return textResult(`Give ask with ${status}: one line saying what the developer must do or answer.`, true);
  if (ask.length > TURN_ASK_MAX) return textResult(`Keep ask to one line of at most ${TURN_ASK_MAX} characters.`, true);
  return request(api, 'POST', '/agent/v1/turn-status', { status, ...(ask !== '' ? { ask } : {}) }, (body) => {
    const wait = record(body);
    return textResult(turnStatusAnswer({ status: status as 'done' | 'waiting_for_you' | 'blocked', ask: typeof wait['ask'] === 'string' ? wait['ask'] : ask || null }));
  });
}

// ── D127: a process the agent leaves for the developer ──────────────────

/** D127 · `process_keep`: keep one of the session's processes running (by pid or a part of its command line), or hand it back. */
export async function processKeep(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const keep = input['keep'];
  if (typeof keep !== 'boolean') return textResult('Give keep: true to keep the process running, false to hand it back.', true);
  const pid = typeof input['pid'] === 'number' && Number.isInteger(input['pid']) && input['pid'] > 0 ? input['pid'] : null;
  const match = typeof input['match'] === 'string' ? input['match'].trim() : '';
  if (pid === null && match === '') return textResult('Give pid (the process id) or match (part of its command line).', true);
  const reason = typeof input['reason'] === 'string' ? input['reason'].trim() : '';
  if (reason.length > PROCESS_KEEP_REASON_MAX) return textResult(`Keep reason to one line of at most ${PROCESS_KEEP_REASON_MAX} characters.`, true);
  return request(api, 'POST', '/agent/v1/processes/keep', { keep, ...(pid !== null ? { pid } : { match }), ...(reason !== '' ? { reason } : {}) }, (body) => {
    const processes = record(body)['processes'];
    if (!Array.isArray(processes)) return textResult('Switchboard did not answer with the processes.', true);
    return textResult(processKeepAnswer(processes as SessionProcess[], keep));
  });
}

/** `agent_find` (D202): the answer as JSON (its fields are the contract). */
export async function agentFind(api: AgentApi, input: ToolInput): Promise<CallToolResult> {
  const query = new URLSearchParams(Object.entries(input).flatMap(([key, value]) => (value === undefined || value === null ? [] : [[key, String(value)] as [string, string]])));
  try {
    const answer = await api('GET', `/agent/v1/agents${query.size > 0 ? `?${query}` : ''}`);
    return answer.status === 200 ? textResult(JSON.stringify(answer.body, null, 2)) : failure(answer);
  } catch (error) {
    return textResult(`Switchboard could not be reached (${error instanceof Error ? error.message : String(error)}). Use ListAgents instead, and tell the user that crew names could not be checked.`, true);
  }
}

/** Tool `name`'s definition in {@link TODO_TOOLS}, (D89) {@link ARTIFACT_TOOLS}, (D94) {@link LOOP_TOOLS}, (D124) {@link TURN_STATUS_TOOL} (D127) {@link PROCESS_KEEP_TOOL} or (D202) {@link AGENT_FIND_TOOL}. */
function tool(name: string): TodoToolDefinition {
  const found = [...TODO_TOOLS, ...ARTIFACT_TOOLS, ...LOOP_TOOLS, TURN_STATUS_TOOL, PROCESS_KEEP_TOOL, AGENT_FIND_TOOL].find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no tool ${name} in TODO_TOOLS / ARTIFACT_TOOLS`);
  return found;
}

/** The description of field `field` of tool `name` in {@link TODO_TOOLS} (the one place the text lives). */
function about(name: string, field: string): string {
  const description = record(record(tool(name).inputSchema['properties'])[field])['description'];
  if (typeof description !== 'string') throw new Error(`no description for ${name}.${field} in TODO_TOOLS`);
  return description;
}

/**
 * Tool `name`'s input schema: the fields' zod types, each optional so a missing
 * one reaches the handler, which says what is missing in its own words (D70);
 * extra keys kept (D68's `text`, an `estimateMinutes`); the JSON Schema's
 * `required` and `additionalProperties: false` declared as {@link TODO_TOOLS} has
 * them, so `tools/list` advertises the same contract.
 */
function inputSchema<Shape extends z.ZodRawShape>(name: string, shape: Shape) {
  const required = tool(name).inputSchema['required'];
  return z.looseObject(shape).meta({ ...(Array.isArray(required) ? { required: [...(required as string[])] } : {}), additionalProperties: false });
}

/** The fields' zod types, described from {@link TODO_TOOLS}. */
const field = {
  id: (name: string) => z.string().describe(about(name, 'id')).optional(),
  title: (name: string) => z.string().describe(about(name, 'title')).optional(),
  description: (name: string) => z.string().describe(about(name, 'description')).optional(),
  plan: (name: string) => z.string().describe(about(name, 'plan')).optional(),
  priority: (name: string) => z.enum(TODO_PRIORITIES as [string, ...string[]]).describe(about(name, 'priority')).optional(),
  estimate: (name: string) => z.int().min(1).max(TODO_ESTIMATE_MAX).describe(about(name, 'estimate_minutes')).optional(),
  done: (name: string) => z.boolean().describe(about(name, 'done')).optional(),
  // D89: the artifact tools' fields.
  text: (name: string, key: string) => z.string().describe(about(name, key)).optional(),
  kind: (name: string) => z.enum(ARTIFACT_KINDS as unknown as [string, ...string[]]).describe(about(name, 'kind')).optional(),
  version: (name: string) => z.int().min(1).max(ARTIFACT_VERSIONS_MAX).describe(about(name, 'version')).optional(),
  // D94: the loop tools' fields.
  every: (name: string) => z.int().min(1).max(LOOP_EVERY_MAX).describe(about(name, 'every_minutes')).optional(),
  expires: (name: string) => z.string().nullable().describe(about(name, 'expires_at')).optional(),
  maxRuns: (name: string) => z.int().min(1).max(LOOP_MAX_RUNS_MAX).nullable().describe(about(name, 'max_runs')).optional(),
};

/** D94: the schedule and limit fields of `loop_create` / `loop_update`. */
function loopShape(name: string) {
  return {
    prompt: field.text(name, 'prompt'),
    cron: field.text(name, 'cron'),
    every_minutes: field.every(name),
    at: field.text(name, 'at'),
    expires_at: field.expires(name),
    max_runs: field.maxRuns(name),
    label: field.text(name, 'label'),
  };
}

/** Runs the calls one at a time, in the order they came (a list after an add sees the add, as before the SDK). */
function inOrder(): <T>(work: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.catch(() => undefined);
    return next;
  };
}

/**
 * The `switchboard` MCP server ({@link AGENT_MCP_SERVER}, with
 * {@link AGENT_MCP_INSTRUCTIONS}) and its nineteen tools (D75: `todo_start`; D89: the three artifact tools; D94: the six loop tools; D124: `turn_status`; D127: `process_keep`; D202: `agent_find`), calling `api`. Connect it to a
 * transport (a `StdioServerTransport` in the helper process).
 */
export function createTodoServer(api: AgentApi, version = '0.0.0'): McpServer {
  const server = new McpServer({ name: AGENT_MCP_SERVER, version }, { instructions: AGENT_MCP_INSTRUCTIONS });
  const serial = inOrder();

  const list = tool('todo_list');
  server.registerTool(
    'todo_list',
    { title: list.annotations.title, description: list.description, inputSchema: inputSchema('todo_list', {}), annotations: { title: list.annotations.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    () => serial(() => todoList(api)),
  );

  const get = tool('todo_get');
  server.registerTool(
    'todo_get',
    { title: get.annotations.title, description: get.description, inputSchema: inputSchema('todo_get', { id: field.id('todo_get') }), annotations: { title: get.annotations.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    (input) => serial(() => todoGet(api, input)),
  );

  const add = tool('todo_add');
  server.registerTool(
    'todo_add',
    {
      title: add.annotations.title,
      description: add.description,
      inputSchema: inputSchema('todo_add', {
        title: field.title('todo_add'),
        description: field.description('todo_add'),
        plan: field.plan('todo_add'),
        priority: field.priority('todo_add'),
        estimate_minutes: field.estimate('todo_add'),
      }),
      annotations: { title: add.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (input) => serial(() => todoAdd(api, input)),
  );

  const update = tool('todo_update');
  server.registerTool(
    'todo_update',
    {
      title: update.annotations.title,
      description: update.description,
      inputSchema: inputSchema('todo_update', {
        id: field.id('todo_update'),
        title: field.title('todo_update'),
        description: field.description('todo_update'),
        plan: field.plan('todo_update'),
        priority: field.priority('todo_update'),
        estimate_minutes: field.estimate('todo_update'),
      }),
      annotations: { title: update.annotations.title, readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (input) => serial(() => todoUpdate(api, input)),
  );

  const start = tool('todo_start');
  server.registerTool(
    'todo_start',
    { title: start.annotations.title, description: start.description, inputSchema: inputSchema('todo_start', { id: field.id('todo_start') }), annotations: { title: start.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    (input) => serial(() => todoStart(api, input)),
  );

  const done = tool('todo_done');
  server.registerTool(
    'todo_done',
    {
      title: done.annotations.title,
      description: done.description,
      inputSchema: inputSchema('todo_done', { id: field.id('todo_done'), done: field.done('todo_done') }),
      annotations: { title: done.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => serial(() => todoDone(api, input)),
  );

  const remove = tool('todo_remove');
  server.registerTool(
    'todo_remove',
    { title: remove.annotations.title, description: remove.description, inputSchema: inputSchema('todo_remove', { id: field.id('todo_remove') }), annotations: { title: remove.annotations.title, readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
    (input) => serial(() => todoRemove(api, input)),
  );

  // D89: the artifact tools.
  const save = tool('artifact_save');
  server.registerTool(
    'artifact_save',
    {
      title: save.annotations.title,
      description: save.description,
      inputSchema: inputSchema('artifact_save', {
        title: field.text('artifact_save', 'title'),
        kind: field.kind('artifact_save'),
        content: field.text('artifact_save', 'content'),
        path: field.text('artifact_save', 'path'),
        language: field.text('artifact_save', 'language'),
        id: field.text('artifact_save', 'id'),
      }),
      annotations: { title: save.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (input) => serial(() => artifactSave(api, input)),
  );

  const artifacts = tool('artifact_list');
  server.registerTool(
    'artifact_list',
    { title: artifacts.annotations.title, description: artifacts.description, inputSchema: inputSchema('artifact_list', {}), annotations: { title: artifacts.annotations.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    () => serial(() => artifactList(api)),
  );

  const read = tool('artifact_get');
  server.registerTool(
    'artifact_get',
    {
      title: read.annotations.title,
      description: read.description,
      inputSchema: inputSchema('artifact_get', { id: field.text('artifact_get', 'id'), version: field.version('artifact_get') }),
      annotations: { title: read.annotations.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => serial(() => artifactGet(api, input)),
  );

  // D94: the loop tools.
  const loopCreateTool = tool('loop_create');
  server.registerTool(
    'loop_create',
    { title: loopCreateTool.annotations.title, description: loopCreateTool.description, inputSchema: inputSchema('loop_create', loopShape('loop_create')), annotations: { title: loopCreateTool.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
    (input) => serial(() => loopCreate(api, input)),
  );
  const loopListTool = tool('loop_list');
  server.registerTool(
    'loop_list',
    { title: loopListTool.annotations.title, description: loopListTool.description, inputSchema: inputSchema('loop_list', {}), annotations: { title: loopListTool.annotations.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    () => serial(() => loopList(api)),
  );
  const loopUpdateTool = tool('loop_update');
  server.registerTool(
    'loop_update',
    {
      title: loopUpdateTool.annotations.title,
      description: loopUpdateTool.description,
      inputSchema: inputSchema('loop_update', { id: field.text('loop_update', 'id'), ...loopShape('loop_update') }),
      annotations: { title: loopUpdateTool.annotations.title, readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (input) => serial(() => loopUpdate(api, input)),
  );
  for (const action of ['pause', 'resume'] as const) {
    const definition = tool(`loop_${action}`);
    server.registerTool(
      `loop_${action}`,
      { title: definition.annotations.title, description: definition.description, inputSchema: inputSchema(`loop_${action}`, { id: field.text(`loop_${action}`, 'id') }), annotations: { title: definition.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
      (input) => serial(() => loopAction(api, input, action)),
    );
  }
  const loopCancelTool = tool('loop_cancel');
  server.registerTool(
    'loop_cancel',
    { title: loopCancelTool.annotations.title, description: loopCancelTool.description, inputSchema: inputSchema('loop_cancel', { id: field.text('loop_cancel', 'id') }), annotations: { title: loopCancelTool.annotations.title, readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
    (input) => serial(() => loopCancel(api, input)),
  );

  // D124: how the turn ends (done / waiting for the developer / blocked).
  const turn = tool('turn_status');
  server.registerTool(
    'turn_status',
    {
      title: turn.annotations.title,
      description: turn.description,
      inputSchema: inputSchema('turn_status', { status: z.enum(TURN_STATUSES as unknown as [string, ...string[]]).describe(about('turn_status', 'status')).optional(), ask: z.string().max(TURN_ASK_MAX).describe(about('turn_status', 'ask')).optional() }),
      annotations: { title: turn.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => serial(() => turnStatus(api, input)),
  );

  // D127: keep a process the developer needs running (never stopped automatically), or hand it back.
  const keep = tool('process_keep');
  server.registerTool(
    'process_keep',
    {
      title: keep.annotations.title,
      description: keep.description,
      inputSchema: inputSchema('process_keep', {
        pid: z.int().min(1).max(4_294_967_295).describe(about('process_keep', 'pid')).optional(),
        match: z.string().describe(about('process_keep', 'match')).optional(),
        keep: z.boolean().describe(about('process_keep', 'keep')).optional(),
        reason: z.string().max(PROCESS_KEEP_REASON_MAX).describe(about('process_keep', 'reason')).optional(),
      }),
      annotations: { title: keep.annotations.title, readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => serial(() => processKeep(api, input)),
  );

  // D202: another agent by crew, team or name.
  const find = tool('agent_find');
  server.registerTool(
    'agent_find',
    {
      title: find.annotations.title,
      description: find.description,
      inputSchema: inputSchema('agent_find', {
        query: z.string().max(AGENT_FIND_TEXT_MAX).describe(about('agent_find', 'query')).optional(),
        team: z.string().max(AGENT_FIND_TEXT_MAX).describe(about('agent_find', 'team')).optional(),
        crew: z.enum(AGENT_FIND_CREW).describe(about('agent_find', 'crew')).optional(),
        state: z.enum(AGENT_FIND_STATES).describe(about('agent_find', 'state')).optional(),
        include_work: z.boolean().describe(about('agent_find', 'include_work')).optional(),
        limit: z.int().min(1).max(AGENT_FIND_LIMIT_MAX).describe(about('agent_find', 'limit')).optional(),
        cursor: field.text('agent_find', 'cursor'),
      }),
      annotations: { title: find.annotations.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => serial(() => agentFind(api, input)),
  );

  return server;
}

async function main(argv: readonly string[]): Promise<number> {
  const at = argv.indexOf(AGENT_MCP_MARKER);
  const port = Number(argv[at + 1]);
  const sessionId = argv[at + 2] ?? '';
  const token = process.env[AGENT_TOKEN_ENV] ?? '';
  if (!Number.isInteger(port) || port <= 0 || port > 65_535 || sessionId === '') {
    process.stderr.write(`usage: node sb-mcp.ts ${AGENT_MCP_MARKER} <port> <sessionId> (with ${AGENT_TOKEN_ENV} set)\n`);
    return 2;
  }
  const api = loopbackApi(port, sessionId, token);
  const server = createTodoServer(api);
  // Team (D100) hook: a team member's session (Team on) also gets team_handoff / team_members / team_report / team_propose_charter / request_access (docs/team-removal.md).
  // Plans (D99) hook: while Plans is on, also the plan tools (docs/plans-removal.md).
  // Project memory (D107) hook: while Project memory is on (and the session has a folder), also memory_propose / memory_list (docs/memory-removal.md).
  // 2026-10-16: probed now and again whenever Switchboard wakes the helper (or every ~25 s), added / removed live with list_changed.
  const features = new FeatureTools(server, api, loopbackApi(port, sessionId, token, 3_000));
  await features.refresh();
  const stop = new AbortController();
  // Every tools/list answer the CLI gets is reported, so Switchboard knows which tools the CLI really has.
  const transport = new ListedToolsTransport(
    new StdioServerTransport(),
    (tools) => void api('POST', '/agent/v1/tools', { tools }).catch(() => undefined),
    (name) => features.unavailable(name),
  );
  // Serves until stdin ends; then the watch stops and the process exits once the last answer is written.
  process.stdin.once('end', () => stop.abort());
  process.stdin.once('close', () => stop.abort());
  await server.connect(transport);
  void features.watch(loopbackApi(port, sessionId, token, 60_000, stop.signal), stop.signal);
  return 0;
}

if (process.argv.includes(AGENT_MCP_MARKER)) {
  void main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`switchboard mcp: ${String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
