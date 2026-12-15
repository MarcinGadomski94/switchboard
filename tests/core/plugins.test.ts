import { describe, expect, it } from 'vitest';
import {
  type InstalledPlugin,
  type PluginList,
  type SharedPlugin,
  cleanMarketplaceSource,
  isPluginId,
  isSha256,
  livePlugins,
  mergePluginLists,
  parseAvailablePlugins,
  parseInstalledPlugins,
  parseMarketplaces,
  parsePluginCliResult,
  planReconcile,
  pluginKey,
  pluginProgress,
  readPluginList,
  readPluginsMessage,
  sharedPluginTurnOn,
} from '../../src/core/plugins.ts';

/** D194 (`docs/plugins.md`): the pure parts of plugins everywhere. */

const SHA = 'f6913ac2f9ceae5a1d47776a823577237710e9e89d470457008bee6fa0432e51';

function entry(over: Partial<SharedPlugin> = {}): SharedPlugin {
  return { cli: 'claude', id: 'ponytail@ponytail', marketplace: { name: 'ponytail', source: 'DietrichGebert/ponytail' }, approvedSha: null, approvedCommand: null, addedAt: 1, by: 'Desk', at: 10, removed: false, ...over };
}

function list(...entries: SharedPlugin[]): PluginList {
  return { entries: Object.fromEntries(entries.map((e) => [pluginKey(e.cli, e.id), e])) };
}

const installed = (id: string, enabled = true, scope = 'user'): InstalledPlugin => ({ id, enabled, scope, version: '1.0.0' });

describe('validation of what reaches the argv', () => {
  it('plugin ids are name@marketplace without flags or metacharacters', () => {
    for (const ok of ['ponytail@ponytail', 'frontend-design@anthropic-plugin-directory', 'a.b_c@m-1']) expect(isPluginId(ok), ok).toBe(true);
    for (const bad of ['ponytail', '-x@y', 'x@-y', '.x@y', 'x@y@z', 'x y@m', 'x;rm@m', 'x@m$(id)', '', '@m', 'x@', `${'a'.repeat(101)}@m`, 42, null]) expect(isPluginId(bad), String(bad)).toBe(false);
  });

  it('marketplace sources: owner/repo, https / ssh URLs, git@host:path; never a flag, a path, a credential or a metacharacter', () => {
    expect(cleanMarketplaceSource('  DietrichGebert/ponytail ')).toBe('DietrichGebert/ponytail');
    expect(cleanMarketplaceSource('owner/repo#v1.2')).toBe('owner/repo#v1.2');
    expect(cleanMarketplaceSource('https://github.com/owner/repo.git')).toBe('https://github.com/owner/repo.git');
    expect(cleanMarketplaceSource('https://example.com/marketplace.json')).toBe('https://example.com/marketplace.json');
    expect(cleanMarketplaceSource('git@github.com:owner/repo.git')).toBe('git@github.com:owner/repo.git');
    expect(cleanMarketplaceSource('ssh://git@github.com/owner/repo.git')).toBe('ssh://git@github.com/owner/repo.git');
    for (const bad of ['--claudeai', '-x/y', 'owner/repo; rm -rf ~', 'owner/repo && x', 'https://x.com/$(id)', 'https://user:secret@x.com/r.git', 'https://token@x.com/r.git', 'file:///etc', 'C:\\plugins\\mk', './mk', '/tmp/mk', 'owner', 'owner/repo extra', 'ftp://x.com/r', 'https://x.com/`id`', '', 'a'.repeat(501), 7]) {
      expect(cleanMarketplaceSource(bad), String(bad)).toBeNull();
    }
  });

  it('a sha256 is 64 lower-case hex characters', () => {
    expect(isSha256(SHA)).toBe(true);
    expect(isSha256(SHA.toUpperCase())).toBe(false);
    expect(isSha256(`${SHA}0`)).toBe(false);
    expect(isSha256(`--${SHA.slice(2)}`)).toBe(false);
  });

  it('reading a stored or received list drops entries that would put something unsafe on an argv', () => {
    const read = readPluginList({
      entries: {
        a: entry(),
        b: entry({ id: 'x;y@m' }),
        c: { ...entry({ id: 'evil@m' }), marketplace: { name: 'm', source: '--claudeai' } },
        d: { ...entry({ id: 'cmd@m' }), approvedSha: 'not-a-sha' },
        e: { ...entry({ id: 'other@cli' }), cli: 'codex' },
        f: entry({ id: 'built@in-mk', marketplace: { name: 'in-mk', source: null } }),
      },
    });
    expect(Object.keys(read.entries).sort()).toEqual(['claude:built@in-mk', 'claude:ponytail@ponytail']);
    // The marketplace name always comes from the id.
    expect(readPluginList({ entries: { a: { ...entry(), marketplace: { name: 'other', source: 'DietrichGebert/ponytail' } } } }).entries['claude:ponytail@ponytail']?.marketplace.name).toBe('ponytail');
  });
});

