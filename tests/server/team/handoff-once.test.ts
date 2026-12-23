import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { LoopService } from '../../../src/server/loops/owned.ts';
import { type TeamPeers, TeamService } from '../../../src/server/team/service.ts';
import { TodoService } from '../../../src/server/todos/service.ts';
import { makeSupervisorWorld } from '../../helpers/supervisor.ts';

/**
 * D205 · a hand-off is told to its receiver once, however slowly the message goes out (it waits for the
 * receiver's save point) and however many deliveries start meanwhile; its sender does not wait for it.
 */
const peers = {
  self: async () => ({ id: 'm-mac-0001', name: 'Mac' }),
  machines: async () => [],
  remoteSessions: () => [],
  remoteArchived: () => [],
  remoteInbox: () => [],
  forward: async () => ({ status: 404, body: {} }),
  ask: async () => ({ status: null, reason: 'no peers here' }),
  hasMachine: () => true,
  sidebarChanged: () => undefined,
} as unknown as TeamPeers;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function setup() {
  const world = await makeSupervisorWorld();
  const bus = new HubBus();
  const todos = new TodoService({ store: world.store, bus });
  const loops = new LoopService({ store: world.store, deliver: async () => undefined });
  const open = () => new TeamService({ dataDir: world.root, store: world.store, bus, supervisor: world.supervisor, loops, todos, peers, takeover: null, isHooked: async () => false, pushDelayMs: 10_000, tickMs: 3_600_000, syncMs: 3_600_000, onError: () => undefined });
  let team = open();
  cleanup = async () => {
    await team.close();
    await loops.close();
    todos.close();
    await world.cleanup();
  };
  await team.init();
  const s1 = await world.store.sessions.create({ name: 'planner', claudeSessionId: 'aaaaaaaa-2222-4333-8444-955566667777', attached: true });
  const s2 = await world.store.sessions.create({ name: 'builder', claudeSessionId: 'bbbbbbbb-2222-4333-8444-955566667777', attached: true });
  const charter = { owns: 'the work', produces: 'changes', neverDoes: 'releases' };
  const planner = await team.adopt({ sessionId: s1.id, name: 'Planner', rhythm: { loopIds: [], onHandoff: false }, charter });
  await team.adopt({ sessionId: s2.id, name: 'Builder', rhythm: { loopIds: [], onHandoff: true }, charter });
  // Each message waits until the test lets it go.
  const sent: { text: string; go: () => void; fail: () => void }[] = [];
  vi.spyOn(world.supervisor, 'sendMessage').mockImplementation(((_id: string, text: string) => new Promise((resolve, reject) => sent.push({ text, go: () => resolve(undefined), fail: () => reject(new Error('no')) }))) as never);
  const give = (brief: string) => team.createHandoff({ from: planner.id, to: 'Builder', brief, expected: '', links: [] });
  const restart = async () => {
    await team.close();
    team = open();
    await team.init();
    return team;
  };
  return { team, todos, sent, give, builder: s2.id, restart };
}

describe('D205 · a hand-off is delivered once', () => {
  it('deliveries that overlap a slow message do not send it again; the next hand-off follows it', async () => {
    const { team, todos, sent, give, builder } = await setup();
    // The sender gets its answer while the message is still waiting.
    const first = await give('First.');
    expect(first.todoId).not.toBeNull();
    await Promise.all([team.tick(), team.tick(), give('Second.'), team.tick()]);
    expect(sent.map((m) => /: (\w+\.)/.exec(m.text)?.[1])).toEqual(['First.']);
    expect((await todos.list(builder)).todos).toHaveLength(2);

    sent[0]?.go();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.text).toContain('Second.');
    sent[1]?.go();
    await vi.waitFor(async () => expect((await team.view()).handoffs.every((h) => h.notifiedAt !== null)).toBe(true));
    await team.tick();
    expect(sent).toHaveLength(2);
  });

  it('keeps what happened to the hand-off while its message waited, and tries a failed one again on the next tick', async () => {
    const { team, sent, give } = await setup();
    const { id } = await give('First.');
    await team.setHandoffState(id, { state: 'accepted' });
    sent[0]?.fail();
    await vi.waitFor(async () => {
      await team.tick();
      expect(sent).toHaveLength(2);
    });
    sent[1]?.go();
    await vi.waitFor(async () => expect((await team.view()).handoffs[0]).toMatchObject({ state: 'accepted', notifiedAt: expect.any(String) }));
  });
});

describe('D207 · the copies an older version made of a hand-off’s todo become one at start', () => {
  async function copies(states: readonly ('open' | 'in_progress' | 'done')[], edited: number | null = null) {
    const rig = await setup();
    const { todos, give, builder } = rig;
    const { todoId } = await give('Check the export.');
    await todos.add(builder, { title: 'My own task', plan: 'Something else' }, 'developer');
    const first = await todos.get(builder, todoId as string);
    const ids = [first.id];
    for (let i = 1; i < states.length; i += 1) ids.push((await todos.add(builder, { title: first.title, description: first.description, plan: first.plan, priority: 'medium' }, 'agent')).todo.id);
    for (const [i, state] of states.entries()) if (state !== 'open') await todos.update(builder, ids[i] as string, { state });
    if (edited !== null) await todos.update(builder, ids[edited] as string, { description: 'My note' });
    const team = await rig.restart();
    await team.tick();
    const left = (await todos.list(builder)).todos;
    return { ids, left: left.filter((t) => t.id !== undefined && t.title !== 'My own task').map((t) => ids.indexOf(t.id)), own: left.some((t) => t.title === 'My own task'), handoff: (await team.view()).handoffs[0] };
  }

  it('keeps the hand-off’s own todo, and every other task', async () => {
    const { ids, left, own, handoff } = await copies(['open', 'open', 'open', 'open']);
    expect(left).toEqual([0]);
    expect(own).toBe(true);
    expect(handoff).toMatchObject({ todoId: ids[0], state: 'open' });
  });

  it('a copy that was finished counts: the hand-off is done', async () => {
    const { ids, left, handoff } = await copies(['open', 'open', 'done', 'open']);
    expect(left).toEqual([2]);
    expect(handoff).toMatchObject({ todoId: ids[2], state: 'done' });
  });

  it('keeps a started copy and an edited one', async () => {
    const { ids, left, handoff } = await copies(['open', 'in_progress', 'open', 'open'], 3);
    expect(left).toEqual([1, 3]);
    expect(handoff).toMatchObject({ todoId: ids[1], state: 'accepted' });
  });
});
