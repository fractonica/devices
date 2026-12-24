// The record store's timeline (design feed-f1; src/records/store.ts `timeline`, `record_tags`): the filters a person
// picks from, any of several kinds and tags, page after page in the order of record_list; the tag index through every
// way a record is written; and that a filter that finds nothing in a large store costs next to nothing.

import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openStore, RECORDS_DB, type RecordStore } from '../src/records/store.ts';
import { testFx } from './records-util.ts';

const T = 1791460800;
let dir: string;
let store: RecordStore;
const open = async () => openStore(dir, { fx: await testFx() });
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fr-timeline-'));
  store = await open();
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const put = (id: string, kind: string, time: number, tags: string[] = [], more: Record<string, unknown> = {}) =>
  store.putRecord(store.local(), id, { kind, time, data: {}, created: T, updated: T + Math.random(), tags, ...more });
const ids = (p: Parameters<RecordStore['timeline']>[1]) => store.timeline(store.local(), p).records.map((r) => r.id);

/** The index's rows straight from the file. */
function rows(): string[] {
  const db = new Database(join(dir, RECORDS_DB), { readonly: true });
  try {
    return (db.prepare('SELECT tag, kind, time, record FROM record_tags ORDER BY tag, kind, time, record').all() as { tag: string; kind: string; time: number; record: string }[]).map((r) => `${r.tag} ${r.kind} ${r.time - T} ${r.record}`);
  } finally {
    db.close();
  }
}

describe('the timeline', () => {
  beforeEach(() => {
    put('e1', 'journal.entry', T + 10, ['walk'], { data: { markdown: 'Moon over the roof' } });
    put('e2', 'journal.entry', T + 40);
    put('p1', 'board.presence', T + 5, ['board:a']);
    put('v1', 'board.events', T + 20, ['board:a', 'cap:fr.button']);
    put('v2', 'board.events', T + 30, ['board:b', 'cap:fr.button']);
    put('r1', 'board.reading', T + 20, ['board:a', 'cap:fr.battery']);
    put('r2', 'board.reading', T + 20, ['board:b', 'cap:fr.battery']);
  });

  it('is record_list without a filter', () => {
    expect(ids({})).toEqual(store.listRecords(store.local()).records.map((r) => r.id));
    expect(ids({})).toEqual(['e2', 'v2', 'v1', 'r2', 'r1', 'e1', 'p1']);
  });

  it('any of several kinds, any of several tags, each list narrowing the other', () => {
    expect(ids({ kinds: ['journal.*'] })).toEqual(['e2', 'e1']);
    expect(ids({ kinds: ['journal.*', 'board.reading'] })).toEqual(['e2', 'r2', 'r1', 'e1']);
    expect(ids({ tags: [['board:a']] })).toEqual(['v1', 'r1', 'p1']);
    expect(ids({ tags: [['board:a', 'board:b']] })).toEqual(['v2', 'v1', 'r2', 'r1', 'p1']);
    expect(ids({ tags: [['cap:fr.battery', 'board:a']] })).toEqual(['v1', 'r2', 'r1', 'p1']); // a record with both is there once
    expect(ids({ tags: [['board:a'], ['cap:fr.battery', 'cap:fr.scale']] })).toEqual(['r1']);
    expect(ids({ kinds: ['board.events'], tags: [['board:a', 'board:b']] })).toEqual(['v2', 'v1']);
    expect(ids({ tags: [['board:c']] })).toEqual([]);
    expect(ids({ kinds: ['sensor.*'] })).toEqual([]);
  });

  it('since, until and words', () => {
    expect(ids({ since: T + 20, until: T + 30 })).toEqual(['v2', 'v1', 'r2', 'r1']);
    expect(ids({ tags: [['board:a']], since: T + 6 })).toEqual(['v1', 'r1']);
    expect(ids({ q: 'moon roof' })).toEqual(['e1']);
    expect(ids({ q: 'moon', tags: [['walk']] })).toEqual(['e1']);
    expect(ids({ q: 'moon', tags: [['board:a']] })).toEqual([]);
  });

  it('pages in order, nothing twice and nothing lost, also within one instant', () => {
    for (const filter of [{}, { kinds: ['board.*'] }, { tags: [['board:a', 'board:b']] }]) {
      const all = ids(filter);
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const page = store.timeline(store.local(), { ...filter, limit: 2, cursor });
        seen.push(...page.records.map((r) => r.id));
        if (!page.more) {
          break;
        }
        cursor = page.cursor!;
        expect(store.cursorTime(cursor)).toBe(page.records.at(-1)!.time);
      }
      expect(seen).toEqual(all);
    }
  });

  it('names the tags there are', () => {
    expect(store.tagsFrom(store.local(), 'board:')).toEqual(['a', 'b']);
    expect(store.tagsFrom(store.local(), 'cap:')).toEqual(['fr.battery', 'fr.button']);
    expect(store.tagsFrom(store.local(), 'x:')).toEqual([]);
  });
});

