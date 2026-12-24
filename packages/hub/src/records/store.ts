// The record store (design unify-u1 D1-D3, spec 12): clients and pairing, records with the last-writer rule, blob
// bookkeeping, the embedding job queue, vectors and search. Everything is one SQLite file, `<dir>/records.db`; blob
// bytes are files beside it (blobs.ts). This module never sees a request: the client port (server.ts) and the op
// handlers (ops.ts) call it, each as a client. It is a port of the journal hub's `lib/hub.js` (fractonica/clock), whose
// rules and answers it keeps, so every client of that hub works against this one.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { CLIENT_SCOPES, type ClientScope } from '@fractonica/protocol';
import Database from 'better-sqlite3';

import type { FxReader } from './fx.ts';
import { contentHash, embeddingInput, ID_RE, type JobMedia, normalizeRecord, type RecordFields, searchable, type StoredRecord } from './record.ts';
import {
  ApiError,
  bad,
  conflict,
  decodeVector,
  dot,
  encodeVector,
  fold,
  forbidden,
  GLOB_RE,
  gone,
  isObj,
  matchesAny,
  newCode,
  newToken,
  normCode,
  notFound,
  nowSeconds,
  rateLimited,
  sha256,
  showCode,
  terms,
  truncateNormalize,
  ulid,
  unauthorized,
  unavailable,
  unprocessable,
  vectorBytes,
  vectorOf,
} from './util.ts';

export const SCOPES = CLIENT_SCOPES;
export type Scope = ClientScope;
export const CLIENT_KINDS = ['device', 'service', 'worker', 'browser'] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];
/** The sizes a vector is served at (Matryoshka truncations of the model's 768). */
export const DIMS: readonly number[] = [768, 512, 256, 128];
export const DEFAULT_MODEL = 'google/embeddinggemma-2';
/** The store's file inside its folder. */
export const RECORDS_DB = 'records.db';
/**
 * The client the hub itself writes as: what an op on the loopback API (`fr records put`, MCP, later a recorder) is.
 * It has every scope and no token, so nothing can sign in as it over the client port.
 */
export const LOCAL_CLIENT_ID = 'c_local';
/** What the key of a page inside an app begins with; a client's token begins otherwise (util.ts). */
export const SCREEN_KEY_PREFIX = 'fs_';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, platform TEXT, device TEXT,
  scopes TEXT NOT NULL, kinds TEXT NOT NULL, token_hash TEXT UNIQUE, created REAL NOT NULL, last_seen REAL,
  revoked REAL, node TEXT, paired REAL);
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
CREATE INDEX IF NOT EXISTS records_kind_time ON records (kind, time DESC, id DESC) WHERE deleted = 0;
CREATE TABLE IF NOT EXISTS record_tags (tag TEXT NOT NULL, kind TEXT NOT NULL, time REAL NOT NULL, record TEXT NOT NULL,
  PRIMARY KEY (tag, kind, time, record)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS record_tags_new AFTER INSERT ON records WHEN NEW.deleted = 0 BEGIN
  INSERT OR IGNORE INTO record_tags SELECT DISTINCT value, NEW.kind, NEW.time, NEW.id FROM json_each(NEW.tags);
END;
CREATE TRIGGER IF NOT EXISTS record_tags_gone AFTER DELETE ON records WHEN OLD.deleted = 0 BEGIN
  DELETE FROM record_tags WHERE tag IN (SELECT value FROM json_each(OLD.tags)) AND kind = OLD.kind AND time = OLD.time AND record = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS record_tags_changed AFTER UPDATE OF kind, time, tags, deleted ON records
  WHEN NEW.kind <> OLD.kind OR NEW.time <> OLD.time OR NEW.tags <> OLD.tags OR NEW.deleted <> OLD.deleted BEGIN
  DELETE FROM record_tags WHERE tag IN (SELECT value FROM json_each(OLD.tags)) AND kind = OLD.kind AND time = OLD.time AND record = OLD.id;
  INSERT OR IGNORE INTO record_tags SELECT DISTINCT value, NEW.kind, NEW.time, NEW.id FROM json_each(NEW.tags) WHERE NEW.deleted = 0;
END;
CREATE TABLE IF NOT EXISTS record_blobs (record TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (record, hash));
CREATE INDEX IF NOT EXISTS record_blobs_hash ON record_blobs (hash);
CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, type TEXT, size INTEGER NOT NULL, created REAL NOT NULL, seen REAL NOT NULL);
CREATE TABLE IF NOT EXISTS vectors (vrev INTEGER PRIMARY KEY, record TEXT NOT NULL, part TEXT, vec BLOB);
CREATE INDEX IF NOT EXISTS vectors_record ON vectors (record);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, record TEXT NOT NULL UNIQUE, esig TEXT, state TEXT NOT NULL, attempts INTEGER NOT NULL,
  lease_until REAL, leased_by TEXT, error TEXT, queued REAL NOT NULL);
CREATE TABLE IF NOT EXISTS epochs (
  n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, rev INTEGER NOT NULL, vrev INTEGER NOT NULL,
  began REAL NOT NULL, why TEXT NOT NULL);
`;

/** Something that holds a token (spec 13 §13.2), or the hub itself (LOCAL_CLIENT_ID). */
export interface Client {
  id: string;
  name: string;
  kind: ClientKind;
  platform: string | null;
  scopes: Scope[];
  /** Globs: the record kinds it reads and writes. */
  kinds: string[];
  created: number;
  lastSeen: number | null;
  /** When it last turned a pairing code into its token: a device that pairs again keeps its `created`. Absent before that was kept. */
  paired?: number;
  /** When it was revoked; absent while it is not. */
  revoked?: number;
  /** The device it is in the fleet (spec 13 §13.10); absent while it is none. */
  node?: ClientNode;
}

/** A client's device as its hub's registry has it now. */
export interface ClientNode {
  device_id: string;
  alias: string;
  addr: number | null;
}

/** The identity of this store: made once, kept through an import of the journal hub's data (design unify-u1 D13). */
export interface StoreIdentity {
  id: string;
  name: string;
  version: string;
}

export interface StoreOptions {
  /** `fx` from the temporal core (fx.ts loadFx). */
  fx: FxReader;
  /** Seconds, for tests. */
  clock?: () => number;
  /** How long a worker holds a job before it goes back to the queue (120). */
  leaseSeconds?: number;
  /** Failures that park a job (3). */
  maxAttempts?: number;
  /** Seconds without a poll or a heartbeat after which the worker counts as gone (60). */
  workerTimeout?: number;
  /** Seconds a search or an embed waits for the worker (30). */
  queryTimeout?: number;
  /** Seconds a blob no live record names is kept (24 h). */
  blobGrace?: number;
  /** A write whose `updated` is further ahead of the hub's clock than this many seconds is refused (24 h). */
  maxAhead?: number;
  /** The base URL put in pairing links, e.g. `http://192.0.2.10:7424`. */
  publicUrl?: () => string;
  /** The hub's name and version, for `GET /v1`. */
  hub?: () => { name: string; version: string };
  /** The fleet's row of a client's device (`clients.node`), or null when it is no device of the fleet now. */
  device?: (deviceId: string) => ClientNode | null;
  /** What `GET /v1` says about the device network this store's hub is in (spec 13 §13.1). */
  network?: () => Record<string, unknown>;
  /** What it says about its https side: the port, what the certificate is good for and its root's SHA-256; null while there is none. */
  https?: () => { port: number; names: string[]; fingerprint: string } | null;
}

export interface PairingInput {
  name?: unknown;
  kind?: unknown;
  scopes?: unknown;
  kinds?: unknown;
  ttl?: unknown;
}

export interface Pairing {
  /** As shown: XXXX-XXXX. */
  code: string;
  /** Unix seconds. */
  expires: number;
  /** `fractonica://pair?hub=<base URL>&code=<code>`: what a QR code carries. */
  link: string;
}

/** One embedding job as the worker gets it (spec 12 §12.8). */
export type WorkerJob =
  | { id: string; type: 'embed.query'; inputs: string[]; task: string }
  | { id: string; type: 'embed.record'; record: StoredRecord; text: string; media: JobMedia[] };

interface ClientRow {
  id: string;
  name: string;
  kind: ClientKind;
  platform: string | null;
  device: string | null;
  scopes: string;
  kinds: string;
  token_hash: string | null;
  created: number;
  last_seen: number | null;
  revoked: number | null;
  node: string | null;
  paired: number | null;
}

interface RecordRow {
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
  fx: string | null;
  search: string;
  chash: string;
  esig: string | null;
}

interface JobRow {
  id: string;
  record: string;
  esig: string | null;
  state: string;
  attempts: number;
  lease_until: number | null;
  leased_by: string | null;
  error: string | null;
  queued: number;
}

interface QueryJob {
  id: string;
  inputs: string[];
  task: string;
  state: 'queued' | 'leased';
  attempts: number;
  leaseUntil: number;
  resolve(vectors: Float32Array[]): void;
  reject(e: Error): void;
  timer?: NodeJS.Timeout;
}

const J = <T>(s: string | null | undefined, d: T): T => (s === null || s === undefined ? d : (JSON.parse(s) as T));

export type RecordStore = ReturnType<typeof openStore>;

