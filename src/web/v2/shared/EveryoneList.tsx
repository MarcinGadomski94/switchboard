import { useMemo } from 'react';
import type { SessionListItem } from '../../../core/api.ts';
import { isChat } from '../../../core/chats.ts';
import { useSessionListOf } from '../../api/session-list.ts';
import { Icon, StatusBadge } from '../components/index.ts';
import { EVERYONE_WORDS, STATUS, TERMS, WORDS } from '../glossary.ts';
import { V2Link } from '../nav.tsx';
import { RowComputerTag, useAnyPaired } from './agent-row.tsx';
import { agentStatusOf } from './agent-line.ts';
import { everyoneAgents } from './everyone-model.ts';
import { useNeedsYou, useWithAnswers } from './needs-you.ts';
import { agentDisplayName, useTeamMembers } from './teammates.ts';

/** D193: the open Everyone agents and conversations, live (this computer's and the paired ones'). */
export function useEveryoneAgents(): readonly SessionListItem[] {
  const sessions = useSessionListOf();
  return useWithAnswers(useMemo(() => everyoneAgents(sessions.data ?? []), [sessions.data]));
}

/**
 * D193 · the rail's **Everyone** group (under Pinned, before Recent): the agents and conversations
 * every profile shares, each with its status, name, a paired computer's tag and its Needs-you
 * count; a click opens it. Hidden while there are none.
 */
export function EveryoneList({ currentId }: { readonly currentId: string | null }) {
  const agents = useEveryoneAgents();
  const anyPaired = useAnyPaired();
  const members = useTeamMembers();
  const { items } = useNeedsYou();
  const needsOf = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const id = item.agent?.sessionId;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [items]);
  if (agents.length === 0) return null;
  return (
    <div className="v2-rail-pins v2-rail-everyone" role="group" aria-label={EVERYONE_WORDS.group} title={EVERYONE_WORDS.groupHint} data-testid="v2-everyone" data-tour="v2-everyone">
      <h5>
        <Icon name="share" size="s" />
        {EVERYONE_WORDS.group}
      </h5>
      {agents.map((session) => {
        const status = agentStatusOf(session);
        const name = agentDisplayName(session, members);
        const conversation = isChat(session);
        const needs = needsOf.get(session.id) ?? 0;
        return (
          <V2Link
            key={session.id}
            to={{ area: 'agent', id: session.id, tab: 'chat' }}
            className="v2-pin-item"
            title={`${name}${conversation ? ` · ${TERMS.conversation.one}` : ''} · ${STATUS[status].label}`}
            aria-current={currentId === session.id ? 'page' : undefined}
            data-testid="v2-everyone-item"
            data-session={session.id}
          >
            <StatusBadge status={status} compact />
            <span className="v2-pin-text">
              <span className="v2-pin-line">
                <span className="v2-pin-name">{name}</span>
                {conversation ? <Icon name="chat" size="s" className="v2-pin-kind" label={TERMS.conversation.one} /> : null}
                {needs > 0 ? (
                  <span className="v2-nav-badge" title={WORDS.needsYou} data-testid="v2-everyone-needs">
                    {needs}
                  </span>
                ) : null}
              </span>
              <RowComputerTag machine={session.machine} anyPaired={anyPaired} />
            </span>
          </V2Link>
        );
      })}
    </div>
  );
}
