import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { ARTIFACT_TOOLS } from '../../../src/core/artifacts.ts';
import { MEMORY_TOOLS } from '../../../src/core/memory.ts';
import { LOOP_TOOLS } from '../../../src/core/owned-loops.ts';
import { PLAN_TOOLS } from '../../../src/core/plans.ts';
import { PLAN_PROPOSE_TOOL } from '../../../src/core/plans-jira.ts';
import { PLAN_JIRA_CONTEXT_TOOL } from '../../../src/core/plans-jira-context.ts';
import { TEAM_TOOLS } from '../../../src/core/team-tools.ts';
import { TODO_TOOLS } from '../../../src/core/todos.ts';
import { TURN_STATUS_TOOL } from '../../../src/core/turn-status.ts';
import { AGENT_FIND_TOOL } from '../../../src/core/agent-find.ts';
import { PROCESS_KEEP_TOOL } from '../../../src/core/process-keep.ts';
import { FEATURE_TOOL_SETS, FeatureTools } from '../../../src/hook/sb-feature-tools.ts';
import { type AgentApi, type ApiAnswer, createTodoServer } from '../../../src/hook/sb-mcp.ts';

/**
 * 2026-10-19 oracle (`docs/mcp.md` → *Tool annotations*): every tool the `switchboard` MCP
 * helper can expose (the always-on todo / artifact / loop tools, plus every feature set on:
 * a team member's session with Plans and Project memory on) declares a title and all four
 * MCP behaviour hints as explicit booleans, as `tools/list` hands them to a CLI. Directories
 * (OpenAI's among them) reject a tool with a hint missing or not a boolean.
 */

const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;

/** The expected hints, tool → [readOnly, destructive, idempotent, openWorld] (docs/mcp.md's table). */
const EXPECTED: Record<string, readonly [boolean, boolean, boolean, boolean]> = {
  todo_list: [true, false, true, false],
  todo_get: [true, false, true, false],
  todo_add: [false, false, false, false],
  todo_update: [false, true, true, false],
  todo_start: [false, false, true, false],
  todo_done: [false, false, true, false],
  todo_remove: [false, true, true, false],
  artifact_save: [false, false, false, false],
  artifact_list: [true, false, true, false],
  artifact_get: [true, false, true, false],
  loop_create: [false, false, false, false],
  loop_list: [true, false, true, false],
  loop_update: [false, true, true, false],
  loop_pause: [false, false, true, false],
  loop_resume: [false, false, true, false],
  loop_cancel: [false, true, true, false],
  // D124: how the turn ends (stores the session's turn wait; the same call twice changes nothing).
  turn_status: [false, false, true, false],
  // D127: keep a process running (stores the mark; the same call twice changes nothing).
  process_keep: [false, false, true, false],
  team_handoff: [false, false, false, false],
  team_members: [true, false, true, false],
  team_report: [false, false, false, false],
  team_propose_charter: [false, false, true, false],
  request_access: [false, false, true, false],
  plan_create: [false, false, false, false],
  plan_add_item: [false, false, false, false],
  plan_add_dependency: [false, false, true, false],
  plan_status: [true, false, true, false],
  // D159: every plan of this computer (read-only).
  plan_list: [true, false, true, false],
  plan_start: [false, false, true, true],
  plan_set_solutions: [false, true, true, false],
  // D129: items already in the plan, and the merge mode.
  plan_update_item: [false, false, true, false],
  plan_remove_item: [false, true, true, false],
  plan_remove_dependency: [false, true, true, false],
  plan_set_mode: [false, false, true, true],
  // 2026-11-23: how many items run at once, on an existing plan.
  plan_set_parallel: [false, false, true, false],
  // 2026-12-09: the page's Pause and Resume.
  agent_find: [true, false, true, false],
  plan_pause: [false, false, false, false],
  plan_resume: [false, false, false, false],
  // 2026-12-11: a plan's notes (every item's brief), replaced or appended.
  plan_set_notes: [false, false, false, false],
  // D195: the head dev answers a step's ask; the interview recorded after the plan was made.
  plan_answer_step: [false, false, false, false],
  plan_record_interview: [false, false, false, false],
  // D197: one item in full and the plan's artifacts (read-only), a message to a step.
  plan_get_item: [true, false, true, false],
  plan_get_artifact: [true, false, true, false],
  plan_message_step: [false, false, false, false],
  plan_propose_dependencies: [false, false, true, false],
  plan_jira_context: [true, false, true, true],
  memory_propose: [false, false, true, false],
  memory_list: [true, false, true, false],
  // D135: proposals to change or remove an approved entry (only proposals: the developer decides; a second call is a second proposal or refused).
  memory_propose_edit: [false, false, false, false],
  memory_propose_retract: [false, false, false, false],
};