/** Opens (or creates) the store in `dir`. */
export function openStore(dir: string, opts: StoreOptions) {
  const clock = opts.clock ?? nowSeconds;
  const leaseSeconds = opts.leaseSeconds ?? 120;
  const maxAttempts = opts.maxAttempts ?? 3;
  const workerTimeout = opts.workerTimeout ?? 60;
  const queryTimeout = opts.queryTimeout ?? 30;
  const blobGrace = opts.blobGrace ?? 24 * 3600;
  const maxAhead = opts.maxAhead ?? 24 * 3600;
  const fx = opts.fx;
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, RECORDS_DB));
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  // A store from before stage 3 of UNIFY-1 has no `clients.node`, one from before the PAIR button no `clients.paired`.
  const columns = (db.prepare('PRAGMA table_info(clients)').all() as { name: string }[]).map((c) => c.name);
  for (const [name, type] of [['node', 'TEXT'], ['paired', 'REAL']] as const) {
    if (!columns.includes(name)) {
      db.exec(`ALTER TABLE clients ADD COLUMN ${name} ${type}`);
    }
  }
  /**
   * 'change', 'vector', 'worker', 'model', 'clients', 'job'; 'revoked' and 'rights' with a client's id (its token
   * stopped working, its scopes or kinds changed); and 'closing' when the store shuts.
   */
  const events = new EventEmitter();
  events.setMaxListeners(0);
  let closing = false;

  // ---- statements ---------------------------------------------------------------------------------------------------
  const cache = new Map<string, Database.Statement>();
  const q = (sql: string): Database.Statement => {
    let s = cache.get(sql);
    if (!s) {
      cache.set(sql, (s = db.prepare(sql)));
    }
    return s;
  };
  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  // ---- meta ---------------------------------------------------------------------------------------------------------
  const getMeta = (k: string): string | null => (q('SELECT value FROM meta WHERE key = ?').get(k) as { value: string | null } | undefined)?.value ?? null;
  const setMeta = (k: string, v: string | number | null): void => {
    if (v === null) {
      q('DELETE FROM meta WHERE key = ?').run(k);
    } else {
      q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
    }
  };
  if (!getMeta('hub_id')) {
    setMeta('hub_id', `h_${ulid()}`);
  }
  // `record_tags` is each live record's tags as rows, in the order a list reads them (the triggers keep it). A store
  // from before the Feed gets the rows of the records it has, once.
  if (!getMeta('tags_indexed')) {
    tx(() => {
      db.exec('INSERT OR IGNORE INTO record_tags SELECT DISTINCT j.value, r.kind, r.time, r.id FROM records r, json_each(r.tags) j WHERE r.deleted = 0');
      setMeta('tags_indexed', 1);
    });
  }

  // ---- epochs -------------------------------------------------------------------------------------------------------
  // A feed cursor is a number, and a store whose file was put back from an older copy hands the same numbers out
  // again for other changes. So every stretch of the store's life is an epoch (spec 12 §12.6): a row made each time
  // the store is opened, with the newest change number and vector number at that moment. The rows travel with the
  // file. A cursor a client got in epoch X is from this store's history when X is a row here and the cursor is not
  // past the point where the next epoch began: what X showed beyond that point is not in this file.
  interface EpochRow {
    n: number;
    id: string;
    rev: number;
    vrev: number;
  }
  /** Begins an epoch: `vrev` is the newest vector number an earlier epoch's cursor may still name. */
  function beginEpoch(why: 'open' | 'model', vrev = Number(getMeta('vrev') ?? 0)): string {
    const id = `e_${ulid()}`;
    const rev = (q('SELECT coalesce(max(rev), 0) m FROM records').get() as { m: number }).m;
    q('INSERT INTO epochs (id, rev, vrev, began, why) VALUES (?, ?, ?, ?, ?)').run(id, rev, vrev, clock(), why);
    return id;
  }
  beginEpoch('open');
  /** The current epoch's id. Read from the store each time: another program that opened this folder began one too. */
  const epoch = (): string => (q('SELECT id FROM epochs ORDER BY n DESC LIMIT 1').get() as { id: string }).id;
  /**
   * Refuses a cursor that is not from this store's history (410 `gone`). No epoch given, or a cursor of 0, claims
   * nothing and passes: the journal hub's clients send none.
   */
  function checkCursor(feed: 'rev' | 'vrev', after: number, given: unknown, top: number): void {
    if (given === undefined || given === null || given === '' || after === 0) {
      return;
    }
    const refuse = (why: string) =>
      gone(`this cursor is not from this store's history (${why}): read the feed again from 0, and send your own records again`, { epoch: epoch(), [feed]: top });
    const row = typeof given === 'string' ? (q('SELECT n, id, rev, vrev FROM epochs WHERE id = ?').get(given) as EpochRow | undefined) : undefined;
    if (!row) {
      throw refuse('the store does not know this epoch');
    }
    const next = q('SELECT n, id, rev, vrev FROM epochs WHERE n > ? ORDER BY n LIMIT 1').get(row.n) as EpochRow | undefined;
    if (after > (next ? next[feed] : top)) {
      throw refuse('the store went back to an earlier state');
    }
  }

  /**
   * `fx` is derived from `time`: when its shape or the core's SPEC is not the one the stored readings were made with,
   * every record's is computed again, once. Not a change of the records (their `rev` stays): a client sees the new
   * reading when it reads a record again.
   */
  function refreshFx(force = false): number {
    if (!force && getMeta('fx_version') === fx.version) {
      return 0;
    }
    return tx(() => {
      const put = q('UPDATE records SET fx = ? WHERE id = ?');
      const rows = q('SELECT id, time FROM records').all() as { id: string; time: number }[];
      for (const r of rows) {
        put.run(JSON.stringify(fx(r.time)), r.id);
      }
      setMeta('fx_version', fx.version);
      return rows.length;
    });
  }
  refreshFx();

  const identity = (): StoreIdentity => {
    const hub = opts.hub?.();
    return { id: getMeta('hub_id')!, name: hub?.name ?? getMeta('hub_name') ?? 'Fractonica Hub', version: hub?.version ?? '0.0.0' };
  };

  // ---- clients ------------------------------------------------------------------------------------------------------
  const clientOut = (row: ClientRow): Client => {
    const node = row.node ? (opts.device?.(row.node) ?? null) : null;
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      platform: row.platform ?? null,
      scopes: J<Scope[]>(row.scopes, []),
      kinds: J<string[]>(row.kinds, ['*']),
      created: row.created,
      lastSeen: row.last_seen ?? null,
      ...(row.paired ? { paired: row.paired } : {}),
      ...(row.revoked ? { revoked: row.revoked } : {}),
      ...(node ? { node } : {}),
    };
  };
  const clientRow = (id: string) => q('SELECT * FROM clients WHERE id = ?').get(id) as ClientRow | undefined;
  /** id -> when last_seen was last written. */
  const seen = new Map<string, number>();

  /** The client a token belongs to, or null. Its last-seen time is written at most every 30 s. */
  function authenticate(token: unknown): Client | null {
    if (typeof token !== 'string' || !token) {
      return null;
    }
    const row = q('SELECT * FROM clients WHERE token_hash = ? AND revoked IS NULL').get(sha256(token)) as ClientRow | undefined;
    if (!row) {
      return null;
    }
    const c = clientOut(row);
    const t = clock();
    if (t - (seen.get(c.id) ?? row.last_seen ?? 0) > 30) {
      seen.set(c.id, t);
      q('UPDATE clients SET last_seen = ? WHERE id = ?').run(t, c.id);
    }
    c.lastSeen = t;
    return c;
  }
  const keyOf = (id: string, tokenHash: string): string => `${SCREEN_KEY_PREFIX}${id}_${createHmac('sha256', tokenHash).update('screen').digest('base64url')}`;
  /** The key of the page inside a client's app (spec 13 §13.13): the same each time, and over with its token. */
  function screenKey(c: Client): string {
    need(c, 'node');
    const row = clientRow(c.id);
    if (!row?.token_hash) {
      throw unauthorized();
    }
    return keyOf(c.id, row.token_hash);
  }
  /** The client whose page has this key, or null. It opens what that page needs and nothing else (server.ts). */
  function authenticateScreen(key: unknown): Client | null {
    const id = typeof key === 'string' && key.startsWith(SCREEN_KEY_PREFIX) ? key.slice(SCREEN_KEY_PREFIX.length, key.length - 44) : '';
    const row = id ? clientRow(id) : undefined;
    if (!row?.token_hash || row.revoked) {
      return null;
    }
    const [a, b] = [Buffer.from(key as string), Buffer.from(keyOf(id, row.token_hash))];
    return a.length === b.length && timingSafeEqual(a, b) ? clientOut(row) : null;
  }
  const has = (c: Client, scope: Scope): boolean => c.scopes.includes(scope);
  const need = (c: Client, scope: Scope): void => {
    if (!has(c, scope)) {
      throw forbidden(`this client lacks the ${scope} scope`, { scope });
    }
  };

  function checkScopes(scopes: unknown): Scope[] {
    if (!Array.isArray(scopes) || !scopes.every((s) => (SCOPES as readonly unknown[]).includes(s))) {
      throw bad(`scopes must be among ${SCOPES.join(', ')}`);
    }
    return [...new Set(scopes as Scope[])];
  }
  function checkKinds(kinds: unknown): string[] {
    if (!Array.isArray(kinds) || !kinds.length || !kinds.every((k) => typeof k === 'string' && GLOB_RE.test(k))) {
      throw bad('kinds must be a non-empty list of glob patterns like "journal.*"');
    }
    return [...new Set(kinds as string[])];
  }
  function checkClientKind(kind: unknown): ClientKind {
    if (!(CLIENT_KINDS as readonly unknown[]).includes(kind)) {
      throw bad(`kind must be one of ${CLIENT_KINDS.join(', ')}`);
    }
    return kind as ClientKind;
  }
  function checkName<D extends string | null>(n: unknown, d: D): string | D {
    if (n === undefined || n === null || n === '') {
      return d;
    }
    if (typeof n !== 'string' || n.length > 120) {
      throw bad('name must be a short string');
    }
    return n.trim() || d;
  }

  /** The hub's own client, made on first use (and again after an import that replaced the table). */
  function local(): Client {
    let row = clientRow(LOCAL_CLIENT_ID);
    if (!row) {
      q('INSERT INTO clients (id, name, kind, platform, device, scopes, kinds, token_hash, created) VALUES (?, ?, ?, NULL, NULL, ?, ?, NULL, ?)').run(
        LOCAL_CLIENT_ID,
        'This hub',
        'service',
        JSON.stringify(SCOPES),
        JSON.stringify(['*']),
        clock(),
      );
      row = clientRow(LOCAL_CLIENT_ID)!;
    }
    return clientOut(row);
  }
  local();
  // Every scope there is: a store from before a scope was added lists the ones of its time.
  q('UPDATE clients SET scopes = ? WHERE id = ?').run(JSON.stringify(SCOPES), LOCAL_CLIENT_ID);

  function listClients(): (Client & { records: number })[] {
    const counts = new Map((q('SELECT source, count(*) n FROM records WHERE deleted = 0 GROUP BY source').all() as { source: string; n: number }[]).map((r) => [r.source, r.n]));
    return (q('SELECT * FROM clients ORDER BY created').all() as ClientRow[]).map((row) => ({ ...clientOut(row), records: counts.get(row.id) ?? 0 }));
  }
  function getClient(id: string): Client | null {
    const row = clientRow(id);
    return row ? clientOut(row) : null;
  }
  function patchClient(id: string, body: unknown): Client {
    const row = clientRow(id);
    if (!row) {
      throw notFound('no such client');
    }
    if (!isObj(body)) {
      throw bad('body must be an object');
    }
    const name = checkName(body.name, row.name);
    const scopes = body.scopes === undefined ? J<Scope[]>(row.scopes, []) : checkScopes(body.scopes);
    const kinds = body.kinds === undefined ? J<string[]>(row.kinds, ['*']) : checkKinds(body.kinds);
    q('UPDATE clients SET name = ?, scopes = ?, kinds = ? WHERE id = ?').run(name, JSON.stringify(scopes), JSON.stringify(kinds), id);
    events.emit('clients');
    if (JSON.stringify(scopes) !== row.scopes || JSON.stringify(kinds) !== row.kinds) {
      // What the client may do changed: its open streams end and its held requests go on under the new rights.
      events.emit('rights', id);
    }
    return getClient(id)!;
  }
  /** The token stops working; the client's records stay, and it stays in the list so they keep a name. */
  function revokeClient(id: string): Client {
    if (id === LOCAL_CLIENT_ID) {
      throw forbidden('the hub\'s own client cannot be revoked');
    }
    const r = q('UPDATE clients SET revoked = ?, token_hash = NULL WHERE id = ? AND revoked IS NULL').run(clock(), id);
    if (!r.changes) {
      throw notFound('no such client');
    }
    events.emit('clients');
    events.emit('revoked', id);
    return getClient(id)!;
  }
  /** The device a client is (its id), whatever the fleet says of it; null when it is none. */
  const nodeOf = (id: string): string | null => clientRow(id)?.node ?? null;
  /** The client with a working token that is this device, or null. */
  function clientOfNode(deviceId: string): Client | null {
    const row = q('SELECT * FROM clients WHERE node = ? AND revoked IS NULL').get(deviceId) as ClientRow | undefined;
    return row ? clientOut(row) : null;
  }
  /** Notes which device a client is; null: none any more. Only records/node.ts, which enrols and releases it. */
  function setNode(id: string, deviceId: string | null): void {
    if (q('UPDATE clients SET node = ? WHERE id = ? AND node IS NOT ?').run(deviceId, id, deviceId).changes) {
      events.emit('clients');
    }
  }
  /** Makes a client and its token at once (tests; a script that cannot redeem a code). The token is answered once. */
  function createClient(c: { name?: string; kind?: ClientKind; platform?: string | null; device?: string | null; scopes?: readonly Scope[]; kinds?: readonly string[] }): { client: Client; token: string } {
    const kind = checkClientKind(c.kind ?? 'service');
    const token = newToken();
    const id = `c_${ulid()}`;
    q('INSERT INTO clients (id, name, kind, platform, device, scopes, kinds, token_hash, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      checkName(c.name, 'Client'),
      kind,
      c.platform ?? null,
      c.device ?? null,
      JSON.stringify(checkScopes(c.scopes ?? ['read', 'write', 'search'])),
      JSON.stringify(checkKinds(c.kinds ?? ['*'])),
      sha256(token),
      clock(),
    );
    events.emit('clients');
    return { client: getClient(id)!, token };
  }

  // ---- pairing ------------------------------------------------------------------------------------------------------
  /**
   * The link a QR code carries. A client must ignore query parameters it does not know: a later hub may add one (a
   * key fingerprint for a pinned TLS port, design unify-u1 D14).
   */
  function pairLink(code: string, base?: string): string {
    const url = base ?? opts.publicUrl?.() ?? 'http://localhost:7424';
    return `fractonica://pair?hub=${encodeURIComponent(url)}&code=${showCode(code)}`;
  }
  /** A one-time code a client turns into a token with `redeem`. `hubUrl` replaces the base URL in the link. */
  function createPairing(body: PairingInput = {}, hubUrl?: string): Pairing {
    if (!isObj(body)) {
      throw bad('body must be an object');
    }
    const scopes = body.scopes === undefined ? (['read', 'write', 'search'] as Scope[]) : checkScopes(body.scopes);
    const kinds = body.kinds === undefined ? ['*'] : checkKinds(body.kinds);
    const ttl = body.ttl === undefined ? 600 : Number(body.ttl);
    if (!(ttl >= 30 && ttl <= 30 * 86400)) {
      throw bad('ttl must be 30 s … 30 days');
    }
    const kind = body.kind === undefined ? null : checkClientKind(body.kind);
    const code = newCode();
    const t = clock();
    q('DELETE FROM pairings WHERE expires < ?').run(t);
    q('INSERT INTO pairings (code_hash, name, kind, scopes, kinds, created, expires, setup) VALUES (?, ?, ?, ?, ?, ?, ?, 0)').run(
      sha256(code),
      checkName(body.name, null),
      kind,
      JSON.stringify(scopes),
      JSON.stringify(kinds),
      t,
      t + ttl,
    );
    return { code: showCode(code), expires: t + ttl, link: pairLink(code, hubUrl) };
  }

  /** Prefixes of the kinds a client without `admin` may hand to a service it pairs (`createDelegatedPairing`). */
  const DELEGABLE = ['dispatch.'];

  /**
   * A pairing code made by a client without `admin` (spec 13 §13.3): for a `service` only, with at most the maker's
   * `read` and `write`, its kinds all under a delegable prefix (`dispatch.*`), for an hour at most. Needs `write`.
   */
  function createDelegatedPairing(client: Client, body: PairingInput = {}): Pairing {
    need(client, 'write');
    if (!isObj(body)) {
      throw bad('body must be an object');
    }
    const kind = body.kind ?? 'service';
    if (kind !== 'service') {
      throw forbidden('without admin, only a service can be paired');
    }
    const kinds = body.kinds === undefined ? ['dispatch.*'] : checkKinds(body.kinds);
    if (!kinds.every((k) => DELEGABLE.some((p) => k.startsWith(p)))) {
      throw forbidden(`without admin, only kinds under ${DELEGABLE.map((p) => `${p}*`).join(', ')}`);
    }
    const scopes = body.scopes === undefined ? (['read', 'write'] as Scope[]) : checkScopes(body.scopes);
    if (!scopes.every((s) => (s === 'read' || s === 'write') && has(client, s))) {
      throw forbidden('without admin, only read and write the maker has');
    }
    const ttl = body.ttl === undefined ? 1800 : Number(body.ttl);
    if (!(ttl >= 30 && ttl <= 3600)) {
      throw bad('ttl must be 30 s … 1 hour');
    }
    return createPairing({ name: body.name ?? 'Fractonica Dispatch', kind, scopes, kinds, ttl });
  }

  /** Codes that are one client's own (createMove), by their hash. Not kept: a hub that restarts forgets ten minutes. */
  const moves = new Map<string, { client: string; expires: number }>();
  /**
   * A one-time code with which a client goes on from another place (spec 13 §13.3): whoever redeems it is this client,
   * with a new token, and the old token is over. A browser needs it: what a page keeps under http, the same page
   * under https does not see.
   */
  function createMove(client: Client): { code: string; expires: number } {
    const t = clock();
    for (const [hash, m] of moves) {
      if (m.expires < t || m.client === client.id) {
        moves.delete(hash);
      }
    }
    const code = newCode();
    moves.set(sha256(code), { client: client.id, expires: t + 600 });
    return { code: showCode(code), expires: t + 600 };
  }

  /** address -> the times of its wrong codes in the last minute. */
  const failures = new Map<string, number[]>();

  /** Turns a code into a client and its token (spec 13 §13.3). More than 10 wrong codes a minute from one address: 429. */
  function redeem(body: unknown, address = '?'): { client: Pick<Client, 'id' | 'name' | 'kind' | 'scopes' | 'kinds'>; token: string; hub: StoreIdentity } {
    const t = clock();
    const recent = (failures.get(address) ?? []).filter((x) => t - x < 60);
    if (recent.length) {
      failures.set(address, recent);
    } else {
      failures.delete(address);
    }
    if (recent.length >= 10) {
      throw rateLimited('too many wrong codes; wait a minute');
    }
    if (!isObj(body)) {
      throw bad('body must be an object');
    }
    const code = normCode(body.code);
    const move = moves.get(sha256(code));
    const mover = move && move.expires >= t ? getClient(move.client) : null;
    if (mover && mover.revoked === undefined) {
      moves.delete(sha256(code));
      const token = newToken();
      q('UPDATE clients SET token_hash = ?, last_seen = ? WHERE id = ?').run(sha256(token), t, mover.id);
      events.emit('clients');
      events.emit('moved', mover.id); // whatever still holds the old token is over
      return { client: { id: mover.id, name: mover.name, kind: mover.kind, scopes: mover.scopes, kinds: mover.kinds }, token, hub: identity() };
    }
    type PairingRow = { code_hash: string; name: string | null; kind: ClientKind | null; scopes: string; kinds: string; expires: number };
    const row = code.length === 8 ? (q('SELECT * FROM pairings WHERE code_hash = ?').get(sha256(code)) as PairingRow | undefined) : undefined;
    if (!row || row.expires < t) {
      recent.push(t);
      failures.set(address, recent);
      throw notFound('unknown or expired code');
    }
    const kind = checkClientKind(body.kind ?? row.kind ?? 'device');
    const name = checkName(body.name, row.name ?? 'Device');
    const platform = typeof body.platform === 'string' ? body.platform.slice(0, 120) : null;
    const device = typeof body.device === 'string' && body.device ? body.device.slice(0, 200) : null;
    const token = newToken();
    let changed = false; // what a known client may do is not what it was
    const id = tx(() => {
      q('DELETE FROM pairings WHERE code_hash = ?').run(row.code_hash);
      // The same install pairing again keeps its client (and its records' source): only the token changes.
      const prior = device ? (q('SELECT * FROM clients WHERE device = ? AND revoked IS NULL').get(device) as ClientRow | undefined) : undefined;
      if (prior) {
        changed = prior.scopes !== row.scopes || prior.kinds !== row.kinds;
        q('UPDATE clients SET name = ?, kind = ?, platform = ?, scopes = ?, kinds = ?, token_hash = ?, last_seen = ?, paired = ? WHERE id = ?').run(
          name,
          kind,
          platform,
          row.scopes,
          row.kinds,
          sha256(token),
          t,
          t,
          prior.id,
        );
        return prior.id;
      }
      const fresh = `c_${ulid()}`;
      q('INSERT INTO clients (id, name, kind, platform, device, scopes, kinds, token_hash, created, last_seen, paired) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        fresh,
        name,
        kind,
        platform,
        device,
        row.scopes,
        row.kinds,
        sha256(token),
        t,
        t,
        t,
      );
      return fresh;
    });
    const c = getClient(id)!;
    events.emit('clients');
    if (changed) {
      events.emit('rights', id); // as a change by an admin (patchClient): without `node` it is no device from here on
    }
    return { client: { id: c.id, name: c.name, kind: c.kind, scopes: c.scopes, kinds: c.kinds }, token, hub: identity() };
  }

  // ---- kind filters -------------------------------------------------------------------------------------------------
  /** SQL for "kind matches one of the client's kinds and (if given) one of the requested globs". */
  function kindSQL(client: Client, requested: string[], col = 'kind'): { sql: string; params: string[] } {
    const parts: string[] = [];
    const params: string[] = [];
    for (const set of [client.kinds, requested]) {
      if (!set || !set.length || set.includes('*')) {
        continue;
      }
      parts.push(`(${set.map(() => `${col} GLOB ?`).join(' OR ')})`);
      params.push(...set);
    }
    return { sql: parts.length ? parts.join(' AND ') : '1', params };
  }
  const canSeeKind = (client: Client, kind: string): boolean => matchesAny(kind, client.kinds);
  /** Refuses a client that may not write records of this kind. */
  const needWrite = (client: Client, kind: string): void => {
    need(client, 'write');
    if (!canSeeKind(client, kind)) {
      throw forbidden(`this client may not write ${kind}`, { kind });
    }
  };
  function checkGlobs(list: unknown, what = 'kind'): string[] {
    const l = ([] as unknown[]).concat(list ?? []).filter((x) => x !== '');
    for (const g of l) {
      if (typeof g !== 'string' || !GLOB_RE.test(g)) {
        throw bad(`${what} must be a kind or a glob like journal.*`);
      }
    }
    return l as string[];
  }

  // ---- records ------------------------------------------------------------------------------------------------------
  const recordOut = (row: RecordRow): StoredRecord => ({
    id: row.id,
    kind: row.kind,
    time: row.time,
    end: row.end_time ?? null,
    zone: row.zone ?? null,
    data: J<Record<string, unknown>>(row.data, {}),
    text: row.text ?? null,
    tags: J<string[]>(row.tags, []),
    blobs: J<StoredRecord['blobs']>(row.blobs, []),
    created: row.created,
    updated: row.updated,
    deleted: !!row.deleted,
    source: row.source,
    editor: row.editor,
    rev: row.rev,
    fx: J<StoredRecord['fx']>(row.fx, null),
  });
  const getRow = (id: string) => q('SELECT * FROM records WHERE id = ?').get(id) as RecordRow | undefined;
  const maxRev = (): number => (q('SELECT coalesce(max(rev), 0) m FROM records').get() as { m: number }).m;

  type PendingEvent = [name: string, data: unknown];
  let pendingEvents: PendingEvent[] = [];
  const flush = () => {
    const evs = pendingEvents;
    pendingEvents = [];
    for (const [name, data] of evs) {
      events.emit(name, data);
    }
  };
  /** A transaction whose events go out after it commits, and not at all when it does not. */
  const run = <T>(fn: () => T): T => {
    try {
      return tx(fn);
    } catch (e) {
      pendingEvents = [];
      throw e;
    } finally {
      flush();
    }
  };

  interface WriteResult {
    status: 200 | 201;
    record: StoredRecord;
    changed: boolean;
  }

  /**
   * Decides one write (spec 12 §12.4), inside the caller's transaction. `own`: a write the hub composes itself (the
   * tombstone of a DELETE), which is not held to the clock rule.
   */
  function writeOne(client: Client, id: unknown, body: unknown, own = false): WriteResult {
    need(client, 'write');
    const inc = normalizeRecord(id, body);
    needWrite(client, inc.kind);
    if (!own && inc.updated > clock() + maxAhead) {
      // Under the last-writer rule a version from a clock far ahead would beat every later edit until that time comes.
      throw bad('updated is more than a day ahead of the hub\'s clock: check the clock of the device that wrote it', { reason: 'updated_ahead', now: clock() });
    }
    const cur = getRow(inc.id);
    if (cur) {
      if (!canSeeKind(client, cur.kind)) {
        throw forbidden(`this client may not write ${cur.kind}`, { kind: cur.kind });
      }
      // Only its source edits a record, except journal.* (an entry made on the phone is corrected on the Mac).
      const journal = cur.kind.startsWith('journal.') && inc.kind.startsWith('journal.');
      if (cur.source !== client.id && !has(client, 'admin') && !journal) {
        throw forbidden('this record belongs to another client');
      }
    }
    const chash = contentHash(inc);
    if (cur) {
      const current = () => recordOut(cur);
      if (cur.updated > inc.updated) {
        throw conflict('the hub has a newer version', { current: current() });
      }
      if (cur.updated === inc.updated) {
        if (cur.chash === chash) {
          return { status: 200, record: current(), changed: false };
        }
        if (chash < cur.chash) {
          throw conflict('same updated, the hub keeps its version (tie break)', { current: current() });
        }
      }
    }
    if (!inc.deleted) {
      const hashes = [...new Set(inc.blobs.map((b) => b.hash))];
      const missing = hashes.filter((h) => !q('SELECT 1 FROM blobs WHERE hash = ?').get(h));
      if (missing.length) {
        throw unprocessable('upload the blobs first', { missing });
      }
    }
    return { status: cur ? 200 : 201, record: store({ source: client.id, editor: client.id }, inc, cur, chash), changed: true };
  }

  /** Stores a decided write. `who.source` is kept only for a new id: a record's source never changes. */
  function store(who: { source: string; editor: string }, r: RecordFields, cur: RecordRow | undefined, chash: string): StoredRecord {
    const rev = maxRev() + 1;
    const t = clock();
    const { title, body } = searchable(r);
    const input = r.deleted ? null : embeddingInput(r);
    const esig = input?.sig ?? null;
    q(`INSERT INTO records (id, kind, time, end_time, zone, data, text, tags, blobs, created, updated, deleted, source, editor, rev, fx, search, chash, esig)
       VALUES (@id, @kind, @time, @end, @zone, @data, @text, @tags, @blobs, @created, @updated, @deleted, @source, @editor, @rev, @fx, @search, @chash, @esig)
       ON CONFLICT(id) DO UPDATE SET kind = @kind, time = @time, end_time = @end, zone = @zone, data = @data, text = @text,
         tags = @tags, blobs = @blobs, created = @created, updated = @updated, deleted = @deleted, editor = @editor,
         rev = @rev, fx = @fx, search = @search, chash = @chash, esig = @esig`).run({
      id: r.id,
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
      source: cur?.source ?? who.source,
      editor: who.editor,
      rev,
      fx: JSON.stringify(fx(r.time)),
      search: r.deleted ? '' : fold(`${title}\n${body}`),
      chash,
      esig,
    });
    // Blob references (live records only); a hash that loses its last reference starts its grace period now.
    const before = (q('SELECT hash FROM record_blobs WHERE record = ?').all(r.id) as { hash: string }[]).map((x) => x.hash);
    q('DELETE FROM record_blobs WHERE record = ?').run(r.id);
    if (!r.deleted) {
      for (const b of r.blobs) {
        q('INSERT OR IGNORE INTO record_blobs (record, hash) VALUES (?, ?)').run(r.id, b.hash);
        q("UPDATE blobs SET type = ? WHERE hash = ? AND (type IS NULL OR type = '' OR type = 'application/octet-stream')").run(b.type, b.hash);
      }
    }
    for (const h of before) {
      q('UPDATE blobs SET seen = ? WHERE hash = ?').run(t, h);
    }
    // Vectors are kept when what the worker would embed is unchanged.
    const unchanged = cur && !cur.deleted && esig && cur.esig === esig;
    if (!unchanged) {
      dropVectors(r.id);
      if (esig) {
        enqueue(r.id, esig);
      } else {
        q('DELETE FROM jobs WHERE record = ?').run(r.id);
      }
    }
    const out = recordOut(getRow(r.id)!);
    pendingEvents.push(['change', { rev, id: r.id, kind: r.kind, deleted: r.deleted }]);
    return out;
  }

  /**
   * A record that comes from another store (import.ts, a merge): the last-writer rule alone decides, and its source
   * and editor are kept. No ownership, kind or clock rule (the other store applied them), and its files are not
   * required to be here yet. Inside the caller's `transaction`. True when it was written.
   */
  function mergeRecord(fields: RecordFields, who: { source: string; editor: string }): boolean {
    const cur = getRow(fields.id);
    const chash = contentHash(fields);
    if (cur && (cur.updated > fields.updated || (cur.updated === fields.updated && chash <= cur.chash))) {
      return false;
    }
    store(who, fields, cur, chash);
    return true;
  }

  /** Creates or replaces one record: 201 new, 200 replaced or unchanged; throws 409 when the store's is newer. */
  const putRecord = (client: Client, id: unknown, body: unknown): WriteResult => run(() => writeOne(client, id, body));

  type BatchItem = { id: unknown; status: number; record?: StoredRecord; error?: { code: string; message: string; details?: Record<string, unknown> } };

  /** Up to 500 records, each decided as its own PUT. */
  function batch(client: Client, body: unknown): { results: BatchItem[] } {
    need(client, 'write');
    if (!isObj(body) || !Array.isArray(body.records)) {
      throw bad('body must be { "records": [...] }');
    }
    if (body.records.length > 500) {
      throw bad('at most 500 records per batch');
    }
    const records = body.records as unknown[];
    return run(() => ({
      results: records.map((r): BatchItem => {
        const id = isObj(r) ? r.id : undefined;
        try {
          const { status, record } = writeOne(client, id, r);
          return { id, status, record };
        } catch (e) {
          if (!(e instanceof ApiError)) {
            throw e;
          }
          return { id, status: e.status, error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } };
        }
      }),
    }));
  }

  /** Writes a tombstone that wins: now, or just after the stored version when that is ahead of the hub's clock. */
  function deleteRecord(client: Client, id: string): { status: 200; record: StoredRecord } {
    need(client, 'write');
    return run(() => {
      const cur = getRow(id);
      if (!cur || !canSeeKind(client, cur.kind)) {
        throw notFound('no such record');
      }
      if (cur.deleted) {
        return { status: 200 as const, record: recordOut(cur) };
      }
      const updated = Math.max(clock(), cur.updated + 0.001);
      const { record } = writeOne(client, id, { kind: cur.kind, time: cur.time, end: cur.end_time, zone: cur.zone, created: cur.created, updated, deleted: true }, true);
      return { status: 200 as const, record };
    });
  }

  function getRecord(client: Client, id: string): StoredRecord {
    need(client, 'read');
    const row = ID_RE.test(id) ? getRow(id) : undefined;
    if (!row || !canSeeKind(client, row.kind)) {
      throw notFound('no such record');
    }
    return recordOut(row);
  }

  const encCursor = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const decCursor = (s: unknown): [number, string] => {
    try {
      const v = JSON.parse(Buffer.from(String(s), 'base64url').toString()) as unknown;
      if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'string') {
        return [v[0], v[1]];
      }
    } catch {
      // below
    }
    throw bad('bad cursor');
  };
  const clampInt = (v: unknown, d: number, lo: number, hi: number, what: string): number => {
    if (v === undefined || v === null || v === '') {
      return d;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) {
      throw bad(`${what} must be a number`);
    }
    return Math.max(lo, Math.min(hi, Math.floor(n)));
  };
  const optNum = (v: unknown, what: string): number | null => {
    if (v === undefined || v === null || v === '') {
      return null;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) {
      throw bad(`${what} must be Unix seconds`);
    }
    return n;
  };
  const strings = (v: unknown): string[] => ([] as unknown[]).concat(v ?? []).filter((x): x is string => typeof x === 'string' && x !== '');

  /** Newest `time` first, tombstones left out. */
  function listRecords(client: Client, p: { kind?: unknown; source?: unknown; tag?: unknown; since?: unknown; until?: unknown; q?: unknown; limit?: unknown; cursor?: unknown } = {}): { records: StoredRecord[]; cursor: string | null; more: boolean } {
    need(client, 'read');
    const limit = clampInt(p.limit, 50, 1, 500, 'limit');
    const k = kindSQL(client, checkGlobs(p.kind));
    const where = ['deleted = 0', k.sql];
    const params: (string | number)[] = [...k.params];
    const sources = strings(p.source);
    if (sources.length) {
      where.push(`source IN (${sources.map(() => '?').join(',')})`);
      params.push(...sources);
    }
    const since = optNum(p.since, 'since');
    const until = optNum(p.until, 'until');
    if (since !== null) {
      where.push('time >= ?');
      params.push(since);
    }
    if (until !== null) {
      where.push('time <= ?');
      params.push(until);
    }
    for (const tag of strings(p.tag)) {
      where.push('EXISTS (SELECT 1 FROM json_each(records.tags) WHERE value = ?)');
      params.push(tag);
    }
    for (const t of terms(p.q ?? '')) {
      where.push('instr(search, ?) > 0');
      params.push(t);
    }
    if (p.cursor) {
      const [t, id] = decCursor(p.cursor);
      where.push('(time < ? OR (time = ? AND id < ?))');
      params.push(t, t, id);
    }
    const rows = q(`SELECT * FROM records WHERE ${where.join(' AND ')} ORDER BY time DESC, id DESC LIMIT ?`).all(...params, limit + 1) as RecordRow[];
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { records: page.map(recordOut), cursor: last ? encCursor([last.time, last.id]) : null, more };
  }

  /**
   * The timeline (design feed-f1): like `listRecords`, newest `time` first, for a filter of several choices: any of
   * `kinds` (globs), and of each list in `tags` any one. Each kind and tag is read from its own index and the answers
   * are merged, so a filter that matches little or nothing in a large store costs no scan of it.
   */
  function timeline(client: Client, p: { kinds?: unknown; tags?: string[][]; since?: number; until?: number; q?: unknown; limit?: number; cursor?: string }): { records: StoredRecord[]; cursor: string | null; more: boolean } {
    need(client, 'read');
    const limit = clampInt(p.limit, 50, 1, 500, 'limit');
    const k = kindSQL(client, checkGlobs(p.kinds));
    const kindsHere = q(
      `WITH RECURSIVE k(kind) AS (SELECT min(kind) FROM records UNION ALL SELECT (SELECT min(kind) FROM records WHERE kind > k.kind) FROM k WHERE k.kind IS NOT NULL)
       SELECT kind FROM k WHERE kind IS NOT NULL AND ${k.sql}`,
    ).all(...k.params) as { kind: string }[];
    const [drive, ...others] = p.tags ?? [];
    const words = terms(p.q ?? '');
    const from = p.cursor ? decCursor(p.cursor) : null;
    const time = drive ? 't.time' : 'r.time';
    const id = drive ? 't.record' : 'r.id';
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (p.since !== undefined) {
      where.push(`${time} >= ?`);
      params.push(p.since);
    }
    if (p.until !== undefined) {
      where.push(`${time} <= ?`);
      params.push(p.until);
    }
    if (from) {
      where.push(`(${time}, ${id}) < (?, ?)`);
      params.push(...from);
    }
    for (const tags of others) {
      where.push(`EXISTS (SELECT 1 FROM record_tags o WHERE o.tag IN (${tags.map(() => '?').join(',')}) AND o.kind = t.kind AND o.time = t.time AND o.record = t.record)`);
      params.push(...tags);
    }
    for (const w of words) {
      where.push('instr(r.search, ?) > 0');
      params.push(w);
    }
    const rest = `${where.map((w) => ` AND ${w}`).join('')} ORDER BY ${time} DESC, ${id} DESC LIMIT ${limit + 1}`;
    const found = new Map<string, number>();
    const read = (sql: string, ...lead: string[]) => {
      for (const r of q(sql + rest).all(...lead, ...params) as { id: string; time: number }[]) {
        found.set(r.id, r.time);
      }
    };
    for (const { kind } of kindsHere) {
      if (!drive) {
        read('SELECT r.id, r.time FROM records r WHERE r.deleted = 0 AND r.kind = ?', kind);
        continue;
      }
      for (const tag of drive) {
        read(`SELECT t.record id, t.time FROM record_tags t${words.length ? ' JOIN records r ON r.id = t.record' : ''} WHERE t.tag = ? AND t.kind = ?`, tag, kind);
      }
    }
    // As SQLite orders ids: by their bytes (they are ASCII).
    const all = [...found].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
    const page = all.slice(0, limit);
    const last = page.at(-1);
    return { records: page.map(([x]) => recordOut(getRow(x)!)), cursor: last ? encCursor([last[1], last[0]]) : null, more: all.length > limit };
  }

  /** The `time` a page's cursor stands at. */
  const cursorTime = (cursor: string): number => decCursor(cursor)[0];

  /** The tags that begin with `prefix`, without it, in order: which boards or capabilities the store has records of. */
  function tagsFrom(client: Client, prefix: string): string[] {
    need(client, 'read');
    if (!client.kinds.includes('*')) {
      throw forbidden('only a client that reads every kind may list the tags');
    }
    const next = q('SELECT min(tag) tag FROM record_tags WHERE tag > ?');
    const out: string[] = [];
    for (let tag = prefix; ; ) {
      const row = next.get(tag) as { tag: string | null };
      if (!row.tag?.startsWith(prefix)) {
        return out;
      }
      tag = row.tag;
      out.push(tag.slice(prefix.length));
    }
  }

  /**
   * How many records carry a tag, and the ids of those past the last `keep` that were made (a hundred at most), only
   * among those made at `since` (Unix s) or later. By when they were made, not by their time: a curve's is its beginning.
   */
  function tagged(client: Client, tag: string, keep = Number.MAX_SAFE_INTEGER, since = 0): { count: number; past: string[] } {
    need(client, 'read');
    if (!client.kinds.includes('*')) {
      throw forbidden('only a client that reads every kind may count a tag');
    }
    const { n } = q('SELECT count(*) n FROM record_tags WHERE tag = ?').get(tag) as { n: number };
    const past = n > keep ? (q('SELECT t.record FROM record_tags t JOIN records r ON r.id = t.record WHERE t.tag = ? AND r.created >= ? ORDER BY r.created DESC, r.rev DESC LIMIT 100 OFFSET ?').all(tag, since, keep) as { record: string }[]).map((r) => r.record) : [];
    return { count: n, past };
  }

  /** The sync feed: oldest change first, tombstones included; a record appears once, at its latest change. */
  function changes(client: Client, p: { after?: unknown; epoch?: unknown; kind?: unknown; limit?: unknown } = {}): { changes: StoredRecord[]; cursor: number; more: boolean; epoch: string } {
    need(client, 'read');
    const after = clampInt(p.after, 0, 0, Number.MAX_SAFE_INTEGER, 'after');
    const limit = clampInt(p.limit, 200, 1, 1000, 'limit');
    const top = maxRev();
    checkCursor('rev', after, p.epoch, top);
    const k = kindSQL(client, checkGlobs(p.kind));
    const rows = q(`SELECT * FROM records WHERE rev > ? AND ${k.sql} ORDER BY rev LIMIT ?`).all(after, ...k.params, limit + 1) as RecordRow[];
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    // The cursor covers the changes the filter left out, so a client of few kinds does not read them again.
    return { changes: page.map(recordOut), cursor: more ? page.at(-1)!.rev : Math.max(after, top), more, epoch: epoch() };
  }

  interface KindRow {
    kind: string;
    count: number;
    sources: { id: string; name: string; count: number }[];
    first: number;
    last: number;
  }
  function kinds(client: Client): { kinds: KindRow[] } {
    need(client, 'read');
    const names = new Map((q('SELECT id, name FROM clients').all() as { id: string; name: string }[]).map((r) => [r.id, r.name]));
    const by = new Map<string, KindRow>();
    const rows = q('SELECT kind, source, count(*) n, min(time) first, max(time) last FROM records WHERE deleted = 0 GROUP BY kind, source').all() as { kind: string; source: string; n: number; first: number; last: number }[];
    for (const r of rows) {
      if (!canSeeKind(client, r.kind)) {
        continue;
      }
      let k = by.get(r.kind);
      if (!k) {
        by.set(r.kind, (k = { kind: r.kind, count: 0, sources: [], first: r.first, last: r.last }));
      }
      k.count += r.n;
      k.first = Math.min(k.first, r.first);
      k.last = Math.max(k.last, r.last);
      k.sources.push({ id: r.source, name: names.get(r.source) ?? r.source, count: r.n });
    }
    return { kinds: [...by.values()].sort((a, b) => b.count - a.count) };
  }

  // ---- blobs (bookkeeping; the bytes are in blobs.ts) ---------------------------------------------------------------
  type BlobRow = { hash: string; type: string | null; size: number; created: number; seen: number };
  const blobRow = (hash: string) => q('SELECT * FROM blobs WHERE hash = ?').get(hash) as BlobRow | undefined;

  function missingBlobs(client: Client, body: unknown): { missing: string[] } {
    need(client, 'write');
    if (!isObj(body) || !Array.isArray(body.hashes) || body.hashes.length > 10000) {
      throw bad('body must be { "hashes": [...] }');
    }
    const hashes = (body.hashes as unknown[]).map((h) => String(h).toLowerCase());
    return { missing: hashes.filter((h) => !blobRow(h)) };
  }
  /** Records that a blob's bytes are on disk; true when it is new. */
  function blobAdded(hash: string, type: string | null, size: number): boolean {
    const t = clock();
    const had = blobRow(hash);
    if (had) {
      q("UPDATE blobs SET seen = ?, type = coalesce(nullif(?, 'application/octet-stream'), type) WHERE hash = ?").run(t, type || null, hash);
    } else {
      q('INSERT INTO blobs (hash, type, size, created, seen) VALUES (?, ?, ?, ?, ?)').run(hash, type || null, size, t, t);
    }
    return !had;
  }
  /** Who may fetch a blob: `read` and a live record it can read naming it; the worker, any live record's blob. */
  function blobAccess(client: Client, hash: string): { hash: string; type: string; size: number } | null {
    const row = blobRow(hash);
    if (!row) {
      return null;
    }
    const kindsOf = (q('SELECT r.kind FROM record_blobs b JOIN records r ON r.id = b.record WHERE b.hash = ? AND r.deleted = 0').all(hash) as { kind: string }[]).map((x) => x.kind);
    const ok = (has(client, 'worker') && kindsOf.length > 0) || (has(client, 'read') && kindsOf.some((k) => canSeeKind(client, k)));
    return ok ? { hash, type: row.type || 'application/octet-stream', size: row.size } : null;
  }
  /** The hashes no live record has named for the grace period: their rows are removed, the caller deletes the files. */
  function collectBlobs(): string[] {
    const t = clock();
    q('UPDATE blobs SET seen = ? WHERE hash IN (SELECT hash FROM record_blobs)').run(t);
    const dead = (q('SELECT hash FROM blobs WHERE seen < ? AND hash NOT IN (SELECT hash FROM record_blobs)').all(t - blobGrace) as { hash: string }[]).map((r) => r.hash);
    for (const h of dead) {
      q('DELETE FROM blobs WHERE hash = ?').run(h);
    }
    return dead;
  }

  // ---- vectors ------------------------------------------------------------------------------------------------------
  /** Every live vector in memory, for brute-force search: record -> its parts. */
  const vecs = new Map<string, { part: string; vec: Float32Array }[]>();
  const loadVectors = () => {
    vecs.clear();
    for (const r of q('SELECT record, part, vec FROM vectors WHERE part IS NOT NULL').all() as { record: string; part: string; vec: Buffer }[]) {
      let list = vecs.get(r.record);
      if (!list) {
        vecs.set(r.record, (list = []));
      }
      list.push({ part: r.part, vec: vectorOf(r.vec) });
    }
  };
  loadVectors();
  const nextVrev = (): number => {
    const v = Number(getMeta('vrev') ?? 0) + 1;
    setMeta('vrev', v);
    return v;
  };
  /** Drops a record's vectors; the feed gets one "forget" entry for it (an older forget entry is replaced). */
  function dropVectors(record: string): void {
    const had = (q('SELECT count(*) n FROM vectors WHERE record = ? AND part IS NOT NULL').get(record) as { n: number }).n;
    if (!had) {
      return;
    }
    q('DELETE FROM vectors WHERE record = ?').run(record);
    const vrev = nextVrev();
    q('INSERT INTO vectors (vrev, record, part, vec) VALUES (?, ?, NULL, NULL)').run(vrev, record);
    vecs.delete(record);
    pendingEvents.push(['vector', { vrev, record }]);
  }
  function storeVectors(record: string, parts: { part: string; vec: Float32Array }[]): void {
    dropVectors(record);
    if (!parts.length) {
      return;
    }
    const list: { part: string; vec: Float32Array }[] = [];
    for (const { part, vec } of parts) {
      const vrev = nextVrev();
      q('INSERT INTO vectors (vrev, record, part, vec) VALUES (?, ?, ?, ?)').run(vrev, record, part, vectorBytes(vec));
      list.push({ part, vec });
      pendingEvents.push(['vector', { vrev, record }]);
    }
    vecs.set(record, list);
  }
  /**
   * Whether vectors of this model, made by another store (import.ts, a merge), can stand beside this store's: it is the
   * model this store uses, or this store has no vectors yet and can start with theirs.
   */
  const takesVectorsOf = (from: { model: string; dim: number }): boolean => {
    const empty = !q('SELECT 1 FROM vectors WHERE part IS NOT NULL LIMIT 1').get();
    const [m, d] = [getMeta('model'), getMeta('dim')];
    return m === null ? empty : m === from.model && (d === null || Number(d) === from.dim);
  };
  /**
   * Takes over the vectors another store made for a record, so that the worker need not make them again: when the
   * record here would be embedded from the same text and files (`esig`), and has none yet. Inside the caller's
   * `transaction`, after `takesVectorsOf`. True when they were taken; the record's job is then done.
   */
  function adoptVectors(record: string, esig: string, from: { model: string; dim: number }, parts: { part: string; vec: Buffer }[]): boolean {
    const cur = getRow(record);
    if (!cur || cur.deleted || cur.esig !== esig || vecs.has(record) || !parts.length || parts.some((p) => p.vec.length !== from.dim * 4)) {
      return false;
    }
    setMeta('model', from.model);
    setMeta('dim', from.dim);
    storeVectors(record, parts.map((p) => ({ part: p.part, vec: vectorOf(p.vec) })));
    q('DELETE FROM jobs WHERE record = ?').run(record);
    return true;
  }
  const model = (): string => getMeta('model') ?? DEFAULT_MODEL;
  const modelDim = (): number => Number(getMeta('dim') ?? 768);

  /** The worker reports a model: another one than the vectors were made with drops them all and embeds again. */
  function adoptModel(name: unknown): void {
    if (typeof name !== 'string' || !name) {
      return;
    }
    const cur = getMeta('model');
    if (cur === name) {
      return;
    }
    setMeta('model', name);
    if (cur === null && !q('SELECT 1 FROM vectors LIMIT 1').get()) {
      return;
    }
    q('DELETE FROM vectors').run();
    setMeta('vrev', 0);
    setMeta('dim', null);
    // The vector numbers start again: a vector cursor from before is refused, a change cursor is not.
    beginEpoch('model', 0);
    vecs.clear();
    for (const r of q('SELECT id, esig FROM records WHERE deleted = 0 AND esig IS NOT NULL').all() as { id: string; esig: string }[]) {
      enqueue(r.id, r.esig);
    }
    pendingEvents.push(['model', { model: name }]);
  }

  interface VectorEntry {
    record: string;
    part: string | null;
    /** Base64 of little-endian Float32 at the asked size; null in a "forget" entry. */
    vector: string | null;
    vrev: number;
  }
  /** The vector feed: a device keeps a copy of every part's vector and ranks a query on its own. */
  function vectorsFeed(
    client: Client,
    p: { after?: unknown; epoch?: unknown; dim?: unknown; kind?: unknown; limit?: unknown } = {},
  ): { model: string; dim: number; vectors: VectorEntry[]; cursor: number; more: boolean; epoch: string } {
    need(client, 'read');
    const after = clampInt(p.after, 0, 0, Number.MAX_SAFE_INTEGER, 'after');
    checkCursor('vrev', after, p.epoch, Number(getMeta('vrev') ?? 0));
    const dim = clampInt(p.dim, 256, 1, 4096, 'dim');
    if (!DIMS.includes(dim)) {
      throw bad(`dim must be one of ${DIMS.join(', ')}`);
    }
    const limit = clampInt(p.limit, 500, 1, 2000, 'limit');
    const k = kindSQL(client, checkGlobs(p.kind), 'r.kind');
    const rows = q(`SELECT v.vrev, v.record, v.part, v.vec FROM vectors v JOIN records r ON r.id = v.record
                    WHERE v.vrev > ? AND ${k.sql} ORDER BY v.vrev LIMIT ?`).all(after, ...k.params, limit + 1) as { vrev: number; record: string; part: string | null; vec: Buffer | null }[];
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const top = Number(getMeta('vrev') ?? 0);
    return {
      model: model(),
      dim,
      vectors: page.map((r) => ({
        record: r.record,
        part: r.part,
        vector: r.vec ? encodeVector(truncateNormalize(vectorOf(r.vec), dim)) : null,
        vrev: r.vrev,
      })),
      // After a model change vrev restarts: a cursor sent without its epoch comes back as the new top.
      cursor: more ? page.at(-1)!.vrev : top,
      more,
      epoch: epoch(),
    };
  }

  // ---- jobs and the worker ------------------------------------------------------------------------------------------
  function enqueue(record: string, esig: string): void {
    q(`INSERT INTO jobs (id, record, esig, state, attempts, queued) VALUES (?, ?, ?, 'queued', 0, ?)
       ON CONFLICT(record) DO UPDATE SET id = excluded.id, esig = excluded.esig, state = 'queued', attempts = 0,
         lease_until = NULL, leased_by = NULL, error = NULL, queued = excluded.queued`).run(`j_${ulid()}`, record, esig, clock());
    pendingEvents.push(['job', null]);
  }

  /** Query jobs live in memory: they belong to a request that waits. */
  const queries = new Map<string, QueryJob>();
  const worker: { lastSeen: number; client: string | null; model: string | null; device: string | null; dtype: string | null; version: string | null; modalities: string[] | null; connected: boolean } = {
    lastSeen: 0,
    client: null,
    model: null,
    device: null,
    dtype: null,
    version: null,
    modalities: null,
    connected: false,
  };
  const workerConnected = (): boolean => worker.lastSeen > 0 && clock() - worker.lastSeen < workerTimeout;
  function workerSeen(client: Client): void {
    worker.lastSeen = clock();
    worker.client = client.id;
    checkWorker();
  }
  function checkWorker(): void {
    const c = workerConnected();
    if (c !== worker.connected) {
      worker.connected = c;
      events.emit('worker', { connected: c });
      if (!c) {
        for (const j of [...queries.values()]) {
          if (j.state === 'queued') {
            failQuery(j, unavailable('the worker disconnected'));
          }
        }
      }
    }
  }

  function expireLeases(): void {
    const t = clock();
    for (const j of [...queries.values()]) {
      if (j.state === 'leased' && j.leaseUntil < t) {
        j.attempts += 1;
        if (j.attempts >= maxAttempts) {
          failQuery(j, unavailable('the worker did not finish the query'));
        } else {
          j.state = 'queued';
        }
      }
    }
    q(`UPDATE jobs SET attempts = attempts + 1, state = CASE WHEN attempts + 1 >= ? THEN 'parked' ELSE 'queued' END,
         error = CASE WHEN attempts + 1 >= ? THEN 'lease expired' ELSE error END, lease_until = NULL, leased_by = NULL
       WHERE state = 'leased' AND lease_until < ?`).run(maxAttempts, maxAttempts, t);
  }

  /** Leases up to `max` jobs to a worker, query jobs first. */
  function takeJobs(client: Client, max = 8): { jobs: WorkerJob[] } {
    need(client, 'worker');
    workerSeen(client);
    expireLeases();
    const t = clock();
    const out: WorkerJob[] = [];
    for (const j of queries.values()) {
      if (out.length >= max) {
        break;
      }
      if (j.state !== 'queued') {
        continue;
      }
      j.state = 'leased';
      j.leaseUntil = t + leaseSeconds;
      out.push({ id: j.id, type: 'embed.query', inputs: j.inputs, task: j.task });
    }
    if (out.length < max) {
      const rows = q("SELECT * FROM jobs WHERE state = 'queued' ORDER BY queued LIMIT ?").all(max - out.length) as JobRow[];
      for (const row of rows) {
        const rec = getRow(row.record);
        const input = rec && !rec.deleted ? embeddingInput(recordOut(rec)) : null;
        if (!rec || !input) {
          q('DELETE FROM jobs WHERE id = ?').run(row.id);
          continue;
        }
        q("UPDATE jobs SET state = 'leased', lease_until = ?, leased_by = ? WHERE id = ?").run(t + leaseSeconds, client.id, row.id);
        out.push({ id: row.id, type: 'embed.record', record: recordOut(rec), text: input.text, media: input.media });
      }
    }
    return { jobs: out };
  }
  const hasQueuedJobs = (): boolean => [...queries.values()].some((j) => j.state === 'queued') || !!q("SELECT 1 FROM jobs WHERE state = 'queued' LIMIT 1").get();

  function parseVectors(list: unknown, needDim: number | null, allowEmpty = false): { part: string; vec: Float32Array }[] {
    if (!Array.isArray(list) || (!list.length && !allowEmpty)) {
      throw bad('vectors must be a non-empty list');
    }
    return list.map((v: unknown, i) => {
      if (!isObj(v) || typeof v.part !== 'string' || !v.part) {
        throw bad(`vectors[${i}].part is required`);
      }
      const vec = decodeVector(v.vector);
      if (!vec) {
        throw bad(`vectors[${i}].vector must be base64 little-endian float32`);
      }
      if (needDim && vec.length !== needDim) {
        throw bad(`vectors[${i}] has ${vec.length} dimensions, the model has ${needDim}`);
      }
      return { part: v.part, vec: truncateNormalize(vec, vec.length) };
    });
  }

  /** A worker's answer to a job: its vectors, or an error (`retry: false` parks it at once). */
  function finishJob(client: Client, id: string, body: unknown): { ok: true } {
    need(client, 'worker');
    workerSeen(client);
    if (!isObj(body)) {
      throw bad('body must be an object');
    }
    const qj = queries.get(id);
    if (qj) {
      if (body.error !== undefined) {
        qj.attempts += 1;
        if (body.retry !== false && qj.attempts < maxAttempts) {
          qj.state = 'queued';
        } else {
          failQuery(qj, unavailable(`the worker failed: ${String(body.error).slice(0, 300)}`));
        }
        return { ok: true };
      }
      run(() => adoptModel(body.model));
      const parts = parseVectors(body.vectors, null);
      const byPart = new Map(parts.map((p) => [p.part, p.vec]));
      const vectors = qj.inputs.map((_, i) => byPart.get(String(i)));
      if (vectors.some((v) => !v)) {
        throw bad('a query job needs one vector per input, parts "0", "1", …');
      }
      queries.delete(id);
      clearTimeout(qj.timer);
      qj.resolve(vectors as Float32Array[]);
      return { ok: true };
    }
    return run(() => {
      const row = q('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
      if (!row) {
        throw notFound('no such job (the record changed or was deleted; drop it)');
      }
      if (body.error !== undefined) {
        const attempts = row.attempts + 1;
        const park = body.retry === false || attempts >= maxAttempts;
        q('UPDATE jobs SET attempts = ?, state = ?, error = ?, lease_until = NULL, leased_by = NULL WHERE id = ?').run(attempts, park ? 'parked' : 'queued', String(body.error).slice(0, 1000), id);
        if (!park) {
          pendingEvents.push(['job', null]);
        }
        return { ok: true as const };
      }
      adoptModel(body.model);
      const dimKnown = getMeta('dim') ? modelDim() : null;
      // The worker leaves out the parts it could not decode (a broken video, say): fewer parts, even none, are fine.
      const parts = parseVectors(body.vectors, dimKnown, true);
      const d = parts[0]?.vec.length;
      if (parts.some((p) => p.vec.length !== d)) {
        throw bad('all vectors must have the same number of dimensions');
      }
      if (!dimKnown && d) {
        setMeta('dim', d);
      }
      const rec = getRow(row.record);
      // A model change queued every record again (this one too, under a new job id): the job row may be gone.
      const still = q('SELECT * FROM jobs WHERE record = ?').get(row.record) as JobRow | undefined;
      if (rec && !rec.deleted && rec.esig === row.esig) {
        storeVectors(row.record, parts);
        if (still && (still.id === id || still.esig === row.esig)) {
          q('DELETE FROM jobs WHERE record = ?').run(row.record);
        }
      } else if (still?.id === id) {
        q('DELETE FROM jobs WHERE id = ?').run(id);
      }
      return { ok: true as const };
    });
  }

  /** Every 30 s while idle: the worker counts as connected while its last heartbeat or poll is under a minute old. */
  function heartbeat(client: Client, body: unknown = {}): { ok: true } {
    need(client, 'worker');
    workerSeen(client);
    if (isObj(body)) {
      if (typeof body.device === 'string') {
        worker.device = body.device;
      }
      if (typeof body.dtype === 'string') {
        worker.dtype = body.dtype;
      }
      if (typeof body.version === 'string') {
        worker.version = body.version;
      }
      if (Array.isArray(body.modalities)) {
        worker.modalities = body.modalities.filter((m): m is string => typeof m === 'string');
      }
      if (typeof body.model === 'string') {
        worker.model = body.model;
        run(() => adoptModel(body.model));
      }
    }
    return { ok: true };
  }

  function failQuery(j: QueryJob, err: Error): void {
    queries.delete(j.id);
    clearTimeout(j.timer);
    j.reject(err);
  }
  /** Embeds `inputs` with the worker (a query job): resolves to full-size vectors. */
  function embedWithWorker(inputs: string[], task = 'query'): Promise<Float32Array[]> {
    if (!workerConnected()) {
      return Promise.reject(unavailable('no embedding worker is connected', 30));
    }
    return new Promise((resolve, reject) => {
      const j: QueryJob = { id: `j_${ulid()}`, inputs, task, state: 'queued', attempts: 0, leaseUntil: 0, resolve, reject };
      j.timer = setTimeout(() => failQuery(j, unavailable('the worker did not answer in time', 10)), queryTimeout * 1000);
      queries.set(j.id, j);
      events.emit('job', null);
    });
  }

  function workerStatus() {
    expireLeases();
    const counts = Object.fromEntries((q('SELECT state, count(*) n FROM jobs GROUP BY state').all() as { state: string; n: number }[]).map((r) => [r.state, r.n]));
    const parked = q("SELECT j.id, j.record, j.attempts, j.error, r.kind FROM jobs j LEFT JOIN records r ON r.id = j.record WHERE j.state = 'parked' ORDER BY j.queued LIMIT 100").all() as { id: string; record: string; attempts: number; error: string | null; kind: string | null }[];
    const vectorCount = (q('SELECT count(*) n FROM vectors WHERE part IS NOT NULL').get() as { n: number }).n;
    return {
      connected: workerConnected(),
      lastSeen: worker.lastSeen || null,
      client: worker.client,
      model: model(),
      workerModel: worker.model,
      device: worker.device,
      dtype: worker.dtype,
      version: worker.version,
      modalities: worker.modalities,
      dim: getMeta('dim') ? modelDim() : null,
      vrev: Number(getMeta('vrev') ?? 0),
      queue: { queued: counts.queued ?? 0, leased: counts.leased ?? 0, parked: counts.parked ?? 0, queries: queries.size },
      /** Vector parts stored, and the records that have any. */
      vectors: vectorCount,
      records: vecs.size,
      parked: parked.map((p) => ({ job: p.id, record: p.record, kind: p.kind ?? null, attempts: p.attempts, error: p.error })),
    };
  }
  /** Puts every parked job back in the queue. */
  function retryParked(): { requeued: number } {
    const requeued = run(() => {
      const n = q("UPDATE jobs SET state = 'queued', attempts = 0, error = NULL WHERE state = 'parked'").run().changes;
      if (n) {
        pendingEvents.push(['job', null]);
      }
      return n;
    });
    return { requeued };
  }

  // ---- search -------------------------------------------------------------------------------------------------------
  interface SearchResult {
    mode: 'semantic' | 'keyword';
    results: { record: StoredRecord; score: number; part: string | null }[];
  }

  /** `semantic`, `keyword`, or `auto`: semantic while a worker is connected, else keyword; the answer says which ran. */
  async function search(client: Client, body: unknown): Promise<SearchResult> {
    need(client, 'search');
    if (!isObj(body)) {
      throw bad('body must be an object');
    }
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) {
      throw bad('query is required');
    }
    const mode = body.mode ?? 'auto';
    if (mode !== 'auto' && mode !== 'semantic' && mode !== 'keyword') {
      throw bad('mode must be auto, semantic or keyword');
    }
    const limit = clampInt(body.limit, 20, 1, 200, 'limit');
    const want = checkGlobs(body.kinds, 'kinds');
    const since = optNum(body.since, 'since');
    const until = optNum(body.until, 'until');
    const useSemantic = mode === 'semantic' || (mode === 'auto' && workerConnected());
    if (!useSemantic) {
      return keywordSearch(client, { query, want, since, until, limit });
    }
    const [qv] = await embedWithWorker([query], 'query');
    const hits: { id: string; score: number; part: string | null }[] = [];
    const live = new Map((q('SELECT id, kind, time FROM records WHERE deleted = 0').all() as { id: string; kind: string; time: number }[]).map((r) => [r.id, r]));
    for (const [record, parts] of vecs) {
      const r = live.get(record);
      if (!r || !canSeeKind(client, r.kind) || (want.length && !matchesAny(r.kind, want))) {
        continue;
      }
      if ((since !== null && r.time < since) || (until !== null && r.time > until)) {
        continue;
      }
      let best = -2;
      let part: string | null = null;
      for (const p of parts) {
        const s = dot(qv, p.vec.length === qv.length ? p.vec : truncateNormalize(p.vec, qv.length));
        if (s > best) {
          best = s;
          part = p.part;
        }
      }
      hits.push({ id: record, score: best, part });
    }
    hits.sort((a, b) => b.score - a.score);
    return {
      mode: 'semantic',
      results: hits.slice(0, limit).map((h) => ({ record: recordOut(getRow(h.id)!), score: Math.round(h.score * 10000) / 10000, part: h.part })),
    };
  }

  function keywordSearch(client: Client, p: { query: string; want: string[]; since: number | null; until: number | null; limit: number }): SearchResult {
    const words = terms(p.query);
    if (!words.length) {
      return { mode: 'keyword', results: [] };
    }
    const k = kindSQL(client, p.want);
    const where = ['deleted = 0', k.sql, `(${words.map(() => 'instr(search, ?) > 0').join(' OR ')})`];
    const params: (string | number)[] = [...k.params, ...words];
    if (p.since !== null) {
      where.push('time >= ?');
      params.push(p.since);
    }
    if (p.until !== null) {
      where.push('time <= ?');
      params.push(p.until);
    }
    const rows = q(`SELECT * FROM records WHERE ${where.join(' AND ')} ORDER BY time DESC LIMIT 5000`).all(...params) as RecordRow[];
    const t = clock();
    const scored = rows.map((row) => {
      let matched = 0;
      let hitsN = 0;
      for (const w of words) {
        const n = row.search.split(w).length - 1;
        if (n) {
          matched += 1;
        }
        hitsN += n;
      }
      const ageDays = Math.max(0, (t - row.time) / 86400);
      const score = 0.7 * (matched / words.length) + 0.15 * Math.min(1, hitsN / (3 * words.length)) + 0.15 / (1 + ageDays / 30);
      return { row, score };
    });
    scored.sort((a, b) => b.score - a.score || b.row.time - a.row.time);
    return {
      mode: 'keyword',
      results: scored.slice(0, p.limit).map(({ row, score }) => ({ record: recordOut(row), score: Math.round(score * 10000) / 10000, part: 'record' })),
    };
  }

  /** Embeds texts for a client that ranks on its own. */
  async function embed(client: Client, body: unknown): Promise<{ model: string; dim: number; vectors: string[] }> {
    need(client, 'search');
    if (!isObj(body) || !Array.isArray(body.inputs) || !body.inputs.length || body.inputs.length > 64 || !body.inputs.every((s) => typeof s === 'string')) {
      throw bad('inputs must be a list of 1 … 64 strings');
    }
    const task = body.task ?? 'query';
    if (task !== 'query' && task !== 'document') {
      throw bad('task must be query or document');
    }
    const dim = body.dim === undefined ? 768 : Number(body.dim);
    if (!DIMS.includes(dim)) {
      throw bad(`dim must be one of ${DIMS.join(', ')}`);
    }
    const out = await embedWithWorker(body.inputs as string[], task);
    return { model: model(), dim, vectors: out.map((v) => encodeVector(truncateNormalize(v, dim))) };
  }

  // ---- status -------------------------------------------------------------------------------------------------------
  /** `GET /v1`: what a client reads before it pairs. No secret, nothing about this machine but what the hub says. */
  function info() {
    return {
      hub: identity(),
      api: 1,
      embedding: { model: model(), dim: 768, dims: DIMS, worker: workerConnected() },
      ...(opts.network ? { network: opts.network() } : {}),
      ...(opts.https ? { https: opts.https() } : {}),
    };
  }

  /** Counts for hub_status and record_status. */
  function counts() {
    const one = (sql: string) => (q(sql).get() as { n: number }).n;
    return {
      records: one('SELECT count(*) n FROM records WHERE deleted = 0'),
      tombstones: one('SELECT count(*) n FROM records WHERE deleted = 1'),
      rev: maxRev(),
      epoch: epoch(),
      clients: one(`SELECT count(*) n FROM clients WHERE revoked IS NULL AND id != '${LOCAL_CLIENT_ID}'`),
      blobs: one('SELECT count(*) n FROM blobs'),
      blob_bytes: (q('SELECT coalesce(sum(size), 0) n FROM blobs').get() as { n: number }).n,
    };
  }

  const tick = setInterval(() => {
    try {
      checkWorker();
      expireLeases();
    } catch {
      // the store is closing
    }
  }, 5000);
  tick.unref();

  function close(): void {
    if (closing) {
      return;
    }
    closing = true;
    events.emit('closing');
    clearInterval(tick);
    for (const j of [...queries.values()]) {
      failQuery(j, unavailable('the hub is shutting down'));
    }
    db.close();
  }

  return {
    dir,
    db,
    events,
    clock,
    get closing() {
      return closing;
    },
    getMeta,
    setMeta,
    info,
    identity,
    counts,
    epoch,
    close,
    // clients and pairing
    local,
    authenticate,
    screenKey,
    authenticateScreen,
    has,
    need,
    listClients,
    getClient,
    patchClient,
    revokeClient,
    nodeOf,
    clientOfNode,
    setNode,
    createClient,
    createPairing,
    createDelegatedPairing,
    createMove,
    redeem,
    // records
    needWrite,
    putRecord,
    batch,
    deleteRecord,
    getRecord,
    listRecords,
    timeline,
    cursorTime,
    tagsFrom,
    tagged,
    changes,
    kinds,
    maxRev,
    // blobs
    missingBlobs,
    blobAdded,
    blobAccess,
    collectBlobs,
    // vectors, the worker, search
    vectorsFeed,
    takeJobs,
    hasQueuedJobs,
    finishJob,
    heartbeat,
    workerStatus,
    workerConnected,
    retryParked,
    search,
    embed,
    // for the import (import.ts): a transaction whose events go out when it commits, a merged write, and what must be
    // refreshed after rows were written directly
    transaction: run,
    mergeRecord,
    takesVectorsOf,
    adoptVectors,
    hasVectors: (record: string): boolean => vecs.has(record),
    refreshFx,
    reloadVectors: loadVectors,
  };
}
