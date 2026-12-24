/**
 * D106 · Chats (`docs/chats.md`): a conversation to think and plan in, started
 * instead of a development session. A chat runs in its own empty scratch folder
 * (`<dataDir>/chats/<id>/`) in its CLI's read-only mode (Claude Code's plan
 * permission mode, Codex's read-only sandbox, OpenCode's plan agent with edits and
 * commands denied), may read folders the developer names ("look at folders"),
 * keeps the `switchboard` MCP tools, and is continued as a session to code.
 * These are the shared rules and texts (server and UI).
 */

import { CLI_LABELS, type CliProviderId } from './cli-providers.ts';

/** What a stored session is: a development session (every one before D106) or a chat. */
export const SESSION_KINDS = ['session', 'chat'] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

/** `true` for a known kind. */
export function isSessionKind(value: unknown): value is SessionKind {
  return typeof value === 'string' && (SESSION_KINDS as readonly string[]).includes(value);
}

/** A session object as the lists see it (`kind` absent = a session: a machine before D106 sends none). */
export interface KindOf {
  readonly kind?: SessionKind;
}

/** `true` for a chat (D106). */
export function isChat(session: KindOf | null | undefined): boolean {
  return session?.kind === 'chat';
}

/** The permission mode a chat's Claude Code process runs in, from its first spawn to its last (never changed). */
export const CHAT_PERMISSION_MODE = 'plan';

/**
 * The Claude Code tools a chat's process never gets (`--disallowedTools`): the file
 * editors; `ExitPlanMode`, the tool that would take the CLI out of plan mode; and
 * (D106 ruling 2026-10-14, "no Bash at all in chats") every tool that runs a shell or
 * code: `Bash` with its background-shell companions `BashOutput` / `KillShell`
 * (`KillBash`, their older name), `PowerShell` and `REPL` (the code-running tools
 * `claude --help` names). A name the CLI does not have is ignored by it.
 */
export const CHAT_DISALLOWED_TOOLS: readonly string[] = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'ExitPlanMode', 'Bash', 'BashOutput', 'KillShell', 'KillBash', 'PowerShell', 'REPL'];

/**
 * D106 ruling (2026-10-14): Codex CLI's config overrides that remove its shell tools
 * from a chat's app-server (`-c features.<name>=false`, the same as `--disable <name>`;
 * the features `shell_tool` and `unified_exec` as `codex features list` 0.160.0 lists them).
 */
export const CODEX_CHAT_CONFIG: readonly string[] = ['-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false'];

/** The hint where the permission-mode picker would be, and on the locked chip. */
export const CHAT_LOCKED_HINT = 'Chats can plan but not edit. Continue as session to code.';

/** The locked chip's text in a chat's header. */
export const CHAT_MODE_LABEL = 'Plan mode';

/** The chat badge's text (header, search results). */
export const CHAT_BADGE = 'chat';

/** The New-chat action (sidebar, ⌘K). */
export const NEW_CHAT_LABEL = 'New chat';

/** The ⌘K entry that shows the CHATS section. */
export const CHATS_LABEL = 'Chats';

/** The ⋯ menu item that opens the New-session form carrying the chat over. */
export const CONTINUE_AS_SESSION_LABEL = 'Continue as session…';

/** The ⋯ menu item (and the New-chat field) for the folders a chat may read. */
export const LOOK_AT_FOLDERS_LABEL = 'Look at folders…';

/** The ⋯ menu item (the sidebar row's and the header's) that edits the chat's title in place (rename, 2026-10-22). */
export const RENAME_CHAT_LABEL = 'Rename…';

/** Why a chat is not continued in a terminal (the terminal's CLI could leave plan mode). */
export const CHAT_TERMINAL_REFUSAL = 'a chat stays in Switchboard: continue it as a session to work in a terminal';

/** Why a chat has no Remote Control (claude.ai could switch its permission mode). */
export const CHAT_REMOTE_REFUSAL = 'a chat has no Remote Control: claude.ai could take it out of plan mode';