/** `tools/list` of the helper with every feature set on (every probe answers 200), over the in-memory transport. */
async function listEveryTool(): Promise<Array<{ name: string; title?: string; annotations?: Record<string, unknown> }>> {
  const api: AgentApi = async (): Promise<ApiAnswer> => ({ status: 200, body: {} });
  const server = createTodoServer(api);
  const features = new FeatureTools(server, api);
  await features.refresh();
  expect(features.active()).toEqual(FEATURE_TOOL_SETS.map((set) => set.name));
  const [client, inner] = InMemoryTransport.createLinkedPair();
  await server.connect(inner);
  const answered = new Promise<Record<string, unknown>>((resolve) => {
    client.onmessage = (message: JSONRPCMessage) => resolve(message as Record<string, unknown>);
  });
  await client.start();
  await client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' } as JSONRPCMessage);
  const tools = ((await answered)['result'] as { tools: Array<{ name: string; title?: string; annotations?: Record<string, unknown> }> }).tools;
  await server.close();
  return tools;
}

describe('tool annotations', () => {
  it('every tool the helper can register (all features on, a member session) has a title and all four hints as booleans', async () => {
    const tools = await listEveryTool();
    const names = tools.map((tool) => tool.name);
    // Every feature tool is in the list (a set that registers a new tool shows up here too).
    for (const set of FEATURE_TOOL_SETS) for (const name of set.tools) expect(names).toContain(name);
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toBeDefined();
      for (const hint of HINTS) expect(typeof tool.annotations?.[hint], `${tool.name}.${hint}`).toBe('boolean');
      expect(typeof tool.annotations?.['title'], `${tool.name}.title`).toBe('string');
      expect(String(tool.annotations?.['title']), `${tool.name}.title`).not.toBe('');
      expect(tool.title, `${tool.name} title`).toBe(tool.annotations?.['title']);
      // A read-only tool is never destructive.
      if (tool.annotations?.['readOnlyHint'] === true) expect(tool.annotations['destructiveHint'], tool.name).toBe(false);
    }
  });

  it('the hints match the handlers (docs/mcp.md → Tool annotations); a new tool needs a row here', async () => {
    const tools = await listEveryTool();
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const tool of tools) {
      const actual = HINTS.map((hint) => tool.annotations?.[hint]);
      expect(actual, tool.name).toEqual([...EXPECTED[tool.name]!]);
    }
  });

  it('the hints written out where each tool is registered match its definition in src/core', async () => {
    const defined = new Map<string, Record<string, unknown>>([
      ...[...TODO_TOOLS, ...ARTIFACT_TOOLS, ...LOOP_TOOLS, TURN_STATUS_TOOL, PROCESS_KEEP_TOOL, AGENT_FIND_TOOL, ...PLAN_TOOLS, PLAN_PROPOSE_TOOL, PLAN_JIRA_CONTEXT_TOOL, ...MEMORY_TOOLS].map((tool) => [tool.name, { ...tool.annotations }] as const),
      ...TEAM_TOOLS.map((tool) => [tool.name, { title: tool.title, ...tool.annotations }] as const),
    ]);
    for (const tool of await listEveryTool()) {
      if (tool.name === 'request_access') continue; // Defined where it is registered (src/core/team-access-tools.ts).
      expect(tool.annotations, tool.name).toEqual(defined.get(tool.name));
    }
  });
});
