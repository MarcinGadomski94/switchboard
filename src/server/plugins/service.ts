import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  EMPTY_MACHINE_STATUS,
  type MachinePluginStatus,
  PLUGINS_VERSION,
  PLUGIN_LIST_KEY,
  type PluginAccountStatus,
  type PluginCatalog,
  type PluginList,
  type PluginMachineView,
  type PluginPreview,
  type PluginTarget,
  type PluginsMessage,
  type PluginsView,
  type SharedPlugin,
  type ShownCommand,
  cleanMarketplaceSource,
  isPluginId,
  isSha256,
  livePlugins,
  mergePluginLists,
  planReconcile,
  pluginKey,
  readPluginList,
  readPluginsMessage,
  splitPluginId,
} from '../../core/plugins.ts';
import type { SharedAccountsPeers } from '../accounts/shared.ts';
import type { AccountService } from '../accounts/service.ts';
import type { Store } from '../db/store.ts';
import type { HubBus } from '../hub/bus.ts';
import type { PluginCliRunner, PluginRun } from './cli.ts';

/** The exchange's route (on the peer API allow-list). */
export const PLUGINS_SHARED_PATH = '/api/plugins/shared';

/** A refused request (the routes answer `status` with `{ error: code, message }`). */
export class PluginError extends Error {
  override name = 'PluginError';
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Options of {@link PluginService}. */
export interface PluginServiceOptions {
  readonly store: Store;
  readonly accounts: AccountService;
  readonly cli: PluginCliRunner;
  /** The data folder: the scratch config folder the Add flow looks at plugins in is `<dataDir>/plugin-catalog`. */
  readonly dataDir: string;
  /** The paired computers (absent: this computer only). */
  readonly peers?: SharedAccountsPeers | null;
  /** `machineState` events: a computer coming online is exchanged with at once. */
  readonly bus?: HubBus;
  readonly now?: () => number;
  /** Gap between two exchanges with every online computer (default 60 s). */
  readonly intervalMs?: number;
  /** A local change is sent after this (default 300 ms). */
  readonly pushDelayMs?: number;
  /** Time limit of one exchange (default 10 s). */
  readonly timeoutMs?: number;
  readonly onError?: (error: unknown) => void;
  readonly log?: (line: string) => void;
}

interface Target {
  readonly profileId: string;
  readonly name: string;
  /** `null`: the Default (its own environment). */
  readonly dir: string | null;
}

interface PeerEntry {
  readonly name: string;
  readonly legacy: boolean;
  readonly status: MachinePluginStatus | null;
}

/**
 * D194 (`docs/plugins.md`): the plugin list ("everywhere") and its reconciler.
 * - The list is stored in the settings table (`plugins.shared`) and exchanged with every
 *   paired computer (`POST /api/plugins/shared`, last writer wins per entry, removals as
 *   tombstones) every minute, at once when one comes online and shortly after a change.
 * - The reconciler makes every enabled, signed-in Claude Code account of this computer
 *   (the Default and each profile folder) match the list: it adds a missing marketplace,
 *   installs what is missing or disabled (with the approved `--accept-command`), and
 *   uninstalls what was removed. It runs at start, when the list changes (here or from a
 *   peer), when an account is added or enabled, and when a peer comes online; one run at
 *   a time (accounts one after another, so two CLIs never write the shared
 *   `settings.json` at once), off every request path.
 * - Plugins installed by hand and not on the list are left alone (shown as extras).
 */
export class PluginService {
  readonly #o: PluginServiceOptions;
  #list: PluginList | null = null;
  #status: MachinePluginStatus = EMPTY_MACHINE_STATUS;
  #changedAt: string | null = null;
  /** Settings › Plugins asked for the status: accounts are read even while the list is empty (their hand-installed plugins). */
  #viewed = false;
  #dirty = false;
  #running: Promise<void> | null = null;
  #closed = false;
  #started = false;
  readonly #peers = new Map<string, PeerEntry>();
  readonly #online = new Set<string>();
  #timer: NodeJS.Timeout | undefined;
  #soon: NodeJS.Timeout | undefined;
  #syncing: Promise<void> | null = null;
  #syncAgain = false;
  readonly #offs: Array<() => void> = [];
  #catalogQueue: Promise<unknown> = Promise.resolve();

