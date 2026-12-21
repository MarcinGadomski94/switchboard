import type { SessionListItem } from '../../../core/api.ts';

/**
 * D201 · "Open" above the rail's Recent (pure; unit-tested in `tests/web/v2-open.test.ts`): the
 * agents and conversations opened in this browser and not taken off the list yet, in the order
 * they were opened, like a browser's tabs. Taking one off (×) never touches the agent.
 */

/** Where the list lives (per browser: session ids, oldest first). */
export const OPEN_KEY = 'switchboard.v2.open';
/** Whether the section is unfolded (per browser; unfolded by default). */
export const OPEN_FOLD_KEY = 'switchboard.v2.openOpen';
/** How many are kept: the longest open goes first. */
export const OPEN_KEPT = 30;

/** `ids` with `id` at the end; one already there keeps its place. */
export function addOpen(ids: readonly string[], id: string): readonly string[] {
  return ids.includes(id) ? ids : [...ids, id].slice(-OPEN_KEPT);
}

/** The stored list, read safely (anything malformed is dropped). */
export function parseOpen(raw: string | null): readonly string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))].slice(-OPEN_KEPT) : [];
  } catch {
    return [];
  }
}

/** The rows: the listed agents that are still there and not archived, without `skip` (Pinned and Everyone show those). */
export function openAgents<T extends Pick<SessionListItem, 'id' | 'closedAt'>>(ids: readonly string[], sessions: readonly T[], skip: readonly string[]): T[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return ids.flatMap((id) => {
    const session = byId.get(id);
    return session && !session.closedAt && !skip.includes(id) ? [session] : [];
  });
}
