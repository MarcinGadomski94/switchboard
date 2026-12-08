import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../routes.ts';
import { startNewSession } from '../sessions/start.ts';
import { toSession } from '../sessions/wire.ts';
import { currentProfileScope } from '../user-profiles/context.ts';
import { registerAccessRoutes } from './access/routes.ts';
import { registerTeamRoutes } from './routes.ts';
import { UserProfileError } from '../user-profiles/service.ts';
import { TeamError, TeamService } from './service.ts';

/** What {@link installTeam} needs from the app (the route context it already built). */
export type TeamAppContext = Pick<ApiContext, 'config' | 'store' | 'bus' | 'supervisor' | 'loops' | 'todos' | 'peers' | 'takeoverRunner' | 'moves' | 'hooks' | 'providers' | 'worktrees' | 'folders' | 'attachments' | 'clis' | 'userProfiles'>;

/** The Team service of an app (tests: its access part's in-memory keychain, `receive`). */
const services = new WeakMap<FastifyInstance, TeamService>();

/** The Team service `installTeam` gave `app` (`undefined` before). */
export function teamServiceOf(app: FastifyInstance): TeamService | undefined {
  return services.get(app);
}

/**
 * D100 · the one place `app.ts` wires Team in (`docs/team-removal.md`): the service
 * (opened when the app is ready: it reads the switch, and opens `team.db` and starts
 * its timers only while Team is on), its routes, and its close.
 */
export async function installTeam(app: FastifyInstance, context: TeamAppContext): Promise<TeamService> {
  const team = new TeamService({
    dataDir: context.config.dataDir,
    store: context.store,
    bus: context.bus,
    supervisor: context.supervisor,
    loops: context.loops,
    todos: context.todos,
    peers: context.peers,
    takeover: context.takeoverRunner,
    log: app.log,
    isHooked: (sessionId) => context.hooks.isHooked(sessionId),
    startSession: async (body, beforeSpawn) => {
      const outcome = await startNewSession(context, body, { beforeSpawn: (session) => beforeSpawn(session.id) });
      return outcome.ok ? { ok: true, sessionId: outcome.record.id } : { ok: false, status: outcome.status, body: outcome.body };
    },
    // D193: a crew shared with Everyone (or moved out of it): its members' agents here follow, and the lists hear it.
    isAdmin: async () => (context.userProfiles ? context.userProfiles.isAdmin(currentProfileScope()) : true),
    moveSessions: async (sessionIds, to) => {
      try {
        await context.userProfiles?.moveSessionsTo(sessionIds, to);
      } catch (error) {
        // D193 review 2: a refused share (no account its members may use, a detached member) answers as a crew error.
        if (error instanceof UserProfileError) throw new TeamError(error.status, error.code, error.message);
        throw error;
      }
      for (const id of sessionIds) {
        const record = await context.store.sessions.get(id);
        if (record) context.bus.publish('sessionUpdated', await toSession(context.store, record, context.supervisor.activity(record.id)));
      }
    },
  });
  services.set(app, team);
  // D154: the moves list names a moved session's crew member (and its crew).
  context.moves.useMembers((machineId, sessionId) => team.memberAt(machineId, sessionId));
  await registerTeamRoutes(app, team);
  await registerAccessRoutes(app, team);
  app.addHook('onReady', async () => {
    // Demo mode never starts Team, except for the README screenshots (`demoExtras`) and the v2 layer (`demoV2`, docs/demo.md).
    if (!context.config.demo || context.config.demoExtras || context.config.demoV2) await team.init();
  });
  app.addHook('preClose', async () => {
    await team.close();
  });
  return team;
}
