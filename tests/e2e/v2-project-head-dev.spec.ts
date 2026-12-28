import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import type { Plan, PlanItem } from '../../src/core/plans.ts';
import { makeTempDir, removeTempDir } from '../helpers/net.ts';
import { type ServerProcess, startServer } from '../helpers/server-process.ts';
import { stubToolProbes } from './probes.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/**
 * D195 · the project page's head dev (`src/web/v2/projects/ProjectPage.tsx`): a running project
 * served to the page as `GET /api/plans/{id}` with a head dev and its log. The Head dev card shows
 * its status and the questions waiting on it, "Questions answered (N)" lists who answered and the
 * source, and the header's "Questions go to the head dev" switch sends `PUT /api/plans/{id}`
 * `{ headDevRouting }`. A screenshot goes to `test-results/v2-project-head-dev-1440.png`.
 */

let tmp: string;
let server: ServerProcess;

const PLAN_ID = 'head-dev-sample';
const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

function item(n: number, patch: Partial<PlanItem> = {}): PlanItem {
  return {
    id: `i${n}`,
    todoId: `t${n}`,
    key: `ACME-${n}`,
    title: `Step ${n}`,
    hold: false,
    solutions: ['acme-api'],
    state: 'running',
    reason: null,
    note: null,
    storedState: 'running',
    waitingOn: null,
    dependsOn: [],
    runSessionId: `run-${n}`,
    branch: null,
    prUrl: null,
    checks: null,
    developerMerges: false,
    developerConfirms: false,
    estimateMinutes: 30,
    actualMinutes: null,
    onCriticalPath: false,
    position: n,
    startedAt: ago(20),
    waitingSince: null,
    mergedAt: null,
    doneAt: null,
    spans: [],
    ...patch,
  };
}

function samplePlan(routing: boolean): Plan {
  return {
    id: PLAN_ID,
    title: 'Acme checkout',
    sourceSessionId: 'hd-source',
    targetBranch: null,
    allowProtectedTarget: false,
    repos: ['acme-api'],
    baseBranch: 'main',
    mergeMode: 'none',
    maxConcurrency: 3,
    usageThreshold: 85,
    answers: null,
    state: 'running',
    external: null,
    held: null,
    pausedReason: null,
    items: [item(1, { askedHeadDev: true }), item(2, { startedAt: ago(60) })],
    edges: [],
    criticalPath: { itemIds: [], minutes: 0 },
    progress: { done: 0, total: 2, percent: 0 },
    estimatedMinutesLeft: 60,
    createdAt: ago(60),
    updatedAt: ago(1),
    startedAt: ago(30),
    finishedAt: null,
    machine: null,
    headDev: { sessionId: 'hd-session', routing, status: 'asking-you', held: 1, interviewed: true, problem: null, watch: { everyMinutes: 30, steps: [{ itemId: 'i1', lastActivityAt: ago(2), checkedAt: null, nextAt: ago(-10) }, { itemId: 'i2', lastActivityAt: ago(41), checkedAt: ago(11), nextAt: ago(-19) }] } },
    activity: [
      { at: ago(8), kind: 'head-dev', text: 'Head dev messaged ACME-2: The build you wait for finished 30 minutes ago. Check it and mark your todo done.' },
      { at: ago(11), kind: 'head-dev', text: 'Switchboard asked the head dev to check ACME-2' },
    ],
    headDevLog: [
      { id: 'q2', itemId: 'i1', stepLabel: 'ACME-1', kind: 'question', question: 'Which payment gateway?', state: 'held', answer: null, source: null, byDeveloper: false, at: ago(2), answeredAt: null, fallbackReason: null },
      { id: 'q1', itemId: 'i2', stepLabel: 'ACME-2', kind: 'question', question: 'Which database?', state: 'answered', answer: 'Postgres 16', source: 'the interview', byDeveloper: false, at: ago(10), answeredAt: ago(9), fallbackReason: null },
    ],
  };
}

async function serve(page: Page): Promise<{ readonly puts: unknown[] }> {
  await stubToolProbes(page);
  const puts: unknown[] = [];
  let plan = samplePlan(true);
  await page.route(new RegExp(`/api/plans/${PLAN_ID}(\\?.*)?$`), async (route) => {
    const method = route.request().method();
    if (method === 'GET') return route.fulfill({ status: 200, json: plan });
    if (method === 'PUT') {
      const body = route.request().postDataJSON() as { headDevRouting?: boolean };
      puts.push(body);
      plan = samplePlan(body.headDevRouting !== false);
      return route.fulfill({ status: 200, json: plan });
    }
    return route.fallback();
  });
  await page.route(new RegExp(`/api/plans/${PLAN_ID}/`), (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, json: [] }) : route.fallback()));
  return { puts };
}

test.beforeAll(async () => {
  tmp = await makeTempDir('e2e-v2-project-head-dev');
  server = await startServer({ SWITCHBOARD_DATA_DIR: path.join(tmp, 'data'), ...V2_SERVER_ENV });
});

test.afterAll(async () => {
  await server?.stop();
  await removeTempDir(tmp);
});

test('the Head dev card, its log and the switch', async ({ page }) => {
  test.setTimeout(60_000);
  const { puts } = await serve(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${server.baseUrl}/projects/${PLAN_ID}`);

  const card = page.getByTestId('v2-project-head-dev');
  await expect(card).toHaveAttribute('data-status', 'asking-you');
  await expect(page.getByTestId('v2-project-head-dev-status')).toContainText('1 question waiting on it');
  await expect(page.getByTestId('v2-project-head-dev-open')).toBeVisible();
  await expect(page.getByTestId('v2-project-head-dev-restart')).toHaveCount(0);

  // D218: the step watch at the top.
  const watch = page.getByTestId('v2-project-watch');
  await expect(page.getByTestId('v2-project-watch-headline')).toHaveText('Watching 2 steps: 1 not moving as expected.');
  await expect(watch.getByTestId('v2-project-watch-step').nth(1)).toContainText('Quiet for 41 min · head dev asked');
  await expect(watch.getByTestId('v2-project-watch-action').first()).toContainText('Head dev messaged ACME-2: The build');
  await page.screenshot({ path: 'test-results/v2-project-watch-1440.png' });
  await page.setViewportSize({ width: 360, height: 1000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await watch.screenshot({ path: 'test-results/v2-project-watch-360.png' });
  await page.setViewportSize({ width: 1440, height: 1000 });

  const log = page.getByTestId('v2-project-head-dev-log');
  await expect(log).toContainText('Questions answered (1)');
  await log.locator('summary').click();
  await expect(log.getByTestId('v2-project-head-dev-log-row')).toHaveCount(2);
  await expect(log.getByTestId('v2-project-head-dev-log-row').nth(1)).toContainText('Postgres 16');
  await expect(log.getByTestId('v2-project-head-dev-log-row').nth(1)).toContainText('source: the interview');
  await card.screenshot({ path: 'test-results/v2-project-head-dev-1440.png' });

  const toggle = page.getByTestId('v2-project-head-dev-switch');
  await expect(toggle).toBeChecked();
  await toggle.click({ force: true });
  await expect.poll(() => puts).toEqual([{ headDevRouting: false }]);
  await expect(toggle).not.toBeChecked();
});
