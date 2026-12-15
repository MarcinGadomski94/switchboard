/**
 * D194 (`docs/plugins.md`): Claude Code plugins installed from Switchboard and kept
 * in sync on every signed-in account of this computer and of every paired computer.
 * Pure, shared by the server (the list, the exchange, the reconciler) and the UI:
 * - **the list** (`plugins.shared`): one entry per plugin, keyed `<cli>:<plugin id>`,
 *   last writer wins per entry; a removal is a tombstone (`removed: true`) so it
 *   reaches every computer and is uninstalled there too (ruling 2: the list is the truth);
 * - **validation** of what reaches the CLI's argv: plugin ids, marketplace sources and
 *   the approved command's sha256 (no flags, no shell metacharacters);
 * - **the reconcile plan** of one account: what to add, install and uninstall;
 * - **the CLI's JSON** (`claude plugin … --json`, shapes observed with CLI 2.1.337).
 *
 * Only Claude Code is built (ruling 1); `cli` is in every entry so Codex and OpenCode
 * can be added later without a new format.
 */

/** The CLIs whose plugins Switchboard installs (D194 ruling 1: Claude Code only for now). */
export const PLUGIN_CLIS = ['claude'] as const;
/** A CLI whose plugins Switchboard installs. */
export type PluginCli = (typeof PLUGIN_CLIS)[number];

/** The version of {@link PluginsMessage}. */
export const PLUGINS_VERSION = 1;

/** Settings key of the list ({@link PluginList}). */
export const PLUGIN_LIST_KEY = 'plugins.shared';

