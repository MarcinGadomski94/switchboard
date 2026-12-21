import type { SessionListItem } from '../../../core/api.ts';
import { crewOfPin, crewPinId } from '../../../core/crew-pins.ts';
import { planOfPin, planPinId } from '../../../core/plan-pins.ts';
import type { Plan } from '../../../core/plans.ts';
import type { SidebarPlaceInput } from '../../../core/sidebar-layout.ts';
import { projectCounts, projectStatus } from '../projects/project-model.ts';
import { type TeamRosterEntry, type TeamSummary, memberNeedsYou } from '../../../core/team.ts';
import { visibleTeam } from '../../team/model.ts';
import { type V2Status, sessionStatusToV2, teammateStatusToV2 } from '../glossary.ts';
import { agentStatusOf } from './agent-line.ts';

/**
 * Fix after 2.0 (2.4.4) · the rail's Pinned list with pinned crews (`docs/v2.md` → *Shell*,
 * `docs/sidebar.md` → *Pinned crews*). DOM-free, unit-tested in `tests/web/v2-pinned.test.ts`.
 *
 * A crew is pinned through the shared sidebar layout (D54 / D71): its pin id
 * (`crew~<team id>`, `core/crew-pins.ts`) sits in `pinned` next to the pinned agents, so the
 * order is the layout's (a new pin goes to the end: pin time) and it syncs to the paired
 * computers the layout is shared with, like a pinned agent.
 */

/** One teammate row under an expanded pinned crew. */
export interface PinnedMate {
  readonly id: string;
  /** How this computer addresses its agent (a paired computer's: `r~<machine>~<id>`). */
  readonly sessionRef: string;
  readonly name: string;
  readonly status: V2Status;
  /** Its Needs-you items (the badge; 0 = none). */
  readonly needs: number;
}

/** A pinned crew as the rail shows it. */
export interface PinnedCrew {
  readonly teamId: string;
  readonly name: string;
  readonly working: number;
  readonly needs: number;
  /** Its teammates in the crew's order, archived ones left out (D137 follow-up, option B). */
  readonly mates: readonly PinnedMate[];
  /** How many archived teammates are hidden ("1 archived"). */
  readonly archived: number;
}

/**
 * D161 · a pinned project as the rail shows it: its title and status. `status` is the row's
 * badge (working pulses), `line` its short text ("3/7", "Paused", "Draft"), `needs` the steps
 * waiting on the developer (the amber count, as an agent's Needs-you badge).
 */
export interface PinnedProject {
  readonly planId: string;
  readonly title: string;
  readonly status: V2Status;
  readonly label: string;
  readonly line: string;
  readonly needs: number;
}

/** One row of the Pinned list, in the layout's order. */
export type PinnedEntry =
  | { readonly kind: 'agent'; readonly id: string; readonly session: SessionListItem }
  | { readonly kind: 'crew'; readonly id: string; readonly crew: PinnedCrew }
  | { readonly kind: 'project'; readonly id: string; readonly project: PinnedProject };

/**
 * D161 · a project as its pinned row shows it, from the Projects list's own rules
 * (`projects/project-model.ts`: {@link projectStatus}, {@link projectCounts}): a step that
 * needs the developer (a question, needs you, stopped, ready for approval / to confirm) in a
 * running or paused project → amber "needs" with the count; else running → working (the
 * pulse) or waiting, with done/total; paused → "Paused"; draft → "Draft"; done → the check;
 * cancelled → "Cancelled".
 */
/**
 * 2026-11-15 · the Projects nav item's Needs-you count: every running or paused project's steps
 * that need the developer (the pinned row's amber count, {@link pinnedProjectOf}), summed. Most
 * of them reach Needs you as their agent's item (a question, Stopped), counted under Agents, so
 * the plan-routed items alone left Projects at 0 while a project waited.
 */
export function projectsNeedYou(plans: readonly Pick<Plan, 'id' | 'title' | 'state' | 'items' | 'progress'>[]): number {
  return plans.reduce((sum, plan) => sum + pinnedProjectOf(plan).needs, 0);
}

