import { expect, test } from '@playwright/test';
import { stubToolProbes } from './probes.ts';
import { type TeamWorld, startTeamWorld } from './team-world.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/**
 * Fix after 2.0 · the Tasks page names an agent in a crew by its crew member name, live on a
 * rename, as every other v2 page does (its cards, the quick add's target and toast, the
 * filter, the sections), never by the name it had before it joined the crew.
 */
let world: TeamWorld;

test.beforeAll(async () => {
  world = await startTeamWorld('e2e-v2-tasks-crew-names', { plain: true, env: { ...V2_SERVER_ENV, SWITCHBOARD_TEST_SECRET_STORE: 'memory' } });
});

test.afterAll(async () => {
  await world?.stop();
});

test('an agent in a crew shows its crew member name on Tasks, also after a rename', async ({ page }) => {
  test.setTimeout(90_000);
  await stubToolProbes(page);
  await page.goto(`${world.baseUrl}/crews`);
  const session = await world.startSession(page, 'acme-review-run', 'Reply with just OK.');
  await world.settle(page, session.id);
  const member = await world.adopt(page, session.id, 'Reviewer');

  await page.goto(`${world.baseUrl}/tasks`);
  await expect(page.getByTestId('v2-tasks-target').locator('option:checked')).toContainText('Reviewer');
  await page.getByTestId('v2-tasks-quick').fill('Docs cleanup');
  await page.getByTestId('v2-tasks-quick').press('Enter');
  await expect(page.getByTestId('v2-toast').filter({ hasText: 'Task added to Reviewer' })).toBeVisible();
  const owner = page.getByTestId('v2-tasks-card').getByTestId('v2-tasks-agent');
  await expect(owner).toHaveText('Reviewer');

  const renamed = await page.evaluate(async (id) => (await fetch(`/api/team/members/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Release checker' }) })).status, member.id);
  expect(renamed).toBe(200);
  await expect(owner).toHaveText('Release checker');
  await page.locator('[data-tour="v2-tasks-agents"]').getByRole('button').click();
  await expect(page.getByTestId('v2-tasks-agents-list')).toContainText('Release checker');
  await expect(page.getByTestId('v2-page-tasks')).not.toContainText('acme-review-run');
});
