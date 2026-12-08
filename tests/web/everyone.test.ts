import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { everyoneAgents, isEveryoneAgent } from '../../src/web/v2/shared/everyone-model.ts';

/** D193 · the rail's Everyone group and the "Everyone" tag on lists. */

const ROW = '../../src/web/v2/shared/agent-row.tsx';
const CREWS = '../../src/web/v2/crews/CrewsPage.tsx';

const at = (id: string, userProfileId: string | undefined, lastActivityAt: string | null, closedAt: string | null = null) => ({ id, userProfileId, createdAt: '2026-01-01T00:00:00Z', lastActivityAt, closedAt });

describe('D193 · Everyone in the UI', () => {
  it('the rail group: open Everyone agents, latest activity first', () => {
    const list = [
      at('mine', 'ann', '2026-03-01T00:00:00Z'),
      at('old', 'everyone', '2026-01-02T00:00:00Z'),
      at('new', 'everyone', '2026-02-01T00:00:00Z'),
      at('closed', 'everyone', '2026-04-01T00:00:00Z', '2026-04-02T00:00:00Z'),
      at('quiet', 'everyone', null),
    ];
    expect(everyoneAgents(list).map((s) => s.id)).toEqual(['new', 'old', 'quiet']);
    expect(isEveryoneAgent({ userProfileId: 'everyone' })).toBe(true);
    expect(isEveryoneAgent({ userProfileId: 'ann' })).toBe(false);
    expect(isEveryoneAgent(null)).toBe(false);
  });

  it('the tag shows only on an Everyone agent', async () => {
    const { EveryoneTag } = (await import(/* @vite-ignore */ ROW)) as { EveryoneTag: (props: Record<string, unknown>) => ReturnType<typeof createElement> };
    expect(renderToStaticMarkup(createElement(EveryoneTag, { session: { userProfileId: 'everyone' } }))).toContain('data-testid="v2-everyone-tag"');
    expect(renderToStaticMarkup(createElement(EveryoneTag, { session: { userProfileId: 'ann' } }))).toBe('');
  });

  it('a crew every profile shares is tagged Everyone on the Crews and crew pages', async () => {
    const { EveryoneCrewTag } = (await import(/* @vite-ignore */ CREWS)) as { EveryoneCrewTag: (props: Record<string, unknown>) => ReturnType<typeof createElement> };
    expect(renderToStaticMarkup(createElement(EveryoneCrewTag, { crew: { userProfileId: 'everyone' } }))).toContain('data-testid="v2-crew-everyone"');
    expect(renderToStaticMarkup(createElement(EveryoneCrewTag, { crew: { userProfileId: 'ann' } }))).toBe('');
    expect(renderToStaticMarkup(createElement(EveryoneCrewTag, { crew: {} }))).toBe('');
  });
});
