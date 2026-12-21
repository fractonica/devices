// A record (design unify-u1 D1, spec 12 §12.3): its written fields checked and normalised, the canonical form whose
// hash breaks a tie of `updated`, the searchable text of each kind, and what the embedding worker is handed for it.

import type { Fx } from './fx.ts';
import { bad, canonicalJSON, isObj, sha256, tooLarge } from './util.ts';

export const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const KIND_RE = /^[a-z0-9]+(\.[a-z0-9_-]+)+$/;
export const HASH_RE = /^[0-9a-f]{64}$/;
/** `data` as JSON text, at most. */
export const MAX_DATA_BYTES = 1024 * 1024;

/** A file of a record: its bytes are a blob named by `hash` (spec 12 §12.5). */
export interface BlobRef {
  /** Lowercase hex SHA-256 of the bytes. */
  hash: string;
  /** MIME type. */
  type: string;
  size: number;
  /** `photo`, `video`, `audio`, `poster`, `file`, or one of the kind's own. */
  role: string;
  name?: string;
  width?: number;
  height?: number;
  /** Seconds. */
  duration?: number;
  /** For a video: the hash of its still, itself listed with role `poster`. */
  poster?: string;
}

/** The fields a client writes, normalised: what the canonical form covers. Times are Unix seconds. */
export interface RecordFields {
  id: string;
  kind: string;
  time: number;
  end: number | null;
  zone: string | null;
  data: Record<string, unknown>;
  text: string | null;
  tags: string[];
  blobs: BlobRef[];
  created: number;
  updated: number;
  deleted: boolean;
}

/** A record as the store answers it: the written fields and what the hub sets. */
export interface StoredRecord extends RecordFields {
  /** The client that made it. */
  source: string;
  /** The client that wrote it last. */
  editor: string;
  /** The store's change number of its latest change. */
  rev: number;
  /** The Fractonica reading of `time`, from the temporal core (fx.ts). */
  fx: Fx | null;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

const BLOB_KEYS = ['hash', 'type', 'size', 'role', 'name', 'width', 'height', 'duration', 'poster'] as const;

function normBlob(b: unknown, i: number): BlobRef {
  if (!isObj(b)) {
    throw bad(`blobs[${i}] must be an object`);
  }
  const hash = String(b.hash ?? '').toLowerCase();
  if (!HASH_RE.test(hash)) {
    throw bad(`blobs[${i}].hash must be a lowercase hex SHA-256`);
  }
  if (typeof b.type !== 'string' || !b.type) {
    throw bad(`blobs[${i}].type is required`);
  }
  if (!Number.isInteger(b.size) || (b.size as number) < 0) {
    throw bad(`blobs[${i}].size must be a byte count`);
  }
  if (typeof b.role !== 'string' || !b.role) {
    throw bad(`blobs[${i}].role is required`);
  }
  const out: Record<string, unknown> = { hash, type: b.type, size: b.size, role: b.role };
  if (typeof b.name === 'string') {
    out.name = b.name;
  }
  for (const k of ['width', 'height'] as const) {
    if (Number.isInteger(b[k])) {
      out[k] = b[k];
    }
  }
  if (fin(b.duration)) {
    out.duration = b.duration;
  }
  if (typeof b.poster === 'string' && HASH_RE.test(b.poster.toLowerCase())) {
    out.poster = b.poster.toLowerCase();
  }
  // One key order for every blob entry, so a stored record reads the same whoever wrote it.
  return Object.fromEntries(BLOB_KEYS.filter((k) => k in out).map((k) => [k, out[k]])) as unknown as BlobRef;
}

/**
 * The written fields of an incoming record, checked and normalised (spec 12 §12.4): an absent optional field becomes
 * null, [] or false, an unknown field is dropped, and a tombstone carries no data, text, tags or blobs.
 */
export function normalizeRecord(id: unknown, b: unknown): RecordFields {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw bad('id must match [A-Za-z0-9._:-]{1,128}');
  }
  if (!isObj(b)) {
    throw bad('the record must be a JSON object');
  }
  if (b.id !== undefined && b.id !== id) {
    throw bad('the id in the body differs from the id in the path');
  }
  if (typeof b.kind !== 'string' || !KIND_RE.test(b.kind)) {
    throw bad('kind must be dotted lowercase, like journal.entry');
  }
  if (!fin(b.time)) {
    throw bad('time must be Unix seconds');
  }
  if (!fin(b.created)) {
    throw bad('created must be Unix seconds');
  }
  if (!fin(b.updated)) {
    throw bad('updated must be Unix seconds');
  }
  if (b.end !== undefined && b.end !== null && !fin(b.end)) {
    throw bad('end must be Unix seconds or null');
  }
  if (b.zone !== undefined && b.zone !== null && (typeof b.zone !== 'string' || b.zone.length > 64)) {
    throw bad('zone must be an IANA zone name');
  }
  const deleted = b.deleted === true;
  const r: RecordFields = {
    id,
    kind: b.kind,
    time: b.time,
    end: (b.end as number | null | undefined) ?? null,
    zone: (b.zone as string | null | undefined) ?? null,
    data: {},
    text: null,
    tags: [],
    blobs: [],
    created: b.created,
    updated: b.updated,
    deleted,
  };
  if (!deleted) {
    if (!isObj(b.data)) {
      throw bad('data must be a JSON object');
    }
    if (Buffer.byteLength(JSON.stringify(b.data)) > MAX_DATA_BYTES) {
      throw tooLarge('data is larger than 1 MB');
    }
    r.data = b.data;
    if (b.text !== undefined && b.text !== null) {
      if (typeof b.text !== 'string') {
        throw bad('text must be a string');
      }
      r.text = b.text;
    }
    if (b.tags !== undefined && b.tags !== null) {
      if (!Array.isArray(b.tags) || b.tags.length > 256 || !b.tags.every((t) => typeof t === 'string' && t.length <= 128)) {
        throw bad('tags must be short strings');
      }
      r.tags = b.tags as string[];
    }
    if (b.blobs !== undefined && b.blobs !== null) {
      if (!Array.isArray(b.blobs) || b.blobs.length > 1000) {
        throw bad('blobs must be a list');
      }
      r.blobs = b.blobs.map(normBlob);
    }
  }
  return r;
}

