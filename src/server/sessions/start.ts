import { SESSION_START_KIND } from '../../core/first-turn.ts';
import { worktreeBranch } from '../../core/worktrees.ts';
import { type RefusalBody, worktreeRefusal } from '../api/worktree-errors.ts';
import type { SessionRecord } from '../db/repos/sessions.ts';
import type { WorktreeRecord } from '../db/repos/worktrees.ts';
import { type FolderRef, repoSolutionName } from '../folders/ref.ts';
import { FolderError } from '../folders/service.ts';
import type { ApiContext } from '../routes.ts';
import { readModelOptionsSetting } from '../settings/models.ts';
import { type TaskWorktree, WorktreeError } from '../worktrees/manager.ts';
import { buildFirstTurn } from './first-turn.ts';
import { currentProfileForCreate } from '../user-profiles/context.ts';
import { chatCarryOverBlock } from '../chats/carry.ts';
import { linkChatContinuation } from '../chats/link.ts';
import { CLI_LABELS, type CliProviderId, isCliProviderId, supports } from '../../core/cli-providers.ts';
import type { CliStatusService } from '../cli/status.ts';
import { AttachmentError, type AttachmentService, NO_ATTACHMENTS, type PreparedAttachments, parseAttachmentIds } from '../attachments/service.ts';
import type { AttachmentRecord } from '../db/repos/attachments.ts';
import { type ValidNewSession, type WorktreeBranchRule, validateNewSession } from './validate.ts';

/** What {@link startNewSession} needs (a subset of the route context). */
export type SessionStartContext = Pick<ApiContext, 'store' | 'providers' | 'supervisor' | 'worktrees' | 'folders'> & {
  /** D57: staged uploads a start's first message carries (`NewSession.attachments`); without it a start takes none. */
  readonly attachments?: AttachmentService;
  /** D62: which CLIs can be chosen (installed, signed in) and the default; without it only the adapters are checked and the default is Claude Code. */
  readonly clis?: CliStatusService;
  /** D106: the data folder (a session continued from a chat writes the chat's export under `handovers/`); without it the chat goes inline only. */
  readonly config?: { readonly dataDir: string };
};

/**
 * D62: the CLI a NewSession names (`provider`): omitted / `null` = the default CLI
 * (`cli.default`); 422 on field `provider` for an unknown one, one this
 * Switchboard has no adapter for, or one that cannot be chosen now (the reason).
 */
export async function resolveSessionProvider(
  context: Pick<SessionStartContext, 'supervisor' | 'clis'>,
  body: unknown,
): Promise<{ readonly ok: true; readonly provider: CliProviderId } | { readonly ok: false; readonly status: number; readonly body: RefusalBody }> {
  const raw = isRecord(body) ? body['provider'] : undefined;
  const invalid = (message: string) => ({ ok: false as const, status: 422, body: { error: 'invalid', errors: [{ field: 'provider', message }] } });
  if (raw !== undefined && raw !== null && !isCliProviderId(raw)) return invalid('provider must be claude, codex or opencode');
  const provider: CliProviderId = isCliProviderId(raw) ? raw : ((await context.clis?.defaultProvider()) ?? 'claude');
  if (!context.supervisor.cliRegistry.hasAdapter(provider)) return invalid(`${CLI_LABELS[provider]} is not supported by this Switchboard`);
  const refusal = context.clis ? await context.clis.refusal(provider) : null;
  if (refusal) return invalid(refusal);
  return { ok: true, provider };
}

/**
 * D63: the account profile a NewSession names (`profileId`): omitted / `null` = the
 * rule of Settings → Accounts (the supervisor picks); 422 on field `profileId` for
 * a profile that is not `provider`'s, is disabled or does not exist.
 */
export async function resolveSessionProfile(
  context: Pick<SessionStartContext, 'supervisor'>,
  body: unknown,
  provider: CliProviderId,
): Promise<{ readonly ok: true; readonly profileId: string | null } | { readonly ok: false; readonly status: number; readonly body: RefusalBody }> {
  const raw = isRecord(body) ? body['profileId'] : undefined;
  if (raw === undefined || raw === null) return { ok: true, profileId: null };
  const invalid = (message: string) => ({ ok: false as const, status: 422, body: { error: 'invalid', errors: [{ field: 'profileId', message }] } });
  if (typeof raw !== 'string') return invalid('profileId must be a profile id');
  const profile = await context.supervisor.accounts?.find(raw);
  if (!profile) return invalid('no such account profile');
  if (profile.cli !== provider) return invalid(`that account belongs to ${CLI_LABELS[profile.cli]}, not ${CLI_LABELS[provider]}`);
  if (!profile.enabled) return invalid(`the account ${profile.name} is disabled`);
  // D192: an account bound to another profile is not this agent's to use (the profile the request works in).
  const userProfile = currentProfileForCreate();
  if (userProfile !== null && context.supervisor.accounts && !(await context.supervisor.accounts.usableBy(profile.id, provider, userProfile))) {
    return { ok: false, status: 422, body: { error: 'bound-elsewhere', message: `the account ${profile.name} belongs to another profile`, errors: [{ field: 'profileId', message: `the account ${profile.name} belongs to another profile` }] } };
  }
  return { ok: true, profileId: profile.id };
}

