// record_import (design unify-u1 D13, spec 12 §12.10): the data folder of the journal hub (fractonica/clock
// `hub/data`: hub.sqlite and blobs/aa/<sha256>) into this hub's record store.
//
// The folder is only ever read. Its database is copied into a temp folder of this store (with its -wal, so the copy
// holds what the journal hub had committed) and the copy is what SQLite opens: opening the original would write its
// -shm. Files are cloned where the file system can (APFS: no bytes move, no space is used), else copied.
//
// Two modes. Into a store with no records it is an identity import: this store becomes that hub (its id, every
// record under its own change number, the vectors and their feed numbers, the clients with their token hashes), so a
// paired app goes on from where it was once it is given this hub's address. Into a store that has records it is a
// merge, and must be asked for: each record goes through the last-writer rule under a new change number, clients are
// added when absent, and a record's vectors come along when this store would embed the same text and files with the same
// model (making them again takes a worker hours for a journal with films); the worker makes the others.

import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import Database from 'better-sqlite3';
import { FrError } from '@fractonica/protocol';

import type { BlobFiles } from './blobs.ts';
import { embeddingInput, HASH_RE, type RecordFields, searchable } from './record.ts';
import { LOCAL_CLIENT_ID, type RecordStore } from './store.ts';
import { fold } from './util.ts';

/** The journal hub's database inside its data folder. */
export const JOURNAL_DB = 'hub.sqlite';

export interface ImportInput {
  from: string;
  merge?: boolean;
  dry_run?: boolean;
  /** Hash every file as it is taken (slow: every byte is read); otherwise its size is checked. */
  verify?: boolean;
}

export interface ImportReport {
  from: string;
  mode: 'identity' | 'merge';
  dry_run: boolean;
  /** `kept`: the store had the same or a newer version (a merge). */
  records: { read: number; written: number; kept: number };
  /** `present`: here already; `missing`: named by a record but not in the folder, or not the size the journal says. */
  blobs: { read: number; copied: number; present: number; missing: number; bytes: number };
  clients: { read: number; written: number };
  /** Vector parts taken. In a merge: those of the records that are here as the journal has them, from the same model. */
  vectors: number;
  /** The newest change number after the import. */
  rev: number;
  warnings: string[];
}

export interface ImportProgress {
  stage(name: string): void;
  progress(pct: number, message?: string): void;
  signal?: AbortSignal;
}

interface SrcRecord {
  id: string;
  kind: string;
  time: number;
  end_time: number | null;
  zone: string | null;
  data: string;
  text: string | null;
  tags: string;
  blobs: string;
  created: number;
  updated: number;
  deleted: number;
  source: string;
  editor: string;
  rev: number;
  chash: string;
  esig: string | null;
}

interface SrcClient {
  id: string;
  name: string;
  kind: string;
  platform: string | null;
  device: string | null;
  scopes: string;
  kinds: string;
  token_hash: string | null;
  created: number;
  last_seen: number | null;
  revoked: number | null;
}

const stat = (file: string): { size: number; mtimeMs: number } | null => {
  try {
    const s = statSync(file);
    return { size: s.size, mtimeMs: s.mtimeMs };
  } catch {
    return null;
  }
};
const same = (a: ReturnType<typeof stat>, b: ReturnType<typeof stat>) => (a === null ? b === null : b !== null && a.size === b.size && a.mtimeMs === b.mtimeMs);

/**
 * Copies the journal database and its -wal into `tmp`, and again when either changed while it was being copied: the
 * two files must be from one moment. Answers whether a -wal was there (a journal hub that is running, or was killed).
 */
function copyDatabase(from: string, tmp: string): { file: string; wal: boolean } {
  const src = join(from, JOURNAL_DB);
  const dst = join(tmp, JOURNAL_DB);
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = [stat(src), stat(`${src}-wal`)];
    rmSync(dst, { force: true });
    rmSync(`${dst}-wal`, { force: true });
    copyFileSync(src, dst);
    if (before[1]) {
      copyFileSync(`${src}-wal`, `${dst}-wal`);
    }
    if (same(before[0], stat(src)) && same(before[1], stat(`${src}-wal`))) {
      return { file: dst, wal: (before[1]?.size ?? 0) > 0 };
    }
  }
  throw new FrError('LOCKED', 'the journal database keeps changing while it is copied: stop the journal hub, then import again', { details: { from } });
}

/** What an import that has to copy leaves free on the disk. */
const SPARE_BYTES = 1024 ** 3;
const gb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

const tableHas = (db: Database.Database, table: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);