  constructor(options: PluginServiceOptions) {
    this.#o = options;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  #error(error: unknown): void {
    (this.#o.onError ?? ((e) => console.error('switchboard plugins:', e)))(error);
  }

  #log(line: string): void {
    (this.#o.log ?? ((l: string) => console.info(`switchboard plugins: ${l}`)))(line);
  }

  /** Starts the reconciler, the periodic exchange, and follows the accounts and the computers. */
  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#offs.push(this.#o.accounts.onLocalChange(() => this.kick()));
    const off = this.#o.bus?.subscribe((message) => {
      if (message.name !== 'machineState') return;
      const machine = message.payload;
      if (machine.removed === true) {
        this.#peers.delete(machine.id);
        this.#online.delete(machine.id);
      } else if (machine.state === 'online') {
        if (!this.#online.has(machine.id)) {
          this.#online.add(machine.id);
          this.soon();
        }
      } else this.#online.delete(machine.id);
    });
    if (off) this.#offs.push(off);
    if (this.#o.peers) {
      this.#timer = setInterval(() => void this.sync(), this.#o.intervalMs ?? 60_000);
      this.#timer.unref();
      this.soon();
    }
    this.kick();
  }

  async stop(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#timer);
    clearTimeout(this.#soon);
    for (const off of this.#offs.splice(0)) off();
    // An exchange in flight is not waited for (its answer is useless once closing; a peer that just went away would hold the shutdown up to its time limit).
    await Promise.all([this.#running?.catch(() => undefined), this.#catalogQueue.catch(() => undefined)]);
  }

  // ── the list ──────────────────────────────────────────────────────────────

  async list(): Promise<PluginList> {
    this.#list ??= readPluginList(await this.#o.store.settings.get(PLUGIN_LIST_KEY));
    return this.#list;
  }

  async #save(list: PluginList): Promise<void> {
    this.#list = list;
    await this.#o.store.settings.set(PLUGIN_LIST_KEY, list);
  }

  async #selfName(): Promise<string> {
    return (await this.#o.peers?.self().catch(() => null))?.name ?? 'This computer';
  }

  /** A change of the list here: stored, reconciled here and sent to the paired computers. */
  async #changed(list: PluginList): Promise<void> {
    await this.#save(list);
    this.kick();
    this.soon();
  }

  /** The clock of a change that must beat the entry it replaces (a paired computer's clock may be ahead). */
  #clock(previous: SharedPlugin | undefined): number {
    return Math.max(this.#now(), (previous?.at ?? 0) + 1);
  }

  /**
   * Adds a plugin to the list (or brings a removed one back, or replaces the approved command).
   * `source` omitted: the marketplace's source as an account or the catalog folder knows it.
   */
  async add(input: { readonly id: unknown; readonly source?: unknown; readonly approvedSha?: unknown; readonly approvedCommand?: unknown }): Promise<SharedPlugin> {
    if (!isPluginId(input.id)) throw new PluginError(422, 'invalid', 'a plugin id is name@marketplace (letters, digits, . _ -)');
    const id = input.id;
    const market = splitPluginId(id).marketplace;
    let source: string | null;
    if (input.source !== undefined && input.source !== null && input.source !== '') {
      source = cleanMarketplaceSource(input.source);
      if (source === null) throw new PluginError(422, 'invalid', 'the marketplace source must be owner/repo, a git URL or an https URL');
    } else source = await this.#resolveSource(market);
    const sha = input.approvedSha === undefined || input.approvedSha === null || input.approvedSha === '' ? null : input.approvedSha;
    if (sha !== null && !isSha256(sha)) throw new PluginError(422, 'invalid', 'approvedSha must be the sha256 the CLI reported');
    const command = sha !== null && typeof input.approvedCommand === 'string' ? input.approvedCommand.slice(0, 4000) : null;
    const list = await this.list();
    const key = pluginKey('claude', id);
    const previous = list.entries[key];
    const entry: SharedPlugin = {
      cli: 'claude',
      id,
      marketplace: { name: market, source },
      approvedSha: sha,
      approvedCommand: command,
      addedAt: previous && !previous.removed ? previous.addedAt : this.#now(),
      by: previous && !previous.removed ? previous.by : await this.#selfName(),
      at: this.#clock(previous),
      removed: false,
    };
    await this.#changed({ entries: { ...list.entries, [key]: entry } });
    this.#log(`${id} added to the list`);
    return entry;
  }

  /** Removes a plugin from the list: a tombstone, so it is uninstalled on every account of every computer (ruling 2). */
  async remove(id: string): Promise<void> {
    const list = await this.list();
    const key = pluginKey('claude', id);
    const previous = list.entries[key];
    if (!previous || previous.removed) throw new PluginError(404, 'not-found', `${id} is not on the list`);
    await this.#changed({ entries: { ...list.entries, [key]: { ...previous, removed: true, at: this.#clock(previous) } } });
    this.#log(`${id} removed from the list`);
  }

  /** Approves the install-time command again (ruling 3: the sha the CLI now reports). */
  async approve(id: string, input: { readonly sha256: unknown; readonly command?: unknown }): Promise<SharedPlugin> {
    if (!isSha256(input.sha256)) throw new PluginError(422, 'invalid', 'sha256 must be the checksum the CLI reported');
    const list = await this.list();
    const key = pluginKey('claude', id);
    const previous = list.entries[key];
    if (!previous || previous.removed) throw new PluginError(404, 'not-found', `${id} is not on the list`);
    const entry: SharedPlugin = { ...previous, approvedSha: input.sha256, approvedCommand: typeof input.command === 'string' ? input.command.slice(0, 4000) : previous.approvedCommand, at: this.#clock(previous) };
    await this.#changed({ entries: { ...list.entries, [key]: entry } });
    return entry;
  }

  /** Retry: a reconcile run now (the errors are the next run's). */
  retry(): void {
    this.kick();
  }

  // ── looking at plugins before adding them (a scratch config folder) ─────────

  get #catalogDir(): string {
    return path.join(this.#o.dataDir, 'plugin-catalog');
  }

  #queued<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#catalogQueue.then(work, work);
    this.#catalogQueue = next.catch(() => undefined);
    return next;
  }

  /** The marketplace's source as the catalog folder or an account here knows it (`null`: none, e.g. one the CLI has built in). */
  async #resolveSource(market: string): Promise<string | null> {
    const dirs: Array<string | null> = [this.#catalogDir, ...(await this.#targets()).map((t) => t.dir)];
    for (const dir of dirs) {
      const known = await this.#o.cli.marketplaces(dir);
      if ('error' in known) continue;
      const found = known.marketplaces.find((m) => m.name === market);
      if (!found) continue;
      if (found.source === null) throw new PluginError(422, 'local-marketplace', `The marketplace ${market} was added from a folder on this computer: add it from GitHub or a URL so the other computers can add it too.`);
      return found.source;
    }
    return null;
  }

  /** Adds `source` to the catalog folder; answers the marketplace's name. */
  async #catalogMarketplace(source: string): Promise<string> {
    await mkdir(this.#catalogDir, { recursive: true, mode: 0o700 });
    const added = await this.#o.cli.addMarketplace(this.#catalogDir, source);
    if (added.ok && added.result?.marketplace) return added.result.marketplace;
    // Added before (or a CLI without the name in its line): the catalog folder's list knows it.
    const known = await this.#o.cli.marketplaces(this.#catalogDir);
    const found = 'error' in known ? undefined : known.marketplaces.find((m) => m.source === source);
    if (found) return found.name;
    throw new PluginError(502, 'marketplace-failed', added.error ?? 'the marketplace could not be added');
  }

  /** Adds a marketplace to look at and lists what it offers (`plugin marketplace add`, then `plugin list --available`). */
  catalog(source: unknown): Promise<PluginCatalog> {
    const clean = cleanMarketplaceSource(source);
    if (clean === null) return Promise.reject(new PluginError(422, 'invalid', 'the marketplace source must be owner/repo, a git URL or an https URL'));
    return this.#queued(async () => {
      const name = await this.#catalogMarketplace(clean);
      const available = await this.#o.cli.available(this.#catalogDir);
      if ('error' in available) throw new PluginError(502, 'list-failed', available.error);
      return { marketplace: { name, source: clean }, plugins: available.plugins.filter((p) => p.marketplace === name) };
    });
  }

  /**
   * What a plugin contains before it is added: installed in the catalog folder without
   * accepting any command, so a plugin that declares an install-time command reports it
   * (and its sha256) instead of running it; otherwise `plugin details` lists its components.
   */
  preview(input: { readonly id: unknown; readonly source?: unknown }): Promise<PluginPreview> {
    if (!isPluginId(input.id)) return Promise.reject(new PluginError(422, 'invalid', 'a plugin id is name@marketplace (letters, digits, . _ -)'));
    const id = input.id;
    let source: string | null = null;
    if (input.source !== undefined && input.source !== null && input.source !== '') {
      source = cleanMarketplaceSource(input.source);
      if (source === null) return Promise.reject(new PluginError(422, 'invalid', 'the marketplace source must be owner/repo, a git URL or an https URL'));
    }
    return this.#queued(async () => {
      const market = splitPluginId(id).marketplace;
      source ??= await this.#resolveSource(market);
      if (source !== null) {
        try {
          await this.#catalogMarketplace(source);
        } catch (error) {
          // The marketplace's own message (unreachable, not a marketplace) says more than the install's "not found" would.
          return { id, marketplace: { name: market, source }, description: null, details: null, command: null, error: error instanceof Error ? error.message : String(error) };
        }
      } else await mkdir(this.#catalogDir, { recursive: true, mode: 0o700 });
      const available = await this.#o.cli.available(this.#catalogDir);
      const description = 'error' in available ? null : (available.plugins.find((p) => p.id === id)?.description ?? null);
      const run = await this.#o.cli.install(this.#catalogDir, id, null);
      const shown = run.result?.failureCode === 'command_source_refused' ? run.result.shownCommand : null;
      const details = run.ok ? await this.#o.cli.details(this.#catalogDir, id) : null;
      return { id, marketplace: { name: market, source }, description, details, command: shown, error: run.ok || shown ? null : (run.error ?? 'the plugin could not be read') };
    });
  }

  // ── the reconciler ────────────────────────────────────────────────────────

  /** A reconcile run soon (one at a time; a change during a run makes it run again after). */
  kick(): void {
    if (this.#closed) return;
    this.#dirty = true;
    if (this.#running) return;
    this.#running = this.#loop().finally(() => {
      this.#running = null;
    });
  }

  /** Resolves once no reconcile run is going on or queued (tests). */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  async #loop(): Promise<void> {
    // Off the caller's path (a request's, a start's).
    await new Promise((resolve) => setImmediate(resolve));
    while (this.#dirty && !this.#closed) {
      this.#dirty = false;
      try {
        await this.#reconcileAll();
      } catch (error) {
        this.#error(error);
      }
    }
  }

  /** The enabled, signed-in Claude Code accounts of this computer. */
  async #targets(): Promise<Target[]> {
    const out: Target[] = [];
    for (const record of await this.#o.store.profiles.list('claude')) {
      if (!record.enabled) continue;
      if (!record.builtin && record.dir === null) continue;
      const status = await this.#o.accounts.check(record.id).catch(() => null);
      if (status?.signIn !== 'signed-in') continue;
      out.push({ profileId: record.id, name: record.name, dir: record.builtin ? null : record.dir });
    }
    return out;
  }

  async #reconcileAll(): Promise<void> {
    // Nothing on the list (not even a removal) and nobody looking: no account is read and no CLI runs.
    if (Object.keys((await this.list()).entries).length === 0 && !this.#viewed) return;
    const targets = await this.#targets();
    const previous = new Map(this.#status.accounts.map((a) => [a.profileId, a]));
    let accounts: PluginAccountStatus[] = targets.map((t) => previous.get(t.profileId) ?? { profileId: t.profileId, name: t.name, plugins: {}, extras: [], error: null });
    this.#status = { ...this.#status, accounts, running: true };
    for (const target of targets) {
      if (this.#closed) return;
      const done = await this.#reconcileAccount(target, await this.list());
      accounts = accounts.map((a) => (a.profileId === target.profileId ? done : a));
      this.#status = { ...this.#status, accounts };
    }
    this.#status = { accounts, running: false, checkedAt: new Date(this.#now()).toISOString() };
    this.soon();
  }

  #target(run: PluginRun, entry: SharedPlugin): PluginTarget {
    if (run.ok) return { state: 'installed', error: null, command: null };
    const shown: ShownCommand | null = run.result?.failureCode === 'command_source_refused' ? run.result.shownCommand : null;
    // Ruling 3: a command other than the approved one (or one where none was approved) is not run: approve it again.
    if (shown && shown.sha256 !== entry.approvedSha) return { state: 'needs-approval', error: run.error, command: shown };
    return { state: 'failed', error: run.error, command: null };
  }

  async #reconcileAccount(target: Target, list: PluginList): Promise<PluginAccountStatus> {
    const cli = this.#o.cli;
    const base = { profileId: target.profileId, name: target.name };
    const installed = await cli.installed(target.dir);
    if ('error' in installed) {
      this.#log(`${target.name}: plugins could not be read: ${installed.error}`);
      return { ...base, plugins: {}, extras: [], error: installed.error };
    }
    const known = await cli.marketplaces(target.dir);
    const plan = planReconcile(list, 'claude', installed.plugins, 'error' in known ? [] : known.marketplaces.map((m) => m.name));
    const plugins: Record<string, PluginTarget> = {};
    for (const key of plan.done) plugins[key] = { state: 'installed', error: null, command: null };
    const failedMarkets = new Map<string, string>();
    const addedMarkets = new Set<string>();
    const addMarket = async (name: string, source: string): Promise<boolean> => {
      const run = await cli.addMarketplace(target.dir, source);
      if (run.ok) addedMarkets.add(name);
      else failedMarkets.set(name, run.error ?? 'the marketplace could not be added');
      return run.ok;
    };
    for (const action of plan.actions) {
      if (this.#closed) break;
      if (action.kind === 'marketplace-add') {
        await addMarket(action.marketplace, action.source);
        continue;
      }
      const entry = list.entries[action.key];
      if (!entry) continue;
      if (action.kind === 'uninstall') {
        const run = await cli.uninstall(target.dir, action.id);
        if (run.ok) {
          this.#changedAt = new Date(this.#now()).toISOString();
          this.#log(`${target.name}: uninstalled ${action.id}`);
        } else if (run.result?.failureCode !== 'not_installed') this.#log(`${target.name}: ${action.id} could not be uninstalled: ${run.error ?? ''}`);
        continue;
      }
      const market = entry.marketplace;
      const marketError = failedMarkets.get(market.name);
      if (marketError !== undefined) {
        plugins[action.key] = { state: 'failed', error: marketError, command: null };
        continue;
      }
      let run = await cli.install(target.dir, action.id, action.approvedSha);
      // The marketplace is declared (the shared settings.json) but not fetched on this account, or it moved: add it and try once more.
      if (!run.ok && run.result?.failureCode === 'not_found' && market.source !== null && !addedMarkets.has(market.name) && (await addMarket(market.name, market.source))) {
        run = await cli.install(target.dir, action.id, action.approvedSha);
      }
      plugins[action.key] = this.#target(run, entry);
      if (run.ok) {
        this.#changedAt = new Date(this.#now()).toISOString();
        this.#log(`${target.name}: installed ${action.id}`);
      }
    }
    return { ...base, plugins, extras: plan.extras, error: null };
  }

  // ── the view ──────────────────────────────────────────────────────────────

  /** `GET /api/plugins`: the list, this computer's status and each paired computer's. */
  async view(): Promise<PluginsView> {
    const list = await this.list();
    // The first look reads the accounts (their hand-installed plugins) even with an empty list.
    if (!this.#viewed) {
      this.#viewed = true;
      if (this.#status.checkedAt === null) this.kick();
    }
    const machines: PluginMachineView[] = [{ id: null, name: await this.#selfName(), online: true, legacy: false, status: this.#status }];
    const known = this.#o.peers ? await this.#o.peers.machines().catch(() => []) : [];
    for (const machine of known) {
      const entry = this.#peers.get(machine.id);
      machines.push({ id: machine.id, name: machine.name, online: machine.state === 'online', legacy: entry?.legacy ?? false, status: entry?.status ?? null });
    }
    const extras = new Map<string, string[]>();
    for (const account of this.#status.accounts) for (const id of account.extras) extras.set(id, [...(extras.get(id) ?? []), account.name]);
    return {
      plugins: livePlugins(list).filter((p) => p.cli === 'claude'),
      machines,
      extras: [...extras.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, accounts]) => ({ id, accounts })),
      changedAt: this.#changedAt,
    };
  }

  // ── the exchange with paired computers ────────────────────────────────────

  /** An exchange with every online computer shortly (changes in between go together). */
  soon(): void {
    if (this.#closed || this.#soon || !this.#o.peers) return;
    this.#soon = setTimeout(() => {
      this.#soon = undefined;
      void this.sync();
    }, this.#o.pushDelayMs ?? 300);
    this.#soon.unref();
  }

  /** One exchange with every online computer (an overlapping call runs once more after it). */
  sync(): Promise<void> {
    if (this.#syncing) {
      this.#syncAgain = true;
      return this.#syncing;
    }
    this.#syncing = this.#sync()
      .catch((error: unknown) => this.#error(error))
      .finally(() => {
        this.#syncing = null;
        if (this.#syncAgain && !this.#closed) {
          this.#syncAgain = false;
          void this.sync();
        }
      });
    return this.#syncing;
  }

  async #sync(): Promise<void> {
    const peers = this.#o.peers;
    if (this.#closed || !peers) return;
    const machines = await peers.machines();
    const ids = new Set(machines.map((m) => m.id));
    for (const id of [...this.#peers.keys()]) if (!ids.has(id)) this.#peers.delete(id);
    this.#online.clear();
    for (const m of machines) if (m.state === 'online') this.#online.add(m.id);
    const online = machines.filter((m) => m.state === 'online');
    if (online.length === 0) return;
    const message = await this.message();
    await Promise.all(
      online.map(async (machine) => {
        try {
          const answer = await peers.ask(machine.id, 'POST', PLUGINS_SHARED_PATH, message, { timeoutMs: this.#o.timeoutMs ?? 10_000 });
          if (answer.status === null) return;
          if (answer.status >= 200 && answer.status < 300) await this.receive(machine.id, machine.name, answer.body);
          // An older Switchboard (before D194): its plugins are not kept in sync.
          else if (answer.status === 403 || answer.status === 404) this.#peers.set(machine.id, { name: machine.name, legacy: true, status: null });
        } catch (error) {
          this.#error(error);
        }
      }),
    );
  }

  /** This computer's list and status. */
  async message(): Promise<PluginsMessage> {
    const self = (await this.#o.peers?.self()) ?? { id: 'local', name: 'This computer' };
    return { v: PLUGINS_VERSION, machine: { id: self.id, name: self.name }, list: await this.list(), status: this.#status };
  }

  /**
   * A paired computer's message (its answer, or its request to `POST /api/plugins/shared`):
   * its status is kept, its list merged (last writer wins per entry); what it won is
   * reconciled here and passed on to the other computers. `false` when it is not a message.
   */
  async receive(machineId: string, machineName: string, body: unknown): Promise<boolean> {
    const message = readPluginsMessage(body);
    if (!message) return false;
    this.#peers.set(machineId, { name: machineName, legacy: false, status: message.status });
    this.#online.add(machineId);
    const merge = mergePluginLists(await this.list(), message.list);
    if (merge.taken.length > 0) {
      await this.#save(merge.list);
      this.#log(`${merge.taken.length} plugin change${merge.taken.length === 1 ? '' : 's'} from ${machineName}`);
      this.kick();
      this.soon();
    }
    return true;
  }
}
