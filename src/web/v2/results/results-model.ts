/**
 * D131 · lane R · the pure model of the v2 Results page (`/results`): the type
 * filters, their counts, search within, the selection and the deep link. DOM-free
 * (the Node typecheck has no DOM lib); unit-tested in `tests/web/v2-results.test.ts`.
 */
import type { Artifact, ArtifactKind, ArtifactListItem } from '../../../core/api.ts';
import { isTextKind } from '../../../core/artifacts.ts';
import { accessExact } from '../../views/session/artifacts.ts';
import { RESULTS_WORDS } from '../glossary.ts';
import { type TeamMembers, displayNameById } from '../shared/teammate-name.ts';
import { timeAgo } from '../shared/time.ts';

/** The type filters, in the prototype's order (`all` first). */
export const RESULT_FILTERS = ['all', 'documents', 'pdfs', 'diagrams', 'images', 'tables', 'web', 'code'] as const;
/** A type filter. */
export type ResultFilter = (typeof RESULT_FILTERS)[number];

/** Which server kinds each filter shows (`all`: every kind). */
export const FILTER_KINDS: Readonly<Record<Exclude<ResultFilter, 'all'>, readonly ArtifactKind[]>> = {
  documents: ['markdown'],
  pdfs: ['pdf'],
  diagrams: ['mermaid', 'svg'],
  images: ['image'],
  tables: ['csv'],
  web: ['html'],
  code: ['code'],
};

/** Each filter's icon (the v2 icon set). */
export const FILTER_ICONS: Readonly<Record<Exclude<ResultFilter, 'all'>, string>> = {
  documents: 'results',
  pdfs: 'results',
  diagrams: 'diagram',
  images: 'image',
  tables: 'table',
  web: 'external',
  code: 'cmd',
};

/** The filter a kind belongs to. */
export function filterOfKind(kind: ArtifactKind): Exclude<ResultFilter, 'all'> {
  for (const [filter, kinds] of Object.entries(FILTER_KINDS) as [Exclude<ResultFilter, 'all'>, readonly ArtifactKind[]][]) {
    if (kinds.includes(kind)) return filter;
  }
  return 'documents';
}

/** The icon of a kind (the v2 icon set). */
export function kindIcon(kind: ArtifactKind): string {
  switch (kind) {
    case 'mermaid':
    case 'svg':
      return 'diagram';
    case 'csv':
      return 'table';
    case 'image':
      return 'image';
    case 'code':
      return 'cmd';
    case 'html':
      return 'external';
    default:
      return 'results';
  }
}

/** A row's key: its computer and its id (ids are unique per computer only). */
export function resultKey(item: Pick<ArtifactListItem, 'id' | 'machine'>): string {
  return `${item.machine?.id ?? ''}/${item.id}`;
}

/** The rows a filter shows. */
export function applyFilter(items: readonly ArtifactListItem[], filter: ResultFilter): ArtifactListItem[] {
  if (filter === 'all') return [...items];
  const kinds = FILTER_KINDS[filter];
  return items.filter((item) => kinds.includes(item.kind));
}

/** How many rows each filter would show (`all` = every row). */
export function filterCounts(items: readonly ArtifactListItem[]): Readonly<Record<ResultFilter, number>> {
  const counts: Record<ResultFilter, number> = { all: items.length, documents: 0, pdfs: 0, diagrams: 0, images: 0, tables: 0, web: 0, code: 0 };
  for (const item of items) counts[filterOfKind(item.kind)] += 1;
  return counts;
}

/** The text search within matches: title, kind, language, the agent's name and title, the computer. */
function haystack(item: ArtifactListItem, kindLabel: (kind: ArtifactKind) => string): string {
  return [item.title, item.kind, kindLabel(item.kind), item.language ?? '', item.sessionTitle ?? '', item.sessionName ?? '', item.machine?.name ?? ''].join('\n').toLowerCase();
}

/** Search within: every word of `query` appears somewhere (case-insensitive); an empty query matches all. */
export function matchesQuery(item: ArtifactListItem, query: string, kindLabel: (kind: ArtifactKind) => string = (kind) => kind): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = haystack(item, kindLabel);
  return words.every((word) => text.includes(word));
}

/** The rows shown: the filter, then search within (newest first, as the service sends them). */
export function visibleResults(items: readonly ArtifactListItem[], filter: ResultFilter, query: string, kindLabel?: (kind: ArtifactKind) => string): ArtifactListItem[] {
  return applyFilter(items, filter).filter((item) => matchesQuery(item, query, kindLabel));
}

/** D200: the orders the page offers. */
export type ResultSort = 'newest' | 'opened';
/** The browser's remembered order, "Group by agent" (`'on'` / `'off'`) and folded sections (a JSON list of session ids). */
export const RESULTS_SORT_KEY = 'v2.results.sort';
export const RESULTS_GROUP_KEY = 'v2.results.group';
export const RESULTS_FOLDED_KEY = 'v2.results.folded';

