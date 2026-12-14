import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../routes.ts';
import { planEnvironment } from './environment.ts';
import { PlanGit } from './git.ts';
import { registerPlanRoutes } from './routes.ts';
import { PlanService, pickReposTimeoutFromEnv, stoppedGraceFromEnv } from './service.ts';
import { installPlansJira } from './jira/install.ts';
import { ciSettingsOf } from '../settings/settings.ts';
import { headDevTimeoutFromEnv } from './head-dev.ts';
import type { PlanRecord } from './repo.ts';
import { InboxError, type QuestionPipeline } from '../inbox/pipeline.ts';
import { startNewSession } from '../sessions/start.ts';
import { runInProfileScope } from '../user-profiles/context.ts';
import { DEFAULT_USER_PROFILE_ID } from '../../core/user-profiles.ts';
import { placeRun, placeRunInFolder } from '../../core/sidebar-layout.ts';

/** What {@link installPlans} needs from the app (the route context it already built). */
export type PlansAppContext = Pick<ApiContext, 'config' | 'store' | 'bus' | 'todos' | 'providers' | 'supervisor' | 'worktrees' | 'folders' | 'attachments' | 'clis' | 'accounts' | 'systemItems' | 'hooks' | 'peers' | 'ci' | 'accountChoice' | 'autoClean'> & Partial<Pick<ApiContext, 'questions' | 'artifacts'>>;

/** D195: answers a step's question batch through the question pipeline (`null` = answered, else the refusal's message). */
export function answerThrough(questions: Pick<QuestionPipeline, 'answerBatch'>): (batchId: string, body: unknown) => Promise<string | null> {
  return async (batchId, body) => {
    try {
      await questions.answerBatch(batchId, body);
      return null;
    } catch (error) {
      if (error instanceof InboxError) return error.message;
      throw error;
    }
  };
}

function refusalMessage(body: unknown): string {
  if (typeof body !== 'object' || body === null) return 'the session was refused';
  const value = body as Record<string, unknown>;
  if (typeof value['message'] === 'string') return value['message'];
  if (Array.isArray(value['errors'])) return value['errors'].map((error) => (typeof error === 'object' && error !== null ? String((error as Record<string, unknown>)['message'] ?? '') : '')).filter(Boolean).join('; ') || 'the session was refused';
  return typeof value['error'] === 'string' ? value['error'] : 'the session was refused';
}

/**
 * D195 · a plan's head dev session: started through `POST /api/sessions`' own path ({@link startNewSession})
 * as a Simple start in the plan's own session's folder (a workspace's solutions too), with its CLI,
 * model and effort, the plan's account for that CLI (else the automatic rules), in the profile of the
 * plan's own session, `task` as its first message; no worktrees (it answers, it does not change code).
 * It goes into the plan's runs folder in the sidebar when the plan has one, else right after the plan's session.
 */
export async function startHeadDevSession(context: PlansAppContext, input: { readonly plan: PlanRecord; readonly title: string; readonly task: string }): Promise<{ readonly ok: true; readonly sessionId: string } | { readonly ok: false; readonly message: string }> {
  const source = await context.store.sessions.get(input.plan.sourceSessionId);
  if (!source) return { ok: false, message: "the plan's own session is gone" };
  if (!source.folderId) return { ok: false, message: "the plan's folder is no longer in the saved folders" };
  let name = `head-dev-${input.plan.id}`;
  for (let n = 2; (await context.store.sessions.getByName(name)) !== null; n += 1) name = `head-dev-${input.plan.id}-${n}`;
  const profileId = input.plan.accounts[source.provider] ?? null;
  const body = {
    simple: true,
    name,
    title: input.title,
    task: input.task,
    folder: source.folderId,
    provider: source.provider,
    model: source.model,
    effort: source.effort,
    worktrees: false,
    ultracode: false,
    ...(profileId ? { profileId } : {}),
  };
  const scope = context.store.userProfiles.sessionProfiles().get(source.id) ?? DEFAULT_USER_PROFILE_ID;
  const outcome = await runInProfileScope(scope, () =>
    startNewSession(context, body, {
      beforeSpawn: async (session) => {
        if (session.rootKind === 'workspace' && source.solutions.length > 0) await context.store.sessions.update(session.id, { solutions: [...source.solutions] });
      },
    }),
  );
  if (!outcome.ok) return { ok: false, message: refusalMessage(outcome.body) };
  await placeHeadDev(context, input.plan, source.id, outcome.record.id).catch((error: unknown) => console.error('switchboard head dev place:', error));
  return { ok: true, sessionId: outcome.record.id };
}

/** D195: the head dev in the sidebar: in the plan's runs folder (by its id) when it has one, else right after the plan's own session. */
async function placeHeadDev(context: PlansAppContext, plan: PlanRecord, sourceId: string, sessionId: string): Promise<void> {
  const folderId = plan.sidebarFolder?.id ?? null;
  const write = await context.store.sidebar.change((layout) => {
    if (folderId !== null && layout.folders.some((folder) => folder.id === folderId)) return placeRunInFolder(layout, sessionId, folderId);
    return placeRun(layout, { sourceId, runId: sessionId, runsOfSource: new Set(), listed: [], member: null });
  });
  if (!write) return;
  context.bus.publish('sidebarLayoutChanged', write.layout);
  context.peers.sidebarChanged(write.changes);
}