/** Reads the folder and writes the store (unless dry_run). Throws FrError; a failed import leaves the store as it was. */
export async function importJournal(store: RecordStore, blobs: BlobFiles, input: ImportInput, on: ImportProgress): Promise<ImportReport> {
  const from = input.from;
  const dryRun = input.dry_run === true;
  if (!isAbsolute(from)) {
    throw new FrError('INVALID_ARGS', 'from must be an absolute path');
  }
  if (!existsSync(join(from, JOURNAL_DB))) {
    throw new FrError('NOT_FOUND', `no ${JOURNAL_DB} in ${from}: give the journal hub's data folder`);
  }
  const cancelled = () => {
    if (on.signal?.aborted) {
      throw new FrError('INTERNAL', 'the import was cancelled');
    }
  };
  const warnings: string[] = [];
  const report: ImportReport = {
    from,
    mode: 'identity',
    dry_run: dryRun,
    records: { read: 0, written: 0, kept: 0 },
    blobs: { read: 0, copied: 0, present: 0, missing: 0, bytes: 0 },
    clients: { read: 0, written: 0 },
    vectors: 0,
    rev: store.maxRev(),
    warnings,
  };

  const have = (store.db.prepare('SELECT count(*) n FROM records').get() as { n: number }).n;
  report.mode = have > 0 ? 'merge' : 'identity';
  if (report.mode === 'merge' && !input.merge && !dryRun) {
    throw new FrError('INVALID_ARGS', `this store already has ${have} records: an import would mix two journals`, {
      details: { reason: 'store_not_empty', records: have },
      hint: 'fr records import <folder> --merge joins them by the last-writer rule; --dry-run shows what it would do',
    });
  }

  const tmp = join(store.dir, `import-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(tmp, { recursive: true });
  /** Files this run put in the store, removed again if it fails before the records are written. */
  const adopted: string[] = [];
  let committed = false;
  let src: Database.Database | null = null;
  try {
    on.stage('copy_database');
    const copy = copyDatabase(from, tmp);
    if (copy.wal) {
      warnings.push('the journal database had a write-ahead log: the journal hub is running or was not shut down. Everything committed before the copy is imported; stop it and import again (--merge) for anything written after.');
    }
    src = new Database(copy.file);
    const check = src.pragma('quick_check', { simple: true });
    if (check !== 'ok') {
      throw new FrError('INTERNAL', `the copy of the journal database is damaged (${String(check)}): stop the journal hub, then import again`);
    }
    for (const t of ['meta', 'clients', 'records', 'blobs']) {
      if (!tableHas(src, t)) {
        throw new FrError('INVALID_ARGS', `${JOURNAL_DB} has no ${t} table: it is not a journal hub's database`);
      }
    }
    const meta = new Map((src.prepare('SELECT key, value FROM meta').all() as { key: string; value: string | null }[]).map((r) => [r.key, r.value]));
    const srcClients = src.prepare('SELECT * FROM clients ORDER BY created').all() as SrcClient[];
    const srcRecords = src.prepare('SELECT id, kind, time, end_time, zone, data, text, tags, blobs, created, updated, deleted, source, editor, rev, chash, esig FROM records ORDER BY rev').all() as SrcRecord[];
    const srcBlobs = src.prepare('SELECT hash, type, size, created, seen FROM blobs').all() as { hash: string; type: string | null; size: number; created: number; seen: number }[];
    report.records.read = srcRecords.length;
    report.clients.read = srcClients.length;
    report.blobs.read = srcBlobs.length;

    // ---- files -------------------------------------------------------------------------------------------------------
    on.stage('files');
    const fileOf = (hash: string) => join(from, 'blobs', hash.slice(0, 2), hash);
    // Where the disk cannot clone, every byte is copied: say no before the first one when there is no room for them.
    const toTake = srcBlobs.filter((b) => HASH_RE.test(b.hash) && !blobs.exists(b.hash) && stat(fileOf(b.hash))?.size === b.size);
    const bytes = toTake.reduce((n, b) => n + b.size, 0);
    if (toTake.length && !blobs.clones(fileOf(toTake[0].hash))) {
      const free = blobs.free();
      if (bytes + SPARE_BYTES > free) {
        const said = `the files are ${gb(bytes)}, this disk has ${gb(free)} free, and it cannot clone them from that folder (that needs both on one APFS volume)`;
        if (!dryRun) {
          throw new FrError('INVALID_ARGS', `no room for the import: ${said}`, { details: { reason: 'no_space', bytes, free } });
        }
        warnings.push(`an import would be refused: ${said}`);
      } else {
        warnings.push(`the files ${dryRun ? 'would be' : 'were'} copied, not cloned: ${gb(bytes)} of this disk`);
      }
    }
    const total = srcBlobs.length;
    /** The blobs whose bytes are in this store when the rows are written. */
    const here = new Set<string>();
    let lastPct = -1;
    for (let i = 0; i < srcBlobs.length; i++) {
      cancelled();
      const b = srcBlobs[i];
      const pct = total ? Math.floor((i / total) * 90) : 90;
      if (pct !== lastPct) {
        lastPct = pct;
        on.progress(pct, `${i} of ${total} files`);
      }
      if (!HASH_RE.test(b.hash)) {
        report.blobs.missing += 1;
        continue;
      }
      if (blobs.exists(b.hash)) {
        report.blobs.present += 1;
        here.add(b.hash);
        continue;
      }
      const file = fileOf(b.hash);
      const st = stat(file);
      if (!st || st.size !== b.size) {
        report.blobs.missing += 1;
        continue;
      }
      if (dryRun) {
        report.blobs.copied += 1;
        report.blobs.bytes += st.size;
        continue;
      }
      try {
        if (await blobs.adopt(b.hash, file, { verify: input.verify === true })) {
          adopted.push(b.hash);
        }
        report.blobs.copied += 1;
        report.blobs.bytes += st.size;
        here.add(b.hash);
      } catch (e) {
        if (e instanceof FrError) {
          throw e;
        }
        report.blobs.missing += 1;
        warnings.push(`file ${b.hash.slice(0, 12)}… was not taken: ${(e as Error).message}`);
      }
    }
    if (report.blobs.missing) {
      warnings.push(`${report.blobs.missing} files the journal lists are not in the folder (or not the size it says): their records are imported, and a client that has them uploads them again when it syncs`);
    }
    cancelled();

    // ---- rows --------------------------------------------------------------------------------------------------------
    on.stage('records');
    on.progress(92, `${srcRecords.length} records`);
    const fieldsOf = (r: SrcRecord): RecordFields => ({
      id: r.id,
      kind: r.kind,
      time: r.time,
      end: r.end_time ?? null,
      zone: r.zone ?? null,
      data: JSON.parse(r.data) as Record<string, unknown>,
      text: r.text ?? null,
      tags: JSON.parse(r.tags) as string[],
      blobs: JSON.parse(r.blobs) as RecordFields['blobs'],
      created: r.created,
      updated: r.updated,
      deleted: !!r.deleted,
    });
    const db = store.db;
    const addClient = db.prepare(
      `INSERT OR IGNORE INTO clients (id, name, kind, platform, device, scopes, kinds, token_hash, created, last_seen, revoked)
       VALUES (@id, @name, @kind, @platform, @device, @scopes, @kinds, @token_hash, @created, @last_seen, @revoked)`,
    );
    const addBlob = db.prepare('INSERT OR IGNORE INTO blobs (hash, type, size, created, seen) VALUES (?, ?, ?, ?, ?)');
    const now = store.clock();

    // The vectors a merge can take: what the journal has for each record, when they are from the model used here.
    const srcVectors = new Map<string, { part: string; vec: Buffer }[]>();
    const srcModel = { model: meta.get('model') ?? '', dim: Number(meta.get('dim') ?? 0) };
    if (report.mode === 'merge' && tableHas(src, 'vectors') && srcModel.model && srcModel.dim > 0) {
      if (store.takesVectorsOf(srcModel)) {
        for (const v of src.prepare('SELECT record, part, vec FROM vectors WHERE part IS NOT NULL ORDER BY vrev').iterate() as IterableIterator<{ record: string; part: string; vec: Buffer }>) {
          const list = srcVectors.get(v.record);
          if (list) {
            list.push({ part: v.part, vec: v.vec });
          } else {
            srcVectors.set(v.record, [{ part: v.part, vec: v.vec }]);
          }
        }
      } else {
        warnings.push(`the journal's vectors were made with another model (${srcModel.model}): the embedding worker makes them again`);
      }
    }

    if (dryRun) {
      const cur = new Map((db.prepare('SELECT id, updated, chash, esig FROM records').all() as { id: string; updated: number; chash: string; esig: string | null }[]).map((r) => [r.id, r]));
      for (const r of srcRecords) {
        const c = cur.get(r.id);
        const kept = c !== undefined && (c.updated > r.updated || (c.updated === r.updated && r.chash <= c.chash));
        if (kept) {
          report.records.kept += 1;
        } else {
          report.records.written += 1;
        }
        const esig = kept ? c.esig : r.deleted ? null : (embeddingInput(fieldsOf(r))?.sig ?? null);
        if (esig && esig === r.esig && !(c?.esig === esig && store.hasVectors(r.id))) {
          report.vectors += srcVectors.get(r.id)?.length ?? 0;
        }
      }
      const ids = new Set((db.prepare('SELECT id FROM clients').all() as { id: string }[]).map((r) => r.id));
      report.clients.written = srcClients.filter((c) => !ids.has(c.id)).length;
      if (report.mode === 'identity' && tableHas(src, 'vectors')) {
        report.vectors = (src.prepare('SELECT count(*) n FROM vectors WHERE part IS NOT NULL').get() as { n: number }).n;
      }
      on.progress(100);
      return report;
    }

    const srcDb = src;
    store.transaction(() => {
      // A token hash is unique: a client of this store that somehow has the same one keeps it, and the journal's is skipped.
      for (const c of srcClients) {
        if (c.id === LOCAL_CLIENT_ID) {
          continue;
        }
        report.clients.written += addClient.run({ ...c, token_hash: c.revoked ? null : c.token_hash }).changes;
      }
      for (const b of srcBlobs) {
        if (here.has(b.hash)) {
          // `seen` is now: the grace period of a file no record names starts at the import.
          addBlob.run(b.hash, b.type, b.size, b.created, now);
        }
      }
      if (report.mode === 'identity') {
        const put = db.prepare(
          `INSERT INTO records (id, kind, time, end_time, zone, data, text, tags, blobs, created, updated, deleted, source, editor, rev, fx, search, chash, esig)
           VALUES (@id, @kind, @time, @end_time, @zone, @data, @text, @tags, @blobs, @created, @updated, @deleted, @source, @editor, @rev, NULL, @search, @chash, @esig)`,
        );
        const ref = db.prepare('INSERT OR IGNORE INTO record_blobs (record, hash) VALUES (?, ?)');
        for (const r of srcRecords) {
          const f = fieldsOf(r);
          const { title, body } = searchable(f);
          put.run({ ...r, search: f.deleted ? '' : fold(`${title}\n${body}`) });
          if (!f.deleted) {
            for (const b of f.blobs) {
              ref.run(f.id, b.hash);
            }
          }
          report.records.written += 1;
        }
        // The vectors and their feed numbers, as they were: a device that holds a copy of the feed goes on from its cursor.
        if (tableHas(srcDb, 'vectors')) {
          const addVec = db.prepare('INSERT INTO vectors (vrev, record, part, vec) VALUES (?, ?, ?, ?)');
          for (const v of srcDb.prepare('SELECT vrev, record, part, vec FROM vectors ORDER BY vrev').iterate() as IterableIterator<{ vrev: number; record: string; part: string | null; vec: Buffer | null }>) {
            addVec.run(v.vrev, v.record, v.part, v.vec);
            if (v.part !== null) {
              report.vectors += 1;
            }
          }
        }
        // Jobs still to do: a leased one goes back to the queue (its worker's lease was with the other hub).
        if (tableHas(srcDb, 'jobs')) {
          const addJob = db.prepare("INSERT OR IGNORE INTO jobs (id, record, esig, state, attempts, lease_until, leased_by, error, queued) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)");
          for (const j of srcDb.prepare('SELECT id, record, esig, state, attempts, error, queued FROM jobs').all() as { id: string; record: string; esig: string | null; state: string; attempts: number; error: string | null; queued: number }[]) {
            addJob.run(j.id, j.record, j.esig, j.state === 'parked' ? 'parked' : 'queued', j.attempts, j.error, j.queued);
          }
        }
        for (const k of ['hub_id', 'model', 'dim', 'vrev']) {
          const v = meta.get(k);
          if (v !== undefined && v !== null) {
            store.setMeta(k, v);
          }
        }
        store.setMeta('imported_from', meta.get('hub_id') ?? 'journal');
        store.setMeta('imported_at', now);
      } else {
        for (const r of srcRecords) {
          const f = fieldsOf(r);
          if (store.mergeRecord(f, { source: r.source, editor: r.editor })) {
            report.records.written += 1;
          } else {
            report.records.kept += 1;
          }
          const parts = srcVectors.get(r.id);
          if (parts && r.esig && store.adoptVectors(r.id, r.esig, srcModel, parts)) {
            report.vectors += parts.length;
          }
        }
      }
    });
    committed = true;
    // `fx` for every record, from this hub's temporal core; the vectors in memory; the hub's own client.
    store.refreshFx(true);
    store.reloadVectors();
    store.local();
    report.rev = store.maxRev();
    const last = srcRecords.at(-1);
    if (last && report.records.written) {
      // Wakes the clients that wait on the change feed.
      store.events.emit('change', { rev: report.rev, id: last.id, kind: last.kind, deleted: !!last.deleted });
    }
    if (report.mode === 'merge') {
      const without = srcRecords.filter((r) => !r.deleted && r.esig && !store.hasVectors(r.id)).length;
      if (without) {
        warnings.push(`${without} of the journal's records have no vectors here yet: the embedding worker makes them`);
      }
    }
    on.progress(100);
    return report;
  } finally {
    try {
      src?.close();
    } catch {
      // closed already
    }
    rmSync(tmp, { recursive: true, force: true });
    if (!committed && !dryRun) {
      store.reloadVectors(); // what the undone transaction had put in memory
      for (const h of adopted) {
        blobs.remove(h);
      }
    }
  }
}
