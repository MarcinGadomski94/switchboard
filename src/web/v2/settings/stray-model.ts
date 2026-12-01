import { ApiError } from '../../api/client.ts';
import { STRAY_WORDS as W } from '../glossary.ts';

/** D191 follow-up 2026-12-01: the computer the card is on, from `?machine=<id>` (a paired computer's notice's Review); `null` = this one. */
export function strayMachineOf(search: string): string | null {
  return new URLSearchParams(search).get('machine') || null;
}

/**
 * A failure said plainly. A paired computer older than this fix refuses the route (403 `peer-forbidden`)
 * or has none (Fastify's own 404, no error code of ours): it says that computer runs an older Switchboard.
 * Every other answer keeps the server's message (restore's 404 `not-found`, the proxy's "no paired
 * machine" 404 `not-found`, a profile's 403 `not-allowed-here`, a 409 `busy`).
 */
export function strayFailure(error: unknown, machineName: string | null): string {
  if (machineName && error instanceof ApiError) {
    const code = typeof error.body === 'object' && error.body !== null ? (error.body as { error?: unknown }).error : undefined;
    if (error.status === 403 && code === 'peer-forbidden') return W.olderComputer(machineName);
    if (error.status === 404 && !STRAY_KNOWN_CODES.has(String(code))) return W.olderComputer(machineName);
  }
  return error instanceof Error ? error.message : 'It did not work.';
}

/** The 404 error codes Switchboard itself answers on these routes (anything else is a missing route). */
const STRAY_KNOWN_CODES: ReadonlySet<string> = new Set(['not-found']);