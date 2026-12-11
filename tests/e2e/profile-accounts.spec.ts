import { type Page, expect, test } from '@playwright/test';
import type { AccountProfile } from '../../src/core/accounts.ts';
import type { UserProfile } from '../../src/core/user-profiles.ts';
import { type PlansWorld, startPlansWorld } from './plans-world.ts';
import { stubToolProbes } from './probes.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/**
 * D192 · binding an account that already exists to a Switchboard profile in v2 (2026-12-11:
 * "binding accounts doesnt work - i should be able to select which account i want to bind to my
 * profile"). An admin (Root) binds Work to Ann from Settings › Profiles › Accounts… (Bind an existing
 * account), and Spare to Bo from Spare's card in Settings › Usage & accounts (its Profile Select); Ann's
 * dialog then offers Spare labelled "bound to Bo". Bo (not an admin) reads Spare's Profile only. Spare is a
 * Codex account: two Claude Code accounts of the fake CLI share one login, and a Claude Code binding
 * follows the login (both would move together).
 */

let world: PlansWorld;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  world = await startPlansWorld(V2_SERVER_ENV);
});

test.afterAll(async () => {
  await world?.stop();
});

test.beforeEach(async ({ page }) => {
  await stubToolProbes(page);
});

async function accounts(page: Page): Promise<AccountProfile[]> {
  return ((await world.call(page, 'GET', '/api/accounts')).body as { profiles: AccountProfile[] }).profiles;
}

async function boundTo(page: Page, id: string): Promise<string | null> {
  return (await accounts(page)).find((account) => account.id === id)?.boundTo?.id ?? null;
}

test('an admin binds an existing account from a profile’s Accounts… and from the account’s card', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${world.baseUrl}/settings/profiles`);

  const ann = (await world.call(page, 'POST', '/api/user-profiles', { name: 'Ann', color: 'green' })).body as UserProfile;
  const bo = (await world.call(page, 'POST', '/api/user-profiles', { name: 'Bo', color: 'amber' })).body as UserProfile;
  const root = (await world.call(page, 'POST', '/api/user-profiles', { name: 'Root', color: 'blue', password: 'root-secret' })).body as UserProfile;
  expect((await world.call(page, 'POST', '/api/user-profiles/switch', { id: root.id, password: 'root-secret' })).status).toBeLessThan(300);
  const made = await world.call(page, 'PUT', `/api/user-profiles/${root.id}/admin`, { admin: true, adminPassword: 'root-secret' });
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  const work = await world.call(page, 'POST', '/api/accounts/profiles', { cli: 'claude', name: 'Work' });
  expect(work.status, JSON.stringify(work.body)).toBe(201);
  const spare = await world.call(page, 'POST', '/api/accounts/profiles', { cli: 'codex', name: 'Spare' });
  expect(spare.status, JSON.stringify(spare.body)).toBe(201);
  const workId = (work.body as AccountProfile).id;
  const spareId = (spare.body as AccountProfile).id;
  await page.reload();

  // Settings › Profiles › Ann › Accounts…: Work is offered, Bind binds it.
  const annRow = page.locator(`[data-testid="v2-profile-row"][data-profile="${ann.id}"]`);
  await annRow.getByTestId('v2-profile-accounts-open').click();
  const dialog = page.getByTestId('v2-profile-accounts-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('v2-profile-account')).toHaveCount(0);
  const pick = dialog.getByTestId('v2-profile-account-bind');
  await expect(pick.locator('option', { hasText: 'Work · Claude Code' })).toHaveCount(1);
  await pick.selectOption(workId);
  await dialog.getByTestId('v2-profile-account-bind-go').click();
  await expect(dialog.locator(`[data-testid="v2-profile-account"][data-account="${workId}"]`)).toBeVisible();
  await expect.poll(() => boundTo(page, workId)).toBe(ann.id);
  // Work is Ann's now: no longer offered to her.
  await expect(pick.locator(`option[value="${workId}"]`)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(annRow.getByTestId('v2-profile-accounts')).toContainText('Work (Claude Code)');

  // Settings › Usage & accounts: Spare's card, Profile → Bo.
  await page.goto(`${world.baseUrl}/settings/usage`);
  const spareCard = page.locator(`[data-testid="v2-account-card"][data-profile-id="${spareId}"]`);
  const select = spareCard.getByTestId('v2-account-bind-select');
  await expect(select).toHaveValue('');
  await expect(page.locator(`[data-testid="v2-account-card"][data-profile-id="${workId}"]`).getByTestId('v2-account-bind-select')).toHaveValue(ann.id);
  await select.selectOption(bo.id);
  await expect(spareCard.getByTestId('v2-account-bind')).toHaveAttribute('data-bound-to', bo.id);
  await expect.poll(() => boundTo(page, spareId)).toBe(bo.id);

  // Ann's Accounts… offers Spare, saying Bo has it.
  await page.goto(`${world.baseUrl}/settings/profiles`);
  await annRow.getByTestId('v2-profile-accounts-open').click();
  await expect(dialog.getByTestId('v2-profile-account-bind').locator(`option[value="${spareId}"]`)).toHaveText('Spare · Codex CLI · bound to Bo');
  await page.keyboard.press('Escape');

  // Bo (not an admin) reads Spare's Profile only.
  expect((await world.call(page, 'POST', '/api/user-profiles/switch', { id: bo.id })).status).toBeLessThan(300);
  await page.goto(`${world.baseUrl}/settings/usage`);
  await expect(spareCard.getByTestId('v2-account-bind')).toHaveAttribute('data-admin', 'false');
  await expect(spareCard.getByTestId('v2-account-bind-select')).toHaveCount(0);
  await expect(spareCard.getByTestId('v2-account-bound-to')).toHaveText('Bound to Bo · on this computer only · only an admin changes it');
});
