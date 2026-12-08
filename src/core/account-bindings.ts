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

/**
 * One account identity's binding on a profile's record, with its own clock (D192 review, 2026-12-08):
 * the records sync last-write-wins as a whole, so each identity's binding carries the clock of the
 * bind that wrote it, and the newest one wins wherever it sits ({@link identityOwnerOf}). `bound:
 * false` is a tombstone: the identity left this profile (moved, or back to Everyone).
 */
export interface BoundIdentity {
  readonly identity: string;
  /** The clock of the bind (the profiles' hybrid clock; compared as strings). */
  readonly at: string;
  readonly bound: boolean;
}

function readEntry(entry: unknown): BoundIdentity | null {
  // A plain identity: the first D192 builds' form (no clock).
  if (typeof entry === 'string') {
    const identity = bindableIdentity(entry);
    return identity === null ? null : { identity, at: '', bound: true };
  }
  if (typeof entry !== 'object' || entry === null) return null;
  const value = entry as Record<string, unknown>;
  const identity = bindableIdentity(value['identity']);
  const at = typeof value['at'] === 'string' && value['at'].length <= 64 ? value['at'] : null;
  if (identity === null || at === null || typeof value['bound'] !== 'boolean') return null;
  return { identity, at, bound: value['bound'] };
}

/** The newer of two entries of one identity (a later clock; the same clock: bound over a tombstone). */
function newer(a: BoundIdentity, b: BoundIdentity): BoundIdentity {
  if (a.at !== b.at) return a.at > b.at ? a : b;
  return a.bound || !b.bound ? a : b;
}

/** Cuts a list to {@link MAX_BOUND_IDENTITIES}: the bound ones first, then the newest tombstones; sorted by identity. */
function capped(entries: readonly BoundIdentity[]): BoundIdentity[] | null {
  const ranked = [...entries].sort((a, b) => (a.bound !== b.bound ? (a.bound ? -1 : 1) : a.at > b.at ? -1 : a.at < b.at ? 1 : 0));
  const out = ranked.slice(0, MAX_BOUND_IDENTITIES);
  return out.length > 0 ? out.sort((a, b) => (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0)) : null;
}

/** A profile's bound identities as stored / sent (`null`: none); malformed entries are dropped, one entry per identity (the newest). */
export function readBoundIdentities(value: unknown): BoundIdentity[] | null {
  if (!Array.isArray(value)) return null;
  const byIdentity = new Map<string, BoundIdentity>();
  for (const raw of value.slice(0, MAX_BOUND_IDENTITIES * 4)) {
    const entry = readEntry(raw);
    if (!entry) continue;
    const before = byIdentity.get(entry.identity);
    byIdentity.set(entry.identity, before ? newer(before, entry) : entry);
  }
  return capped([...byIdentity.values()]);
}

/**
 * Two copies of one profile's list merged entry by entry (the newer entry of each identity wins), so
 * an unrelated edit of the record on another computer never brings an old binding back.
 */
export function mergeBoundIdentities(a: readonly BoundIdentity[] | null | undefined, b: readonly BoundIdentity[] | null | undefined): BoundIdentity[] | null {
  return readBoundIdentities([...(a ?? []), ...(b ?? [])]);
}

/** Whether two lists hold the same entries. */
export function sameBoundIdentities(a: readonly BoundIdentity[] | null | undefined, b: readonly BoundIdentity[] | null | undefined): boolean {
  return JSON.stringify(readBoundIdentities(a ?? []) ?? []) === JSON.stringify(readBoundIdentities(b ?? []) ?? []);
}

/** The identities a list binds (its tombstones left out). */
export function boundIdentities(list: readonly BoundIdentity[] | null | undefined): string[] {
  return (list ?? []).filter((entry) => entry.bound).map((entry) => entry.identity);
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

/** One profile as the owner lookup reads it. */
export interface BindingProfile {
  readonly id: string;
  /** Its bound identities with their clocks (`null`: none). */
  readonly accounts: readonly BoundIdentity[] | null;
  /** `false`: a removed profile (its newest entry still counts: the identity is then Everyone's). Absent = live. */
  readonly live?: boolean;
}

/**
 * The profile identity `identity` is bound to: the newest entry for it across the profiles wins (the
 * same clock: a bound entry, then a live profile, then the smaller id), so two computers that bound
 * it at once end with the same owner. `null`: Everyone (a tombstone newest, or the newest on a
 * removed profile); `undefined`: no profile has an entry for it.
 */
export function identityOwnerOf(profiles: readonly BindingProfile[], identity: string): string | null | undefined {
  let best: { readonly profile: BindingProfile; readonly entry: BoundIdentity } | null = null;
  for (const profile of profiles) {
    const entry = profile.accounts?.find((candidate) => candidate.identity === identity);
    if (!entry) continue;
    if (best === null) {
      best = { profile, entry };
      continue;
    }
    const a = best.entry;
    const liveNow = profile.live !== false;
    const liveBest = best.profile.live !== false;
    const later = entry.at !== a.at ? entry.at > a.at : entry.bound !== a.bound ? entry.bound : liveNow !== liveBest ? liveNow : profile.id < best.profile.id;
    if (later) best = { profile, entry };
  }
  if (best === null) return undefined;
  return best.entry.bound && best.profile.live !== false ? best.profile.id : null;
}

/**
 * The profile an account is bound to (`null`: Everyone). By identity first (the synced binding,
 * {@link identityOwnerOf}); else this computer's own binding of the account id (`liveOf` maps a
 * merged-away profile to its live survivor; a deleted one, or one without a live survivor:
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
    const owner = identityOwnerOf(input.profiles, input.identity);
    if (owner !== undefined) return owner;
  }
  const local = input.local[input.accountId];
  if (local === undefined) return null;
  const live = input.liveOf ? input.liveOf(local) : local;
  return live !== null && input.profiles.some((profile) => profile.id === live && profile.live !== false) ? live : null;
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