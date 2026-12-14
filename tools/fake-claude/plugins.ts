/**
 * D194: the fake's `claude plugin …` / `claude plugin marketplace …` (`docs/fake-claude.md`
 * → *Plugins*), modelled on CLI 2.1.337 (outputs observed in a throwaway config folder,
 * `docs/plugins.md` → *CLI shapes*):
 *
 * - `plugin list --json [--available]`, `plugin install <id> [--json] [-s user] [--accept-command <sha>] [-y]`,
 *   `plugin uninstall <id> [--json] [-s user]`, `plugin disable | enable <id> [--json]`, `plugin details <id>`;
 * - `plugin marketplace add <source> [--json]`, `plugin marketplace list --json`.
 *
 * State lives in the config folder (`$CLAUDE_CONFIG_DIR/plugins/fake-plugins.json`):
 * `{ marketplaces: { name: { source } }, installed: { id: { enabled, version } } }`. What a
 * marketplace source offers comes from the catalog file `FAKE_CLAUDE_PLUGIN_CATALOG`
 * (`{ "<source>": { "name", "plugins": [{ "name", "description"?, "version"?, "command"?, "skills"?, "hooks"? }] } }`),
 * else {@link DEFAULT_CATALOG}. A plugin with a `command` is refused until
 * `--accept-command <sha256>` names it: sha256 of `<id>\n<command>`, so editing the command
 * in the catalog changes the sha. Failures: `FAKE_CLAUDE_PLUGIN_FAIL` or a file
 * `<config dir>/.fake-plugin-fail` holding `node-missing` (every plugin command dies
 * as if `node` were missing) or `marketplace-unreachable` (`marketplace add` fails).
 * `--accept-command` is ignored when `CLAUDECODE=1` (inside a Claude Code session), as the real CLI does.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

type Json = Record<string, unknown>;

interface CatalogPlugin {
  readonly name: string;
  readonly description?: string;
  readonly version?: string;
  readonly command?: string;
  readonly skills?: readonly string[];
  readonly hooks?: readonly string[];
  readonly mcpServers?: readonly string[];
}

interface CatalogMarketplace {
  readonly name: string;
  readonly plugins: readonly CatalogPlugin[];
}

/** The catalog without `FAKE_CLAUDE_PLUGIN_CATALOG`. */
export const DEFAULT_CATALOG: Readonly<Record<string, CatalogMarketplace>> = {
  'DietrichGebert/ponytail': {
    name: 'ponytail',
    plugins: [{ name: 'ponytail', description: 'Forces the laziest solution that works.', version: '5.4.0', skills: ['ponytail', 'ponytail-audit'], hooks: ['SessionStart', 'UserPromptSubmit'] }],
  },
  'example/cmd-tools': {
    name: 'cmd-tools',
    plugins: [{ name: 'runner', description: 'Built by a command on install.', version: '1.0.0', command: 'node build.js --out dist' }],
  },
};

interface State {
  marketplaces: Record<string, { source: string }>;
  installed: Record<string, { enabled: boolean; version: string }>;
}

const BUILTIN = [{ id: 'cc-plugin-verbs@builtin', version: 'unknown', scope: 'user', enabled: true, displayName: 'Spinner verbs', summary: 'The words beside the spinner', category: 'interface', defaultEnabled: true }];

function stateFile(configDir: string): string {
  return path.join(configDir, 'plugins', 'fake-plugins.json');
}

async function readState(configDir: string): Promise<State> {
  try {
    const raw = JSON.parse(await readFile(stateFile(configDir), 'utf8')) as Partial<State>;
    return { marketplaces: raw.marketplaces ?? {}, installed: raw.installed ?? {} };
  } catch {
    return { marketplaces: {}, installed: {} };
  }
}

async function writeState(configDir: string, state: State): Promise<void> {
  await mkdir(path.dirname(stateFile(configDir)), { recursive: true });
  await writeFile(stateFile(configDir), `${JSON.stringify(state, null, 2)}\n`);
}

async function catalog(env: NodeJS.ProcessEnv): Promise<Record<string, CatalogMarketplace>> {
  const file = env['FAKE_CLAUDE_PLUGIN_CATALOG'];
  if (!file) return { ...DEFAULT_CATALOG };
  return JSON.parse(await readFile(file, 'utf8')) as Record<string, CatalogMarketplace>;
}

async function failure(configDir: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (env['FAKE_CLAUDE_PLUGIN_FAIL']) return env['FAKE_CLAUDE_PLUGIN_FAIL'];
  try {
    return (await readFile(path.join(configDir, '.fake-plugin-fail'), 'utf8')).trim() || null;
  } catch {
    return null;
  }
}

/** sha256 of `<id>\n<command>` (the fake's stand-in for the CLI's command checksum). */
export function fakeCommandSha(id: string, command: string): string {
  return createHash('sha256').update(`${id}\n${command}`).digest('hex');
}

