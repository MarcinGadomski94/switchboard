import { type Route, expect, test } from '@playwright/test';
import type { InboxItem } from '../../src/core/api.ts';
import { stubToolProbes } from './probes.ts';
import { type QuestionWorld, openWithHub, startQuestionWorld } from './question-world.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/** D206 · an agent that waits shows its question at once, while its chat, save points and files are still loading. */
let world: QuestionWorld;

test.beforeAll(async () => {
  world = await startQuestionWorld('e2e-v2-needs-you-slow', { env: { ...V2_SERVER_ENV } });
});

test.afterAll(async () => {
  await world?.stop();
});

test('the question shows before the slow parts of the agent are there', async ({ page }) => {
  test.setTimeout(60_000);
  await stubToolProbes(page);
  await openWithHub(page, `${world.baseUrl}/`);
  const { id } = await world.startSession(page, 'waits', '[fake:ask-2q] Ask me.');
  await expect.poll(async () => page.evaluate(async (sid) => ((await (await fetch('/api/inbox')).json()) as InboxItem[]).some((item) => item.sessionId === sid), id), { timeout: 20_000 }).toBe(true);

  // A busy computer: everything but the Inbox takes 6 s.
  const slow = async (route: Route): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    await route.continue().catch(() => undefined);
  };
  await page.route(/\/api\/(terminals|team\/needs-you|sessions\/[^/]+(\/(events|checkpoints|files|turn-changes|diff).*)?)(\?.*)?$/, slow);
  const opened = Date.now();
  await page.goto(`${world.baseUrl}/agents/${encodeURIComponent(id)}`);
  const card = page.getByTestId('v2-agent-chat').getByTestId('v2-answer-card');
  await expect(card.first()).toBeVisible({ timeout: 25_000 });
  const took = Date.now() - opened;
  console.log(`question visible after ${took} ms`);
  expect(took).toBeLessThan(4_000);

  // Once the chat is there, the question is in its place in it, once.
  await expect(page.getByTestId('v2-agent-chat')).not.toHaveAttribute('aria-busy', 'true', { timeout: 25_000 });
  await expect(page.getByTestId('v2-agent-chat').getByTestId('v2-answer-card')).toHaveCount(1);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
