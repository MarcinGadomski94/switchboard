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
 * Whether this browser's profile `actor` may bind and unbind accounts: the developer's ruling
 * (2026-12-08) is admins only (the server answers 403 `admin-only` to any other profile).
 */
export function canBindAccounts(actor: Pick<UserProfile, 'admin'> | null): boolean {
  return actor?.admin === true;
}

/** The account's "Bound to …" note: the profile, and "on this computer only" for a binding that does not sync. */
export function boundToText(account: Pick<AccountProfile, 'boundTo'>): string | null {
  const to = account.boundTo;
  if (!to) return null;
  return `Bound to ${to.name}${to.synced ? '' : ' · on this computer only'}`;
}
