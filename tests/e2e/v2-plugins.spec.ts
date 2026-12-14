import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { AccountProfile } from '../../src/core/accounts.ts';
import { TOKEN_FILE } from '../../src/server/token.ts';
import { makeTempDir, removeTempDir } from '../helpers/net.ts';
import { type ServerProcess, startServer } from '../helpers/server-process.ts';
import { stubToolProbes } from './probes.ts';
import { V2_SERVER_ENV } from './v2-world.ts';

/**
 * D194 · Settings › Plugins (`docs/plugins.md`) on the real code path (the fake claude's
 * `plugin` commands, two signed-in accounts in temp folders; never a real CLI or network):
 * add a marketplace, pick its plugin, see what it contains, Install everywhere, the status
 * per computer and the restart notice; a plugin whose install command must be approved
 * (its checksum shown), approved, installed; a plugin installed by hand added everywhere;
 * Remove uninstalls it on every account.
 */

let tmp: string;
let server: ServerProcess;
let token: string;
let claudeDir: string;
let workDir: string;

async function installedIn(dir: string): Promise<string[]> {
  try {
    return Object.keys((JSON.parse(await readFile(path.join(dir, 'plugins', 'fake-plugins.json'), 'utf8')) as { installed: Record<string, unknown> }).installed).sort();
  } catch {
    return [];
  }
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  tmp = await makeTempDir('e2e-v2-plugins');
  const dataDir = path.join(tmp, 'data');
  claudeDir = path.join(tmp, 'claude-config');
  await mkdir(claudeDir, { recursive: true });
  const catalog = path.join(tmp, 'catalog.json');
  await writeFile(
    catalog,
    JSON.stringify({
      'DietrichGebert/ponytail': { name: 'ponytail', plugins: [{ name: 'ponytail', description: 'Forces the laziest solution that works.', version: '5.4.0', skills: ['ponytail', 'ponytail-audit'], hooks: ['SessionStart'] }, { name: 'hand', version: '1.0.0' }] },
      'example/cmd-tools': { name: 'cmd-tools', plugins: [{ name: 'runner', description: 'Built by a command.', command: 'node build.js --out dist' }] },
    }),
  );
  server = await startServer({ SWITCHBOARD_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: claudeDir, FAKE_CLAUDE_PLUGIN_CATALOG: catalog, ...V2_SERVER_ENV });
  token = (await readFile(path.join(dataDir, TOKEN_FILE), 'utf8')).trim();
  const created = await fetch(`${server.baseUrl}/api/accounts/profiles`, { method: 'POST', headers: { cookie: `sb_token=${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ cli: 'claude', name: 'Work', shareSettings: false }) });
  expect(created.status).toBe(201);
  workDir = ((await created.json()) as AccountProfile).dir as string;
  // A plugin installed by hand on Work (not on the list).
  await mkdir(path.join(workDir, 'plugins'), { recursive: true });
  await writeFile(path.join(workDir, 'plugins', 'fake-plugins.json'), JSON.stringify({ marketplaces: { ponytail: { source: 'DietrichGebert/ponytail' } }, installed: { 'hand@ponytail': { enabled: true, version: '1.0.0' } } }));
});

test.afterAll(async () => {
  await server?.stop();
  await removeTempDir(tmp);
});

test.beforeEach(async ({ page }) => {
  await stubToolProbes(page);
});

test('add a marketplace, look at a plugin, install it everywhere, see it on every account, remove it', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${server.baseUrl}/settings/plugins`);
  const section = page.getByTestId('v2-set-plugins');
  await expect(section.getByTestId('v2-plugin-list')).toContainText('No plugin on the list yet.');

  // Add: the marketplace, then its plugins.
  const add = section.getByTestId('v2-plugin-add');
  await add.getByTestId('v2-plugin-source').fill('owner/repo; rm -rf ~');
  await expect(add.getByText('Use owner/repo, a git URL or an https URL.')).toBeVisible();
  await expect(add.getByTestId('v2-plugin-browse')).toBeDisabled();
  await add.getByTestId('v2-plugin-source').fill('DietrichGebert/ponytail');
  await add.getByTestId('v2-plugin-browse').click();
  const options = add.getByTestId('v2-plugin-option');
  await expect(options).toHaveCount(2);
  await add.locator('[data-testid="v2-plugin-option"][data-id="ponytail@ponytail"]').click();

  // What it contains, then Install everywhere (no command to approve).
  const preview = add.getByTestId('v2-plugin-preview');
  await expect(preview.getByTestId('v2-plugin-details')).toContainText('Skills (2)  ponytail, ponytail-audit');
  await expect(preview.getByTestId('v2-plugin-details')).toContainText('Hooks (1)  SessionStart');
  await expect(preview.getByTestId('v2-plugin-command')).toHaveCount(0);
  await preview.getByTestId('v2-plugin-install').click();
  await expect(page.getByTestId('v2-toast').last()).toContainText('ponytail@ponytail is on the list');

  // The status: installed on both accounts of this computer; the restart notice.
  const row = section.locator('[data-testid="v2-plugin-row"][data-id="ponytail@ponytail"]');
  await expect(row).toContainText('from DietrichGebert/ponytail');
  await expect(row.getByTestId('v2-plugin-machine-label').first()).toHaveText('Installed on 2 of 2 accounts', { timeout: 30_000 });
  await expect(section.getByTestId('v2-plugin-notice')).toHaveText('Agents started before this pick it up when they restart (Pause + Start).');
  expect(await installedIn(claudeDir)).toEqual(['ponytail@ponytail']);
  expect(await installedIn(workDir)).toEqual(['hand@ponytail', 'ponytail@ponytail']);

  // A plugin with an install-time command: its checksum is shown, Install everywhere waits for the approval.
  await add.getByTestId('v2-plugin-source').fill('example/cmd-tools');
  await add.getByTestId('v2-plugin-id').fill('runner@cmd-tools');
  await add.getByTestId('v2-plugin-look').click();
  const command = preview.getByTestId('v2-plugin-command');
  await expect(command).toContainText('node build.js --out dist');
  await expect(command.getByTestId('v2-plugin-sha')).toHaveText(/^[0-9a-f]{64}$/);
  await expect(preview.getByTestId('v2-plugin-install')).toBeDisabled();
  await command.getByText('I approve this command').click();
  await preview.getByTestId('v2-plugin-install').click();
  const runner = section.locator('[data-testid="v2-plugin-row"][data-id="runner@cmd-tools"]');
  await expect(runner).toContainText('Install command approved');
  await expect(runner.getByTestId('v2-plugin-machine-label').first()).toHaveText('Installed on 2 of 2 accounts', { timeout: 30_000 });

  // The plugin installed by hand: on this account only, then everywhere.
  const extra = section.locator('[data-testid="v2-plugin-extra"][data-id="hand@ponytail"]');
  await expect(extra).toContainText('Work');
  await extra.getByTestId('v2-plugin-add-everywhere').click();
  const hand = section.locator('[data-testid="v2-plugin-row"][data-id="hand@ponytail"]');
  await expect(hand.getByTestId('v2-plugin-machine-label').first()).toHaveText('Installed on 2 of 2 accounts', { timeout: 30_000 });
  await expect(section.getByTestId('v2-plugin-extras')).toHaveCount(0);

  // Remove: uninstalled on every account.
  await row.getByTestId('v2-plugin-remove').click();
  await row.getByTestId('v2-plugin-remove-confirm').click();
  await expect(row).toHaveCount(0);
  await expect.poll(async () => [...(await installedIn(claudeDir)), ...(await installedIn(workDir))].includes('ponytail@ponytail'), { timeout: 30_000 }).toBe(false);
});