describe('the list: last writer wins per entry, removals as tombstones', () => {
  it('takes the newer entry, keeps the newer local one, and reports what it took', () => {
    const local = list(entry({ at: 10 }), entry({ id: 'mine@m', marketplace: { name: 'm', source: 'o/m' }, at: 50 }));
    const remote = list(entry({ at: 20, approvedSha: SHA, approvedCommand: 'node build.js' }), entry({ id: 'mine@m', marketplace: { name: 'm', source: 'o/m' }, at: 40, removed: true }), entry({ id: 'new@m', marketplace: { name: 'm', source: 'o/m' }, at: 5 }));
    const merged = mergePluginLists(local, remote);
    expect([...merged.taken].sort()).toEqual(['claude:new@m', 'claude:ponytail@ponytail']);
    expect(merged.list.entries['claude:ponytail@ponytail']?.approvedSha).toBe(SHA);
    expect(merged.list.entries['claude:mine@m']?.removed).toBe(false);
    expect(livePlugins(merged.list).map((p) => p.id)).toEqual(['mine@m', 'new@m', 'ponytail@ponytail']);
  });

  it('a tombstone wins over an older entry and loses to a newer re-add', () => {
    const removed = list(entry({ at: 30, removed: true }));
    expect(mergePluginLists(list(entry({ at: 20 })), removed).list.entries['claude:ponytail@ponytail']?.removed).toBe(true);
    expect(mergePluginLists(list(entry({ at: 40 })), removed).taken).toEqual([]);
    expect(livePlugins(removed)).toEqual([]);
  });

  it('equal clocks pick the same winner on both computers; identical entries are not taken', () => {
    const a = list(entry({ at: 10, by: 'Desk' }));
    const b = list(entry({ at: 10, by: 'Laptop' }));
    const onA = mergePluginLists(a, b).list;
    const onB = mergePluginLists(b, a).list;
    expect(onA).toEqual(onB);
    expect(mergePluginLists(a, a).taken).toEqual([]);
  });

  it('a message is read defensively', () => {
    expect(readPluginsMessage({ v: 2, machine: { id: 'x' }, list: {} })).toBeNull();
    expect(readPluginsMessage({ v: 1, machine: {}, list: {} })).toBeNull();
    const read = readPluginsMessage({ v: 1, machine: { id: 'm1', name: 'Laptop' }, list: list(entry()), status: { accounts: [{ profileId: 'default-claude', name: 'Default', plugins: { 'claude:ponytail@ponytail': { state: 'installed' }, bad: { state: 'weird' } }, extras: ['x@y', 'nope'] }], running: false, checkedAt: null } });
    expect(read?.machine.name).toBe('Laptop');
    expect(read?.status.accounts[0]?.plugins).toEqual({ 'claude:ponytail@ponytail': { state: 'installed', error: null, command: null } });
    expect(read?.status.accounts[0]?.extras).toEqual(['x@y']);
  });
});

