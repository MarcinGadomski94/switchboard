import { useEffect, useMemo, useState } from 'react';
import type { SystemInfo } from '../../../core/api.ts';
import type { DevicesView } from '../../../core/devices.ts';
import type { SidebarLayout } from '../../../core/sidebar-layout.ts';
import { api } from '../../api/client.ts';
import { useApi } from '../../api/useApi.ts';
import { useHubEvent } from '../../api/useHub.ts';
import { useMachines } from '../../api/useMachines.ts';
import { useSessionListOf } from '../../api/session-list.ts';
import { useThrottled } from '../../api/useThrottled.ts';
import { unfinishedCount } from '../agents/tasks/tasks-model.ts';
import { plansWithAnswers, useNeedsYou, withAnswers } from '../shared/needs-you.ts';
import { usePlans } from '../../plans/store.ts';
import { useToast } from '../components/index.ts';
import { WORDS } from '../glossary.ts';
import { type PinnedEntry, anyProjectWorking, needsByAgent, pinMoveIndex, pinnedEntries, projectsNeedYou } from '../shared/pinned-model.ts';
import { useCrewsList, useTeamMembers } from '../shared/teammates.ts';
import { useWarnAt } from '../shared/warn-at.ts';
import { type RailCounts, type StatusPill, railCounts, statusPill } from './status-model.ts';

export { type RailCounts, railCounts } from './status-model.ts';

const NO_PINS: readonly string[] = [];

/**
 * D131 · what the shell shows, from the APIs and hub events the classic sidebar
 * and footer use: the usage and computers (`/api/system`, `system`; the paired
 * machines), this computer's name (`/api/machines` → `self`), the phones
 * (`/api/devices`), the pins (`/api/sidebar`, `sidebarLayoutChanged`; pinned agents and crews) and the
 * "needs you" counts per rail item.
 */

/** The usage, power and computers of the status pill, live. */
export function useStatusPill(): { readonly pill: StatusPill; readonly system: SystemInfo | null } {
  const system = useApi(api.system);
  const [live, setLive] = useState<SystemInfo | null>(null);
  useHubEvent('system', (payload) => setLive(payload));
  const machines = useMachines();
  const self = useApi(api.machines);
  const info = live ?? system.data;
  const name = self.data?.self.name ?? 'This computer';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const warnAt = useWarnAt();
  const pill = useMemo(() => statusPill(info, machines, name, now, warnAt), [info, machines, name, now, warnAt]);
  return { pill, system: info };
}

/** The paired phones (none on a phone itself: the route is this computer's only). */
export function usePhones(): DevicesView['devices'] {
  const devices = useApi(() => api.devices().catch(() => ({ access: null, devices: [] }) as unknown as DevicesView));
  return devices.data?.devices ?? [];
}

/**
 * The Pinned list (the shared sidebar layout's pins, D71), in order: the pinned open agents
 * with their sessions and (2.4.4) the pinned crews with their teammates (`shared/pinned-model.ts`);
 * D201: `move` puts one before or after another.
 */
export function usePinned(): { readonly entries: readonly PinnedEntry[]; readonly move: (id: string, target: string, side: 'before' | 'after') => Promise<void> } {
  const layout = useApi(api.sidebarLayout);
  useHubEvent('sidebarLayoutChanged', () => layout.reload());
  const sessions = useSessionListOf();
  const crews = useCrewsList();
  const { items, answeredAgents } = useNeedsYou();
  // D161: pinned projects, live through the Projects store (`planChanged`).
  const { plans } = usePlans();
  const toast = useToast();
  const pinned = (layout.data as SidebarLayout | null)?.pinned ?? NO_PINS;
  const entries = useMemo(() => pinnedEntries(pinned, withAnswers(sessions.data ?? [], answeredAgents), crews, needsByAgent(items), plansWithAnswers(plans, answeredAgents)), [pinned, sessions.data, crews, items, plans, answeredAgents]);
  // D201: the order is the shared layout's, so it is kept and synced as a pin is.
  const move = async (id: string, target: string, side: 'before' | 'after'): Promise<void> => {
    const index = pinMoveIndex(pinned, id, target, side);
    if (index === null) return;
    try {
      await api.placeSidebarSession({ sessionId: id, place: 'pinned', index });
      layout.reload();
    } catch {
      toast({ text: WORDS.pinMoveFailed, tone: 'error' });
    }
  };
  return { entries, move };
}

/** D161 · whether the Projects nav item pulses: a project is working right now ({@link anyProjectWorking}). */
export function useProjectsWorking(): boolean {
  const { plans } = usePlans();
  return useMemo(() => anyProjectWorking(plans), [plans]);
}

/** The rail's counts, live. */
export function useRailCounts(): RailCounts {
  const { items, answeredAgents } = useNeedsYou();
  const members = useTeamMembers();
  const { plans } = usePlans();
  return useMemo(() => {
    const counts = railCounts(items, new Set(members.keys()));
    // 2026-11-15: Projects shows its steps that need you (their items are counted under Agents too); the larger count, so a plan-routed item is never counted twice.
    return { ...counts, projects: Math.max(counts.projects, projectsNeedYou(plansWithAnswers(plans, answeredAgents))) };
  }, [items, members, plans, answeredAgents]);
}

/**
 * The rail's Tasks badge: the tasks not done yet across every agent (`GET /api/todos`,
 * the Tasks page's own source, this computer's and the paired ones'), live through the
 * same `todosChanged` event the page reloads on.
 */
export function useUnfinishedTaskCount(): number {
  const groups = useApi(api.todos);
  const reload = useThrottled(groups.reload, 300);
  useHubEvent('todosChanged', () => reload());
  return useMemo(() => unfinishedCount(groups.data), [groups.data]);
}
