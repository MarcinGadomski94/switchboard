import {
  type AvailablePlugin,
  type InstalledPlugin,
  type KnownMarketplace,
  type PluginCliResult,
  cleanMarketplaceSource,
  isPluginId,
  isSha256,
  parseAvailablePlugins,
  parseInstalledPlugins,
  parseMarketplaces,
  parsePluginCliResult,
} from '../../core/plugins.ts';
import { type RunResult, failureText, runCommand, succeeded } from '../exec.ts';
import { childEnv } from '../supervisor/argv.ts';

/** Options of {@link PluginCliRunner}. */
export interface PluginCliOptions {
  /** The configured `claude` command (an argv prefix; D62's registry). */
  readonly command: () => Promise<readonly string[]>;
  /** The base environment (its `CLAUDE_CONFIG_DIR`, if any, is the Default account's folder). */
  readonly env: NodeJS.ProcessEnv;
  /** Where the commands run (the data folder). */
  readonly cwd: string;
  /** Time limit of a read (`list`), default 60 s. */
  readonly readTimeoutMs?: number;
  /** Time limit of a change (`marketplace add`, `install`, `uninstall`: they clone and fetch), default 5 min. */
  readonly writeTimeoutMs?: number;
}

/** What a run answered: the CLI's JSON line, else why it failed. */
export interface PluginRun {
  readonly ok: boolean;
  readonly result: PluginCliResult | null;
  /** One line for the UI when not `ok` (the CLI's message, else its stderr, else how it ended). */
  readonly error: string | null;
}

function runError(run: RunResult, result: PluginCliResult | null): string {
  if (result?.message) return result.message.split('\n').slice(0, 3).join(' ').slice(0, 600);
  if (run.error && (run.error as NodeJS.ErrnoException).code === 'ENOENT') return 'The claude command was not found on this computer.';
  return failureText(run).slice(0, 600);
}

/**
 * D194 (`docs/plugins.md`): `claude plugin …` for one account's config folder. Every call is
 * `spawn(cmd, args, { shell: false })` through {@link runCommand}, with the environment a
 * session gets minus the variables of a parent Claude Code session (the CLI ignores
 * `--accept-command` inside one) and `CLAUDE_CONFIG_DIR` set to the account's folder (`dir`
 * `null`: the Default's own environment). Ids, sources and checksums are validated again
 * here: nothing that is not one reaches the argv.
 */
export class PluginCliRunner {
  readonly #o: PluginCliOptions;

  constructor(options: PluginCliOptions) {
    this.#o = options;
  }

  #env(dir: string | null): NodeJS.ProcessEnv {
    const env = childEnv(this.#o.env);
    if (dir !== null) env['CLAUDE_CONFIG_DIR'] = dir;
    return env;
  }

  async #run(dir: string | null, args: readonly string[], write: boolean): Promise<RunResult> {
    return runCommand(await this.#o.command(), ['plugin', ...args], {
      cwd: this.#o.cwd,
      env: this.#env(dir),
      timeoutMs: write ? (this.#o.writeTimeoutMs ?? 300_000) : (this.#o.readTimeoutMs ?? 60_000),
      maxOutputBytes: 8 * 1024 * 1024,
    });
  }

  /** The plugins installed on the account (`plugin list --json`), else the error. */
  async installed(dir: string | null): Promise<{ readonly plugins: InstalledPlugin[] } | { readonly error: string }> {
    const run = await this.#run(dir, ['list', '--json'], false);
    const plugins = succeeded(run) ? parseInstalledPlugins(run.stdout) : null;
    return plugins ? { plugins } : { error: runError(run, null) };
  }

  /** The marketplaces the account has (`plugin marketplace list --json`), else the error. */
  async marketplaces(dir: string | null): Promise<{ readonly marketplaces: KnownMarketplace[] } | { readonly error: string }> {
    const run = await this.#run(dir, ['marketplace', 'list', '--json'], false);
    const marketplaces = succeeded(run) ? parseMarketplaces(run.stdout) : null;
    return marketplaces ? { marketplaces } : { error: runError(run, null) };
  }

  /** What the account's marketplaces offer (`plugin list --available --json`). */
  async available(dir: string | null): Promise<{ readonly plugins: AvailablePlugin[] } | { readonly error: string }> {
    const run = await this.#run(dir, ['list', '--available', '--json'], false);
    const plugins = succeeded(run) ? parseAvailablePlugins(run.stdout) : null;
    return plugins ? { plugins } : { error: runError(run, null) };
  }

  /** `plugin marketplace add <source> --json`. */
  async addMarketplace(dir: string | null, source: string): Promise<PluginRun> {
    const clean = cleanMarketplaceSource(source);
    if (clean === null) return { ok: false, result: null, error: 'not a marketplace source Switchboard passes on' };
    return this.#change(dir, ['marketplace', 'add', clean, '--json']);
  }

  /** `plugin install <id> --scope user --json [--accept-command <sha>]`. */
  async install(dir: string | null, id: string, approvedSha: string | null): Promise<PluginRun> {
    if (!isPluginId(id) || (approvedSha !== null && !isSha256(approvedSha))) return { ok: false, result: null, error: 'not a plugin id' };
    return this.#change(dir, ['install', id, '--scope', 'user', '--json', ...(approvedSha !== null ? ['--accept-command', approvedSha] : [])]);
  }

  /** `plugin uninstall <id> --scope user --json`. */
  async uninstall(dir: string | null, id: string): Promise<PluginRun> {
    if (!isPluginId(id)) return { ok: false, result: null, error: 'not a plugin id' };
    return this.#change(dir, ['uninstall', id, '--scope', 'user', '--json']);
  }

  /** `plugin details <id>` (text: it has no `--json` in CLI 2.1.337), `null` when it fails. */
  async details(dir: string | null, id: string): Promise<string | null> {
    if (!isPluginId(id)) return null;
    const run = await this.#run(dir, ['details', id], false);
    return succeeded(run) && run.stdout.trim() !== '' ? run.stdout.trimEnd().slice(0, 20_000) : null;
  }

  async #change(dir: string | null, args: readonly string[]): Promise<PluginRun> {
    const run = await this.#run(dir, args, true);
    const result = parsePluginCliResult(run.stdout);
    const ok = succeeded(run) && (result === null || result.ok);
    return { ok, result, error: ok ? null : runError(run, result) };
  }
}
