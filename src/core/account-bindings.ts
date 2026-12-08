/**
 * D192 (`docs/accounts.md` → *Accounts bound to a profile*): a CLI account (Claude Code, Codex,
 * OpenCode) bound to a Switchboard profile. Only that profile's agents use it, and only that
 * profile (and an admin) sees it. An account bound to no profile ("Everyone") is shared, as before.
 * Pure: shared by the server (the picks, the switcher, the routes) and the UI (Settings).
 *
 * Where a binding lives:
 * - an account with an identity (Claude Code: `claude:<email>`, D98) is bound **by identity** on the
 *   profile's record (`UserProfile.accounts`), which the paired computers sync with the profile
 *   (D165): bound once, it holds on every computer the same account is signed in on;
 * - an account without one (Codex, OpenCode, a Claude Code account not checked yet) is bound **on
 *   this computer only**, by its account id, in the setting {@link ACCOUNT_BINDINGS_KEY}.
 */

/** The setting of this computer's own bindings: `{ <account id>: <profile id> }` (never synced). */
export const ACCOUNT_BINDINGS_KEY = 'accounts.profileBindings';

/** At most this many identities on one profile (a malformed or hostile record is cut). */
export const MAX_BOUND_IDENTITIES = 100;

const IDENTITY = /^claude:[^\s@·]+@[^\s@·]+$/;

/** An account identity that can be bound by identity (and synced), else `null`. */
export function bindableIdentity(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 320 && IDENTITY.test(value) ? value : null;
}

/** A profile's bound identities as stored / sent (`null`: none); malformed entries are dropped. */
export function readBoundIdentities(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const entry of value) {
    const identity = bindableIdentity(entry);
    if (identity !== null && !out.includes(identity)) out.push(identity);
    if (out.length >= MAX_BOUND_IDENTITIES) break;
  }
  return out.length > 0 ? out : null;
}

/** This computer's bindings ({@link ACCOUNT_BINDINGS_KEY}) as stored; malformed entries are dropped. */
export function readLocalBindings(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  for (const [account, profile] of Object.entries(value as Record<string, unknown>)) {
    if (typeof profile === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(profile) && account.length <= 200) out[account] = profile;
  }
  return out;
}

/** One live profile as the owner lookup reads it. */
export interface BindingProfile {
  readonly id: string;
  /** Its bound identities (`null`: none). */
  readonly accounts: readonly string[] | null;
}

/**
 * The profile an account is bound to (`null`: Everyone). By identity first (the synced binding: the
 * first live profile listing it, in the order given); else this computer's own binding of the
 * account id (`liveOf` maps a removed profile to its live successor; one without a live successor:
 * Everyone).
 */
export function accountOwner(input: {
  readonly accountId: string;
  readonly identity: string | null;
  readonly profiles: readonly BindingProfile[];
  readonly local: Readonly<Record<string, string>>;
  readonly liveOf?: (profileId: string) => string | null;
}): string | null {
  if (input.identity !== null) {
    const owner = input.profiles.find((profile) => profile.accounts?.includes(input.identity as string));
    if (owner) return owner.id;
  }
  const local = input.local[input.accountId];
  if (local === undefined) return null;
  const live = input.liveOf ? input.liveOf(local) : local;
  return live !== null && input.profiles.some((profile) => profile.id === live) ? live : null;
}

/**
 * Whether an account bound to `owner` may be used by profile `userProfile`: an unbound account by
 * everyone; a bound one by its own profile only. `userProfile` `undefined` = no profile in question
 * (Switchboard's own work that starts nothing for a profile): every account.
 */
export function accountUsableBy(owner: string | null, userProfile: string | null | undefined): boolean {
  if (owner === null || userProfile === undefined) return true;
  return owner === userProfile;
}

/** What `GET /api/accounts` says about an account's binding (`AccountProfile.boundTo`). */
export interface AccountBoundTo {
  /** The profile's id. */
  readonly id: string;
  /** Its name (for "Bound to Marcin"). */
  readonly name: string;
  /** `true`: bound by identity, on every paired computer the account is on; `false`: on this computer only. */
  readonly synced: boolean;
}

/**
 * D192: the system info (the footer's per-account usage, the active accounts) as profile viewer sees
 * it: another profile's accounts left out (`sees(owner)`: whether the viewer sees that profile's).
 */
export function filterBoundAccounts<T extends { readonly accountUsage?: readonly { readonly boundTo?: string }[]; readonly activeAccounts?: readonly { readonly boundTo?: string }[] }>(info: T, sees: (owner: string) => boolean): T {
  const keep = <R extends { readonly boundTo?: string }>(rows: readonly R[] | undefined): readonly R[] | undefined => rows?.filter((row) => row.boundTo === undefined || sees(row.boundTo));
  if (!info.accountUsage && !info.activeAccounts) return info;
  return { ...info, ...(info.accountUsage ? { accountUsage: keep(info.accountUsage) } : {}), ...(info.activeAccounts ? { activeAccounts: keep(info.activeAccounts) } : {}) };
}