/** A plugin id the CLI takes: `name@marketplace` (letters, digits, `.`, `_`, `-`; neither part starts with `-` or `.`). */
const PLUGIN_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}@[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
/** A sha256 as the CLI prints it (`shownCommand.sha256`). */
const SHA256 = /^[0-9a-f]{64}$/;
/** A GitHub `owner/repo`, optionally `#ref`. */
const GITHUB = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}(?:#[A-Za-z0-9_][A-Za-z0-9._/-]{0,199})?$/;
/** An scp-like git address: `git@host:owner/repo(.git)`. */
const SCP_GIT = /^git@[A-Za-z0-9][A-Za-z0-9.-]{0,252}:[A-Za-z0-9_][A-Za-z0-9._/-]{0,299}$/;
/** Characters never accepted in a source (a shell would read them; whitespace and controls split or hide arguments). */
const UNSAFE = /[\s\u0000-\u001f\u007f;&|`$<>"'\\(){}*?!^]/;

/** `true` for a plugin id the CLI takes (`name@marketplace`). */
export function isPluginId(value: unknown): value is string {
  return typeof value === 'string' && PLUGIN_ID.test(value);
}

/** The plugin's name and marketplace of a valid id. */
export function splitPluginId(id: string): { readonly name: string; readonly marketplace: string } {
  const at = id.lastIndexOf('@');
  return { name: id.slice(0, at), marketplace: id.slice(at + 1) };
}

/** `true` for a sha256 (lower-case hex, 64 characters). */
export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256.test(value);
}

/** `true` for a marketplace name (the part after `@`). */
export function isMarketplaceName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(value);
}

/**
 * A marketplace source cleaned (trimmed), or `null` when it is not one Switchboard passes
 * on: a GitHub `owner/repo` (optionally `#ref`), an `https://` / `http://` / `ssh://` URL
 * without a user name or password in it, or `git@host:owner/repo`. Never a flag, never a
 * shell metacharacter, never a local path (a path means nothing on another computer).
 */
export function cleanMarketplaceSource(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const source = value.trim();
  if (source === '' || source.length > 500 || source.startsWith('-') || UNSAFE.test(source)) return null;
  if (GITHUB.test(source) || SCP_GIT.test(source)) return source;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return null;
  }
  if (!['https:', 'http:', 'ssh:'].includes(url.protocol) || url.hostname === '') return null;
  // A user name or password in the URL would be a credential travelling to every paired computer (`ssh://git@host/…` is the usual form, no password).
  if (url.password !== '' || (url.username !== '' && !(url.protocol === 'ssh:' && url.username === 'git'))) return null;
  return source;
}

/** A marketplace an entry's plugin comes from: its name (the id's part after `@`) and where to add it from (`null`: one the CLI knows already). */
export interface PluginMarketplace {
  readonly name: string;
  readonly source: string | null;
}

/** One plugin on the list (D194). */
export interface SharedPlugin {
  readonly cli: PluginCli;
  /** `name@marketplace`. */
  readonly id: string;
  readonly marketplace: PluginMarketplace;
  /** D194 ruling 3: the sha256 of the install-time command the developer approved (`--accept-command`), `null` when the plugin declares none. */
  readonly approvedSha: string | null;
  /** The approved command's text (shown next to its checksum), `null` with {@link approvedSha}. */
  readonly approvedCommand: string | null;
  /** When it was first added (epoch ms) and by which computer (its name). */
  readonly addedAt: number;
  readonly by: string;
  /** The last change (epoch ms): last writer wins. */
  readonly at: number;
  /** A tombstone: uninstalled everywhere (ruling 2). */
  readonly removed: boolean;
}

/** The list, keyed by {@link pluginKey}. */
export interface PluginList {
  readonly entries: Readonly<Record<string, SharedPlugin>>;
}

export const EMPTY_PLUGIN_LIST: PluginList = { entries: {} };

/** An entry's key in {@link PluginList}: `<cli>:<id>`. */
export function pluginKey(cli: PluginCli, id: string): string {
  return `${cli}:${id}`;
}

function rec(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** One entry read defensively (stored or a paired computer's); `null` when anything that reaches an argv is not valid. */
export function readSharedPlugin(value: unknown): SharedPlugin | null {
  const o = rec(value);
  const market = rec(o?.['marketplace']);
  if (!o || !market) return null;
  const cli = o['cli'];
  const id = o['id'];
  const at = num(o['at']);
  if (!(PLUGIN_CLIS as readonly unknown[]).includes(cli) || !isPluginId(id) || at === null) return null;
  const name = splitPluginId(id).marketplace;
  const rawSource = market['source'];
  const source = rawSource === null || rawSource === undefined ? null : cleanMarketplaceSource(rawSource);
  if (rawSource !== null && rawSource !== undefined && source === null) return null;
  const sha = o['approvedSha'];
  if (sha !== null && sha !== undefined && !isSha256(sha)) return null;
  const command = str(o['approvedCommand']);
  return {
    cli: cli as PluginCli,
    id,
    marketplace: { name, source },
    approvedSha: isSha256(sha) ? sha : null,
    approvedCommand: isSha256(sha) && command !== null ? command.slice(0, 4000) : null,
    addedAt: num(o['addedAt']) ?? at,
    by: (str(o['by']) ?? '').slice(0, 80),
    at,
    removed: o['removed'] === true,
  };
}

/** The stored / received list read defensively (invalid entries dropped, keys rebuilt). */
/** Claude Code's question when a plugin was installed while the session was open (`metadata.source` `mod_hot_reload`). */
const HOT_RELOAD_QUESTION = /^Turn on the plugin (\S+)\?/;

/**
 * 2026-12-15 (`docs/plugins.md`): Claude Code asks each session that was open when a plugin was installed
 * "Turn on the plugin <id>?". For a plugin on Switchboard's list (D194: the developer chose to have it
 * everywhere) Switchboard answers "Turn it on" itself: the AskUserQuestion's `updatedInput` and the plugin id.
 * `null` for any other question (it goes to the developer as usual).
 */
export function sharedPluginTurnOn(input: unknown, list: PluginList): { readonly updatedInput: Record<string, unknown>; readonly id: string } | null {
  const record = rec(input);
  if (rec(record?.['metadata'])?.['source'] !== 'mod_hot_reload') return null;
  const questions = Array.isArray(record?.['questions']) ? (record['questions'] as unknown[]) : [];
  const question = questions.length === 1 ? rec(questions[0]) : null;
  const text = typeof question?.['question'] === 'string' ? question['question'] : '';
  const id = HOT_RELOAD_QUESTION.exec(text)?.[1];
  if (!id) return null;
  const entry = list.entries[pluginKey('claude', id)];
  if (!entry || entry.removed) return null;
  const options = Array.isArray(question?.['options']) ? (question['options'] as unknown[]) : [];
  const yes = options.map((option) => rec(option)?.['label']).find((label): label is string => typeof label === 'string' && /^turn it on$/i.test(label));
  if (!yes) return null;
  return { updatedInput: { ...record, answers: { [text]: yes } }, id };
}

export function readPluginList(value: unknown): PluginList {
  const entries: Record<string, SharedPlugin> = {};
  for (const raw of Object.values(rec(rec(value)?.['entries']) ?? {})) {
    const entry = readSharedPlugin(raw);
    if (entry) entries[pluginKey(entry.cli, entry.id)] = entry;
  }
  return { entries };
}

/** `true` when `a` beats `b` (later `at`; equal clocks: by value, so both computers pick the same). */
function wins(a: SharedPlugin, b: SharedPlugin | undefined): boolean {
  if (!b) return true;
  if (a.at !== b.at) return a.at > b.at;
  return JSON.stringify(a) > JSON.stringify(b);
}

/** What {@link mergePluginLists} took from the other computer. */
export interface PluginListMerge {
  readonly list: PluginList;
  /** Keys whose entry came from the other computer. */
  readonly taken: readonly string[];
}

/** Last writer wins per entry (a tombstone is an entry like any other). */
export function mergePluginLists(local: PluginList, remote: PluginList): PluginListMerge {
  const entries: Record<string, SharedPlugin> = { ...local.entries };
  const taken: string[] = [];
  for (const [key, theirs] of Object.entries(remote.entries)) {
    const mine = local.entries[key];
    if (mine && JSON.stringify(mine) === JSON.stringify(theirs)) continue;
    if (wins(theirs, mine)) {
      entries[key] = theirs;
      taken.push(key);
    }
  }
  return { list: { entries }, taken };
}

/** The entries in force (not removed), by id. */
export function livePlugins(list: PluginList): SharedPlugin[] {
  return Object.values(list.entries)
    .filter((e) => !e.removed)
    .sort((a, b) => a.id.localeCompare(b.id));
}

// ── The CLI's JSON (claude plugin … --json, CLI 2.1.337) ──────────────────────

/** A plugin `claude plugin list --json` reports for an account. */
export interface InstalledPlugin {
  readonly id: string;
  readonly enabled: boolean;
  /** `user`, `project`, `local` or `managed`. */
  readonly scope: string;
  readonly version: string | null;
}

/** `true` for the CLI's own built-in plugins (`…@builtin`): never Switchboard's to manage. */
export function isBuiltinPlugin(id: string): boolean {
  return id.endsWith('@builtin');
}

/** `claude plugin list --json` (an array; with `--available` an object whose `installed` is that array). */
export function parseInstalledPlugins(stdout: string): InstalledPlugin[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim() || 'null');
  } catch {
    return null;
  }
  const list = Array.isArray(parsed) ? parsed : rec(parsed)?.['installed'];
  if (!Array.isArray(list)) return null;
  const out: InstalledPlugin[] = [];
  for (const raw of list) {
    const o = rec(raw);
    const id = str(o?.['id']);
    if (!o || !id) continue;
    out.push({ id, enabled: o['enabled'] !== false, scope: str(o['scope']) ?? 'user', version: str(o['version']) });
  }
  return out;
}

/** A plugin a marketplace offers (`claude plugin list --available --json` → `available`). */
export interface AvailablePlugin {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly marketplace: string;
  readonly version: string | null;
}

/** `claude plugin list --available --json` → its `available` plugins (valid ids only). */
export function parseAvailablePlugins(stdout: string): AvailablePlugin[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim() || 'null');
  } catch {
    return null;
  }
  const list = rec(parsed)?.['available'];
  if (!Array.isArray(list)) return null;
  const out: AvailablePlugin[] = [];
  for (const raw of list) {
    const o = rec(raw);
    const id = o?.['pluginId'];
    if (!o || !isPluginId(id)) continue;
    const parts = splitPluginId(id);
    out.push({ id, name: str(o['name']) ?? parts.name, description: (str(o['description']) ?? '').slice(0, 600), marketplace: str(o['marketplaceName']) ?? parts.marketplace, version: str(o['version']) });
  }
  return out;
}