/** The rows in an order: `newest` as the service sends them; `opened`: the last opened first, the never opened after them (newest first). */
export function sortResults(items: readonly ArtifactListItem[], sort: ResultSort): readonly ArtifactListItem[] {
  return sort === 'newest' ? items : [...items].sort((a, b) => (b.openedAt ?? '').localeCompare(a.openedAt ?? ''));
}

/** The rows under the names v2 shows: an agent in a crew goes by its crew member name, any other by its own. */
export function namedResults(items: readonly ArtifactListItem[], members: TeamMembers): ArtifactListItem[] {
  return items.map((item) => (item.sessionId ? { ...item, sessionTitle: displayNameById(item.sessionId, item.sessionTitle ?? item.sessionName ?? '', members) } : item));
}

/** One section of the grouped page: an agent (`null`: the rows whose agent is gone) and its rows. */
export interface ResultSection {
  readonly sessionId: string | null;
  readonly title: string;
  readonly items: readonly ArtifactListItem[];
}

/** The rows split by agent: the sections in the order of their first row, the rows whose agent is gone last. */
export function resultSections(items: readonly ArtifactListItem[]): ResultSection[] {
  const out = new Map<string | null, ArtifactListItem[]>();
  for (const item of items) out.set(item.sessionId, [...(out.get(item.sessionId) ?? []), item]);
  return [...out]
    .map(([sessionId, rows]) => ({ sessionId, title: sessionId ? (rows[0]?.sessionTitle ?? rows[0]?.sessionName ?? '') : RESULTS_WORDS.agentGone, items: rows }))
    .sort((a, b) => Number(a.sessionId === null) - Number(b.sessionId === null));
}

/** D200: a row's access line and its hover text (the exact times); `null` from a paired computer too old to say. */
export function accessOf(item: Pick<Artifact, 'openedAt' | 'agentReadAt' | 'accessSince'>, now: number): { readonly text: string; readonly title: string } | null {
  if (item.openedAt === undefined && item.agentReadAt === undefined) return null;
  const since = item.accessSince ? new Date(item.accessSince) : null;
  const day = since ? `not since ${since.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : 'never';
  const exact = (iso: string | null | undefined): string => accessExact(iso, item.accessSince);
  return { text: RESULTS_WORDS.access(timeAgo(item.openedAt, now) || day, timeAgo(item.agentReadAt, now) || day), title: RESULTS_WORDS.accessTitle(exact(item.openedAt), exact(item.agentReadAt)) };
}

/** Toggles one key in a selection (a new set). */
export function toggleKey(selected: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> {
  const next = new Set(selected);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

/** The selection after a reload or a filter change: only keys of rows still shown and selectable. */
export function pruneSelection(selected: ReadonlySet<string>, shown: readonly ArtifactListItem[], selectable: (item: ArtifactListItem) => boolean): ReadonlySet<string> {
  if (selected.size === 0) return selected;
  const keys = new Set(shown.filter(selectable).map(resultKey));
  const kept = [...selected].filter((key) => keys.has(key));
  return kept.length === selected.size ? selected : new Set(kept);
}

/** The rows without the ones waiting to be deleted (the Undo window, D111). */
export function withoutPending(items: readonly ArtifactListItem[], pending: ReadonlySet<string>): ArtifactListItem[] {
  return pending.size === 0 ? [...items] : items.filter((item) => !pending.has(resultKey(item)));
}

/** What the drawer can show for a kind: Source / Rendered and Copy for text kinds only. */
export function hasSource(kind: ArtifactKind): boolean {
  return isTextKind(kind);
}

/** The deep link's fields (`/results?open=<id>[&agent=<sessionId>][&computer=<machineId>]`). */
export interface ResultLink {
  readonly id: string;
  readonly agent?: string | null;
  readonly computer?: string | null;
}

/** The address that opens a result's drawer on the Results page. */
export function resultsLink(link: ResultLink): string {
  const params = new URLSearchParams({ open: link.id });
  if (link.agent) params.set('agent', link.agent);
  if (link.computer) params.set('computer', link.computer);
  return `/results?${params.toString()}`;
}

/** Reads the deep link from the address's query (`null` without `open`). */
export function parseResultsLink(search: string): ResultLink | null {
  const params = new URLSearchParams(search);
  const id = params.get('open');
  if (!id) return null;
  return { id, agent: params.get('agent'), computer: params.get('computer') };
}

/** The row a deep link names (by id; the agent and computer narrow it when given). */
export function findLinked(items: readonly ArtifactListItem[], link: ResultLink): ArtifactListItem | null {
  return (
    items.find((item) => item.id === link.id && (!link.agent || item.sessionId === link.agent) && (!link.computer || (item.machine?.id ?? null) === link.computer)) ??
    items.find((item) => item.id === link.id) ??
    null
  );
}

/** A deep link to a row. */
export function linkOf(item: ArtifactListItem): string {
  return resultsLink({ id: item.id, agent: item.sessionId, computer: item.machine?.id ?? null });
}

/** The versions to compare side by side: the one shown and the one before it (or after, for v1). */
export function comparePair(shown: number, versions: number): readonly [number, number] | null {
  if (versions < 2) return null;
  if (shown <= 1) return [1, 2];
  return [shown - 1, shown];
}
