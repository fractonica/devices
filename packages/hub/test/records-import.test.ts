// record_import (design unify-u1 D13, spec 12 §12.10): the journal hub's data folder into the record store. The
// fixture is a folder as that hub leaves it (hub.sqlite with its schema, in WAL mode, and blobs/aa/<sha256>), built
// here with the same canonical form; the folder must come out of every import byte for byte as it went in.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { importJournal, type ImportInput, type ImportReport } from '../src/records/import.ts';
import { contentHash, embeddingInput, normalizeRecord } from '../src/records/record.ts';
import { sha256, vectorBytes } from '../src/records/util.ts';
import { closeTestHubs, fakeEmbed, fakeWorker, pairClient, rec, sha, type TestHub, testHub, unb64, until } from './records-util.ts';

// The journal hub's schema (fractonica/clock hub/lib/hub.js), as its data folders hold it.
const JOURNAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, platform TEXT, device TEXT,
  scopes TEXT NOT NULL, kinds TEXT NOT NULL, token_hash TEXT UNIQUE, created REAL NOT NULL, last_seen REAL,
  revoked REAL);
CREATE TABLE IF NOT EXISTS pairings (
  code_hash TEXT PRIMARY KEY, name TEXT, kind TEXT, scopes TEXT NOT NULL, kinds TEXT NOT NULL,
  created REAL NOT NULL, expires REAL NOT NULL, setup INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, time REAL NOT NULL, end_time REAL, zone TEXT, data TEXT NOT NULL,
  text TEXT, tags TEXT NOT NULL, blobs TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL,
  deleted INTEGER NOT NULL, source TEXT NOT NULL, editor TEXT NOT NULL, rev INTEGER NOT NULL UNIQUE, fx TEXT,
  search TEXT NOT NULL, chash TEXT NOT NULL, esig TEXT);
CREATE INDEX IF NOT EXISTS records_time ON records (deleted, time DESC, id DESC);
CREATE INDEX IF NOT EXISTS records_kind ON records (kind);
CREATE INDEX IF NOT EXISTS records_source ON records (source);
CREATE TABLE IF NOT EXISTS record_blobs (record TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (record, hash));
CREATE INDEX IF NOT EXISTS record_blobs_hash ON record_blobs (hash);
CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, type TEXT, size INTEGER NOT NULL, created REAL NOT NULL, seen REAL NOT NULL);
CREATE TABLE IF NOT EXISTS vectors (vrev INTEGER PRIMARY KEY, record TEXT NOT NULL, part TEXT, vec BLOB);
CREATE INDEX IF NOT EXISTS vectors_record ON vectors (record);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, record TEXT NOT NULL UNIQUE, esig TEXT, state TEXT NOT NULL, attempts INTEGER NOT NULL,
  lease_until REAL, leased_by TEXT, error TEXT, queued REAL NOT NULL);
