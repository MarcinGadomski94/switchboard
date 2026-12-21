import { expect, test } from '@playwright/test';
import type { SidebarLayout } from '../../src/core/sidebar-layout.ts';
import { stubToolProbes } from './probes.ts';
import { type QuestionWorld, openWithHub, startQuestionWorld } from './question-world.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/**
 * D201 on the real path (fake-claude): Pinned in another order by dragging and by Alt+↑ (kept by the
 * shared layout over a reload), and Open above Recent: an agent joins when its page opens, its × takes it
 * off the list and leaves the agent running.
 */
let world: QuestionWorld;

test.beforeAll(async () => {
  world = await startQuestionWorld('v2-rail-open', { env: { ...V2_SERVER_ENV } });
});

test.afterAll(async () => {
  await world?.stop();
});

test('pins are dragged and moved by keyboard; Open lists what was opened until its ×', async ({ page }) => {
  await stubToolProbes(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithHub(page, world.baseUrl);
  const ids: string[] = [];
  for (const name of ['one', 'two', 'three', 'four', 'five']) ids.push((await world.startSession(page, name, 'Hi.')).id);
  const [one, two, three, four, five] = ids as [string, string, string, string, string];
  const pinned = () => page.evaluate(async () => [...((await (await fetch('/api/sidebar')).json()) as SidebarLayout).pinned]);
  for (const id of [one, two, three]) {
    await page.evaluate(async (sessionId) => fetch('/api/sidebar/place', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, place: 'pinned' }) }), id);
  }
  const pins = page.getByTestId('v2-pin-row');
  await expect(pins).toHaveText([/one/, /two/, /three/]);

  await pins.nth(2).dragTo(pins.nth(0), { targetPosition: { x: 40, y: 3 } });
  await expect(pins).toHaveText([/three/, /one/, /two/]);
  await pins.nth(0).dragTo(pins.nth(1), { targetPosition: { x: 40, y: 30 } });
  await expect(pins).toHaveText([/one/, /three/, /two/]);
  await pins.nth(2).getByRole('link').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(pins).toHaveText([/one/, /two/, /three/]);
  await expect(pins.nth(1).getByRole('link')).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(pins).toHaveText([/two/, /one/, /three/]);
  await expect.poll(pinned).toEqual([two, one, three]);

  // Open: in the order opened; a pinned agent stays in Pinned only.
  const open = page.getByTestId('v2-open-item');
  for (const [id, listed] of [[five, 1], [one, 1], [four, 2]] as const) {
    await page.goto(`${world.baseUrl}/agents/${encodeURIComponent(id)}`);
    await expect(page.locator(`[data-testid="v2-rail-pins"] a[aria-current="page"], [data-testid="v2-open-item"][aria-current="page"]`)).toHaveCount(1);
    await expect(open).toHaveCount(listed);
  }
  await expect(open).toHaveText([/five/, /four/]);
  await page.reload();
  await expect(pins).toHaveText([/two/, /one/, /three/]);
  await expect(open).toHaveText([/five/, /four/]);
  await page.screenshot({ path: test.info().outputPath('rail.png') });
  await page.getByRole('button', { name: 'Remove five from Open' }).click();
  await expect(open).toHaveText([/four/]);
  // The one on screen can go too: its page stays, and so does the agent.
  await page.getByRole('button', { name: 'Remove four from Open' }).click();
  await expect(page.getByTestId('v2-open')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(encodeURIComponent(four)));
  const closed = await page.evaluate(async (id) => ((await (await fetch(`/api/sessions/${encodeURIComponent(id)}`)).json()) as { closedAt: string | null }).closedAt, five);
  expect(closed).toBeNull();
});
