import { type ReactNode, type SyntheticEvent, useMemo, useState } from 'react';
import { Icon, Portal, StatusBadge } from '../components/index.ts';
import { isChat } from '../../../core/chats.ts';
import { PROJECT_WORDS, RAIL_LABELS, STATUS, TERMS, WORDS, railTasksLabel, railTerminalsLabel } from '../glossary.ts';
import { agentStatusOf } from '../shared/agent-line.ts';
import { RowComputerTag, useAnyPaired } from '../shared/agent-row.tsx';
import { V2Link } from '../nav.tsx';
import { RAIL_AREAS, type RailArea, type V2Route, railAreaOf, v2Path } from '../routes.ts';
import { useOpenTerminalCount } from '../terminals/useOpenTerminalCount.ts';
import { type PinnedProject as PinnedProjectData, needsByAgent, pinnedProjectLabel } from '../shared/pinned-model.ts';
import { OpenList, RecentList } from '../shared/RecentList.tsx';
import { EveryoneList, useEveryoneAgents } from '../shared/EveryoneList.tsx';
import { useNeedsYou } from '../shared/needs-you.ts';
import { agentDisplayName, useTeamMembers } from '../shared/teammates.ts';
import type { StatusPill } from './status-model.ts';
import { PinRow } from './PinRow.tsx';
import { PinnedCrew } from './PinnedCrew.tsx';
import { ProfileSwitcher } from '../profiles/Profiles.tsx';
import { type RailCounts, usePhones, usePinned, useProjectsWorking, useUnfinishedTaskCount } from './useShellData.ts';

/**
 * D161 · a pinned project in the rail's Pinned list: its status badge (working pulses),
 * its title, its short line (done/total, Paused, Draft) and the steps that need you (amber);
 * it opens the project page.
 */
function PinnedProject({ project, route }: { readonly project: PinnedProjectData; readonly route: V2Route }) {
  return (
    <V2Link
      to={{ area: 'project', id: project.planId }}
      className="v2-pin-item v2-pin-project"
      aria-label={pinnedProjectLabel(project)}
      title={`${project.title} · ${project.label}`}
      aria-current={route.area === 'project' && route.id === project.planId ? 'page' : undefined}
      data-testid="v2-pin-project"
      data-plan={project.planId}
      data-status={project.status}
      data-tour="v2-pin-project"
    >
      <StatusBadge status={project.status} compact />
      <span className="v2-pin-name">{project.title}</span>
      {project.line ? (
        <span className="v2-pin-project-line" aria-hidden="true" data-testid="v2-pin-project-line">
          {project.line}
        </span>
      ) : null}
      {project.needs > 0 ? (
        <span className="v2-nav-badge v2-pin-project-needs" aria-hidden="true" data-testid="v2-pin-project-needs">
          {project.needs}
        </span>
      ) : null}
    </V2Link>
  );
}

const ICONS: Readonly<Record<RailArea, string>> = { home: 'home', agents: 'agents', projects: 'projects', crews: 'crew', results: 'results', tasks: 'task', terminals: 'cmd', settings: 'settings' };
const TARGETS: Readonly<Record<RailArea, V2Route>> = {
  home: { area: 'home' },
  agents: { area: 'agents' },
  projects: { area: 'projects' },
  crews: { area: 'crews' },
  results: { area: 'results' },
  tasks: { area: 'tasks' },
  terminals: { area: 'terminals' },
  settings: { area: 'settings', section: null, sub: null },
};

/**
 * D181 · the grid's tooltips: the name (and what the badge counts) of the icon under the pointer
 * or with the keyboard focus, under it. One floating label (in a portal, so nothing clips it);
 * `aria-hidden`: every icon already carries its name as its accessible label.
 */