/** Options for {@link startNewSession}. */
export interface StartNewSessionOptions {
  /** Runs once the session is stored and its worktrees are linked, before its process starts (M7.1 links the scheduled run here). */
  readonly beforeSpawn?: (session: SessionRecord) => Promise<void>;
  /**
   * D32: how the worktree branch is named. Default `ticket`: the developer's
   * `branch` (required with worktrees). The scheduler passes `session`: its runs
   * keep `session/{name}`.
   */
  readonly worktreeBranch?: WorktreeBranchRule;
  /**
   * D76 (a todo's run session, `docs/todos.md` → *Run in a new session*): the session gets one
   * worktree per solution in `from` (its keys, in order), all on `branch`, each cut from its
   * value (the source session's branch in that repo), whatever the body says about worktrees.
   * A repo folder names its one solution; a workspace folder (ruling D76-workspace) its solution
   * repos, like a Full start with worktrees per solution. Ignored in a plain folder.
   */
  readonly ownWorktree?: { readonly branch: string; readonly from: Readonly<Record<string, string>> };
}

/** Result of {@link startNewSession}: the started session, or a refusal to send as it is. */
export type StartNewSessionOutcome =
  | { readonly ok: true; readonly session: ValidNewSession; readonly folder: FolderRef; readonly record: SessionRecord }
  | { readonly ok: false; readonly status: number; readonly body: RefusalBody };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The folder a NewSession names (D14): `folder` = a saved folder's id, omitted or
 * `null` = the default folder. A refusal comes back as the HTTP answer: 422
 * (`folder` not a string, or no such saved folder), 409 `no-folder` (none saved)
 * or 409 `folder-missing` (the folder is gone from disk).
 */
export async function resolveSessionFolder(
  context: Pick<ApiContext, 'folders'>,
  body: unknown,
  field = 'folder',
): Promise<{ readonly ok: true; readonly folder: FolderRef } | { readonly ok: false; readonly status: number; readonly body: RefusalBody }> {
  const raw = isRecord(body) ? body['folder'] : undefined;
  if (raw !== undefined && raw !== null && (typeof raw !== 'string' || raw.trim() === '')) {
    return { ok: false, status: 422, body: { error: 'invalid', errors: [{ field, message: 'folder must be the id of a saved folder' }] } };
  }
  try {
    return { ok: true, folder: await context.folders.resolveForSession(typeof raw === 'string' ? raw : null) };
  } catch (error) {
    if (!(error instanceof FolderError)) throw error;
    if (error.code === 'not-found') return { ok: false, status: 422, body: { error: 'invalid', errors: [{ field, message: error.message }] } };
    return { ok: false, status: error.status, body: { error: error.code, message: error.message } };
  }
}

/**
 * The `POST /api/sessions` flow (M2.1 / M2.2 / M5.2 / M6.1; D14), shared with the
 * scheduler (M7.1): resolve the session's folder (default when omitted),
 * validate the NewSession for it (422 with `{errors}`; read-only solutions
 * through the workspace scan; a repo folder allows only its own solution; D32:
 * a ticket `branch` with worktrees, unless {@link StartNewSessionOptions.worktreeBranch}
 * says `session`), create its worktrees first (gap #1, on that branch; refusals
 * as {@link worktreeRefusal}, e.g. 409 `branch-exists`), pick
 * the process's cwd (the workspace root; the repo, or its worktree), build the
 * first stdin message (M5.2: task + the confirmed answers for a workspace, only
 * the worktree note for a repo; with no task the block waits in the outbox) and
 * start the process. A supervisor refusal is thrown (a `SupervisorError`) after
 * the worktrees created for it are discarded again. D38: a workspace session may
 * name no solutions; it then gets no worktree up front (its agent creates them on
 * the stored branch and `WorktreeAdoption` registers them) and starts with empty
 * `solutions`, which fill in from what its agents touch. D40: with a ticket
 * branch the worktrees follow the epic/task model (`createTaskWorktrees`: fetch,
 * cut from `origin/<epic>` / `origin/<base>` / the origin default branch, reuse an
 * existing task branch; 409 `fetch-failed` / `base-missing` /
 * `branch-checked-out`), dropped repos leave `solutions`, the branching is
 * stored and the first message carries the Branching lines. D47: a stacked
 * task (`branching.parent`) is cut from `origin/<parent>` in each repo that has
 * it (409 `parent-ambiguous` for a key naming several branches) and its first
 * message carries the stacked lines. D42: its `model` /
 * `effort` are checked against the latest reported model list and stored on the
 * session, so its first spawn passes `--model` / `--effort`.
 */