/** Why a chat is not taken over to another machine. */
export const CHAT_TAKEOVER_REFUSAL = 'a chat moves with its own Move to computer… (the chat ⋯ menu, D155), not as a session';

/** The chat's divider when its process restarted to read a changed list of folders. */
export const LOOK_AT_UPDATED_DIVIDER = 'Folders to look at updated';

/** Most folders a chat may look at. */
export const LOOK_AT_MAX = 10;

/** Longest first message a chat title is cut from (characters). */
export const CHAT_TITLE_MAX = 60;

/** The title of a chat whose first message has no words. */
export const CHAT_UNTITLED = 'New chat';

/**
 * A chat's title from its first message: its first line with text, Markdown marks
 * (`#`, `>`, `-`, `*`, backticks) and links reduced, spaces collapsed, cut at a word
 * boundary to {@link CHAT_TITLE_MAX} characters with "…".
 */
export function chatTitleFromMessage(message: string): string {
  const line =
    message
      .split('\n')
      .map((part) =>
        part
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
          .replace(/[`*_~]/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .find((part) => /[\p{L}\p{N}]/u.test(part)) ?? '';
  if (line === '') return CHAT_UNTITLED;
  if (line.length <= CHAT_TITLE_MAX) return line;
  const cut = line.slice(0, CHAT_TITLE_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space >= CHAT_TITLE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`;
}

/** A chat's short name (unique: from its id). Chats never get a worktree or a branch, so it is only a key. */
export function chatName(id: string): string {
  return `chat-${id.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase()}`;
}

/**
 * D106: whether a CLI can run a chat, and why not. Every CLI Switchboard runs has a
 * read-only mode today (`docs/chats.md` → *Read-only per CLI*); the function is the
 * one place a CLI without one would say why (the New-chat form shows it in the picker).
 */
export function chatSupport(provider: CliProviderId): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  switch (provider) {
    case 'claude':
    case 'codex':
    case 'opencode':
      return { ok: true };
    default:
      return { ok: false, reason: `${CLI_LABELS[provider as CliProviderId] ?? provider} has no read-only mode Switchboard can hold a chat in` };
  }
}

/** The answer a chat's agent gets when it asks to use a tool that would change something (Switchboard refuses it, D106). */
export function chatRefusal(tool: string): string {
  return `Refused: this is a Switchboard chat, which can read and plan but never edit files or run commands that change things (${tool} is not allowed here). Describe the change instead; the developer continues the chat as a session to code it.`;
}

/** The chat's line for a tool Switchboard refused (a text event in its chat). */
export function chatRefusedLabel(tool: string): string {
  return `Refused in a chat: ${tool} (chats can plan but not edit)`;
}

/**
 * The instruction a chat's agent gets instead of the standing instruction (D106:
 * the workspace's / developer's standing instruction does not apply to chats; of
 * Switchboard's own parts, the "write it out before you ask" rule, the todo tools
 * and `artifact_save` apply, `loop_create` does not: a chat does no recurring work).
 */
export function chatInstruction(lookAt: readonly string[]): string {
  const folders =
    lookAt.length === 0
      ? 'You have no project folders: your working folder is an empty scratch folder. Ask the developer to add folders to look at if you need to read code.'
      : `You may read these folders for planning (read-only): ${lookAt.join(', ')}.`;
  return [
    'This is a Switchboard chat: a conversation to think and plan in, not a development session.',
    'You run in plan mode and stay there: read files with the read tools, search with Grep and Glob, browse the web and look at what the developer attaches. You have no shell: never run commands, never edit or write files, and never try to leave plan mode.',
    'When the developer wants something built, describe the plan; they continue the chat as a session to code it.',
    folders,
    "Before you ask the user a question that refers to a proposal, table, list, plan or comparison, write that content out in a message first, then ask. Never refer to content 'above' that you have not actually written in this conversation.",
    "Todo list: when asked to add to it, use the switchboard todo tools with a title, short description, handover plan (or 'No plan: reason'), priority and estimate (minutes).",
    CHAT_SWITCHBOARD_TOOLS_LINE,
    'Save an artifact (a plan, report, doc, table, diagram or mockup) with the switchboard artifact_save tool only when the developer asks for one or will clearly need it later, giving the text as content; update the same artifact (its id) instead of creating new ones. An image or PDF artifact needs path instead: a file in the folders you may read or one the developer attached (it is copied; nothing is written).',
  ].join(' ');
}

/**
 * D106 follow-up (2026-10-28, "chats should have access to write artifacts"): the
 * line of the chat's instruction that tells its agent Switchboard's own tools are
 * allowed in a chat. Without it the agent read "never edit or write files" and plan
 * mode's own "run no non-readonly tools" as covering `artifact_save` too, and saved
 * nothing. Artifacts and todos live in Switchboard, not in the project.
 */
export const CHAT_SWITCHBOARD_TOOLS_LINE =
  "Switchboard's own tools (the switchboard MCP server: artifact_save, artifact_list, artifact_get and the todo tools) are allowed in this chat, also in plan mode: they change nothing in any project. Artifacts and todos are kept by Switchboard, not as files in a project, so saving one is not editing or writing a file.";

/** The prefixes of the `switchboard` MCP server's tools as each CLI names them: Claude Code / Codex `mcp__switchboard__<tool>`, OpenCode `switchboard_<tool>`. */
const SWITCHBOARD_TOOL_PREFIXES: readonly string[] = ['mcp__switchboard__', 'switchboard_'];

/**
 * D106 follow-up (2026-10-28): `true` for a tool of Switchboard's own `switchboard`
 * MCP server (todos, artifacts…). A chat's permission request for one is allowed at
 * once instead of refused; every other request in a chat stays refused.
 */
export function isSwitchboardTool(toolName: string): boolean {
  return SWITCHBOARD_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix) && toolName.length > prefix.length);
}