describe('the tag index', () => {
  it('follows an edit, a deletion and a record that comes back', () => {
    put('a', 'bench.note', T, ['x', 'y', 'x']);
    expect(rows()).toEqual(['x bench.note 0 a', 'y bench.note 0 a']);
    put('a', 'bench.note', T + 1, ['y', 'z'], { updated: T + 2 });
    expect(rows()).toEqual(['y bench.note 1 a', 'z bench.note 1 a']);
    store.deleteRecord(store.local(), 'a');
    expect(rows()).toEqual([]);
    put('a', 'bench.note', T, ['x'], { updated: store.clock() + 5 });
    expect(rows()).toEqual(['x bench.note 0 a']);
    store.mergeRecord({ id: 'm', kind: 'journal.entry', time: T, end: null, zone: null, data: {}, text: null, tags: ['q'], blobs: [], created: T, updated: T, deleted: false }, { source: 'c_x', editor: 'c_x' });
    expect(rows()).toContain('q journal.entry 0 m');
  });

  it('is made once for a store from before it', async () => {
    put('a', 'bench.note', T, ['x']);
    put('b', 'bench.note', T, ['x']);
    store.deleteRecord(store.local(), 'b');
    store.close();
    const db = new Database(join(dir, RECORDS_DB));
    db.exec("DROP TRIGGER record_tags_new; DROP TRIGGER record_tags_gone; DROP TRIGGER record_tags_changed; DROP TABLE record_tags; DROP INDEX records_kind_time; DELETE FROM meta WHERE key = 'tags_indexed'");
    db.close();
    store = await open();
    expect(rows()).toEqual(['x bench.note 0 a']);
    expect(ids({ tags: [['x']] })).toEqual(['a']);
  });

  it('a filter that finds little or nothing in a large store reads little', async () => {
    store.close();
    const db = new Database(join(dir, RECORDS_DB));
    const row = db.prepare(`INSERT INTO records (id, kind, time, data, tags, blobs, created, updated, deleted, source, editor, rev, search, chash) VALUES (?, 'board.reading', ?, '{}', ?, '[]', 0, 0, 0, 'c_local', 'c_local', ?, '', '')`);
    db.transaction(() => {
      for (let i = 0; i < 20_000; i++) {
        row.run(`r${i}`, T + i, `["board:b${i % 7}","cap:fr.battery"]`, i + 1);
      }
      row.run('rare', T, '["board:rare","cap:fr.scale"]', 20_001);
    })();
    // The plan, not the time: a loaded machine is slow at anything. Every read is a search of an index, none a scan or a sort.
    const plan = (sql: string, ...args: unknown[]) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((r) => r.detail).join('; ');
    expect(plan("SELECT t.record id, t.time FROM record_tags t WHERE t.tag = ? AND t.kind = ? AND (t.time, t.record) < (?, ?) ORDER BY t.time DESC, t.record DESC LIMIT 51", 'x', 'y', 1, 'z')).toMatch(/^SEARCH t USING PRIMARY KEY \(tag=\? AND kind=\?/);
    const byKind = plan("SELECT r.id, r.time FROM records r WHERE r.deleted = 0 AND r.kind = ? ORDER BY r.time DESC, r.id DESC LIMIT 51", 'y');
    expect(byKind).toMatch(/^SEARCH r USING (COVERING )?INDEX records_kind_time/);
    expect(byKind).not.toContain('TEMP B-TREE');
    db.close();
    store = await open();
    const best = (p: Parameters<RecordStore['timeline']>[1]) => {
      let ms = Infinity;
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        store.timeline(store.local(), p);
        ms = Math.min(ms, performance.now() - t0);
      }
      return ms;
    };
    expect(ids({ tags: [['board:rare']] })).toEqual(['rare']);
    for (const p of [{ tags: [['board:none']] }, { tags: [['board:rare'], ['cap:fr.scale']] }, { kinds: ['journal.*'] }, { tags: [['board:b1']], limit: 50 }]) {
      expect(best(p), JSON.stringify(p)).toBeLessThan(25);
    }
  }, 60_000);
});