export async function startNewSession(context: SessionStartContext, body: unknown, options: StartNewSessionOptions = {}): Promise<StartNewSessionOutcome> {
  const { store, supervisor, providers, worktrees, folders } = context;
  // D106: Continue as session: the chat this session continues (this machine's, open or closed).
  const fromChatId = isRecord(body) ? body['fromChat'] : undefined;
  let fromChat: SessionRecord | null = null;
  if (fromChatId !== undefined && fromChatId !== null) {
    fromChat = typeof fromChatId === 'string' ? await store.sessions.get(fromChatId) : null;
    if (!fromChat || fromChat.kind !== 'chat') return { ok: false, status: 422, body: { error: 'invalid', errors: [{ field: 'fromChat', message: 'fromChat must be the id of a chat' }] } };
  }
  const resolved = await resolveSessionFolder(context, body);
  if (!resolved.ok) return resolved;
  const { folder } = resolved;
  // D62: the CLI the session runs on (its model list checks the model below).
  const cli = await resolveSessionProvider(context, body);
  if (!cli.ok) return cli;
  const { provider } = cli;
  // D63: the account profile (the rule's pick when none is named).
  const account = await resolveSessionProfile(context, body, provider);
  if (!account.ok) return account;
  const scan = providers.solutions;
  const readOnly =
    scan && folder.kind === 'workspace'
      ? async (solution: string): Promise<boolean> => {
          // The scanner's own rule (M6.1, docs/solutions.md) resolves the name like the worktree manager does.
          if (scan.isReadOnly) return scan.isReadOnly(solution, folder);
          const groups = await scan.solutions(folder);
          return groups.some((group) => group.solutions.some((s) => s.name === solution && s.rule === 'read-only'));
        }
      : undefined;
  const result = await validateNewSession(body, {
    nameTaken: async (name) => (await store.sessions.getByName(name)) !== null,
    folder: { kind: folder.kind, repoName: repoSolutionName(folder) },
    worktreeBranch: options.worktreeBranch ?? 'ticket',
    // D42: a `model` / `effort` is checked against the latest list any claude process reported (D62: of the session's CLI).
    modelOptions: await readModelOptionsSetting(store.settings, provider),
    ...(readOnly ? { readOnly } : {}),
  });
  if (!result.ok) return { ok: false, status: 422, body: { error: 'invalid', errors: result.errors } };
  // D57: the first message's attachments (staged uploads, `POST /api/attachments`), checked before anything is created.
  const attachmentIds = parseAttachmentIds(isRecord(body) ? body['attachments'] : undefined);
  const invalidAttachments = (message: string): StartNewSessionOutcome => ({ ok: false, status: 422, body: { error: 'invalid', errors: [{ field: 'attachments', message }] } });
  if (attachmentIds === null) return invalidAttachments('attachments must be a list of distinct attachment ids');
  if (attachmentIds.length > 0 && !context.attachments) return invalidAttachments('this start takes no attachments');
  if (attachmentIds.length > 0 && result.value.task.trim() === '') return invalidAttachments('attachments go with the first message: write one');
  let staged: AttachmentRecord[] = [];
  try {
    if (context.attachments) staged = await context.attachments.resolve(null, attachmentIds);
  } catch (error) {
    if (error instanceof AttachmentError) return { ok: false, status: error.status, body: error.body() as unknown as RefusalBody };
    throw error;
  }
  let prepared: PreparedAttachments = NO_ATTACHMENTS;
  // D38: the branch the session's worktrees are on (stored with the session): the developer's ticket branch
  // (D32), `session/{name}` for scheduled runs; also the branch its agent's own worktrees get.
  // D76: a todo's run session's own worktrees (a repo folder's one repo, a workspace's solution repos).
  const own = options.ownWorktree && folder.kind !== 'plain' && Object.keys(options.ownWorktree.from).length > 0 ? options.ownWorktree : null;
  const branch = own ? own.branch : result.value.worktrees ? (result.value.branch ?? worktreeBranch(result.value.name)) : null;
  // D40: a ticket-branch session's worktrees follow the epic/task model (a body without `branching` is a task
  // without an epic); dropped repos get no worktree and leave the session's solutions.
  const branching = result.value.worktrees && result.value.branch ? (result.value.branching ?? null) : null;
  const solutions = branching ? result.value.solutions.filter((solution) => !branching.dropped.includes(solution)) : result.value.solutions;
  const input: ValidNewSession = {
    ...result.value,
    solutions: own ? Object.keys(own.from) : solutions,
    ...(own ? { worktrees: true } : {}),
    ...(branch !== null ? { branch } : {}),
    provider,
    ...(account.profileId !== null ? { profileId: account.profileId } : {}),
  };
  // M2.2 / gap #1: the worktrees exist before the process starts and are linked to the session before its spawn.
  // D32: on the developer's ticket branch (the same in every repo); `session/{name}` for scheduled runs.
  // D38: a workspace session without solutions gets none up front: its agent creates them (and Switchboard adopts them).
  // D40: task worktrees are cut from origin after a `git fetch origin` (WorktreeManager.createTaskWorktrees).
  let created: WorktreeRecord[] = [];
  let taskWorktrees: TaskWorktree[] = [];
  if (input.worktrees && input.solutions.length > 0) {
    try {
      if (branching && input.branch) {
        taskWorktrees = await worktrees.createTaskWorktrees(input.name, input.solutions, folder, { task: input.branch, branching });
        created = taskWorktrees.map((worktree) => worktree.record);
      } else {
        created = await worktrees.createForSession(input.name, input.solutions, folder, null, { ...(input.branch ? { branch: input.branch } : {}), ...(own ? { fromBySolution: own.from } : {}) });
      }
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      return { ok: false, ...worktreeRefusal(error, 'solutions') };
    }
  }
  try {
    // M5.2: the task + the confirmed session-start answers are the first stdin message; with no task the
    // process starts idle and the answers wait in the outbox for the developer's first message.
    const firstTurn = await buildFirstTurn(input, {
      folder,
      worktrees: created,
      resolveRepo: (solution) => worktrees.resolveRepo(solution, folder),
      agentBranch: branch,
      branching,
      // D76: a todo run's worktrees name the source branch each was cut from.
      cutFrom: own ? new Map(created.map((record) => [record.id, own.from[record.repo] ?? null])) : new Map(taskWorktrees.map((worktree) => [worktree.record.id, worktree.from])),
      // D47: each repo's resolved base / PR target and the parent's PR there.
      stack: new Map(taskWorktrees.map((worktree) => [worktree.record.id, { base: worktree.base, parentStatus: worktree.parentStatus }])),
    });
    // D14: a workspace session runs at the folder root (the router applies); a repo session in the repo, or in its worktree.
    const cwd = folder.kind === 'repo' && created[0] ? created[0].path : folder.root;
    // D106: a session continued from a chat starts with the chat (its export inline) before the developer's message.
    const carried = fromChat ? await chatCarryOverBlock(store, fromChat, context.config?.dataDir ?? null) : null;
    const firstMessage = carried && firstTurn.message !== '' ? `${carried}${firstTurn.message}` : firstTurn.message;
    const firstBlock = carried && firstTurn.message === '' && firstTurn.block !== '' ? `${carried}${firstTurn.block}` : firstTurn.block;
    const record = await supervisor.start(input, { folder, cwd }, firstMessage, {
      beforeSpawn: async (session) => {
        if (fromChat) await linkChatContinuation(store, supervisor, fromChat, session);
        // D40 (0012): the branching, for the worktrees its agent creates later (adoption reads it, also after a restart).
        if (branching) await store.sessions.update(session.id, { branching });
        await worktrees.assign(created, session.id);
        if (firstTurn.message === '' && firstBlock !== '') await store.pendingMessages.enqueue({ sessionId: session.id, kind: SESSION_START_KIND, text: firstBlock });
        // D57: the staged uploads become the new session's (moved into its folder), then go with the first message.
        if (context.attachments && staged.length > 0) prepared = await context.attachments.prepare(await context.attachments.bind(staged, session.id), { inline: true, pdfs: supports(provider, 'pdfs') });
        if (options.beforeSpawn) await options.beforeSpawn(session);
      },
      attachments: () => prepared,
    });
    await folders.markUsed(folder.id);
    return { ok: true, session: input, folder, record };
  } catch (error) {
    if (created.length > 0 && (await store.sessions.getByName(input.name)) === null) await worktrees.discard(created);
    throw error;
  }
}