/** "Continued as <session>" (the chat's note and divider once it was continued as a session). */
export function continuedAsLabel(title: string): string {
  return `Continued as ${title}`;
}

/** The new session's divider: "Continued from the chat <title>". */
export function continuedFromChatLabel(title: string): string {
  return `Continued from the chat ${title}`;
}

/** The New-session form's line when it continues a chat. */
export function continueFromChatNote(title: string | null): string {
  return `Continues the chat ${title ? `“${title}”` : ''}: its conversation is carried into the session's first message, before yours.`.replace('chat :', 'chat:');
}

/** Characters of the chat a new session's first message carries inline (the newest part; the export file has all of it). */
export const CARRY_OVER_INLINE_MAX = 60_000;

/**
 * The block a session continued from a chat starts its first message with (D106,
 * `docs/chats.md` → *Continue as session*): the chat as Switchboard recorded it
 * (the D62 history export's Markdown), the newest {@link CARRY_OVER_INLINE_MAX}
 * characters inline, and where the whole export is.
 */
export function chatCarryOver(input: { readonly title: string; readonly markdown: string; readonly exportPath: string | null }): string {
  const text = input.markdown.trim();
  const inline = text.length > CARRY_OVER_INLINE_MAX ? `[… the older part is left out here; the whole chat is in the export …]\n\n${text.slice(-CARRY_OVER_INLINE_MAX)}` : text;
  return [
    `This session continues the Switchboard chat "${input.title}", where the developer and an agent planned the work in plan mode (nothing was changed there). The conversation so far:`,
    '',
    '---',
    inline,
    '---',
    ...(input.exportPath ? ['', `The whole chat is also saved here: ${input.exportPath}`] : []),
    '',
    'Now you can edit files and run commands. The developer asks:',
    '',
  ].join('\n');
}