function findPlugin(cat: Record<string, CatalogMarketplace>, state: State, id: string): { readonly plugin: CatalogPlugin; readonly market: string } | null {
  const at = id.lastIndexOf('@');
  const name = id.slice(0, at);
  const market = id.slice(at + 1);
  const added = state.marketplaces[market];
  if (!added) return null;
  const entry = cat[added.source];
  const plugin = entry?.plugins.find((p) => p.name === name);
  return plugin ? { plugin, market } : null;
}

interface Io {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

function flags(argv: readonly string[]): { readonly positional: string[]; readonly has: (flag: string) => boolean; readonly value: (flag: string) => string | null } {
  const positional: string[] = [];
  const seen = new Map<string, string | true>();
  const withValue = new Set(['--accept-command', '--scope', '-s', '--config', '--marketplace', '--sparse']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (withValue.has(arg)) {
      seen.set(arg, argv[i + 1] ?? '');
      i++;
    } else if (arg.startsWith('-')) seen.set(arg, true);
    else positional.push(arg);
  }
  return { positional, has: (flag) => seen.has(flag), value: (flag) => (typeof seen.get(flag) === 'string' ? (seen.get(flag) as string) : null) };
}

function line(io: Io, body: Json): void {
  io.out(`${JSON.stringify(body)}\n`);
}

/** Runs `claude plugin <argv…>`; answers the exit code. */
export async function runPluginCommand(argv: readonly string[], env: NodeJS.ProcessEnv, io: Io): Promise<number> {
  const configDir = env['CLAUDE_CONFIG_DIR']?.trim() ? path.resolve(env['CLAUDE_CONFIG_DIR']) : null;
  if (configDir === null) {
    io.err('fake-claude: CLAUDE_CONFIG_DIR is not set; the fake keeps plugins only in a config folder\n');
    return 1;
  }
  const fail = await failure(configDir, env);
  if (fail === 'node-missing') {
    io.err("env: 'node': No such file or directory\n");
    return 127;
  }
  const [sub, ...rest] = argv;
  if (sub === 'marketplace') return marketplace(rest, configDir, env, io, fail);
  const f = flags(rest);
  const state = await readState(configDir);
  const cat = await catalog(env);
  const id = f.positional[0] ?? '';
  switch (sub) {
    case 'list': {
      const installed = Object.entries(state.installed).map(([pid, p]) => ({ id: pid, version: p.version, scope: 'user', enabled: p.enabled, installPath: path.join(configDir, 'plugins', 'cache', pid.split('@')[1] ?? '', pid.split('@')[0] ?? '', p.version), projectEnabled: false }));
      const all = [...installed, ...BUILTIN];
      if (!f.has('--available')) {
        io.out(`${JSON.stringify(all, null, 2)}\n`);
        return 0;
      }
      const available = [];
      for (const [market, added] of Object.entries(state.marketplaces)) {
        for (const plugin of cat[added.source]?.plugins ?? []) {
          available.push({ pluginId: `${plugin.name}@${market}`, name: plugin.name, description: plugin.description ?? '', marketplaceName: market, ...(plugin.version ? { version: plugin.version } : {}), source: './' });
        }
      }
      io.out(`${JSON.stringify({ installed: all, available }, null, 2)}\n`);
      return 0;
    }
    case 'install':
    case 'i': {
      const found = findPlugin(cat, state, id);
      if (!found) {
        const market = id.slice(id.lastIndexOf('@') + 1);
        const message = `Plugin "${id.slice(0, id.lastIndexOf('@'))}" not found in marketplace "${market}"`;
        line(io, { command: 'install', outcome: 'failed', plugin: id, scope: 'user', message, failureCode: 'not_found' });
        io.err(`✘ Failed to install plugin "${id}": ${message}\n`);
        return 1;
      }
      const version = found.plugin.version ?? '1.0.0';
      if (state.installed[id]) {
        const wasEnabled = state.installed[id]?.enabled === true;
        state.installed[id] = { enabled: true, version };
        await writeState(configDir, state);
        line(io, { command: 'install', outcome: 'ok', plugin: id, pluginId: id, scope: 'user', message: wasEnabled ? `Plugin "${id}" is already installed (scope: user)` : `Successfully installed plugin: ${id} (scope: user)` });
        return 0;
      }
      if (found.plugin.command !== undefined) {
        const sha = fakeCommandSha(id, found.plugin.command);
        const accept = f.value('--accept-command');
        const inSession = env['CLAUDECODE'] === '1';
        io.out(`"${found.plugin.name}" is installed by running a command from marketplace "${found.market}" on this machine:\n  ${found.plugin.command}\n`);
        if (accept === null || accept !== sha || inSession) {
          if (accept !== null && inSession) io.out('--accept-command is ignored inside a Claude Code session: run this in your own terminal to accept the command shown above.\n');
          else if (accept !== null) io.out('--accept-command does not name the command shown above (it may have changed since it was shown), so it was not run. Show it to the person again before accepting it.\n');
          const message = `${id} is installed by running a command on this machine (\`${found.plugin.command}\`) that has not been reviewed yet, so it was not run.`;
          line(io, {
            command: 'install',
            outcome: 'failed',
            plugin: id,
            scope: 'user',
            message,
            failureCode: 'command_source_refused',
            shownCommand: { kind: 'command_source', pluginId: id, command: found.plugin.command, mode: 'copy', catalogRevision: `sha256:${sha}`, ...(accept !== null ? { acceptCommandMatched: accept === sha } : {}), sha256: sha },
          });
          io.err(`${message}\n`);
          return 1;
        }
      }
      state.installed[id] = { enabled: true, version };
      await writeState(configDir, state);
      line(io, { command: 'install', outcome: 'ok', plugin: id, pluginId: id, scope: 'user', message: `Successfully installed plugin: ${id} (scope: user)` });
      return 0;
    }
    case 'uninstall':
    case 'remove': {
      if (!state.installed[id]) {
        const message = `Plugin "${id}" not found in installed plugins`;
        line(io, { command: 'uninstall', outcome: 'failed', plugin: id, scope: 'user', message, failureCode: 'not_installed' });
        io.err(`✘ Failed to uninstall plugin "${id}": ${message}\n`);
        return 1;
      }
      delete state.installed[id];
      await writeState(configDir, state);
      line(io, { command: 'uninstall', outcome: 'ok', plugin: id, pluginId: id, scope: 'user', message: `Successfully uninstalled plugin: ${id} (scope: user)` });
      return 0;
    }
    case 'disable':
    case 'enable': {
      const have = state.installed[id];
      const on = sub === 'enable';
      if (!have || have.enabled === on) {
        line(io, { command: sub, outcome: 'failed', plugin: id, message: have ? `Plugin "${id}" is already ${on ? 'enabled' : 'disabled'}` : `Plugin "${id}" not found`, failureCode: have ? 'already_in_goal_state' : 'not_found' });
        return 1;
      }
      have.enabled = on;
      await writeState(configDir, state);
      line(io, { command: sub, outcome: 'ok', plugin: id, pluginId: id, scope: 'user', message: `Successfully ${on ? 'enabled' : 'disabled'} plugin: ${id.split('@')[0]} (scope: user)` });
      return 0;
    }
    case 'details': {
      const found = state.installed[id] ? findPlugin(cat, state, id) : null;
      if (!found) {
        io.err(`Plugin "${id}" not found. Run \`claude plugin list\` to see installed plugins, or pass --plugin-dir <path> to load one from disk.\n`);
        return 1;
      }
      const p = found.plugin;
      const skills = p.skills ?? [];
      const hooks = p.hooks ?? [];
      const servers = p.mcpServers ?? [];
      io.out(
        [
          `${p.name} ${p.version ?? '1.0.0'}`,
          `  Description: ${p.description ?? ''}`,
          `  Source: ${id}`,
          '',
          'Component inventory',
          `  Skills (${skills.length})  ${skills.join(', ')}`.trimEnd(),
          '  Agents (0)',
          `  Hooks (${hooks.length})  ${hooks.join(', ')}`.trimEnd(),
          `  MCP servers (${servers.length})  ${servers.join(', ')}`.trimEnd(),
          '  LSP servers (0)',
          '',
        ].join('\n'),
      );
      return 0;
    }
    default:
      io.err(`fake-claude: plugin ${sub ?? ''} is not supported by the fake\n`);
      return 1;
  }
}

async function marketplace(argv: readonly string[], configDir: string, env: NodeJS.ProcessEnv, io: Io, fail: string | null): Promise<number> {
  const [sub, ...rest] = argv;
  const f = flags(rest);
  const state = await readState(configDir);
  if (sub === 'list') {
    const rows = Object.entries(state.marketplaces).map(([name, m]) => (m.source.includes('://') || m.source.startsWith('git@') ? { name, source: 'git', url: m.source } : { name, source: 'github', repo: m.source, installLocation: path.join(configDir, 'plugins', 'marketplaces', name) }));
    io.out(`${JSON.stringify(rows, null, 2)}\n`);
    return 0;
  }
  if (sub === 'add') {
    const source = f.positional[0] ?? '';
    const entry = (await catalog(env))[source];
    if (fail === 'marketplace-unreachable' || !entry) {
      const message = `Fetching the marketplace from GitHub failed on both attempts. HTTPS (https://github.com/${source}.git): Failed to clone marketplace repository: remote: Repository not found.`;
      line(io, { command: 'marketplace-add', outcome: 'failed', message, failureCode: 'error_not_found' });
      io.err(`✘ Failed to add marketplace: ${message}\n`);
      return 1;
    }
    state.marketplaces[entry.name] = { source };
    await writeState(configDir, state);
    line(io, { command: 'marketplace-add', outcome: 'ok', marketplace: entry.name, message: `Successfully added marketplace: ${entry.name} (declared in user settings)` });
    return 0;
  }
  io.err(`fake-claude: plugin marketplace ${sub ?? ''} is not supported by the fake\n`);
  return 1;
}
