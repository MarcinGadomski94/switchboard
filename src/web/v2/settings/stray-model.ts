import { ApiError } from '../../api/client.ts';
import { STRAY_WORDS as W } from '../glossary.ts';

/** D191 follow-up 2026-12-01: the computer the card is on, from `?machine=<id>` (a paired computer's notice's Review); `null` = this one. */
export function strayMachineOf(search: string): string | null {
  return new URLSearchParams(search).get('machine') || null;
}

/** A failure said plainly: a paired computer without the route (older than this fix) says so. */
export function strayFailure(error: unknown, machineName: string | null): string {
  if (machineName && error instanceof ApiError && (error.status === 404 || error.status === 403)) return W.olderComputer(machineName);
  return error instanceof Error ? error.message : 'It did not work.';
}