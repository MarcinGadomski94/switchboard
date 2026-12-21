import { type Page, expect, test } from '@playwright/test';
import { stubToolProbes } from './probes.ts';
import { type QuestionWorld, openWithHub, startQuestionWorld } from './question-world.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/**
 * D200 on the real path (fake-claude, saved artifacts): opening an artifact dates it (its
 * thumbnail alone does not), the Last opened order, and Group by agent with its folded
 * sections and choices remembered over a reload.
 */
let world: QuestionWorld;

test.beforeAll(async () => {
  world = await startQuestionWorld('v2-results-access', { env: { ...V2_SERVER_ENV } });
});

test.afterAll(async () => {
  await world?.stop();
});

async function save(page: Page, sessionId: string, title: string): Promise<void> {
  const status = await page.evaluate(
    async ({ id, name }) => (await fetch(`/api/sessions/${encodeURIComponent(id)}/artifacts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: name, kind: 'markdown', content: `# ${name}` }) })).status,
    { id: sessionId, name: title },
  );
  expect(status).toBe(201);
}

test('opening dates an artifact; Last opened sorts by it; Group by agent folds and is remembered', async ({ page }) => {
  await stubToolProbes(page);
  await openWithHub(page, `${world.baseUrl}/results`);
  const first = await world.startSession(page, 'pay-flow', 'Hi.');
  const second = await world.startSession(page, 'qa-pay', 'Hi.');
  await save(page, first.id, 'Release notes');
  await save(page, first.id, 'Risk list');
  await save(page, second.id, 'Test report');
  const cards = page.getByTestId('v2-result-card');
  const notes = cards.filter({ hasText: 'Release notes' });
  await expect(cards).toHaveCount(3);
  await expect(page.getByTestId('v2-result-access')).toHaveText(Array.from({ length: 3 }, () => 'You: never · Agent: never'));
  await expect(cards.first()).toContainText('Test report');

  await notes.click();
  await expect(page.getByTestId('v2-result-drawer')).toBeVisible();
  await expect(notes.getByTestId('v2-result-access')).toHaveText('You: just now · Agent: never');
  await page.keyboard.press('Escape');
  await page.getByTestId('v2-results-sort').getByRole('button', { name: 'Last opened' }).click();
  await expect(cards.first()).toContainText('Release notes');

  await page.getByTestId('v2-results-group').click();
  const sections = page.getByTestId('v2-results-section');
  await expect(sections).toHaveCount(2);
  await expect(sections.nth(0)).toContainText('2 artifacts');
  await expect(sections.nth(1)).toContainText('1 artifact');
  await sections.nth(0).getByTestId('v2-results-section-fold').click();
  await expect(cards).toHaveCount(1);

  await page.reload();
  await expect(sections).toHaveCount(2);
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Test report');

  // The agent's own Artifacts tab says it too.
  await page.goto(`${world.baseUrl}/agents/${encodeURIComponent(first.id)}/results`);
  await expect(page.getByTestId('v2-agent-result-card').filter({ hasText: 'Release notes' }).getByTestId('v2-result-access')).toContainText('You: ');
});
