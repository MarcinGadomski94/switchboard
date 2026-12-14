import { describe, expect, it } from 'vitest';
import type { MachinePluginStatus, PluginsView, SharedPlugin } from '../../src/core/plugins.ts';
import { addFormErrors, canInstall, pluginRows } from '../../src/web/v2/settings/plugins-model.ts';

/** D194 · Settings › Plugins (`docs/plugins.md`): what each row shows. */

const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);
const KEY = 'claude:runner@cmd-tools';

const plugin: SharedPlugin = { cli: 'claude', id: 'runner@cmd-tools', marketplace: { name: 'cmd-tools', source: 'example/cmd-tools' }, approvedSha: SHA, approvedCommand: 'node build.js', addedAt: 1, by: 'Desk', at: 1, removed: false };

function status(accounts: MachinePluginStatus['accounts'], running = false): MachinePluginStatus {
  return { accounts, running, checkedAt: '2026-12-14T10:00:00.000Z' };
}

describe('the list rows', () => {
  it('shows installed on N of M accounts per computer, problems, a command to approve again, and Retry when something failed', () => {
    const view: PluginsView = {
      plugins: [plugin],
      changedAt: null,
      extras: [],
      machines: [
        {
          id: null,
          name: 'Desk',
          online: true,
          legacy: false,
          status: status([
            { profileId: 'default-claude', name: 'Default', plugins: { [KEY]: { state: 'installed', error: null, command: null } }, extras: [], error: null },
            { profileId: 'p2', name: 'Lab', plugins: { [KEY]: { state: 'needs-approval', error: 'not reviewed', command: { command: 'node build.js --fetch', sha256: SHA2 } } }, extras: [], error: null },
          ]),
        },
        { id: 'm-laptop', name: 'Laptop', online: false, legacy: false, status: status([{ profileId: 'default-claude', name: 'Default', plugins: { [KEY]: { state: 'failed', error: "env: 'node': No such file or directory", command: null } }, extras: [], error: null }]) },
        { id: 'm-old', name: 'Old', online: true, legacy: true, status: null },
        { id: 'm-new', name: 'New', online: true, legacy: false, status: null },
        { id: 'm-busy', name: 'Busy', online: true, legacy: false, status: status([{ profileId: 'default-claude', name: 'Default', plugins: {}, extras: [], error: null }], true) },
      ],
    };
    const [row] = pluginRows(view);
    expect(row).toMatchObject({ id: 'runner@cmd-tools', from: 'from example/cmd-tools', approved: `Install command approved (${SHA.slice(0, 12)}…)`, failed: true, approveAgain: { command: 'node build.js --fetch', sha256: SHA2 } });
    expect(row?.machines.map((m) => [m.name, m.label, m.tone])).toEqual([
      ['Desk', 'Installed on 1 of 2 accounts', 'amber'],
      ['Laptop', 'Installed on 0 of 1 account · offline, last known', 'red'],
      ['Old', 'An older Switchboard: not kept in sync', 'grey'],
      ['New', 'Not reported yet', 'grey'],
      ['Busy', 'Installed on 0 of 1 account · installing…', 'grey'],
    ]);
    expect(row?.machines[1]?.problems).toEqual([expect.objectContaining({ account: 'Default', state: 'failed', error: "env: 'node': No such file or directory" })]);
  });

  it('a plugin from a marketplace Claude Code has, installed everywhere, is green and has nothing to approve', () => {
    const builtIn: SharedPlugin = { ...plugin, id: 'x@anthropic-plugin-directory', marketplace: { name: 'anthropic-plugin-directory', source: null }, approvedSha: null, approvedCommand: null };
    const [row] = pluginRows({ plugins: [builtIn], changedAt: null, extras: [], machines: [{ id: null, name: 'Desk', online: true, legacy: false, status: status([{ profileId: 'd', name: 'Default', plugins: { 'claude:x@anthropic-plugin-directory': { state: 'installed', error: null, command: null } }, extras: [], error: null }]) }] });
    expect(row).toMatchObject({ from: 'from a marketplace Claude Code already has', approved: null, approveAgain: null, failed: false });
    expect(row?.machines[0]).toMatchObject({ label: 'Installed on 1 of 1 account', tone: 'green' });
  });
});

describe('the Add form', () => {
  it('checks the source and the id as the server does', () => {
    expect(addFormErrors('', '')).toEqual({ source: null, id: null });
    expect(addFormErrors('DietrichGebert/ponytail', 'ponytail@ponytail')).toEqual({ source: null, id: null });
    expect(addFormErrors('owner/repo; rm -rf ~', 'ponytail')).toEqual({ source: 'Use owner/repo, a git URL or an https URL.', id: 'A plugin is name@marketplace (letters, digits, . _ -).' });
  });

  it('Install everywhere needs a readable plugin, and a declared command approved', () => {
    expect(canInstall(null, false)).toBe(false);
    expect(canInstall({ error: 'not found', command: null }, true)).toBe(false);
    expect(canInstall({ error: null, command: null }, false)).toBe(true);
    expect(canInstall({ error: null, command: { command: 'node x', sha256: SHA } }, false)).toBe(false);
    expect(canInstall({ error: null, command: { command: 'node x', sha256: SHA } }, true)).toBe(true);
  });
});