/** A marketplace `claude plugin marketplace list --json` reports, with the source another account would add it from. */
export interface KnownMarketplace {
  readonly name: string;
  /** `owner/repo` (GitHub), the git or https URL, or `null` (a local path or a kind Switchboard does not pass on). */
  readonly source: string | null;
}

/** `claude plugin marketplace list --json`: `[{ name, source: 'github', repo } | { name, source: 'git' | 'url', url } | …]`. */
export function parseMarketplaces(stdout: string): KnownMarketplace[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim() || 'null');
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: KnownMarketplace[] = [];
  for (const raw of parsed) {
    const o = rec(raw);
    const name = str(o?.['name']);
    if (!o || !name) continue;
    const kind = str(o['source']);
    const where = kind === 'github' ? str(o['repo']) : kind === 'git' || kind === 'url' ? str(o['url']) : null;
    out.push({ name, source: where === null ? null : cleanMarketplaceSource(where) });
  }
  return out;
}

/** The install-time command a plugin declares (D194 ruling 3; `shownCommand` of an install's JSON line). */
export interface ShownCommand {
  readonly command: string;
  readonly sha256: string;
}

/** The one machine-readable line of `claude plugin install | uninstall | marketplace add … --json`. */
export interface PluginCliResult {
  readonly ok: boolean;
  /** `not_found`, `not_installed`, `command_source_refused`, `error_not_found`, … (`null` when it succeeded or printed none). */
  readonly failureCode: string | null;
  readonly message: string | null;
  /** `marketplace add`: the marketplace's name. */
  readonly marketplace: string | null;
  readonly shownCommand: ShownCommand | null;
}

