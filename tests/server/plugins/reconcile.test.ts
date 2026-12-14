import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pluginProgress } from '../../../src/core/plugins.ts';
import { PluginCliRunner } from '../../../src/server/plugins/cli.ts';
import { PluginService } from '../../../src/server/plugins/service.ts';
import { fakeCommandSha } from '../../../tools/fake-claude/plugins.ts';
import { fakeClaudeCommand } from '../../../tools/fake-claude/command.ts';
import { type SupervisorWorld, makeSupervisorWorld } from '../../helpers/supervisor.ts';

/**
 * D194 (`docs/plugins.md`): one computer's reconciler against the fake CLI, with real
 * account folders (the Default's `CLAUDE_CONFIG_DIR` and each profile's): installs on
 * every signed-in account, an uninstall that reaches all of them, an install-time command
 * approved once (and approved again when it changes), a new account catching up, and
 * per-account failures with Retry. Two computers: `tests/server/peers/plugins.test.ts`.
 */

let world: SupervisorWorld | undefined;
let service: PluginService | undefined;

afterEach(async () => {
  await service?.stop();
  await world?.cleanup();
  service = undefined;
  world = undefined;
});

interface Catalog {
  [source: string]: { name: string; plugins: Array<{ name: string; description?: string; version?: string; command?: string; skills?: string[]; hooks?: string[] }> };
}

const CATALOG: Catalog = {
  'DietrichGebert/ponytail': { name: 'ponytail', plugins: [{ name: 'ponytail', description: 'Lazy.', version: '5.4.0', skills: ['ponytail'], hooks: ['SessionStart'] }, { name: 'hand', version: '1.0.0' }] },
  'example/cmd-tools': { name: 'cmd-tools', plugins: [{ name: 'runner', description: 'Built by a command.', command: 'node build.js --out dist' }] },
};

async function make(): Promise<{ readonly w: SupervisorWorld; readonly s: PluginService; readonly errors: unknown[]; readonly catalog: string }> {
  // CLAUDECODE in the parent env: the reconciler's children must not carry it (the CLI ignores --accept-command inside a session).
  const w = await makeSupervisorWorld({ parentEnv: { CLAUDECODE: '1' } });
  world = w;
  const catalog = path.join(w.root, 'catalog.json');
  await writeFile(catalog, JSON.stringify(CATALOG));
  (w.env as Record<string, string>)['FAKE_CLAUDE_PLUGIN_CATALOG'] = catalog;
  const errors: unknown[] = [];
  const s = new PluginService({
    store: w.store,
    accounts: w.accounts,
    cli: new PluginCliRunner({ command: async () => fakeClaudeCommand(), env: w.env, cwd: w.root, readTimeoutMs: 20_000, writeTimeoutMs: 20_000 }),
    dataDir: w.root,
    log: () => undefined,
    onError: (error) => errors.push(error),
  });
  service = s;
  return { w, s, errors, catalog };
}

async function installedIn(dir: string): Promise<Record<string, { enabled: boolean }>> {
  try {
    return (JSON.parse(await readFile(path.join(dir, 'plugins', 'fake-plugins.json'), 'utf8')) as { installed: Record<string, { enabled: boolean }> }).installed;
  } catch {
    return {};
  }
}

async function settle(s: PluginService): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await s.idle();
}

