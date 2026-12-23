import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, transaction } from '../../../src/server/db/database.ts';
import { openStore, type Store } from '../../../src/server/db/store.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';

/** D208 · what Switchboard reads again and again comes from memory or an index, not from whole payloads on disk. */
let dir: string;
let store: Store;

beforeEach(async () => {
  dir = await makeTempDir('disk-use');
  store = await openStore(path.join(dir, 'switchboard.db'));
});
afterEach(async () => {
  store.close();
  await removeTempDir(dir);
});

const names = async (filter = {}) => (await store.sessions.list(filter)).map((s) => s.name);
const make = (name: string) => store.sessions.create({ name, claudeSessionId: `${name}-1111`.padEnd(36, '0') });

describe('D208 · the sessions list in memory', () => {
  it('reads a session again only when it was written, however it was written', async () => {
    const a = await make('a');
    await make('b');
    const first = await store.sessions.list();
    const second = await store.sessions.list();
    expect(second.map((s) => s.name).sort()).toEqual(['a', 'b']);
    expect(second[0]).toBe(first[0]);

    await store.sessions.update(a.id, { title: 'Renamed' });
    expect((await store.sessions.list()).find((s) => s.id === a.id)?.title).toBe('Renamed');
    // SQL that does not go through the repository.
    store.db.prepare("UPDATE sessions SET title = 'By SQL' WHERE id = ?").run(a.id);
    expect((await store.sessions.list()).find((s) => s.id === a.id)?.title).toBe('By SQL');

    await make('c');
    await store.sessions.delete(a.id);
    expect((await names()).sort()).toEqual(['b', 'c']);
  });

  it('keeps the filters and the order (newest first, then id)', async () => {
    const a = await make('a');
    await make('b');
    await store.sessions.update(a.id, { closedAt: '2026-12-24T10:00:00.000Z', status: 'done' });
    expect(await names({ closed: true })).toEqual(['a']);
    expect(await names({ closed: false })).toEqual(['b']);
    expect(await names({ statuses: ['done'], closed: true, hooked: false })).toEqual(['a']);
    expect(await names({ statuses: [] })).toEqual([]);
    const sql = store.db.prepare('SELECT name FROM sessions ORDER BY created_at DESC, id').all().map((r) => r['name']);
    expect(await names()).toEqual(sql);
  });

  it('a write that is rolled back, and one by another connection', async () => {
    const a = await make('a');
    await store.sessions.list();
    expect(() =>
      transaction(store.db, () => {
        store.db.prepare("UPDATE sessions SET title = 'Never' WHERE id = ?").run(a.id);
        void store.sessions.list();
        throw new Error('no');
      }),
    ).toThrow('no');
    expect((await store.sessions.list())[0]?.title).toBeNull();
    const other = await openDatabase(path.join(dir, 'switchboard.db'));
    other.prepare("UPDATE sessions SET title = 'Elsewhere' WHERE id = ?").run(a.id);
    other.close();
    expect((await store.sessions.list())[0]?.title).toBe('Elsewhere');
  });
});

describe('D208 · event lookups use an index', () => {
  it.each([
    ['the newest user message', "SELECT id FROM events WHERE session_id = ? AND json_extract(payload, '$.type') = 'user' ORDER BY id DESC LIMIT 1", 'events_user'],
    ['the number of user messages', "SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND id <= 9 AND json_extract(payload, '$.type') = 'user'", 'events_user'],
    ['the edit calls', "SELECT id FROM events WHERE id > 5 AND session_id = ? AND json_extract(payload, '$.type') = 'tool' AND json_extract(payload, '$.name') IN ('Edit', 'Write') ORDER BY id", 'events_tool_name'],
  ])('%s', (_what, sql, index) => {
    expect(store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('s').map((r) => r['detail']).join(' ')).toContain(index);
  });
});