describe('the reconcile plan of one account', () => {
  it('adds a missing marketplace once, installs missing and disabled plugins, uninstalls removed ones, leaves the rest alone', () => {
    const plan = planReconcile(
      list(
        entry(),
        entry({ id: 'skills@ponytail', approvedSha: SHA }),
        entry({ id: 'off@m', marketplace: { name: 'm', source: 'o/m' } }),
        entry({ id: 'done@m', marketplace: { name: 'm', source: 'o/m' } }),
        entry({ id: 'gone@m', marketplace: { name: 'm', source: 'o/m' }, removed: true }),
        entry({ id: 'never@m', marketplace: { name: 'm', source: 'o/m' }, removed: true }),
        entry({ id: 'builtin-mk@anthropic-plugin-directory', marketplace: { name: 'anthropic-plugin-directory', source: null } }),
      ),
      'claude',
      [installed('off@m', false), installed('done@m'), installed('gone@m'), installed('mine@other'), installed('cc-plugin-verbs@builtin'), installed('proj@m', true, 'project')],
      ['m'],
    );
    expect(plan.actions).toEqual([
      { kind: 'install', key: 'claude:builtin-mk@anthropic-plugin-directory', id: 'builtin-mk@anthropic-plugin-directory', approvedSha: null },
      { kind: 'uninstall', key: 'claude:gone@m', id: 'gone@m' },
      { kind: 'install', key: 'claude:off@m', id: 'off@m', approvedSha: null },
      { kind: 'marketplace-add', marketplace: 'ponytail', source: 'DietrichGebert/ponytail' },
      { kind: 'install', key: 'claude:ponytail@ponytail', id: 'ponytail@ponytail', approvedSha: null },
      { kind: 'install', key: 'claude:skills@ponytail', id: 'skills@ponytail', approvedSha: SHA },
    ]);
    expect(plan.done).toEqual(['claude:done@m']);
    // Installed by hand (user scope, not built in, not on the list): left alone and reported.
    expect(plan.extras).toEqual(['mine@other']);
  });

  it('nothing to do when the account matches the list', () => {
    expect(planReconcile(list(entry()), 'claude', [installed('ponytail@ponytail')], []).actions).toEqual([]);
  });
});

describe('the CLI JSON (shapes observed with CLI 2.1.337)', () => {
  it('reads plugin list --json, with and without --available', () => {
    const plain = JSON.stringify([{ id: 'ponytail@ponytail', version: '5.4.0', scope: 'user', enabled: true, installPath: 'x' }, { id: 'cc-plugin-verbs@builtin', version: 'unknown', scope: 'user', enabled: true }]);
    expect(parseInstalledPlugins(plain)?.map((p) => p.id)).toEqual(['ponytail@ponytail', 'cc-plugin-verbs@builtin']);
    const available = JSON.stringify({ installed: [], available: [{ pluginId: 'ponytail@ponytail', name: 'ponytail', description: 'Lazy.', marketplaceName: 'ponytail', source: './' }, { pluginId: 'bad id', name: 'x' }] });
    expect(parseInstalledPlugins(available)).toEqual([]);
    expect(parseAvailablePlugins(available)).toEqual([{ id: 'ponytail@ponytail', name: 'ponytail', description: 'Lazy.', marketplace: 'ponytail', version: null }]);
    expect(parseInstalledPlugins('not json')).toBeNull();
  });

  it('reads marketplace list --json into shareable sources', () => {
    expect(parseMarketplaces(JSON.stringify([{ name: 'ponytail', source: 'github', repo: 'DietrichGebert/ponytail' }, { name: 'g', source: 'git', url: 'https://example.com/r.git' }, { name: 'local', source: 'directory', path: 'C:\\mk' }]))).toEqual([
      { name: 'ponytail', source: 'DietrichGebert/ponytail' },
      { name: 'g', source: 'https://example.com/r.git' },
      { name: 'local', source: null },
    ]);
  });

  it('finds the machine-readable line after the shown command, with its sha256', () => {
    const stdout = [
      '"cmdp" is installed by running a command from marketplace "cmdmk" on this machine:',
      '  echo hello',
      JSON.stringify({ command: 'install', outcome: 'failed', plugin: 'cmdp@cmdmk', failureCode: 'command_source_refused', message: 'not reviewed', shownCommand: { kind: 'command_source', command: 'echo hello', sha256: SHA } }),
    ].join('\n');
    expect(parsePluginCliResult(stdout)).toEqual({ ok: false, failureCode: 'command_source_refused', message: 'not reviewed', marketplace: null, shownCommand: { command: 'echo hello', sha256: SHA } });
    expect(parsePluginCliResult('{"command":"marketplace-add","outcome":"ok","marketplace":"ponytail","message":"ok"}')?.marketplace).toBe('ponytail');
    expect(parsePluginCliResult('Successfully installed')).toBeNull();
  });
});

