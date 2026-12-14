import { type PluginMachineView, type PluginsView, type PluginTarget, type ShownCommand, cleanMarketplaceSource, isPluginId, pluginKey, pluginProgress } from '../../../core/plugins.ts';
import { PLUGIN_WORDS as W, type Tone } from '../glossary.ts';

/**
 * D194 · Settings › Plugins (`docs/plugins.md`): what each list row shows, pure and DOM-free
 * (unit-tested in `tests/web/v2-plugins.test.ts`).
 */

/** One computer's line under a plugin. */
export interface PluginMachineLine {
  readonly key: string;
  readonly name: string;
  readonly label: string;
  readonly tone: Tone;
  /** What is wrong on which account (the CLI's message; a command to approve again). */
  readonly problems: ReadonlyArray<{ readonly profileId: string; readonly account: string } & PluginTarget>;
}

/** One plugin of the list as its row shows it. */
export interface PluginRowModel {
  readonly id: string;
  readonly key: string;
  /** "from owner/repo" (or a marketplace Claude Code has). */
  readonly from: string;
  /** "Install command approved (…)", `null` when it declares none. */
  readonly approved: string | null;
  readonly machines: readonly PluginMachineLine[];
  /** The command a computer now reports, to approve again (the first one found), `null` when none. */
  readonly approveAgain: ShownCommand | null;
  /** Some account failed (Retry helps once the cause is fixed). */
  readonly failed: boolean;
}

/** A computer's line for the plugin `key`. */
export function machineLine(machine: PluginMachineView, key: string, selfName: string): PluginMachineLine {
  const name = machine.id === null ? selfName : machine.name;
  const id = machine.id ?? 'self';
  if (machine.legacy) return { key: id, name, label: W.older, tone: 'grey', problems: [] };
  if (!machine.status) return { key: id, name, label: W.notReported, tone: 'grey', problems: [] };
  const progress = pluginProgress(machine.status, key);
  const parts = [progress.total === 0 ? W.noAccounts : W.installedOn(progress.installed, progress.total)];
  if (progress.pending > 0) parts.push(machine.status.running ? W.working : W.pending(progress.pending));
  if (!machine.online) parts.push(W.offline);
  const tone: Tone = progress.problems.some((p) => p.state === 'needs-approval') ? 'amber' : progress.problems.length > 0 ? 'red' : progress.total > 0 && progress.installed === progress.total ? 'green' : 'grey';
  return { key: id, name, label: parts.join(' · '), tone, problems: progress.problems };
}

/** The list's rows (this computer first, then the paired ones). */
export function pluginRows(view: PluginsView): PluginRowModel[] {
  const selfName = view.machines.find((m) => m.id === null)?.name ?? 'This computer';
  return view.plugins.map((plugin) => {
    const key = pluginKey(plugin.cli, plugin.id);
    const machines = view.machines.map((m) => machineLine(m, key, selfName));
    const approveAgain = machines.flatMap((m) => m.problems).find((p) => p.state === 'needs-approval' && p.command !== null)?.command ?? null;
    return {
      id: plugin.id,
      key,
      from: plugin.marketplace.source ? W.fromSource(plugin.marketplace.source) : W.knownMarketplace,
      approved: plugin.approvedSha ? W.commandApproved(plugin.approvedSha) : null,
      machines,
      approveAgain,
      failed: machines.some((m) => m.problems.some((p) => p.state === 'failed')),
    };
  });
}

/** The Add form's checks: an error per field, `null` when it is fine (an empty source is a marketplace Claude Code has). */
export function addFormErrors(source: string, id: string): { readonly source: string | null; readonly id: string | null } {
  return {
    source: source.trim() === '' || cleanMarketplaceSource(source) !== null ? null : W.sourceInvalid,
    id: id.trim() === '' || isPluginId(id.trim()) ? null : W.idInvalid,
  };
}

/** Whether "Install everywhere" may be pressed for a preview: it can be added, and a declared command is approved. */
export function canInstall(preview: { readonly error: string | null; readonly command: ShownCommand | null } | null, approved: boolean): boolean {
  if (!preview || preview.error !== null) return false;
  return preview.command === null || approved;
}
