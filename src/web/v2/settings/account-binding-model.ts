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

/**
 * 2026-12-11 · *Bind an existing account* in a profile's *Accounts…*: this computer's accounts not
 * already bound to `profileId` (shared ones and those bound to another profile), in the order they came.
 */
export function bindableAccountsFor(accounts: readonly AccountProfile[], profileId: string): AccountProfile[] {
  return accounts.filter((account) => account.boundTo?.id !== profileId);
}

/**
 * An account's label in *Bind an existing account*: `Work · Claude Code`, plus ` · bound to Ann` when
 * another profile has it (binding it here moves it).
 */
export function bindChoiceLabel(account: Pick<AccountProfile, 'name' | 'cli' | 'boundTo'>): string {
  const base = `${account.name} · ${CLI_LABELS[account.cli]}`;
  return account.boundTo ? `${base} · bound to ${account.boundTo.name}` : base;
}

/** An option of a Select (the v2 `SelectOption` shape). */
export interface BindOption {
  readonly value: string;
  readonly label: string;
}

/**
 * The v2 Settings › Accounts card's **Profile** choice: Everyone (value `''`) and every Switchboard
 * profile, plus the account's current profile when the list does not have it (a profile this browser
 * does not see, so the Select still shows the truth).
 */
export function profileBindOptions(profiles: readonly Pick<UserProfile, 'id' | 'name'>[], account: Pick<AccountProfile, 'boundTo'>): BindOption[] {
  const options: BindOption[] = [{ value: '', label: 'Everyone' }, ...profiles.map((profile) => ({ value: profile.id, label: profile.name }))];
  const to = account.boundTo;
  if (to && !profiles.some((profile) => profile.id === to.id)) options.push({ value: to.id, label: to.name });
  return options;
}

/** The account's "Bound to …" note: the profile, and "on this computer only" for a binding that does not sync. */
export function boundToText(account: Pick<AccountProfile, 'boundTo'>): string | null {
  const to = account.boundTo;
  if (!to) return null;
  return `Bound to ${to.name}${to.synced ? '' : ' · on this computer only'}`;
}

/** The read-only Profile note a non-admin sees on an account card. */
export function readOnlyBindText(account: Pick<AccountProfile, 'boundTo'>): string {
  return `${boundToText(account) ?? 'Profile: Everyone'} · only an admin changes it`;
}