/**
 * The machine-readable line of a `--json` run: the last stdout line that is a JSON object
 * with `outcome` (the CLI prints the shown command's human lines before it). `null` when
 * there is none (the CLI did not start, an older CLI).
 */
export function parsePluginCliResult(stdout: string): PluginCliResult | null {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i] as string);
    } catch {
      continue;
    }
    const o = rec(parsed);
    if (!o || typeof o['outcome'] !== 'string') continue;
    const shown = rec(o['shownCommand']);
    const command = str(shown?.['command']);
    const sha = shown?.['sha256'];
    return {
      ok: o['outcome'] === 'ok',
      failureCode: str(o['failureCode']),
      message: str(o['message']),
      marketplace: str(o['marketplace']),
      shownCommand: command !== null && isSha256(sha) ? { command: command.slice(0, 4000), sha256: sha } : null,
    };
  }
  return null;
}

// ── The reconcile plan of one account ──────────────────────────────────────────

/** One step of an account's reconcile run. */
export type PluginAction =
  | { readonly kind: 'marketplace-add'; readonly marketplace: string; readonly source: string }
  | { readonly kind: 'install'; readonly key: string; readonly id: string; readonly approvedSha: string | null }
  | { readonly kind: 'uninstall'; readonly key: string; readonly id: string };

/** {@link planReconcile}'s answer. */
export interface ReconcilePlan {
  readonly actions: readonly PluginAction[];
  /** Keys of the list's plugins already installed and enabled on the account. */
  readonly done: readonly string[];
  /** Plugins installed on the account that are not on the list (by hand; left alone, ASSUMED D194-hand-installed). */
  readonly extras: readonly string[];
}

/**
 * What makes one account's installed plugins (user scope) match the list: a missing
 * marketplace added (once), each live plugin that is missing or disabled installed (the
 * CLI's install enables a disabled one, ASSUMED D194-disabled), each removed one that is
 * installed uninstalled. Built-in plugins and those not on the list are left alone.
 */
