import type { AccountProfile } from '../../../core/accounts.ts';
import { CLI_LABELS } from '../../../core/cli-providers.ts';
import type { UserProfile } from '../../../core/user-profiles.ts';

/**
 * D192 (`docs/accounts.md` → *Accounts bound to a profile*): the pure parts of the two Settings
 * places that bind AI accounts to Switchboard profiles (Settings › Accounts' Profile choice and
 * Settings › Profiles' *Accounts…*).
 */

/** The accounts bound to `profileId`, in the order they came. */
export function boundAccountsOf(accounts: readonly AccountProfile[], profileId: string): AccountProfile[] {
  return accounts.filter((account) => account.boundTo?.id === profileId);
}

/** A profile row's account line: `Work (Claude Code), Spare (Codex)`; `null` when it has none. */
export function boundAccountsText(accounts: readonly AccountProfile[]): string | null {
  return accounts.length === 0 ? null : accounts.map((account) => `${account.name} (${CLI_LABELS[account.cli]})`).join(', ');
}

/**
 * Whether binding an account to `target` asks for its password: it has one, it is not this
 * browser's profile, and this browser's profile is not an admin. Unbinding (Everyone) never asks.
 */
export function bindNeedsPassword(target: Pick<UserProfile, 'id' | 'hasPassword'> | null, activeId: string | null, actorAdmin: boolean): boolean {
  return target !== null && target.hasPassword && target.id !== activeId && !actorAdmin;
}

/** The account's "Bound to …" note: the profile, and "on this computer only" for a binding that does not sync. */
export function boundToText(account: Pick<AccountProfile, 'boundTo'>): string | null {
  const to = account.boundTo;
  if (!to) return null;
  return `Bound to ${to.name}${to.synced ? '' : ' · on this computer only'}`;
}