/** The Plans service of an app (tests). */
const services = new WeakMap<FastifyInstance, PlanService>();

/** The Plans service `installPlans` gave `app` (`undefined` before). */
export function planServiceOf(app: FastifyInstance): PlanService | undefined {
  return services.get(app);
}

/**
 * D99 · the one place `app.ts` wires Plans in (`docs/plans-removal.md`): the service (started
 * when the app is ready: it reads the switch, and opens `plans.db` and starts the scheduler only
 * while Plans is on), its routes, and its close. A `given` service (tests) is the caller's to
 * start and close.
 */
export async function installPlans(app: FastifyInstance, context: PlansAppContext, given?: PlanService): Promise<PlanService> {
  let plans = given;
  if (!plans) {
    const own = new PlanService({
      dataDir: context.config.dataDir,
      store: context.store,
      bus: context.bus,
      todos: context.todos,
      // D109: the items' PRs are read through the shared PR watcher.
      // D130: a Start's runs' subfolder syncs like a manual move (D71).
      sidebarSynced: (changes) => context.peers.sidebarChanged(changes),
      git: new PlanGit({ gh: context.config.ghCommand, prs: (repoPath, branch, owner) => context.ci.read(repoPath, branch, repoPath, owner) }),
      // D115 follow-ups: test servers shorten the "not picked in time" wait (`SWITCHBOARD_PLAN_PICK_REPOS_MS`, docs/configuration.md).
      ...(pickReposTimeoutFromEnv() !== null ? { pickReposTimeoutMs: pickReposTimeoutFromEnv() as number } : {}),
      // D120: test servers shorten the grace period before an item shows stopped (`SWITCHBOARD_PLAN_STOPPED_GRACE_MS`, docs/configuration.md).
      ...(stoppedGraceFromEnv() !== null ? { stoppedGraceMs: stoppedGraceFromEnv() as number } : {}),
      env: planEnvironment({
        context: { store: context.store, providers: context.providers, supervisor: context.supervisor, worktrees: context.worktrees, folders: context.folders, todos: context.todos, attachments: context.attachments, clis: context.clis },
        accounts: context.accounts,
        systemItems: context.systemItems,
        send: async (sessionId, text) => {
          if (await context.hooks.isHooked(sessionId)) await context.hooks.sendMessage(sessionId, text);
          else await context.supervisor.sendMessage(sessionId, text, 'service');
        },
        // D109: the shared PR watcher sends red checks itself while its setting is on.
        ciSendsFailures: async () => (await ciSettingsOf(context.store.settings))['ci.sendFailures'],
        prOpened: async (sessionId) => {
          for (const worktree of await context.store.worktrees.list({ sessionId })) await context.ci.watchSoon(worktree.id);
        },
        // D145: a merged item's worktrees are cleaned up like any merged worktree of an agent.
        itemMerged: async (sessionId) => {
          context.autoClean?.requestSession(sessionId, 'plan-merge');
        },
        // D138: a Project's sessions follow its accounts.
        ...(context.accountChoice ? { applyProjectAccounts: async (planId: string) => void (await context.accountChoice?.applyProject(planId)) } : {}),
        // D195: the plans' head devs (a new session per plan) answer the steps' questions through the question pipeline.
        startHeadDev: (input) => startHeadDevSession(context, input),
        ...(context.questions ? { answerQuestion: answerThrough(context.questions) } : {}),
      }),
      // D195: test servers shorten the head dev's answer timeout (`SWITCHBOARD_PLAN_HEAD_DEV_TIMEOUT_MS`, docs/configuration.md).
      ...(headDevTimeoutFromEnv() !== null ? { headDevTimeoutMs: headDevTimeoutFromEnv() as number } : {}),
    });
    app.addHook('onReady', async () => {
      // Demo mode never runs Plans, except for the README screenshots (`demoExtras`) and the v2 layer (`demoV2`, docs/demo.md).
      if (!context.config.demo || context.config.demoExtras || context.config.demoV2) await own.start();
    });
    app.addHook('preClose', async () => {
      await own.close();
    });
    plans = own;
  }
  services.set(app, plans);
  // D138: which Project a session belongs to, for the account choice's precedence (Plans hook).
  const service = plans;
  context.accountChoice?.useProjects({ ofSession: (sessionId) => service.accountsOfSession(sessionId), sessionsOf: (planId) => service.accountSessions(planId) });
  app.addHook('onClose', async () => {
    context.accountChoice?.useProjects(null);
  });
  await registerPlanRoutes(app, plans, context);
  // D99-Jira: the Jira import and status sync (src/server/plans/jira/; its routes answer plans-unavailable while plans.db is broken).
  await installPlansJira(app, context, plans);
  return plans;
}