function useRailTip(): { readonly tip: ReactNode; readonly show: (event: SyntheticEvent) => void; readonly hide: () => void } {
  const [state, setState] = useState<{ readonly text: string; readonly top: number; readonly left: number } | null>(null);
  const show = (event: SyntheticEvent): void => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[aria-label]');
    if (!target || !event.currentTarget.contains(target)) return;
    const text = target.getAttribute('aria-label');
    if (!text) return;
    const box = target.getBoundingClientRect();
    setState({ text, top: box.bottom + 6, left: box.left + box.width / 2 });
  };
  const hide = (): void => setState(null);
  const tip = state ? (
    <Portal>
      <div className="v2-rail-tip" role="tooltip" aria-hidden="true" data-testid="v2-rail-tip" style={{ top: state.top, left: state.left }}>
        {state.text}
      </div>
    </Portal>
  ) : null;
  return { tip, show, hide };
}

/**
 * D131 · the left rail (the prototype's `.rail`): the brand, the profile switcher, the eight
 * destinations (Home · Agents · Projects · Crews · Artifacts · Tasks · Terminals · Settings) each
 * with its "needs you" count (Tasks: its tasks not done yet; Terminals, 2.5.2: this computer's
 * open terminals), the Pinned list (the shared sidebar layout's pins, D71: agents, crews with
 * their teammates, projects; D201: in any order, by dragging or Alt+↑ / ↓), D201 Open, Recent, and the computers and phones at its foot.
 * D181 (corrected 2026-11-20): on a desktop the destinations are icons in a grid of two rows of
 * four, each with a tooltip; Pinned and Recent stay lists under them; pinned and recent agents
 * name their computer once one is paired. D193: an **Everyone** group under Pinned lists the agents
 * every profile shares (Recent leaves them out). ≤ 1279 px the rail narrows to icons with their labels
 * under them and the pins and foot hide (the prototype's tablet rail).
 */