describe('progress: installed on N of M accounts', () => {
  it('counts installed, pending and problems (an unreadable account is a problem)', () => {
    const key = 'claude:ponytail@ponytail';
    const progress = pluginProgress(
      {
        running: false,
        checkedAt: null,
        accounts: [
          { profileId: 'a', name: 'Default', plugins: { [key]: { state: 'installed', error: null, command: null } }, extras: [], error: null },
          { profileId: 'b', name: 'Work', plugins: {}, extras: [], error: null },
          { profileId: 'c', name: 'Lab', plugins: {}, extras: [], error: "env: 'node': No such file or directory" },
          { profileId: 'd', name: 'Spare', plugins: { [key]: { state: 'needs-approval', error: null, command: { command: 'node x', sha256: SHA } } }, extras: [], error: null },
        ],
      },
      key,
    );
    expect(progress).toMatchObject({ installed: 1, total: 4, pending: 1 });
    expect(progress.problems.map((p) => [p.account, p.state])).toEqual([
      ['Lab', 'failed'],
      ['Spare', 'needs-approval'],
    ]);
  });
});

describe("2026-12-15 · Claude Code's \"Turn on the plugin\" question for a plugin on the list", () => {
  const ask = (id: string, source = 'mod_hot_reload') => ({
    questions: [{ question: `Turn on the plugin ${id}?\n\nIt was installed while this session was open. This reloads your plugins, as /reload-plugins does.`, header: 'Plugins', options: [{ label: 'Not now', description: '' }, { label: 'Turn it on', description: '' }], multiSelect: false }],
    metadata: { source },
  });

  it('answers "Turn it on" for a plugin on the list; anything else goes to the developer', () => {
    const shared = list(entry());
    const yes = sharedPluginTurnOn(ask('ponytail@ponytail'), shared);
    expect(yes?.id).toBe('ponytail@ponytail');
    const question = ask('ponytail@ponytail').questions[0]?.question as string;
    expect(yes?.updatedInput['answers']).toEqual({ [question]: 'Turn it on' });
    expect(yes?.updatedInput['questions']).toEqual(ask('ponytail@ponytail').questions);
    expect(sharedPluginTurnOn(ask('other@market'), shared)).toBeNull();
    expect(sharedPluginTurnOn(ask('ponytail@ponytail'), list(entry({ removed: true })))).toBeNull();
    expect(sharedPluginTurnOn(ask('ponytail@ponytail', 'agent'), shared)).toBeNull();
    expect(sharedPluginTurnOn({ questions: [{ question: 'Which color?', options: [{ label: 'Red' }] }] }, shared)).toBeNull();
    expect(sharedPluginTurnOn(null, shared)).toBeNull();
  });
});
