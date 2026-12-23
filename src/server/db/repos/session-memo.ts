import type { DatabaseSync } from 'node:sqlite';

type Row = { readonly id: string; readonly createdAt: string };

function newestFirst<R extends Row>(rows: R[]): R[] {
  return rows.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1));
}

/**
 * D208 · every row of `sessions` in memory, newest first. Listing them read and sorted whole rows (the closed
 * sessions' task texts too: 8 MB on a long-lived install) through a temp file, many times a second. Only the rows
 * written since the last list are read again: temp triggers name them, so a write counts however it was made on this
 * connection; a write by another connection (`data_version`) reads all of them again.
 */
export class SessionMemo<R extends Row> {
  readonly #db: DatabaseSync;
  readonly #all: () => R[];
  readonly #one: (id: string) => R | null;
  readonly #changed = new Set<string>();
  #rows: Map<string, R> | null = null;
  #sorted: readonly R[] = [];
  #version = -1;

  constructor(db: DatabaseSync, all: () => R[], one: (id: string) => R | null) {
    this.#db = db;
    this.#all = all;
    this.#one = one;
    db.function('sb_session_changed', (id) => {
      this.#changed.add(String(id));
      return null;
    });
    for (const [verb, row] of [['INSERT', 'NEW'], ['UPDATE', 'NEW'], ['DELETE', 'OLD']] as const) {
      db.exec(`DROP TRIGGER IF EXISTS temp.sb_session_${verb}; CREATE TEMP TRIGGER sb_session_${verb} AFTER ${verb} ON main.sessions BEGIN SELECT sb_session_changed(${row}.id); END`);
    }
  }

  /** The rows; the same objects until they change (callers do not write into records). */
  list(): readonly R[] {
    // Inside a transaction a row may still be rolled back: nothing is remembered from there.
    if (this.#db.isTransaction) return newestFirst(this.#all());
    const version = Number(this.#db.prepare('PRAGMA data_version').get()?.['data_version']);
    if (this.#rows === null || version !== this.#version) {
      this.#rows = new Map(this.#all().map((row) => [row.id, row]));
    } else if (this.#changed.size === 0) {
      return this.#sorted;
    } else {
      for (const id of this.#changed) {
        const row = this.#one(id);
        if (row) this.#rows.set(id, row);
        else this.#rows.delete(id);
      }
    }
    this.#version = version;
    this.#changed.clear();
    this.#sorted = newestFirst([...this.#rows.values()]);
    return this.#sorted;
  }
}