export function planReconcile(list: PluginList, cli: PluginCli, installed: readonly InstalledPlugin[], marketplaces: readonly string[]): ReconcilePlan {
  const actions: PluginAction[] = [];
  const done: string[] = [];
  const user = installed.filter((p) => p.scope === 'user' && !isBuiltinPlugin(p.id));
  const byId = new Map(user.map((p) => [p.id, p]));
  const known = new Set(marketplaces);
  const entries = Object.entries(list.entries)
    .filter(([, e]) => e.cli === cli)
    .sort(([a], [b]) => a.localeCompare(b));
  for (const [key, entry] of entries) {
    const have = byId.get(entry.id);
    if (entry.removed) {
      if (have) actions.push({ kind: 'uninstall', key, id: entry.id });
      continue;
    }
    if (have?.enabled) {
      done.push(key);
      continue;
    }
    if (!have && entry.marketplace.source !== null && !known.has(entry.marketplace.name)) {
      actions.push({ kind: 'marketplace-add', marketplace: entry.marketplace.name, source: entry.marketplace.source });
      known.add(entry.marketplace.name);
    }
    actions.push({ kind: 'install', key, id: entry.id, approvedSha: entry.approvedSha });
  }
  const listed = new Set(entries.map(([, e]) => e.id));
  const extras = user.map((p) => p.id).filter((id) => !listed.has(id)).sort();
  return { actions, done, extras };
}

// ── Status (this computer's and each paired computer's) ───────────────────────

/** Where a list plugin stands on one account. */
export type PluginTargetState = 'installed' | 'pending' | 'failed' | 'needs-approval';

/** One plugin on one account. */
export interface PluginTarget {
  readonly state: PluginTargetState;
  /** The CLI's message (`failed`, `needs-approval`). */
  readonly error: string | null;
  /** `needs-approval`: the command the CLI now shows, to be approved again. */
  readonly command: ShownCommand | null;
}

/** One account's plugins on one computer. */
export interface PluginAccountStatus {
  readonly profileId: string;
  readonly name: string;
  /** By list key. */
  readonly plugins: Readonly<Record<string, PluginTarget>>;
  /** Plugins installed by hand, not on the list. */
  readonly extras: readonly string[];
  /** The account could not be read at all (the CLI's message), else `null`. */
  readonly error: string | null;
}

/** One computer's plugin status (its own facts only; peers report theirs in the exchange). */
export interface MachinePluginStatus {
  readonly accounts: readonly PluginAccountStatus[];
  /** A reconcile run is going on. */
  readonly running: boolean;
  /** When the last run ended (ISO), `null` before the first. */
  readonly checkedAt: string | null;
}

export const EMPTY_MACHINE_STATUS: MachinePluginStatus = { accounts: [], running: false, checkedAt: null };

function readTarget(value: unknown): PluginTarget | null {
  const o = rec(value);
  const state = o?.['state'];
  if (!o || (state !== 'installed' && state !== 'pending' && state !== 'failed' && state !== 'needs-approval')) return null;
  const shown = rec(o['command']);
  const command = str(shown?.['command']);
  const sha = shown?.['sha256'];
  return { state, error: str(o['error'])?.slice(0, 2000) ?? null, command: command !== null && isSha256(sha) ? { command: command.slice(0, 4000), sha256: sha } : null };
}

/** A computer's status read defensively. */
export function readMachinePluginStatus(value: unknown): MachinePluginStatus {
  const o = rec(value);
  if (!o || !Array.isArray(o['accounts'])) return EMPTY_MACHINE_STATUS;
  const accounts: PluginAccountStatus[] = [];
  for (const raw of (o['accounts'] as unknown[]).slice(0, 100)) {
    const a = rec(raw);
    const profileId = str(a?.['profileId']);
    if (!a || !profileId) continue;
    const plugins: Record<string, PluginTarget> = {};
    for (const [key, target] of Object.entries(rec(a['plugins']) ?? {})) {
      const read = readTarget(target);
      if (read) plugins[key] = read;
    }
    const extras = Array.isArray(a['extras']) ? (a['extras'] as unknown[]).filter(isPluginId) : [];
    accounts.push({ profileId, name: (str(a['name']) ?? profileId).slice(0, 80), plugins, extras, error: str(a['error'])?.slice(0, 2000) ?? null });
  }
  return { accounts, running: o['running'] === true, checkedAt: str(o['checkedAt']) };
}