`;

const JOURNAL_ID = 'h_01JZ8Q4T5V6W7X8Y9Z0A1B2C3D';
const PHONE_TOKEN = 'fxh_the-phone-token-of-the-journal-hub';
const OLD_TOKEN = 'fxh_a-revoked-token';
const T0 = 1791460800;

const PHOTO = Buffer.from('the bytes of a photo');
const AUDIO = Buffer.from('the bytes of a voice note, a little longer');
const LOST = Buffer.from('bytes the folder no longer has');
const ORPHAN = Buffer.from('a file no record names');

interface Journal {
  dir: string;
  /** Every file of the folder with its size, mtime and SHA-256: what an import must leave as it is. */
  snapshot(): Record<string, string>;
}

const temps: string[] = [];
afterEach(async () => {
  await closeTestHubs();
  for (const d of temps.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const p = join(rel, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else {
        const st = statSync(join(dir, p));
        out[p] = `${st.size} ${st.mtimeMs} ${createHash('sha256').update(readFileSync(join(dir, p))).digest('hex')}`;
      }
    }
  };
  walk('');
  return out;
}

/** A journal hub's data folder: 6 records (one deleted), 3 clients (one revoked), 4 blob rows (one file gone), vectors. */
function journal(opts: { checkpoint?: boolean } = {}): Journal {
  const dir = mkdtempSync(join(tmpdir(), 'fr-journal-'));
  temps.push(dir);
  const db = new Database(join(dir, 'hub.sqlite'));
  db.pragma('journal_mode = WAL');
  db.exec(JOURNAL_SCHEMA);
  const meta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries({ hub_id: JOURNAL_ID, fx_version: '2', model: 'test/journal-model', dim: '768', vrev: '4' })) {
    meta.run(k, v);
  }
  const client = db.prepare('INSERT INTO clients (id, name, kind, platform, device, scopes, kinds, token_hash, created, last_seen, revoked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  client.run('c_phone', 'iPhone', 'device', 'iOS 26.1', 'DEV-1', '["read","write","search"]', '["*"]', sha256(PHONE_TOKEN), T0 - 1000, T0 + 50, null);
  client.run('c_old', 'Old Mac', 'device', null, null, '["read","write"]', '["*"]', sha256(OLD_TOKEN), T0 - 2000, T0 - 1500, T0 - 1400);
  client.run('c_gpu', 'GPU box', 'worker', null, null, '["worker"]', '["*"]', sha256('fxh_worker'), T0 - 900, T0 + 60, null);

  const blob = db.prepare('INSERT INTO blobs (hash, type, size, created, seen) VALUES (?, ?, ?, ?, ?)');
  for (const [bytes, type, onDisk] of [
    [PHOTO, 'image/jpeg', true],
    [AUDIO, 'audio/mp4', true],
    [LOST, 'image/jpeg', false],
    [ORPHAN, 'text/plain', true],
  ] as [Buffer, string, boolean][]) {
    const hash = sha(bytes);
    blob.run(hash, type, bytes.length, T0, T0);
    if (onDisk) {
      mkdirSync(join(dir, 'blobs', hash.slice(0, 2)), { recursive: true });
      writeFileSync(join(dir, 'blobs', hash.slice(0, 2), hash), bytes);
    }
  }
  mkdirSync(join(dir, 'blobs', 'tmp'), { recursive: true });
  mkdirSync(join(dir, 'thumbs'), { recursive: true });

  const put = db.prepare(
    `INSERT INTO records (id, kind, time, end_time, zone, data, text, tags, blobs, created, updated, deleted, source, editor, rev, fx, search, chash, esig)
     VALUES (@id, @kind, @time, @end, @zone, @data, @text, @tags, @blobs, @created, @updated, @deleted, @source, @editor, @rev, @fx, @search, @chash, @esig)`,
  );
  const ref = db.prepare('INSERT INTO record_blobs (record, hash) VALUES (?, ?)');
  const sigs = new Map<string, string | null>();
  const write = (id: string, rev: number, body: Record<string, unknown>, who: { source: string; editor?: string }) => {
    const r = normalizeRecord(id, body);
    sigs.set(id, r.deleted ? null : (embeddingInput(r)?.sig ?? null));
    put.run({
      id,
      kind: r.kind,
      time: r.time,
      end: r.end,
      zone: r.zone,
      data: JSON.stringify(r.data),
      text: r.text,
      tags: JSON.stringify(r.tags),
      blobs: JSON.stringify(r.blobs),
      created: r.created,
      updated: r.updated,
      deleted: r.deleted ? 1 : 0,
      source: who.source,
      editor: who.editor ?? who.source,
      rev,
      // As the journal hub's older temporal reading stored it.
      fx: JSON.stringify({ stamp: 'α#6 β#4 γ#9 δ#3 ε#5 34η 29ι', clock: '34η 29ι 21λ', pentad: null }),
      search: 'not used by the import',
      chash: contentHash(r),
      esig: r.deleted ? null : (embeddingInput(r)?.sig ?? null),
    });
    for (const b of r.deleted ? [] : r.blobs) {
      ref.run(id, b.hash);
    }
  };
  // Change numbers with gaps, as a store that saw edits has them.
  write('e1', 3, rec({ time: T0 + 0.25, zone: 'Europe/Kyiv', tags: ['walk', 'sky:full-moon'], data: { emoji: '🌙', title: 'Night walk', markdown: 'Saw the moon rise' }, blobs: [{ hash: sha(PHOTO), type: 'image/jpeg', size: PHOTO.length, role: 'photo', width: 4, height: 3 }, { hash: sha(AUDIO), type: 'audio/mp4', size: AUDIO.length, role: 'audio', duration: 2.5 }] }), { source: 'c_phone' });
  write('e2', 5, rec({ time: T0 + 100, data: { emoji: '☕', title: 'Café Noir', markdown: 'Crème brûlée and an espresso' } }), { source: 'c_phone', editor: 'c_old' });
  write('gone', 6, { kind: 'journal.entry', time: T0 + 200, created: T0 + 200, updated: T0 + 300, deleted: true }, { source: 'c_old' });
  write('d1', 7, { kind: 'journal.date', time: T0 + 86400, created: T0, updated: T0, data: { title: 'A birthday' } }, { source: 'c_phone' });
  write('miss', 8, rec({ time: T0 + 400, data: { markdown: 'its photo is gone from the folder' }, blobs: [{ hash: sha(LOST), type: 'image/jpeg', size: LOST.length, role: 'photo' }] }), { source: 'c_phone' });
  write('dispatch.calls.a', 9, { kind: 'dispatch.calls', time: T0, created: T0, updated: T0 + 5, data: { enabled: true, calls: [] } }, { source: 'c_phone' });

  const vec = db.prepare('INSERT INTO vectors (vrev, record, part, vec) VALUES (?, ?, ?, ?)');
  vec.run(1, 'e1', 'record', vectorBytes(fakeEmbed('title: 🌙 Night walk | text: Saw the moon rise')));
  vec.run(2, 'e1', `blob:${sha(PHOTO)}`, vectorBytes(fakeEmbed('photo of the moon')));
  vec.run(3, 'gone', null, null); // a forget entry
  vec.run(4, 'e2', 'record', vectorBytes(fakeEmbed('title: ☕ Café Noir | text: Crème brûlée and an espresso')));
  const job = db.prepare('INSERT INTO jobs (id, record, esig, state, attempts, lease_until, leased_by, error, queued) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  job.run('j_leased', 'miss', sigs.get('miss'), 'leased', 1, T0 + 9999, 'c_gpu', null, T0);
  job.run('j_parked', 'd1', sigs.get('d1'), 'parked', 3, null, null, 'cannot decode', T0);
  if (opts.checkpoint) {
    db.pragma('wal_checkpoint(TRUNCATE)');
  }
  // Closing checkpoints and removes the -wal (a journal hub that was shut down); `checkpoint: false` keeps one by
  // leaving a second connection open while the first closes.
  if (opts.checkpoint === false) {
    const hold = new Database(join(dir, 'hub.sqlite'));
    hold.prepare('SELECT count(*) FROM records').get();
    db.prepare("INSERT INTO meta (key, value) VALUES ('written_late', 'in the wal')").run();
    cleanup.push(() => hold.close());
  } else {
    db.close();
  }
  return { dir, snapshot: () => snapshot(dir) };
}
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) {
    c();
  }
});

async function run(h: TestHub, input: ImportInput): Promise<ImportReport & { stages: string[] }> {
  const stages: string[] = [];
  const report = await importJournal(h.store, h.blobs, input, { stage: (s) => stages.push(s), progress: () => undefined });
  return { ...report, stages };
}

describe('record_import: into an empty store (an identity import)', () => {
  it('the store becomes the journal hub: its id, change numbers, clients and tokens, files, vectors', async () => {
    const j = journal();
    const before = j.snapshot();
    const h = await testHub();
    const own = h.store.identity().id;
    expect(own).not.toBe(JOURNAL_ID);

    const r = await run(h, { from: j.dir });
    expect(r).toMatchObject({
      mode: 'identity',
      dry_run: false,
      records: { read: 6, written: 6, kept: 0 },
      blobs: { read: 4, copied: 3, present: 0, missing: 1, bytes: PHOTO.length + AUDIO.length + ORPHAN.length },
      clients: { read: 3, written: 3 },
      vectors: 3,
      rev: 9,
    });
    expect(r.stages).toEqual(['copy_database', 'files', 'records']);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^1 files the journal lists are not in the folder/);
    expect(j.snapshot()).toEqual(before); // the folder is as it was
    expect(readdirSync(h.dir).filter((n) => n.startsWith('import-'))).toEqual([]); // the copy is gone

    // The identity and the feed positions are the journal's: a paired app goes on from its cursor.
    expect(h.store.identity().id).toBe(JOURNAL_ID);
    expect((await h.api().get('/v1')).body.hub.id).toBe(JOURNAL_ID);
    expect(h.store.getMeta('imported_from')).toBe(JOURNAL_ID);
    const phone = h.api(PHONE_TOKEN);
    expect((await phone.get('/v1/me')).body).toMatchObject({ id: 'c_phone', name: 'iPhone', scopes: ['read', 'write', 'search'] });
    expect((await h.api(OLD_TOKEN).get('/v1/me')).status).toBe(401); // revoked there, revoked here
    const feed = await phone.get('/v1/changes?after=0');
    expect(feed.body.changes.map((c: { id: string; rev: number }) => [c.id, c.rev])).toEqual([['e1', 3], ['e2', 5], ['gone', 6], ['d1', 7], ['miss', 8], ['dispatch.calls.a', 9]]);
    expect(feed.body.cursor).toBe(9);
    expect((await phone.get('/v1/changes?after=7')).body.changes.map((c: { id: string }) => c.id)).toEqual(['miss', 'dispatch.calls.a']);

    // Records as they were written, with this hub's temporal reading.
    const e1 = (await phone.get('/v1/records/e1')).body;
    expect(e1).toMatchObject({ kind: 'journal.entry', time: T0 + 0.25, zone: 'Europe/Kyiv', tags: ['walk', 'sky:full-moon'], source: 'c_phone', editor: 'c_phone', rev: 3, deleted: false });
    expect(e1.blobs.map((b: { role: string }) => b.role)).toEqual(['photo', 'audio']);
    expect(e1.fx).toEqual({ stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι', clock: '34η 29ι 8λ', pentad: { index: 1, name: 'Pentad II', short: '⬠II', helion: 2 }, helion: { number: 34, name: 'Jesse' } });
    expect((await phone.get('/v1/records/e2')).body).toMatchObject({ source: 'c_phone', editor: 'c_old' });
    expect((await phone.get('/v1/records/gone')).body).toMatchObject({ deleted: true, data: {}, rev: 6 });
    expect((await phone.get('/v1/records')).body.records.map((x: { id: string }) => x.id)).toEqual(['d1', 'miss', 'e2', 'e1', 'dispatch.calls.a']);
    expect((await phone.get('/v1/records?q=cafe')).body.records.map((x: { id: string }) => x.id)).toEqual(['e2']); // search text made again
    // An identical retry of a stored record is still "no change": the content hash came over.
    const again = await phone.put('/v1/records/e2', rec({ time: T0 + 100, data: { emoji: '☕', title: 'Café Noir', markdown: 'Crème brûlée and an espresso' } }));
    expect([again.status, again.body.rev]).toEqual([200, 5]);

    // Files: served to the clients that read their records; the lost one is asked for again.
    const photo = await phone.get(`/v1/blobs/${sha(PHOTO)}`);
    expect([photo.status, photo.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect(photo.body).toEqual(PHOTO);
    expect((await phone.post('/v1/blobs/check', { hashes: [sha(PHOTO), sha(AUDIO), sha(LOST)] })).body).toEqual({ missing: [sha(LOST)] });
    expect((await phone.get(`/v1/blobs/${sha(LOST)}`)).status).toBe(404);
    // The file no record names keeps its grace period from the import, then goes.
    expect(h.blobs.exists(sha(ORPHAN))).toBe(true);
    h.gc();
    expect(h.blobs.exists(sha(ORPHAN))).toBe(true);
    h.clock.shift += 24 * 3600 + 1;
    h.gc();
    expect(h.blobs.exists(sha(ORPHAN))).toBe(false);
    expect(h.blobs.exists(sha(PHOTO))).toBe(true);
    h.clock.shift -= 24 * 3600 + 1;

    // Vectors and their feed numbers, the model, the jobs (a lease does not come over).
    const admin = h.admin;
    const vectors = await admin.get('/v1/vectors?dim=768');
    expect(vectors.body.model).toBe('test/journal-model');
    expect(vectors.body.vectors.map((v: { vrev: number; record: string; part: string | null }) => [v.vrev, v.record, v.part])).toEqual([[1, 'e1', 'record'], [2, 'e1', `blob:${sha(PHOTO)}`], [3, 'gone', null], [4, 'e2', 'record']]);
    expect(vectors.body.cursor).toBe(4);
    const first = unb64(vectors.body.vectors[0].vector);
    expect(first).toHaveLength(768);
    expect(Math.abs(first[7] - fakeEmbed('title: 🌙 Night walk | text: Saw the moon rise')[7])).toBeLessThan(1e-7);
    const st = (await admin.get('/v1/worker')).body;
    expect(st.queue).toMatchObject({ queued: 1, parked: 1 });
    expect(st.parked[0]).toMatchObject({ record: 'd1', error: 'cannot decode' });
    // Semantic search works on the imported vectors once a worker of the same model answers the query.
    const w = h.api('fxh_worker');
    const worker = fakeWorker(w, { model: 'test/journal-model' });
    try {
      const sem = (await until(async () => {
        const s = await admin.post('/v1/search', { query: 'night walk moon rise', mode: 'semantic', limit: 1 });
        return s.status === 200 ? s : null;
      }))!;
      expect(sem.body.results[0].record.id).toBe('e1');
      // The same model: nothing was embedded again but the one queued job.
      await until(async () => (await admin.get('/v1/worker')).body.queue.queued === 0);
      expect((await admin.get('/v1/vectors?after=4')).body.vectors.map((v: { record: string; part: string }) => [v.record, v.part])).toEqual([['miss', 'record'], ['miss', `blob:${sha(LOST)}`]]);
    } finally {
      await worker.stop();
    }

    // The store's own ids go on after the journal's.
    const next = await phone.put('/v1/records/new-here', rec());
    expect([next.status, next.body.rev]).toEqual([201, 10]);
  });

  it('a second import of the same folder needs --merge, and then changes nothing', async () => {
    const j = journal();
    const h = await testHub();
    await run(h, { from: j.dir });
    await expect(run(h, { from: j.dir })).rejects.toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'store_not_empty', records: 6 } });
    const rev = h.store.maxRev();
    const again = await run(h, { from: j.dir, merge: true });
    expect(again).toMatchObject({ mode: 'merge', records: { read: 6, written: 0, kept: 6 }, blobs: { copied: 0, present: 3, missing: 1 }, clients: { read: 3, written: 0 }, vectors: 0 });
    expect(h.store.maxRev()).toBe(rev);
    expect(h.store.identity().id).toBe(JOURNAL_ID);
  });

  it('dry_run reads everything and writes nothing', async () => {
    const j = journal();
    const before = j.snapshot();
    const h = await testHub();
    const id = h.store.identity().id;
    const r = await run(h, { from: j.dir, dry_run: true });
    expect(r).toMatchObject({ mode: 'identity', dry_run: true, records: { read: 6, written: 6, kept: 0 }, blobs: { read: 4, copied: 3, missing: 1 }, clients: { read: 3, written: 3 }, vectors: 3, rev: 0 });
    expect(h.store.counts()).toMatchObject({ records: 0, tombstones: 0, blobs: 0 });
    expect(h.store.identity().id).toBe(id);
    expect(h.store.listClients().map((c) => c.id).sort()).toEqual([h.adminClient.id, 'c_local'].sort());
    expect(existsSync(join(h.dir, 'blobs', sha(PHOTO).slice(0, 2)))).toBe(false);
    expect(j.snapshot()).toEqual(before);
  });

  it('a journal hub that is running: its write-ahead log is read with the database, and said', async () => {
    const j = journal({ checkpoint: false });
    expect(existsSync(join(j.dir, 'hub.sqlite-wal'))).toBe(true);
    const before = j.snapshot();
    const h = await testHub();
    const r = await run(h, { from: j.dir });
    expect(r.records).toEqual({ read: 6, written: 6, kept: 0 });
    expect(r.warnings.some((w) => w.startsWith('the journal database had a write-ahead log'))).toBe(true);
    // The copy never touched the journal's own files (opening the original would have written its -shm).
    expect(j.snapshot()).toEqual(before);
  });

  it('refusals: a relative path, no database, not a journal database; a failed import leaves no file behind', async () => {
    const h = await testHub();
    await expect(run(h, { from: 'relative/path' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    const empty = mkdtempSync(join(tmpdir(), 'fr-journal-empty-'));
    temps.push(empty);
    await expect(run(h, { from: empty })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const other = new Database(join(empty, 'hub.sqlite'));
    other.exec('CREATE TABLE something (x)');
    other.close();
    await expect(run(h, { from: empty })).rejects.toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining('not a journal hub') });

    // A record the store cannot hold (its id twice is impossible; a broken JSON column is not): nothing stays.
    const j = journal();
    const bad = new Database(join(j.dir, 'hub.sqlite'));
    bad.prepare("UPDATE records SET tags = 'not json' WHERE id = 'e2'").run();
    bad.close();
    await expect(run(h, { from: j.dir })).rejects.toThrow();
    expect(h.store.counts()).toMatchObject({ records: 0, blobs: 0 });
    expect(h.blobs.exists(sha(PHOTO))).toBe(false); // the files it had taken are removed again
    expect(h.store.listClients().some((c) => c.id === 'c_phone')).toBe(false);
    expect(h.store.identity().id).not.toBe(JOURNAL_ID);
    expect(readdirSync(h.dir).filter((n) => n.startsWith('import-'))).toEqual([]);
  });

  it('verify hashes every file and refuses one whose bytes are not its name', async () => {
    const j = journal();
    // Same size, other bytes: the size check alone would take it.
    const file = join(j.dir, 'blobs', sha(PHOTO).slice(0, 2), sha(PHOTO));
    writeFileSync(file, Buffer.from(PHOTO).fill(0x41));
    const h = await testHub();
    const r = await run(h, { from: j.dir, verify: true });
    expect(r.blobs).toMatchObject({ copied: 2, missing: 2 });
    expect(r.warnings.some((w) => w.includes('was not taken'))).toBe(true);
    expect(h.blobs.exists(sha(PHOTO))).toBe(false);
    expect((await h.api(PHONE_TOKEN).post('/v1/blobs/check', { hashes: [sha(PHOTO)] })).body).toEqual({ missing: [sha(PHOTO)] });
  });
});

describe('record_import: into a store with records (a merge)', () => {
  it('is refused unless asked for; then the last-writer rule decides each record', async () => {
    const j = journal();
    const before = j.snapshot();
    const h = await testHub();
    const own = h.store.identity().id;
    const mine = await pairClient(h, { name: 'Tablet' });
    // A newer version of e2 here, an older version of d1 here, and a record only this store has.
    await mine.put('/v1/records/e2', rec({ time: T0 + 100, updated: T0 + 5000, data: { markdown: 'edited on the tablet, later' } }));
    await mine.put('/v1/records/d1', { kind: 'journal.date', time: T0 + 86400, created: T0 - 10, updated: T0 - 10, data: { title: 'An older title' } });
    await mine.put('/v1/records/only-here', rec());
    const revBefore = h.store.maxRev();

    await expect(run(h, { from: j.dir })).rejects.toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'store_not_empty', records: 3 } });
    const dry = await run(h, { from: j.dir, dry_run: true });
    expect(dry).toMatchObject({ mode: 'merge', dry_run: true, records: { read: 6, written: 5, kept: 1 }, clients: { written: 3 }, vectors: 2 });
    expect(h.store.maxRev()).toBe(revBefore);

    const r = await run(h, { from: j.dir, merge: true });
    expect(r).toMatchObject({ mode: 'merge', records: { read: 6, written: 5, kept: 1 }, blobs: { copied: 3, missing: 1 }, clients: { read: 3, written: 3 }, vectors: 2 });
    expect(r.warnings).toContain("3 of the journal's records have no vectors here yet: the embedding worker makes them");
    expect(j.snapshot()).toEqual(before);
    expect(h.store.identity().id).toBe(own); // this store stays itself

    expect((await mine.get('/v1/records/e2')).body.data.markdown).toBe('edited on the tablet, later'); // kept: newer here
    const d1 = (await mine.get('/v1/records/d1')).body;
    expect(d1.data.title).toBe('A birthday'); // replaced: newer there
    expect(d1.source).toBe(mine.client.id); // a record's source never changes
    expect(d1.editor).toBe('c_phone');
    expect((await mine.get('/v1/records/e1')).body).toMatchObject({ source: 'c_phone', editor: 'c_phone' });
    expect((await mine.get('/v1/records/gone')).body.deleted).toBe(true);
    expect((await mine.get('/v1/records/only-here')).status).toBe(200);
    // New change numbers, after this store's own.
    const feed = (await mine.get(`/v1/changes?after=${revBefore}`)).body.changes;
    expect(feed.map((c: { id: string }) => c.id)).toEqual(['e1', 'gone', 'd1', 'miss', 'dispatch.calls.a']);
    expect(feed.every((c: { rev: number }) => c.rev > revBefore)).toBe(true);
    // The journal's clients work here too.
    expect((await h.api(PHONE_TOKEN).get('/v1/me')).body.id).toBe('c_phone');
    // e1 came with its vectors and is not embedded again. e2 is another text here, so the journal's vector of it is not
    // taken; it, d1, miss and only-here wait for the worker.
    const vectors = (await h.admin.get('/v1/vectors')).body.vectors.filter((v: { vector: string | null }) => v.vector !== null);
    expect(vectors.map((v: { record: string; part: string }) => [v.record, v.part])).toEqual([['e1', 'record'], ['e1', `blob:${sha(PHOTO)}`]]);
    expect(h.store.db.prepare('SELECT record FROM jobs ORDER BY record').pluck().all()).toEqual(['d1', 'e2', 'miss', 'only-here']);
    expect([h.store.getMeta('model'), h.store.getMeta('dim')]).toEqual(['test/journal-model', '768']);

    // Again, with nothing new: nothing is written, and the vectors stay as they are.
    const top = h.store.getMeta('vrev');
    expect(await run(h, { from: j.dir, merge: true })).toMatchObject({ records: { written: 0, kept: 6 }, vectors: 0 });
    expect(h.store.getMeta('vrev')).toBe(top);
  });

  it('a record that is here already without vectors gets them from a later merge', async () => {
    const j = journal();
    const h = await testHub();
    const mine = await pairClient(h, { name: 'Tablet' });
    await mine.put('/v1/records/e2', rec({ time: T0 + 100, data: { emoji: '☕', title: 'Café Noir', markdown: 'Crème brûlée and an espresso' } }));
    const r = await run(h, { from: j.dir, merge: true });
    expect(r).toMatchObject({ records: { written: 5, kept: 1 }, vectors: 3 });
    expect(h.store.hasVectors('e2')).toBe(true);
    expect(h.store.db.prepare("SELECT count(*) FROM jobs WHERE record = 'e2'").pluck().get()).toBe(0);
  });

  it('vectors of another model stay behind: the worker makes them again, and the merge says so', async () => {
    const j = journal();
    const h = await testHub();
    const mine = await pairClient(h, { name: 'Tablet' });
    await mine.put('/v1/records/only-here', rec());
    h.store.setMeta('model', 'test/another-model');
    const dry = await run(h, { from: j.dir, dry_run: true });
    expect(dry.vectors).toBe(0);
    const r = await run(h, { from: j.dir, merge: true });
    expect(r.vectors).toBe(0);
    expect(r.warnings.some((w) => w.startsWith("the journal's vectors were made with another model (test/journal-model)"))).toBe(true);
    expect(h.store.getMeta('model')).toBe('test/another-model');
    expect(h.store.db.prepare('SELECT record FROM jobs ORDER BY record').pluck().all()).toEqual(['d1', 'e1', 'e2', 'miss', 'only-here']);
  });

  it('a merge that fails leaves no vector behind, on disk or in memory', async () => {
    const j = journal();
    const db = new Database(join(j.dir, 'hub.sqlite'));
    db.prepare("UPDATE records SET tags = 'not json' WHERE id = 'dispatch.calls.a'").run(); // the last one written
    db.close();
    const h = await testHub();
    const mine = await pairClient(h, { name: 'Tablet' });
    await mine.put('/v1/records/only-here', rec());
    await expect(run(h, { from: j.dir, merge: true })).rejects.toThrow();
    expect(h.store.hasVectors('e1')).toBe(false);
    expect(h.store.counts()).toMatchObject({ records: 1 });
    expect(h.store.getMeta('model')).toBeNull();
  });
});

describe('record_import: the disk', () => {
  it('where files cannot be cloned and there is no room to copy them, it is refused before the first one', async () => {
    const j = journal();
    const h = await testHub();
    const full = { ...h.blobs, clones: () => false, free: () => 1000 };
    const go = (input: ImportInput) => importJournal(h.store, full, input, { stage: () => undefined, progress: () => undefined });
    await expect(go({ from: j.dir })).rejects.toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'no_space', free: 1000 } });
    expect(h.store.counts()).toMatchObject({ records: 0, blobs: 0 });
    expect(h.blobs.exists(sha(PHOTO))).toBe(false);
    const dry = await go({ from: j.dir, dry_run: true });
    expect(dry.warnings.some((w) => w.startsWith('an import would be refused: the files are'))).toBe(true);
    // Room enough: copied, and said.
    const roomy = { ...full, free: () => 1e12 };
    const r = await importJournal(h.store, roomy, { from: j.dir }, { stage: () => undefined, progress: () => undefined });
    expect(r.blobs.copied).toBe(3);
    expect(r.warnings.some((w) => w.startsWith('the files were copied, not cloned'))).toBe(true);
  });
});
