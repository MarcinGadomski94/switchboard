import { useEffect, useMemo, useState } from 'react';
import type { SessionListItem } from '../../../core/api.ts';
import { useSessionListOf } from '../../api/session-list.ts';
import { Icon, IconButton, Menu, StatusBadge } from '../components/index.ts';
import { STATUS, WORDS } from '../glossary.ts';
import { V2Link } from '../nav.tsx';
import { CrewTag, RowComputerTag, useAnyPaired } from './agent-row.tsx';
import { agentStatusOf } from './agent-line.ts';
import { useNeedsYou, useWithAnswers } from './needs-you.ts';
import { clearOpen, markOpen, removeOpen, useOpenIds } from './open.ts';
import { OPEN_FOLD_KEY, openAgents } from './open-model.ts';
import { needsByAgent } from './pinned-model.ts';
import { RECENT_OPEN_KEY, clearRecent, recentAgents, useRecentCount, useRecentMarks } from './recent.ts';
import { agentDisplayName, teammateOf, useTeamMembers } from './teammates.ts';

/** The Recent agents (open, not pinned, newest first; at most cap, D181: Settings' number), live. */
export function useRecentAgents(pinned: readonly string[], cap: number): readonly SessionListItem[] {
  const marks = useRecentMarks();
  const sessions = useSessionListOf();
  return useMemo(() => recentAgents(marks, sessions.data ?? [], pinned, cap), [marks, sessions.data, pinned, cap]);
}

function readUnfolded(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

/** What tells the rail's two agent lists apart. */
interface AgentListProps {
  readonly agents: readonly SessionListItem[];
  readonly currentId: string | null;
  readonly variant?: 'rail' | 'phone';
  /** The test ids' and `data-tour`'s prefix (`v2-recent`, `v2-open`). */
  readonly testId: string;
  readonly icon: string;
  readonly title: string;
  readonly foldKey: string;
  readonly actionsLabel: string;
  readonly clearLabel: string;
  readonly onClear: () => void;
  /** D201: a × after each row that takes it off the list. */
  readonly onRemove?: (sessionId: string) => void;
}

/**
 * One of the rail's agent lists (Recent, D201 Open): each agent with its status
 * (icon; the word in the tooltip), its name (a teammate's name with its crew), a
 * paired computer's tag and a Needs-you count; a click opens it. The header folds
 * the list (remembered) and its ⋯ clears it.
 */
function AgentList({ agents: listed, currentId, variant = 'rail', testId, icon, title, foldKey, actionsLabel, clearLabel, onClear, onRemove }: AgentListProps) {
  const anyPaired = useAnyPaired();
  const members = useTeamMembers();
  const agents = useWithAnswers(listed);
  const { items } = useNeedsYou();
  const [open, setOpen] = useState(() => readUnfolded(foldKey));
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState(false);
  const needsOf = useMemo(() => needsByAgent(items), [items]);
  const toggle = (): void => {
    setOpen((v) => {
      try {
        window.localStorage.setItem(foldKey, v ? '0' : '1');
      } catch {
        // No storage: the choice lasts until the page closes.
      }
      return !v;
    });
  };
  if (agents.length === 0) return null;
  return (
    <div className={variant === 'rail' ? 'v2-rail-pins v2-rail-recent' : 'v2-recent-phone'} role="group" aria-label={title} data-testid={testId} data-tour={testId}>
      <h5 className="v2-recent-head">
        <button type="button" className="v2-recent-toggle" aria-expanded={open} onClick={toggle} data-testid={`${testId}-toggle`}>
          <Icon name={icon} size="s" />
          {title}
          <Icon name="chev" size="s" className="v2-recent-chev" />
        </button>
        <IconButton ref={setAnchor} icon="more" label={actionsLabel} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} data-testid={`${testId}-menu`} />
        <Menu items={[{ id: 'clear', label: clearLabel, icon: 'x', onSelect: onClear }]} anchor={anchor} open={menu} onClose={() => setMenu(false)} label={actionsLabel} testId={`${testId}-menu-list`} />
      </h5>
      {open
        ? agents.map((session) => {
            const status = agentStatusOf(session);
            const name = agentDisplayName(session, members);
            const mate = teammateOf(session.id, members);
            const needs = needsOf.get(session.id) ?? 0;
            const row = (
              <V2Link key={session.id} to={{ area: 'agent', id: session.id, tab: 'chat' }} className="v2-pin-item v2-recent-item" title={`${name}${mate ? ` · ${mate.crewName}` : ''} · ${STATUS[status].label}`} aria-current={currentId === session.id ? 'page' : undefined} data-testid={`${testId}-item`} data-session={session.id}>
                <StatusBadge status={status} compact />
                <span className="v2-pin-text">
                  <span className="v2-pin-line">
                    <span className="v2-pin-name">
                      {name}
                      {mate ? <CrewTag crew={mate.crewName} /> : null}
                    </span>
                    {needs > 0 ? (
                      <span className="v2-nav-badge" title={WORDS.needsYou} data-testid={`${testId}-needs`}>
                        {needs}
                      </span>
                    ) : null}
                  </span>
                  {/* D181: the computer it runs on (once a computer is paired), on the second line. */}
                  <RowComputerTag machine={session.machine} anyPaired={anyPaired} />
                </span>
              </V2Link>
            );
            return onRemove ? (
              <div key={session.id} className="v2-open-row">
                {row}
                <button type="button" className="v2-pin-chev v2-open-x" aria-label={WORDS.openRemove(name)} title={WORDS.openRemove(name)} onClick={() => onRemove(session.id)} data-testid={`${testId}-remove`}>
                  <Icon name="x" size="s" />
                </button>
              </div>
            ) : (
              row
            );
          })
        : null}
    </div>
  );
}

/**
 * Fix after 2.0 · the rail's **Recent** (under Pinned) and the phone More tab's:
 * the last agents or conversations (5 by default; D181: Settings › Appearance › Recent
 * agents) the developer interacted with.
 */
export function RecentList({ pinned, currentId, variant = 'rail' }: { readonly pinned: readonly string[]; readonly currentId: string | null; readonly variant?: 'rail' | 'phone' }) {
  const agents = useRecentAgents(pinned, useRecentCount());
  return <AgentList agents={agents} currentId={currentId} variant={variant} testId="v2-recent" icon="clock" title={WORDS.recent} foldKey={RECENT_OPEN_KEY} actionsLabel={WORDS.recentActions} clearLabel={WORDS.clearRecent} onClear={clearRecent} />;
}

/**
 * D201 · the rail's **Open** (above Recent): the agents and conversations opened in this
 * browser, in the order they were opened, each with a × that takes it off the list only
 * (the agent goes on). An agent joins when its page opens.
 */
export function OpenList({ currentId }: { readonly currentId: string | null }) {
  useEffect(() => {
    if (currentId) markOpen(currentId);
  }, [currentId]);
  const ids = useOpenIds();
  const sessions = useSessionListOf();
  const agents = useMemo(() => openAgents(ids, sessions.data ?? []), [ids, sessions.data]);
  return <AgentList agents={agents} currentId={currentId} testId="v2-open" icon="agents" title={WORDS.open} foldKey={OPEN_FOLD_KEY} actionsLabel={WORDS.openActions} clearLabel={WORDS.clearOpen} onClear={clearOpen} onRemove={removeOpen} />;
}