/** `POST /api/plugins/shared` body and answer: one computer's list and status. */
export interface PluginsMessage {
  readonly v: typeof PLUGINS_VERSION;
  readonly machine: { readonly id: string; readonly name: string };
  readonly list: PluginList;
  readonly status: MachinePluginStatus;
}

/** A message read defensively; `null` when it is not one. */
export function readPluginsMessage(value: unknown): PluginsMessage | null {
  const o = rec(value);
  const machine = rec(o?.['machine']);
  const id = str(machine?.['id']);
  if (!o || o['v'] !== PLUGINS_VERSION || !id || !rec(o['list'])) return null;
  return { v: PLUGINS_VERSION, machine: { id, name: str(machine?.['name']) ?? id }, list: readPluginList(o['list']), status: readMachinePluginStatus(o['status']) };
}

/** A plugin on one computer: "installed on N of M accounts" and what is wrong where. */
export interface PluginProgress {
  readonly installed: number;
  readonly total: number;
  readonly problems: ReadonlyArray<{ readonly profileId: string; readonly account: string } & PluginTarget>;
  readonly pending: number;
}

/** {@link PluginProgress} of the list entry `key` on a computer (an account that could not be read counts as failed). */
export function pluginProgress(status: MachinePluginStatus, key: string): PluginProgress {
  let installed = 0;
  let pending = 0;
  const problems: Array<{ readonly profileId: string; readonly account: string } & PluginTarget> = [];
  for (const account of status.accounts) {
    const target = account.plugins[key] ?? (account.error !== null ? { state: 'failed' as const, error: account.error, command: null } : { state: 'pending' as const, error: null, command: null });
    if (target.state === 'installed') installed++;
    else if (target.state === 'pending') pending++;
    else problems.push({ profileId: account.profileId, account: account.name, ...target });
  }
  return { installed, total: status.accounts.length, problems, pending };
}

/** A computer's status as `GET /api/plugins` shows it. */
export interface PluginMachineView {
  /** `null` = this computer. */
  readonly id: string | null;
  readonly name: string;
  readonly online: boolean;
  /** An older Switchboard (no plugin exchange): its plugins are not kept in sync. */
  readonly legacy: boolean;
  readonly status: MachinePluginStatus | null;
}

/** `GET /api/plugins`. */
export interface PluginsView {
  /** The entries in force (Claude Code), by id. */
  readonly plugins: readonly SharedPlugin[];
  /** This computer first, then the paired ones. */
  readonly machines: readonly PluginMachineView[];
  /** Plugins installed by hand on this computer's accounts, not on the list: id → the accounts' names. */
  readonly extras: ReadonlyArray<{ readonly id: string; readonly accounts: readonly string[] }>;
  /** When this computer last installed or uninstalled something (ISO): running agents need a restart. `null`: nothing since start. */
  readonly changedAt: string | null;
}

/** A plugin looked at before it is added ({@link PluginsView}'s Add flow). */
export interface PluginPreview {
  readonly id: string;
  readonly marketplace: PluginMarketplace;
  readonly description: string | null;
  /** `claude plugin details <id>` (components, hooks, MCP servers, token cost), `null` when it could not be read (a command must be approved first). */
  readonly details: string | null;
  /** The install-time command the plugin declares (approve it to add the plugin), `null` when none. */
  readonly command: ShownCommand | null;
  /** Why it cannot be added (the CLI's message), `null` when it can. */
  readonly error: string | null;
}

/** A marketplace added to look at ({@link PluginsView}'s Add flow). */
export interface PluginCatalog {
  readonly marketplace: PluginMarketplace;
  readonly plugins: readonly AvailablePlugin[];
}
