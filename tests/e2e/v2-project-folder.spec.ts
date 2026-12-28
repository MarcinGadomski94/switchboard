import { type Page, expect, test } from '@playwright/test';
import type { SidebarLayout } from '../../src/core/sidebar-layout.ts';
import { type PlansWorld, startPlansWorld } from './plans-world.ts';
import { stubToolProbes } from './probes.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/**
 * D216 · a project's folder in Agents, chosen on its page, on the real path: a draft takes an
 * existing folder (its head dev goes there, the Start dialog starts from it), and while it runs a
 * new subfolder takes the head dev and the running step's agent.
 */

let world: PlansWorld;

test.beforeAll(async () => {
  world = await startPlansWorld(V2_SERVER_ENV);
});

test.afterAll(async () => {
  await world?.stop();
});

async function layoutOf(page: Page): Promise<SidebarLayout> {
  return (await world.call(page, 'GET', '/api/sidebar')).body as SidebarLayout;
}

test('a draft takes a folder, a running project a new subfolder: its agents follow', async ({ page }) => {
  test.setTimeout(120_000);
  await stubToolProbes(page);
  await page.goto(`${world.baseUrl}/agents`);
  const source = await world.sourceSession(page, 'v2-project-folder');
  const made = (await world.call(page, 'POST', '/api/sidebar/folders', { name: 'Releases', parentId: null })).body as SidebarLayout;
  const releases = made.folders.find((f) => f.name === 'Releases')?.id as string;
  const created = await world.call(page, 'POST', '/api/plans', { sourceSessionId: source, title: 'Acme epic' });
  const planId = created.body.id as string;
  expect((await world.call(page, 'POST', `/api/plans/${planId}/items`, { key: 'PROJ-1', todo: { title: 'Acme step', estimateMinutes: 20 } })).status).toBe(201);
  const inFolder = async (id: string): Promise<readonly string[]> => (await layoutOf(page)).folders.find((f) => f.id === id)?.sessionIds ?? [];

  await page.goto(`${world.baseUrl}/projects/${planId}`);
  const button = page.getByTestId('v2-project-folder');
  const dialog = page.getByTestId('v2-project-folder-dialog');
  const save = dialog.getByTestId('v2-project-folder-save');
  await expect(button).toHaveText('Choose folder…');
  await button.click();
  await expect(save).toBeDisabled();
  await dialog.getByTestId('v2-project-folder-pick').selectOption('root');
  await expect(save).toBeDisabled();
  await dialog.getByTestId('v2-project-folder-pick').selectOption(releases);
  await page.screenshot({ path: 'test-results/v2-project-folder-dialog.png' });
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(button).toHaveText('Folder: Releases');
  await expect.poll(async () => (await world.plan(page, planId)).headDev?.sessionId ?? null, { timeout: 30_000 }).not.toBeNull();
  const headDev = (await world.plan(page, planId)).headDev?.sessionId as string;
  await expect.poll(() => inFolder(releases)).toEqual([headDev]);

  await page.getByTestId('v2-project-start').click();
  await expect(page.getByTestId('v2-start-parent')).toHaveValue(releases);
  await expect(page.getByTestId('v2-start-folder')).toHaveValue('');
  await page.getByTestId('v2-start-go').click();
  await expect(page.getByTestId('v2-start-dialog')).toHaveCount(0);
  const run = (await world.itemIn(page, planId, 'PROJ-1', 'running')).runSessionId as string;
  await expect.poll(() => inFolder(releases)).toEqual([headDev, run]);

  await button.click();
  await dialog.getByTestId('v2-project-folder-name').fill('Acme agents');
  await save.click();
  await expect(button).toHaveText('Folder: Acme agents');
  await page.screenshot({ path: 'test-results/v2-project-folder-page.png' });
  const sub = (await layoutOf(page)).folders.find((f) => f.name === 'Acme agents');
  expect(sub?.parentId).toBe(releases);
  expect(sub?.sessionIds).toEqual([headDev, run]);
  expect((await world.call(page, 'POST', `/api/plans/${planId}/cancel`)).status).toBe(200);
});