export function pinnedProjectOf(plan: Pick<Plan, 'id' | 'title' | 'state' | 'items' | 'progress'>): PinnedProject {
  const counts = projectCounts(plan);
  const own = projectStatus(plan);
  const progress = `${counts.done}/${counts.total}`;
  const line = plan.state === 'running' ? progress : plan.state === 'paused' ? 'Paused' : plan.state === 'draft' ? 'Draft' : plan.state === 'cancelled' ? 'Cancelled' : '';
  const needs = (plan.state === 'running' || plan.state === 'paused') && counts.needsYou > 0 ? counts.needsYou : 0;
  return { planId: plan.id, title: plan.title, status: needs > 0 ? 'needs' : own.status, label: needs > 0 ? `${needs} need${needs === 1 ? 's' : ''} you` : own.label, line, needs };
}

/** D161 · the project row's accessible name: "Checkout redesign, project, Working, 3/7". */
export function pinnedProjectLabel(project: Pick<PinnedProject, 'title' | 'label' | 'line'>): string {
  return [project.title, 'project', project.label, project.line].filter((part) => part !== '').join(', ');
}

/**
 * D161 · whether the Projects nav item pulses: any project (this computer's and the paired
 * ones' the Projects page lists) is working right now, the Projects list's "Working"
 * ({@link projectStatus}: running with a step running).
 */
export function anyProjectWorking(plans: readonly Pick<Plan, 'state' | 'items'>[]): boolean {
  return plans.some((plan) => projectStatus(plan).status === 'working');
}

/** D161 · `true` while the project is pinned in the layout. */
export function isProjectPinned(pinned: readonly string[], planId: string): boolean {
  return pinned.includes(planPinId(planId));
}

/** D161 · what Pin to sidebar / Unpin sends for a project (as {@link crewPinInput}). */
export function projectPinInput(planId: string, pin: boolean, index?: number): SidebarPlaceInput {
  if (!pin) return { sessionId: planPinId(planId), place: 'loose' };
  return index === undefined || index < 0 ? { sessionId: planPinId(planId), place: 'pinned' } : { sessionId: planPinId(planId), place: 'pinned', index };
}

