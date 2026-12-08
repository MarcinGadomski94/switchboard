import type { SessionListItem } from '../../../core/api.ts';
import { EVERYONE_USER_PROFILE_ID } from '../../../core/user-profiles.ts';

/**
 * D193 · the rail's **Everyone** group (`docs/profiles.md` → *Everyone*): the open agents and
 * conversations every profile shares (`userProfileId: "everyone"`, this computer's and the paired
 * ones'), the latest activity first. Every profile's rail shows them; Recent leaves them out (they
 * have their own group).
 */
export function everyoneAgents<T extends Pick<SessionListItem, 'id' | 'closedAt' | 'userProfileId' | 'createdAt' | 'lastActivityAt'>>(sessions: readonly T[]): T[] {
  const at = (session: T): string => session.lastActivityAt ?? session.createdAt;
  return sessions.filter((session) => !session.closedAt && isEveryoneAgent(session)).sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0));
}

/** D193: whether an agent or conversation is Everyone's. */
export function isEveryoneAgent(session: { readonly userProfileId?: string | null } | null | undefined): boolean {
  return session?.userProfileId === EVERYONE_USER_PROFILE_ID;
}
