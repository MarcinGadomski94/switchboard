import { EVERYONE_USER_PROFILE_ID, type ProfileScope } from '../../core/user-profiles.ts';
import { runInProfileScope } from './context.ts';

/**
 * D193 · starting an agent or a conversation for **Everyone** (`docs/profiles.md` → *Everyone*):
 * `POST /api/sessions` and `POST /api/chats` take `userProfileId: "everyone"` (the New-agent and
 * New-conversation forms' *Everyone* choice). Only that value may be named there: any other start
 * takes the request's profile, as before (D165). Absent / `null` = the request's profile.
 */
export type ShareChoice =
  | { readonly ok: true; readonly everyone: boolean; readonly body: unknown }
  | { readonly ok: false; readonly status: number; readonly body: { readonly error: string; readonly message: string; readonly errors?: ReadonlyArray<{ readonly field: string; readonly message: string }> } };

/** Reads a start's `userProfileId` and answers the body without it (the start's own validation never sees it). */
export function readShareChoice(body: unknown, scope: ProfileScope): ShareChoice {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || !('userProfileId' in body)) return { ok: true, everyone: false, body };
  const { userProfileId: raw, ...rest } = body as Record<string, unknown>;
  if (raw === undefined || raw === null) return { ok: true, everyone: false, body: rest };
  if (raw !== EVERYONE_USER_PROFILE_ID) {
    const message = 'userProfileId may only be "everyone" (an agent every profile shares); leave it out to start in your own profile';
    return { ok: false, status: 422, body: { error: 'invalid', message, errors: [{ field: 'userProfileId', message }] } };
  }
  // A browser in no profile (it must choose one first) starts nothing, not even for Everyone.
  if (scope === null) return { ok: false, status: 403, body: { error: 'no-profile', message: 'Choose a profile first.' } };
  return { ok: true, everyone: true, body: rest };
}

/**
 * Runs a start for Everyone: in the Everyone scope, so the new session takes it (its profile), its
 * account is one Everyone may use (an unbound one, D192), and only saved folders every profile can
 * use are offered (a folder bound to a profile is not, ASSUMED D193-folder).
 */
/** D193 review: a target's plan answer marked as keeping an Everyone agent Everyone's (an older target never marks it). */
export function withEveryone<T extends { readonly result: object }>(answer: T, everyone: boolean): T {
  // Tests only (`SWITCHBOARD_PEER_TEST_HOOKS=1` + `SWITCHBOARD_TEST_NO_EVERYONE=1`): this computer plans like one before D193.
  if (process.env['SWITCHBOARD_PEER_TEST_HOOKS'] === '1' && process.env['SWITCHBOARD_TEST_NO_EVERYONE'] === '1') return answer;
  return everyone ? { ...answer, result: { ...answer.result, everyone: true } } : answer;
}

/** D193 review: the refusal of an Everyone agent's or chat's move to a computer that would make it the mover's. */
export const OLDER_TARGET_MESSAGE = 'That computer’s Switchboard is older and would make this shared agent yours: only an admin can move it there. Update that computer first.';

export function startForChoice<T>(choice: { readonly everyone: boolean }, work: () => Promise<T>): Promise<T> {
  return choice.everyone ? runInProfileScope(EVERYONE_USER_PROFILE_ID, work) : work();
}