/** The Needs-you items per agent (`agent.sessionId`; a crew's own items carry the teammate's session too). */
export function needsByAgent(items: readonly { readonly agent: { readonly sessionId: string | null } | null }[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const id = item.agent?.sessionId;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * A teammate's status in the rail. The roster is read again only on `teamChanged`, so its
 * status goes stale while the teammate works; the live session list (refreshed on every
 * session event) decides instead. Offline and paused (the roster's) still win, and an open
 * Needs-you item reads needs-you; without a live session the roster's status stays.
 */
export function mateStatus(entry: Pick<TeamRosterEntry, 'status'>, needs: number, session: Pick<SessionListItem, 'status'> | undefined): V2Status {
  if (entry.status === 'offline' || entry.status === 'paused') return teammateStatusToV2(entry.status);
  if (needs > 0) return 'needs';
  return session ? agentStatusOf(session) : teammateStatusToV2(entry.status);
}

/**
 * A crew as the rail shows it: its shown teammates with their status and Needs-you count, and its counts.
 *
 * Fix after 2.4.8: the crew's needs count is its shown teammates that need the developer
 * now, by Team's one rule ({@link memberNeedsYou}, as `TeamSummary.needsYou` counts): an open
 * Needs-you item, or its live session waits (without a live session, the roster's
 * needs-you). Not the crew's `needsYou` as last read: a teammate answered since kept the
 * crew at "1 needs you" while nothing waited.
 */
export function pinnedCrewOf(crew: TeamSummary, needs: ReadonlyMap<string, number>, sessions: ReadonlyMap<string, Pick<SessionListItem, 'status'>> = new Map()): PinnedCrew {
  const shown = visibleTeam(crew);
  const roster = shown.roster ?? [];
  const mates = roster.map((entry): PinnedMate => ({ id: entry.id, sessionRef: entry.sessionRef, name: entry.name, status: mateStatus(entry, needs.get(entry.sessionRef) ?? 0, sessions.get(entry.sessionRef)), needs: needs.get(entry.sessionRef) ?? 0 }));
  const waiting = roster.filter((entry) => {
    const session = sessions.get(entry.sessionRef);
    return memberNeedsYou({ archived: false, items: needs.get(entry.sessionRef) ?? 0, sessionWaits: session ? session.status === 'need' : entry.status === 'needs-you' });
  }).length;
  return { teamId: crew.id, name: crew.name, working: mates.filter((mate) => mate.status === 'working').length, needs: waiting, mates, archived: shown.archived };
}

/**
 * The Pinned list: the layout's `pinned` ids in order, each an open agent or a crew this
 * computer knows. A closed agent, an unknown id and a deleted (or not yet synced) crew
 * are left out, as before.
 */
export function pinnedEntries(pinned: readonly string[], sessions: readonly SessionListItem[], crews: readonly TeamSummary[], needs: ReadonlyMap<string, number>, plans: readonly Pick<Plan, 'id' | 'title' | 'state' | 'items' | 'progress'>[] = []): PinnedEntry[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const crewById = new Map(crews.map((crew) => [crew.id, crew]));
  const planById = new Map(plans.map((plan) => [plan.id, plan]));
  const entries: PinnedEntry[] = [];
  for (const id of pinned) {
    // D161: a pinned project; a deleted one (or one not listed yet) is left out, as a crew.
    const planId = planOfPin(id);
    if (planId !== null) {
      const plan = planById.get(planId);
      if (plan) entries.push({ kind: 'project', id, project: pinnedProjectOf(plan) });
      continue;
    }
    const teamId = crewOfPin(id);
    if (teamId !== null) {
      const crew = crewById.get(teamId);
      if (crew) entries.push({ kind: 'crew', id, crew: pinnedCrewOf(crew, needs, byId) });
      continue;
    }
    const session = byId.get(id);
    if (session && !session.closedAt) entries.push({ kind: 'agent', id, session });
  }
  return entries;
}

/**
 * D201 · the `index` that puts pin `id` just before or after pin `target` (`POST /api/sidebar/place`
 * counts without the moved pin). `pinned` is the layout's whole list: it also holds pins this
 * computer does not show. `null` = nothing to do (itself, an unknown pin, or already there).
 */
export function pinMoveIndex(pinned: readonly string[], id: string, target: string, side: 'before' | 'after'): number | null {
  const rest = pinned.filter((pin) => pin !== id);
  const at = rest.indexOf(target);
  if (at < 0 || rest.length === pinned.length) return null;
  const index = side === 'after' ? at + 1 : at;
  return index === pinned.indexOf(id) ? null : index;
}

/** `true` while the crew is pinned in the layout. */
export function isCrewPinned(pinned: readonly string[], teamId: string): boolean {
  return pinned.includes(crewPinId(teamId));
}

/**
 * What Pin to sidebar / Unpin sends (`POST /api/sidebar/place`): pinned at the end (pin
 * time) or at `index` (Undo of an Unpin puts it back where it was), or out of the layout
 * (unplaced). The layout sync (D71) carries it from there.
 */
export function crewPinInput(teamId: string, pin: boolean, index?: number): SidebarPlaceInput {
  if (!pin) return { sessionId: crewPinId(teamId), place: 'loose' };
  return index === undefined || index < 0 ? { sessionId: crewPinId(teamId), place: 'pinned' } : { sessionId: crewPinId(teamId), place: 'pinned', index };
}

/** The crew row's short status: "2 working", "" when nothing works (the needs count is its badge). */
export function pinnedCrewLine(crew: Pick<PinnedCrew, 'working'>): string {
  return crew.working > 0 ? `${crew.working} working` : '';
}

/** The crew row's accessible name: "Acme Mobile, crew, 2 working, 1 needs you". */
export function pinnedCrewLabel(crew: Pick<PinnedCrew, 'name' | 'working' | 'needs'>): string {
  const parts = [crew.name, 'crew'];
  if (crew.working > 0) parts.push(`${crew.working} working`);
  if (crew.needs > 0) parts.push(`${crew.needs} need${crew.needs === 1 ? 's' : ''} you`);
  return parts.join(', ');
}

// ── which pinned crews are expanded (per browser) ───────────────────────

/** Where this browser remembers the expanded pinned crews (collapsed by default). */
export const OPEN_CREWS_KEY = 'switchboard.v2.rail.openCrews';

/** The stored expanded crews (team ids); anything unreadable is none. */
export function readOpenCrews(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(0, 100) : [];
  } catch {
    return [];
  }
}

/** The expanded crews after opening (`open: true`) or closing one. */
export function setCrewOpen(open: readonly string[], teamId: string, value: boolean): string[] {
  const rest = open.filter((id) => id !== teamId);
  return value ? [...rest, teamId] : rest;
}