export function Rail({ route, counts, pill }: { readonly route: V2Route; readonly counts: RailCounts; readonly pill: StatusPill }) {
  const current = railAreaOf(route);
  const { entries: pins, move } = usePinned();
  const members = useTeamMembers();
  const pinnedIds = useMemo(() => pins.filter((entry) => entry.kind === 'agent').map((entry) => entry.id), [pins]);
  const everyone = useEveryoneAgents();
  const recentSkips = useMemo(() => [...pinnedIds, ...everyone.map((session) => session.id)], [pinnedIds, everyone]);
  const phones = usePhones();
  const unfinished = useUnfinishedTaskCount();
  const anyPaired = useAnyPaired();
  const { items } = useNeedsYou();
  const needsOf = useMemo(() => needsByAgent(items), [items]);
  // D161: the Projects item pulses while a project is working.
  const projectsWorking = useProjectsWorking();
  // 2.5.2 (D170): this computer's open terminals, read again on each route change (leaving or closing one).
  const terminals = useOpenTerminalCount(v2Path(route));
  const { tip, show, hide } = useRailTip();
  const badge = (area: RailArea): number => (area === 'home' || area === 'agents' || area === 'projects' || area === 'crews' ? counts[area] : area === 'tasks' ? unfinished : area === 'terminals' ? terminals : 0);
  const label = (area: RailArea, count: number): string => {
    const working = area === 'projects' && projectsWorking ? `, ${PROJECT_WORDS.someWorking}` : '';
    if (count <= 0) return `${RAIL_LABELS[area]}${working}`;
    if (area === 'terminals') return railTerminalsLabel(count);
    return area === 'tasks' ? railTasksLabel(count) : `${RAIL_LABELS[area]}, ${count} need${count === 1 ? 's' : ''} you${working}`;
  };
  return (
    <nav className="v2-rail" aria-label="Main" data-testid="v2-rail">
      <div className="v2-brand">
        <div className="v2-brand-mark" aria-hidden="true">
          <Icon name="sparkle" size="s" />
        </div>
        <span>Switchboard</span>
      </div>
      {/* D165: the profile this browser works in (many profiles: a menu). */}
      <ProfileSwitcher />
      <div className="v2-rail-grid" data-testid="v2-rail-grid" onPointerOver={show} onPointerLeave={hide} onFocus={show} onBlur={hide}>
        {RAIL_AREAS.map((area) => {
          const count = badge(area);
          return (
            <V2Link key={area} to={TARGETS[area]} className="v2-nav-item" aria-current={current === area ? 'page' : undefined} data-testid={`v2-nav-${area}`} data-tour={`v2-nav-${area}`} aria-label={label(area, count)}>
              <Icon name={ICONS[area]} />
              <span className="v2-nav-label">{RAIL_LABELS[area]}</span>
              {area === 'projects' && projectsWorking ? <span className="v2-pulse v2-nav-pulse" aria-hidden="true" data-testid="v2-nav-pulse-projects" /> : null}
              {count > 0 ? (
                <span className="v2-nav-badge" aria-hidden="true" data-testid={`v2-nav-badge-${area}`}>
                  {count}
                </span>
              ) : null}
            </V2Link>
          );
        })}
      </div>
      {tip}
      <div className="v2-rail-pins" aria-label={WORDS.pinned} role="group" data-testid="v2-rail-pins" data-tour="v2-rail-pins">
        <h5>
          <Icon name="pin" size="s" />
          {WORDS.pinned}
        </h5>
        {pins.map((entry, index) => {
          const row = (content: ReactNode) => (
            <PinRow key={entry.id} id={entry.id} prev={pins[index - 1]?.id ?? null} next={pins[index + 1]?.id ?? null} onMove={move}>
              {content}
            </PinRow>
          );
          if (entry.kind === 'crew') return row(<PinnedCrew crew={entry.crew} route={route} />);
          if (entry.kind === 'project') return row(<PinnedProject project={entry.project} route={route} />);
          const session = entry.session;
          const status = agentStatusOf(session);
          const name = agentDisplayName(session, members);
          // D175: a pinned conversation (D106 chat) reads as one: a chat mark after its name.
          const conversation = isChat(session);
          const needs = needsOf.get(session.id) ?? 0;
          return row(
            <V2Link
              to={{ area: 'agent', id: session.id, tab: 'chat' }}
              className="v2-pin-item"
              title={`${name}${conversation ? ` · ${TERMS.conversation.one}` : ''} · ${STATUS[status].label}`}
              aria-current={route.area === 'agent' && route.id === session.id ? 'page' : undefined}
              data-testid="v2-pin-agent"
              data-kind={conversation ? 'conversation' : 'agent'}
              data-tour={conversation ? 'v2-pin-conversation' : undefined}
            >
              <StatusBadge status={status} compact />
              <span className="v2-pin-text">
                <span className="v2-pin-line">
                  <span className="v2-pin-name">{name}</span>
                  {conversation ? <Icon name="chat" size="s" className="v2-pin-kind" label={TERMS.conversation.one} /> : null}
                  {needs > 0 ? (
                    <span className="v2-nav-badge" title={WORDS.needsYou} data-testid="v2-pin-agent-needs">
                      {needs}
                    </span>
                  ) : null}
                </span>
                {/* D181: the computer it runs on (once a computer is paired), on the second line. */}
                <RowComputerTag machine={session.machine} anyPaired={anyPaired} />
              </span>
            </V2Link>,
          );
        })}
        {pins.length === 0 ? <p className="v2-rail-note">{WORDS.pinnedHint}</p> : null}
      </div>
      {/* D193: the agents every profile shares, in their own group (Recent leaves them out). */}
      <EveryoneList currentId={route.area === 'agent' ? route.id : null} />
      {/* D201: the agents opened here, each with a × that takes it off this list only. */}
      <OpenList skip={recentSkips} currentId={route.area === 'agent' ? route.id : null} />
      <RecentList pinned={recentSkips} currentId={route.area === 'agent' ? route.id : null} />
      <div className="v2-rail-foot" data-testid="v2-rail-foot">
        {pill.computerRows.map((row) => (
          <div key={row.id ?? 'self'} className="v2-row" data-state={row.state}>
            <Icon name={row.state === 'offline' ? 'offline' : row.state === 'reconnecting' ? 'refresh' : row.self ? 'laptop' : 'desktop'} size="s" />
            <span className="v2-pin-name">
              {row.name}
              {row.self ? '' : ` · ${STATUS[row.state].label.toLowerCase()}`}
            </span>
          </div>
        ))}
        {phones.map((phone) => (
          <div key={phone.id} className="v2-row">
            <Icon name="phone" size="s" />
            <span className="v2-pin-name">{phone.name} · paired</span>
          </div>
        ))}
      </div>
    </nav>
  );
}
