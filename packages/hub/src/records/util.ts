// Small pure helpers of the record store (design unify-u1, spec 12): ids, tokens and pairing codes, canonical JSON,
// kind globs, text folding, vectors on the wire, and the API's errors. No I/O here.

import { createHash, randomBytes, randomInt } from 'node:crypto';

/** Unix seconds, with a fraction: the unit of every time in API v1 (spec 12 §12.1). */
export const nowSeconds = (): number => Date.now() / 1000;

/** The error codes of API v1 with their HTTP status (spec 12 §12.1). */
export const API_ERRORS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  gone: 410,
  too_large: 413,
  unprocessable: 422,
  rate_limited: 429,
  unavailable: 503,
} as const;
export type ApiErrorCode = keyof typeof API_ERRORS;

/**
 * An API error: thrown anywhere in the store, rendered by the client port as `{ error: { code, message, details } }`
 * with `status`, and by the op handlers as an FrError (records/ops.ts).
 */
export class ApiError extends Error {
  status: number;
  code: ApiErrorCode;
  details?: Record<string, unknown>;
  /** Seconds for a `Retry-After` header (503 only). */
  retryAfter?: number;

  constructor(code: ApiErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = API_ERRORS[code];
    this.code = code;
    this.details = details;
  }
}

export const bad = (message: string, details?: Record<string, unknown>) => new ApiError('bad_request', message, details);
export const unauthorized = (message = 'missing or invalid token') => new ApiError('unauthorized', message);
export const forbidden = (message: string, details?: Record<string, unknown>) => new ApiError('forbidden', message, details);
export const notFound = (message = 'not found') => new ApiError('not_found', message);
export const conflict = (message: string, details?: Record<string, unknown>) => new ApiError('conflict', message, details);
/** A feed cursor that is not from this store's history (spec 12 §12.6): the client reads again from 0. */
export const gone = (message: string, details?: Record<string, unknown>) => new ApiError('gone', message, details);
export const tooLarge = (message = 'too large') => new ApiError('too_large', message);
export const unprocessable = (message: string, details?: Record<string, unknown>) => new ApiError('unprocessable', message, details);
export const rateLimited = (message = 'too many attempts') => new ApiError('rate_limited', message);
export function unavailable(message: string, retryAfter = 10): ApiError {
  const e = new ApiError('unavailable', message);
  e.retryAfter = retryAfter;
  return e;
}

// ---- ids ----------------------------------------------------------------------------------------------------------

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID: 48 bits of millisecond time and 80 random bits in Crockford base32, so ids sort by when they were made. */
export function ulid(t: number = Date.now()): string {
  let s = '';
  let ms = Math.floor(t);
  for (let i = 0; i < 10; i++) {
    s = CROCKFORD[ms % 32] + s;
    ms = Math.floor(ms / 32);
  }
  const r = randomBytes(16);
  for (let i = 0; i < 16; i++) {
    s += CROCKFORD[r[i] & 31];
  }
  return s;
}

export const sha256 = (x: string | Uint8Array): string => createHash('sha256').update(x).digest('hex');

/** A client's token: 256 random bits. The store keeps only its SHA-256. */
export const TOKEN_PREFIX = 'fxh_';
export const newToken = (): string => `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;

/** Pairing codes: 8 characters from an alphabet without look-alikes, shown as XXXX-XXXX. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export function newCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) {
    s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return s;
}
/** A typed code as stored: upper case, without `-` or spaces. */
export const normCode = (c: unknown): string => String(c ?? '').toUpperCase().replace(/[\s-]/g, '');
export const showCode = (c: string): string => `${c.slice(0, 4)}-${c.slice(4)}`;

// ---- canonical JSON -----------------------------------------------------------------------------------------------

/**
 * JSON with object keys sorted by UTF-16 code units (as JavaScript sorts strings) at every depth and no whitespace;
 * strings and numbers as JSON.stringify writes them; a key whose value is undefined is left out (spec 12 §12.4).
 * The vectors in schema/vectors/records pin it for every implementation.
 */
export function canonicalJSON(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    return JSON.stringify(v ?? null);
  }
  if (Array.isArray(v)) {
    return `[${v.map(canonicalJSON).join(',')}]`;
  }
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(o[k])}`).join(',')}}`;
}

// ---- kind globs ---------------------------------------------------------------------------------------------------

export const GLOB_RE = /^[a-z0-9._*?-]{1,128}$/;
const globCache = new Map<string, RegExp>();

/** `journal.*` matches `journal.entry`: `*` is any run of characters, `?` one character. */
export function globToRegExp(g: string): RegExp {
  let re = globCache.get(g);
  if (!re) {
    re = new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
    globCache.set(g, re);
  }
  return re;
}
export const matchesAny = (kind: string, globs: readonly string[]): boolean => globs.some((g) => globToRegExp(g).test(kind));

// ---- text ---------------------------------------------------------------------------------------------------------

/** The case- and accent-insensitive form of a text: NFKD, combining marks removed, lower case. */
export const fold = (s: unknown): string => String(s ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();

/** The words of a query, folded, each once, at most 32. */
export const terms = (q: unknown): string[] => [...new Set(fold(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean))].slice(0, 32);

// ---- vectors ------------------------------------------------------------------------------------------------------

/** Base64 of little-endian Float32 to a Float32Array (copied, aligned); null when it is not one. */
export function decodeVector(b64: unknown): Float32Array | null {
  const buf = Buffer.from(String(b64), 'base64');
  if (buf.length === 0 || buf.length % 4) {
    return null;
  }
  const out = new Float32Array(buf.length / 4);
  for (let i = 0; i < out.length; i++) {
    out[i] = buf.readFloatLE(i * 4);
  }
  return out;
}

export function encodeVector(f32: Float32Array): string {
  return vectorBytes(f32).toString('base64');
}

/** A vector as the store keeps it: little-endian Float32. */
export function vectorBytes(f32: Float32Array): Buffer {
  const buf = Buffer.alloc(f32.length * 4);
  for (let i = 0; i < f32.length; i++) {
    buf.writeFloatLE(f32[i], i * 4);
  }
  return buf;
}

/** The stored bytes back to a vector (copied: a Buffer of the database may share and misalign its memory). */
export function vectorOf(bytes: Uint8Array): Float32Array {
  const out = new Float32Array(Math.floor(bytes.byteLength / 4));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < out.length; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

/** The first `dim` components, L2-normalised (Matryoshka truncation). */
export function truncateNormalize(vec: Float32Array, dim: number): Float32Array {
  const n = Math.min(dim, vec.length);
  const out = new Float32Array(n);
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += vec[i] * vec[i];
  }
  const k = s > 0 ? 1 / Math.sqrt(s) : 0;
  for (let i = 0; i < n; i++) {
    out[i] = vec[i] * k;
  }
  return out;
}

export function dot(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += a[i] * b[i];
  }
  return s;
}

export const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