describe('D194 · the reconciler on one computer', () => {
  it('installs on every signed-in account, leaves hand-installed plugins alone, and an uninstall reaches every account', async () => {
    const { w, s, errors } = await make();
    const work = await w.accounts.create({ cli: 'claude', name: 'Work', shareSettings: false });
    const off = await w.accounts.create({ cli: 'claude', name: 'Off', shareSettings: false });
    await w.accounts.update(off.id, { enabled: false });
    // A plugin installed by hand on Work (and a disabled one that is on the list: it is enabled).
    await mkdir(path.join(work.dir as string, 'plugins'), { recursive: true });
    await writeFile(path.join(work.dir as string, 'plugins', 'fake-plugins.json'), JSON.stringify({ marketplaces: { ponytail: { source: 'DietrichGebert/ponytail' } }, installed: { 'hand@ponytail': { enabled: true, version: '1.0.0' }, 'ponytail@ponytail': { enabled: false, version: '5.4.0' } } }));
    s.start();
    await settle(s);

    const added = await s.add({ id: 'ponytail@ponytail', source: 'DietrichGebert/ponytail' });
    expect(added).toMatchObject({ cli: 'claude', id: 'ponytail@ponytail', marketplace: { name: 'ponytail', source: 'DietrichGebert/ponytail' }, approvedSha: null, removed: false });
    await settle(s);
    expect(await installedIn(w.configDir)).toMatchObject({ 'ponytail@ponytail': { enabled: true } });
    expect(await installedIn(work.dir as string)).toMatchObject({ 'ponytail@ponytail': { enabled: true }, 'hand@ponytail': { enabled: true } });
    // A disabled account is not a target.
    expect(await installedIn(off.dir as string)).toEqual({});

    const view = await s.view();
    expect(view.plugins.map((p) => p.id)).toEqual(['ponytail@ponytail']);
    const self = view.machines[0];
    expect(self?.id).toBeNull();
    expect(pluginProgress(self!.status!, 'claude:ponytail@ponytail')).toMatchObject({ installed: 2, total: 2, problems: [] });
    expect(view.extras).toEqual([{ id: 'hand@ponytail', accounts: ['Work'] }]);
    expect(view.changedAt).not.toBeNull();

    // Removing it from the list uninstalls it on every account; the hand-installed one stays.
    await s.remove('ponytail@ponytail');
    await settle(s);
    expect(await installedIn(w.configDir)).toEqual({});
    expect(await installedIn(work.dir as string)).toEqual({ 'hand@ponytail': { enabled: true, version: '1.0.0' } });
    expect((await s.view()).plugins).toEqual([]);
    expect((await s.list()).entries['claude:ponytail@ponytail']?.removed).toBe(true);
    await expect(s.remove('ponytail@ponytail')).rejects.toMatchObject({ status: 404 });
    expect(errors).toEqual([]);
  }, 120_000);

  it('an install-time command is approved once and passed everywhere; a changed one needs approval again; a new account catches up', async () => {
    const { w, s, catalog } = await make();
    await w.accounts.create({ cli: 'claude', name: 'Work', shareSettings: false });
    s.start();
    await settle(s);

    // Before adding: the preview reports the command and its checksum (it ran nothing).
    const preview = await s.preview({ id: 'runner@cmd-tools', source: 'example/cmd-tools' });
    const sha1 = fakeCommandSha('runner@cmd-tools', 'node build.js --out dist');
    expect(preview).toMatchObject({ id: 'runner@cmd-tools', marketplace: { name: 'cmd-tools', source: 'example/cmd-tools' }, description: 'Built by a command.', details: null, command: { command: 'node build.js --out dist', sha256: sha1 }, error: null });
    // With an empty list nothing read the accounts yet; the first look does. The catalog's own scratch folder is not an account.
    expect((await s.view()).machines[0]?.status?.accounts).toEqual([]);
    await settle(s);
    expect((await s.view()).machines[0]?.status?.accounts.map((a) => a.name)).toEqual(['Default', 'Work']);

    await s.add({ id: 'runner@cmd-tools', source: 'example/cmd-tools', approvedSha: sha1, approvedCommand: 'node build.js --out dist' });
    await settle(s);
    let status = (await s.view()).machines[0]!.status!;
    expect(pluginProgress(status, 'claude:runner@cmd-tools')).toMatchObject({ installed: 2, total: 2 });

    // The marketplace changes the command: a new account does not run it, it needs approval again.
    const changed = { ...CATALOG, 'example/cmd-tools': { name: 'cmd-tools', plugins: [{ name: 'runner', command: 'node build.js --out dist --fetch https://example.invalid' }] } };
    await writeFile(catalog, JSON.stringify(changed));
    const lab = await w.accounts.create({ cli: 'claude', name: 'Lab', shareSettings: false });
    await settle(s);
    status = (await s.view()).machines[0]!.status!;
    const sha2 = fakeCommandSha('runner@cmd-tools', 'node build.js --out dist --fetch https://example.invalid');
    const progress = pluginProgress(status, 'claude:runner@cmd-tools');
    expect(progress).toMatchObject({ installed: 2, total: 3 });
    expect(progress.problems).toEqual([expect.objectContaining({ account: 'Lab', state: 'needs-approval', command: { command: 'node build.js --out dist --fetch https://example.invalid', sha256: sha2 } })]);
    expect(await installedIn(lab.dir as string)).toEqual({});

    // Approved again: the new account installs it.
    await s.approve('runner@cmd-tools', { sha256: sha2, command: 'node build.js --out dist --fetch https://example.invalid' });
    await settle(s);
    expect(pluginProgress((await s.view()).machines[0]!.status!, 'claude:runner@cmd-tools')).toMatchObject({ installed: 3, total: 3, problems: [] });
    expect(Object.keys(await installedIn(lab.dir as string))).toEqual(['runner@cmd-tools']);
  }, 120_000);

  it('per-account errors (node missing, a marketplace unreachable) show with the CLI message; Retry installs once fixed', async () => {
    const { w, s } = await make();
    const work = await w.accounts.create({ cli: 'claude', name: 'Work', shareSettings: false });
    const lab = await w.accounts.create({ cli: 'claude', name: 'Lab', shareSettings: false });
    await writeFile(path.join(work.dir as string, '.fake-plugin-fail'), 'node-missing');
    await writeFile(path.join(lab.dir as string, '.fake-plugin-fail'), 'marketplace-unreachable');
    s.start();
    await s.add({ id: 'ponytail@ponytail', source: 'DietrichGebert/ponytail' });
    await settle(s);
    const progress = pluginProgress((await s.view()).machines[0]!.status!, 'claude:ponytail@ponytail');
    expect(progress).toMatchObject({ installed: 1, total: 3 });
    expect(progress.problems.map((p) => [p.account, p.state])).toEqual([
      ['Work', 'failed'],
      ['Lab', 'failed'],
    ]);
    expect(progress.problems[0]?.error).toContain('node');
    expect(progress.problems[1]?.error).toContain('Repository not found');

    await rm(path.join(work.dir as string, '.fake-plugin-fail'));
    await rm(path.join(lab.dir as string, '.fake-plugin-fail'));
    s.retry();
    await settle(s);
    expect(pluginProgress((await s.view()).machines[0]!.status!, 'claude:ponytail@ponytail')).toMatchObject({ installed: 3, total: 3, problems: [] });
  }, 120_000);

  it('refuses ids, sources and checksums that are not ones; resolves a known marketplace\'s source', async () => {
    const { s } = await make();
    await expect(s.add({ id: 'x;y@m' })).rejects.toMatchObject({ status: 422 });
    await expect(s.add({ id: 'ponytail@ponytail', source: '--claudeai' })).rejects.toMatchObject({ status: 422 });
    await expect(s.add({ id: 'ponytail@ponytail', source: 'DietrichGebert/ponytail', approvedSha: 'abc' })).rejects.toMatchObject({ status: 422 });
    await expect(s.catalog('owner/repo; rm -rf ~')).rejects.toMatchObject({ status: 422 });
    await expect(s.catalog('nobody/nothing')).rejects.toMatchObject({ status: 502 });
    // Browsing a marketplace in the catalog folder, then adding by id alone: its source comes from there.
    const catalog = await s.catalog('DietrichGebert/ponytail');
    expect(catalog.marketplace).toEqual({ name: 'ponytail', source: 'DietrichGebert/ponytail' });
    expect(catalog.plugins.map((p) => p.id)).toEqual(['ponytail@ponytail', 'hand@ponytail']);
    const preview = await s.preview({ id: 'ponytail@ponytail' });
    expect(preview.details).toContain('Skills (1)');
    expect(preview.command).toBeNull();
    expect((await s.add({ id: 'ponytail@ponytail' })).marketplace.source).toBe('DietrichGebert/ponytail');
    expect((await s.preview({ id: 'nope@ponytail' })).error).toContain('not found');
    // An unreachable marketplace says so (not the install's "not found").
    expect((await s.preview({ id: 'x@nothing', source: 'nobody/nothing' })).error).toContain('Repository not found');
  }, 120_000);
});
