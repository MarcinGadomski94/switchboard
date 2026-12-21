import { useSyncExternalStore } from 'react';
import { OPEN_KEY, addOpen, parseOpen } from './open-model.ts';

/** D201 · this browser's Open list, live (`open-model.ts`); other tabs follow through the `storage` event. */

const EMPTY: readonly string[] = [];
let current: readonly string[] | null = null;
const listeners = new Set<() => void>();

function read(): readonly string[] {
  try {
    return parseOpen(window.localStorage.getItem(OPEN_KEY));
  } catch {
    return EMPTY;
  }
}

function snapshot(): readonly string[] {
  current ??= read();
  return current;
}

function publish(next: readonly string[]): void {
  if (next === current) return;
  current = next;
  try {
    window.localStorage.setItem(OPEN_KEY, JSON.stringify(next));
  } catch {
    // No storage: the list lasts until the page closes.
  }
  for (const listener of [...listeners]) listener();
}

function onStorage(event: StorageEvent): void {
  if (event.key !== OPEN_KEY && event.key !== null) return;
  current = read();
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

/** The agent's page was opened here. */
export function markOpen(sessionId: string): void {
  publish(addOpen(snapshot(), sessionId));
}

/** Takes one off the list (its ×). */
export function removeOpen(sessionId: string): void {
  publish(snapshot().filter((id) => id !== sessionId));
}

/** Empties the list (the section's ⋯ › Clear list). */
export function clearOpen(): void {
  publish(EMPTY);
}

/** The ids, in the order they were opened, live. */
export function useOpenIds(): readonly string[] {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}