/** The canonical JSON of a record's written fields (spec 12 §12.4): what `contentHash` hashes. */
export function canonicalRecord(r: RecordFields): string {
  return canonicalJSON({
    id: r.id,
    kind: r.kind,
    time: r.time,
    end: r.end,
    zone: r.zone,
    data: r.data,
    text: r.text,
    tags: r.tags,
    blobs: r.blobs,
    created: r.created,
    updated: r.updated,
    deleted: r.deleted,
  });
}

/** SHA-256 of the canonical form: equal content, equal hash; a tie of `updated` goes to the greater one. */
export const contentHash = (r: RecordFields): string => sha256(canonicalRecord(r));

/**
 * The searchable text of a record as a title and a body (spec 12 §12.3):
 *   journal.entry   title = emoji + title, body = markdown (+ transcript)
 *   any other kind  title = data.emoji + data.title, body = text, else data.text, else data.summary
 */
export function searchable(r: Pick<RecordFields, 'kind' | 'data' | 'text'>): { title: string; body: string } {
  const d = isObj(r.data) ? r.data : {};
  const title = [d.emoji, d.title].filter(str).join(' ');
  if (r.kind === 'journal.entry') {
    return { title, body: [d.markdown, d.transcript].filter(str).join('\n\n') };
  }
  return { title, body: [r.text, d.text, d.summary].find(str) ?? '' };
}

/** The roles the worker embeds on their own. */
export const MEDIA_ROLES: ReadonlySet<string> = new Set(['photo', 'video', 'audio']);

/** One file of an embedding job (spec 12 §12.8). */
export interface JobMedia {
  hash: string;
  type: string;
  role: string;
  /** Relative to the hub: fetched with the worker's token. */
  url: string;
  duration?: number;
  /** On a video: its poster's hash. */
  poster?: string;
  /** On a poster: the video it stands for. */
  video?: string;
}

/**
 * What the worker embeds for a record: the composed text, the media list, and a signature of both (a record whose
 * signature did not change keeps its vectors). Null when there is neither text nor media.
 */
export function embeddingInput(r: Pick<RecordFields, 'kind' | 'data' | 'text' | 'blobs'>): { text: string; media: JobMedia[]; sig: string } | null {
  const { title, body } = searchable(r);
  // Each video is followed by its poster (role `poster`, `video` = the video's hash): a worker that cannot decode the
  // video embeds the poster as the video's `blob:<video hash>` part, else it drops the poster.
  const media: JobMedia[] = [];
  for (const b of r.blobs ?? []) {
    if (!MEDIA_ROLES.has(b.role)) {
      continue;
    }
    const m: JobMedia = { hash: b.hash, type: b.type, role: b.role, url: `/v1/blobs/${b.hash}` };
    if (b.duration !== undefined) {
      m.duration = b.duration;
    }
    if (b.role === 'video' && b.poster) {
      m.poster = b.poster;
    }
    media.push(m);
    if (b.role === 'video' && b.poster) {
      const p = (r.blobs ?? []).find((x) => x.hash === b.poster);
      media.push({ hash: b.poster, type: p?.type ?? 'image/jpeg', role: 'poster', url: `/v1/blobs/${b.poster}`, video: b.hash });
    }
  }
  if (!title && !body && media.length === 0) {
    return null;
  }
  const text = title || body ? `title: ${title || 'none'} | text: ${body}` : '';
  return { text, media, sig: sha256(JSON.stringify([text, media.map((m) => m.hash)])) };
}
