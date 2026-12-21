// Record vectors (design unify-u1 D16, spec 12 §12.4): schema/vectors/records.json. One file every implementation of
// a record checks itself against: the hub (packages/hub/src/records/record.ts), the Swift package (ios
// FractonicaLink), a later Android one. It pins the canonical JSON of a record, its SHA-256, and the last-writer rule
// that hash decides.
//
// Like the golden vectors of the wire (vectors.ts), the file is written by a small reference here that shares no code
// with the implementations it checks. It follows the spec's words, not the hub's source.
//
// Sections:
//   json     {name, value, text}: `text` is the canonical JSON of `value`
//   numbers  {bits, text}: `bits` is an IEEE 754 binary64 as 16 hex digits (big-endian), `text` how it is written.
//            Bits, because JSON text cannot carry -0, and so that no parser stands between the case and the number
//   records  {name, record, fields, canonical, hash, equals?}: `record` is a body as a client may write it (with its
//            id), `fields` the normalised written fields, `canonical` their canonical JSON, `hash` the lowercase hex
//            SHA-256 of `canonical` as UTF-8. `equals` names an earlier case with the same content
//   order    {name, a, b, winner}: `a` and `b` name two cases of `records` with one id; `winner` is the version every
//            hub and client ends with, whichever arrives first: `a`, `b`, or `same` (equal content)
// No case holds a string with an unpaired surrogate: such a string is not portable between JSON parsers.

import { createHash } from 'node:crypto';

import type { GeneratedFile } from '../model.ts';
import { VECTORS_DIR } from './vectors.ts';

export const RECORD_VECTORS_FILE = `${VECTORS_DIR}/records.json`;
export const RECORD_VECTORS_SCHEMA = 'fractonica/record-vectors@1';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

// ---- the reference --------------------------------------------------------------------------------------------------

/** Spec 12 §12.4: keys sorted by UTF-16 code units at every depth, no whitespace, strings and numbers as ECMAScript writes them. */
function canonical(v: Json): string {
  if (Array.isArray(v)) {
    return `[${v.map(canonical).join(',')}]`;
  }
  if (v !== null && typeof v === 'object') {
    const keys = Object.keys(v);
    // Array.prototype.sort without a comparator orders strings by UTF-16 code units.
    keys.sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

const HEX64 = /^[0-9a-f]{64}$/;
const isInt = (v: Json | undefined): v is number => typeof v === 'number' && Number.isInteger(v);
const isNum = (v: Json | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** One blob entry: the four required fields, then the optional ones that are present and well-formed. */
function blobFields(b: Obj): Obj {
  const out: Obj = { hash: String(b.hash).toLowerCase(), type: b.type, size: b.size, role: b.role };
  if (typeof b.name === 'string') {
    out.name = b.name;
  }
  if (isInt(b.width)) {
    out.width = b.width;
  }
  if (isInt(b.height)) {
    out.height = b.height;
  }
  if (isNum(b.duration)) {
    out.duration = b.duration;
  }
  if (typeof b.poster === 'string' && HEX64.test(b.poster.toLowerCase())) {
    out.poster = b.poster.toLowerCase();
  }
  return out;
}

/** Spec 12 §12.2 and §12.4: the twelve written fields of a valid body, normalised. */
function fields(record: Obj): Obj {
  const deleted = record.deleted === true;
  return {
    id: record.id,
    kind: record.kind,
    time: record.time,
    end: record.end ?? null,
    zone: record.zone ?? null,
    data: deleted ? {} : (record.data as Obj),
    text: deleted ? null : (record.text ?? null),
    tags: deleted ? [] : ((record.tags as Json[] | null | undefined) ?? []),
    blobs: deleted ? [] : ((record.blobs as Obj[] | null | undefined) ?? []).map(blobFields),
    created: record.created,
    updated: record.updated,
    deleted,
  };
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Spec 12 §12.4: the greater `updated` wins; a tie goes to the greater hash, compared as text. */
function winner(a: { updated: number; hash: string }, b: { updated: number; hash: string }): 'a' | 'b' | 'same' {
  if (a.updated !== b.updated) {
    return a.updated > b.updated ? 'a' : 'b';
  }
  if (a.hash === b.hash) {
    return 'same';
  }
  return a.hash > b.hash ? 'a' : 'b';
}

// ---- a fixed source of "random" ---------------------------------------------------------------------------------------

/** xorshift32: the same numbers on every machine. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
}

const bitsOf = (x: number): string => {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(x);
  return b.toString('hex');
};
const fromBits = (hi: number, lo: number): number => {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(hi >>> 0, 0);
  b.writeUInt32BE(lo >>> 0, 4);
  return b.readDoubleBE();
};

// ---- the cases ------------------------------------------------------------------------------------------------------

export interface JsonCase {
  name: string;
  value: Json;
  text: string;
}
export interface NumberCase {
  bits: string;
  text: string;
}
export interface RecordCase {
  name: string;
  record: Obj;
  fields: Obj;
  canonical: string;
  hash: string;
  equals?: string;
}
export interface OrderCase {
  name: string;
  a: string;
  b: string;
  winner: 'a' | 'b' | 'same';
}
export interface RecordVectors {
  json: JsonCase[];
  numbers: NumberCase[];
  records: RecordCase[];
  order: OrderCase[];
}

function jsonCases(): JsonCase[] {
  const values: [string, Json][] = [
    ['null', null],
    ['true', true],
    ['false', false],
    ['string.empty', ''],
    ['string.plain', 'Night walk'],
    ['string.quote_and_backslash', 'say "moon" \\ sun'],
    ['string.short_escapes', '\b\t\n\f\r'],
    ['string.control_characters', '\u0000\u0001\u000b\u001f'],
    ['string.delete_is_not_escaped', '\u007f'],
    ['string.slash_is_not_escaped', 'a/b'],
    ['string.line_separators_are_not_escaped', '\u2028\u2029'],
    ['string.non_ascii_is_not_escaped', 'Київ · 東京 · é'],
    ['string.outside_the_bmp', '🌙 \u{1F468}\u200D\u{1F680}'],
    ['string.is_not_normalised', 'e\u0301 \u00e9'],
    ['array.empty', []],
    ['array.keeps_its_order', [3, 1, 2, 'b', 'a', null, false]],
    ['array.nested', [[], [[]], [1, [2, [3]]]]],
    ['object.empty', {}],
    ['object.keys_sorted', { b: 1, a: 2, aa: 3, A: 4, '': 5, _: 6, '1': 7, '10': 8, '2': 9 }],
    // U+E000 is one UTF-16 unit, 😀 is the pair D83D DE00: by code units the pair comes first, by code point last.
    ['object.keys_sorted_by_utf16_units', { '\ue000': 1, '\u{1F600}': 2, '\uffff': 3, 'z': 4, '\u00e9': 5 }],
    ['object.keys_escaped', { 'a"b': 1, 'a\\b': 2, 'a\nb': 3 }],
    ['object.nested', { z: { b: [{ d: 1, c: 2 }], a: {} }, a: [{ y: null, x: true }] }],
    ['numbers.in_place', { whole: 1, fraction: 1.5, negative: -2.25, zero: 0, big: 1e21, small: 1e-7, time: 1791460800.25 }],
  ];
  return values.map(([name, value]) => ({ name, value, text: canonical(value) }));
}

function numberCases(): NumberCase[] {
  const hand = [
    0,
    -0,
    1,
    -1,
    10,
    100,
    1e5,
    123456789,
    0.1,
    0.5,
    1 / 3,
    0.1 + 0.2,
    4.35,
    1.5,
    -1.5,
    // Where the plain form ends and the exponent begins, at both ends.
    1e20,
    1.2345678901234568e20,
    9.999999999999999e20,
    1e21,
    1.5e21,
    1e-6,
    0.000001234,
    1e-7,
    1.234e-7,
    1.23e-18,
    1.5e300,
    // Whole numbers around 2^53, where not every integer exists.
    2 ** 53 - 1,
    2 ** 53,
    2 ** 53 + 2,
    -(2 ** 53),
    2 ** 63,
    // The ends of the range.
    5e-324,
    2.2250738585072014e-308,
    1.7976931348623157e308,
    -1.7976931348623157e308,
    // Times as records carry them: seconds with a fraction, and the +0.001 of a delete.
    1791460800,
    1791460800.25,
    1791460912.8,
    1791460912.8 + 0.001,
    1791460800.123456,
    1700000000.001,
    -11644473600,
  ];
  const out = hand.map((x) => ({ bits: bitsOf(x), text: JSON.stringify(x) }));
  const next = prng(0x46524331);
  // Times of the catalogue's years with every length of fraction.
  for (let i = 0; i < 64; i++) {
    const whole = 1_000_000_000 + (next() % 1_500_000_000);
    const digits = i % 7;
    const x = digits === 0 ? whole : Number(`${whole}.${String(next() % 10 ** digits).padStart(digits, '0')}`);
    out.push({ bits: bitsOf(x), text: JSON.stringify(x) });
  }
  // Any finite double: the shortest text that reads back as the same number.
  for (let i = 0; out.length < hand.length + 64 + 192; i++) {
    const x = fromBits(next(), next());
    if (Number.isFinite(x)) {
      out.push({ bits: bitsOf(x), text: JSON.stringify(x) });
    }
  }
  return out;
}

const T = 1791460800;
const PHOTO = '3a7bd3e2360a3d29eea436fcfb7e44c735d117c42d1c1835420b6b9942dd4f1b';
const VIDEO = 'b5bb9d8014a0f9b1d61e21e796d78dccdf1352f23cd32812f4850b878ae4944c';
const STILL = '7d865e959b2466918c9863afca942d0fb89d7c9ac0c99bafc3749504ded97730';
const ENTRY_ID = '0b6c1d0e-6a3e-4c1e-9c55-0d1f9f8f2a11';

function recordBodies(): { name: string; record: Obj; equals?: string }[] {
  const full: Obj = {
    id: ENTRY_ID,
    kind: 'journal.entry',
    time: T + 0.25,
    end: null,
    zone: 'Europe/Kyiv',
    data: { emoji: '🌙', title: 'Night walk', markdown: 'Saw the **moon** rise…' },
    text: null,
    tags: ['walk'],
    blobs: [{ hash: PHOTO, type: 'image/heic', size: 1834221, role: 'photo', width: 4032, height: 3024 }],
    created: T + 0.25,
    updated: T + 112.8,
    deleted: false,
  };
  const minimal: Obj = { id: 'minimal-1', kind: 'journal.entry', time: T, data: {}, created: T, updated: T };
  const gone: Obj = { id: 'gone-1', kind: 'journal.entry', time: T, created: T, updated: T + 60, deleted: true };
  return [
    { name: 'entry.full', record: full },
    // What a client reads back from a hub carries the hub's fields: they are no part of the content.
    {
      name: 'entry.with_the_hubs_fields',
      record: { ...full, source: 'c_01K8AAAAAAAAAAAAAAAAAAAAAA', editor: 'c_01K8BBBBBBBBBBBBBBBBBBBBBB', rev: 1042, fx: { stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι' }, anything: [1, 2] },
      equals: 'entry.full',
    },
    { name: 'entry.minimal', record: minimal },
    { name: 'entry.optional_fields_null', record: { ...minimal, end: null, zone: null, text: null, tags: null, blobs: null, deleted: false }, equals: 'entry.minimal' },
    // Only JSON true makes a tombstone.
    { name: 'entry.deleted_is_not_true', record: { ...minimal, deleted: 1 }, equals: 'entry.minimal' },
    { name: 'entry.span', record: { id: 'sleep-1', kind: 'health.sleep', time: T, end: T + 27000.5, zone: 'UTC', data: { quality: 4 }, created: T + 27001, updated: T + 27001 } },
    { name: 'entry.future_time', record: { id: 'plan-1', kind: 'journal.entry', time: T + 86400 * 400, data: { title: 'A date to remember' }, created: T, updated: T } },
    { name: 'entry.text_and_tags', record: { id: 'temp:studio:1791460800', kind: 'sensor.temperature', time: T, data: { celsius: 21.5 }, text: '21.5 °C in the studio', tags: ['studio', 'indoor', 'studio'], created: T, updated: T } },
    { name: 'entry.id_characters', record: { id: 'A.b_c-d:1', kind: 'app.note_2-x', time: T, data: { n: 1 }, created: T, updated: T } },
    {
      name: 'entry.unicode',
      record: {
        id: 'unicode-1',
        kind: 'journal.entry',
        time: T,
        data: { emoji: '\u{1F468}\u200D\u{1F680}', title: 'Київ "ніч"', markdown: 'line one\nline two\ttabbed \\ e\u0301 \u00e9 \u2028' },
        tags: ['東京', 'é'],
        created: T,
        updated: T,
      },
    },
    {
      name: 'entry.nested_data',
      record: {
        id: 'nested-1',
        kind: 'app.state',
        time: T,
        data: { z: [1, 1.5, -0.25, 1e21, 1e-7, true, null, 'x'], a: { '\ue000': 1, '\u{1F600}': 2, b: { d: [], c: {} } }, '10': 1, '2': 2 },
        created: T,
        updated: T,
      },
    },
    {
      name: 'blobs.every_field',
      record: {
        id: 'clip-1',
        kind: 'journal.entry',
        time: T,
        data: { title: 'Clip' },
        blobs: [
          // Keys in another order, upper-case hashes, a field the hub does not know.
          { poster: STILL.toUpperCase(), duration: 12.5, height: 1080, width: 1920, name: 'clip.mov', role: 'video', size: 48211003, type: 'video/quicktime', hash: VIDEO.toUpperCase(), caption: 'dropped' },
          { hash: STILL, type: 'image/jpeg', size: 181034, role: 'poster' },
          { hash: PHOTO, type: 'image/heic', size: 1834221, role: 'photo', name: '' },
        ],
        created: T,
        updated: T,
      },
    },
    {
      name: 'blobs.malformed_optional_fields_dropped',
      record: {
        id: 'clip-2',
        kind: 'journal.entry',
        time: T,
        data: {},
        blobs: [{ hash: PHOTO, type: 'image/heic', size: 0, role: 'file', name: 5, width: 10.5, height: '20', duration: '3', poster: 'not-a-hash' }],
        created: T,
        updated: T,
      },
    },
    { name: 'blobs.order_kept', record: { id: 'clip-3', kind: 'journal.entry', time: T, data: {}, blobs: [{ hash: STILL, type: 'image/jpeg', size: 1, role: 'photo' }, { hash: PHOTO, type: 'image/heic', size: 2, role: 'photo' }, { hash: STILL, type: 'image/jpeg', size: 1, role: 'photo' }], created: T, updated: T } },
    { name: 'tombstone', record: gone },
    // A tombstone carries no content, whatever was sent with it.
    { name: 'tombstone.sent_with_content', record: { ...gone, end: null, zone: null, data: { title: 'Still here' }, text: 'words', tags: ['x'], blobs: [{ hash: PHOTO, type: 'image/heic', size: 1, role: 'photo' }] }, equals: 'tombstone' },
    { name: 'tombstone.keeps_end_and_zone', record: { ...gone, id: 'gone-2', end: T + 5, zone: 'Europe/Kyiv' } },
  ];
}

function build(): RecordVectors {
  const records: RecordCase[] = [];
  const byName = new Map<string, RecordCase>();
  const add = (name: string, record: Obj, equals?: string): RecordCase => {
    if (byName.has(name)) {
      throw new Error(`duplicate record vector ${name}`);
    }
    const f = fields(record);
    const text = canonical(f);
    const c: RecordCase = { name, record, fields: f, canonical: text, hash: sha256(text), ...(equals ? { equals } : {}) };
    if (equals && byName.get(equals)?.hash !== c.hash) {
      throw new Error(`record vector ${name} should equal ${equals}`);
    }
    records.push(c);
    byName.set(name, c);
    return c;
  };
  for (const b of recordBodies()) {
    add(b.name, b.record, b.equals);
  }

  const order: OrderCase[] = [];
  const pair = (name: string, a: RecordCase, b: RecordCase): OrderCase => {
    if (a.fields.id !== b.fields.id) {
      throw new Error(`order vector ${name}: two ids`);
    }
    const c: OrderCase = { name, a: a.name, b: b.name, winner: winner({ updated: a.fields.updated as number, hash: a.hash }, { updated: b.fields.updated as number, hash: b.hash }) };
    order.push(c);
    return c;
  };
  const version = (name: string, over: Obj, equals?: string): RecordCase =>
    add(name, { id: 'order-1', kind: 'journal.entry', time: T, data: { title: 'First' }, created: T, updated: T, ...over }, equals);

  const first = version('order.first', {});
  pair('order.newer_wins', first, version('order.second', { data: { title: 'Second' }, updated: T + 1 }));
  pair('order.newer_wins_by_a_millisecond', first, version('order.a_millisecond_later', { data: { title: 'A' }, updated: T + 0.001 }));
  pair('order.tombstone_newer_wins', first, version('order.deleted_later', { deleted: true, updated: T + 1 }));
  pair('order.newer_write_brings_a_deleted_record_back', version('order.deleted_first', { deleted: true, updated: T - 1 }), first);
  pair('order.same_content', first, version('order.first_again', { rev: 7, source: 'c_x', tags: null }, 'order.first'));
  // `updated` decides before the hash: one pair where the newer version has the smaller hash, one where the greater.
  const next = prng(0x46524332);
  for (const want of ['smaller', 'greater'] as const) {
    for (let i = 0; ; i++) {
      const hex = next().toString(16).padStart(8, '0');
      const text = canonical(fields({ id: 'order-1', kind: 'journal.entry', time: T, data: { title: `Later ${hex}` }, created: T, updated: T + 2 }));
      const h = sha256(text);
      if (want === 'smaller' ? h < first.hash : h > first.hash) {
        const c = pair(`order.newer_wins_with_the_${want}_hash`, first, version(`order.later_with_the_${want}_hash`, { data: { title: `Later ${hex}` }, updated: T + 2 }));
        if (c.winner !== 'b') {
          throw new Error('the newer version must win');
        }
        break;
      }
      if (i > 1000) {
        throw new Error('no such hash');
      }
    }
  }
  // Ties: the same `updated`, another content. The greater hash wins on every side.
  for (let i = 0; i < 16; i++) {
    const id = `tie-${i + 1}`;
    const base: Obj = { id, kind: 'journal.entry', time: T + i, created: T + i, updated: T + i + 0.5 };
    const a = add(`tie.${i + 1}.a`, { ...base, data: { title: `Phone ${next().toString(16)}` }, tags: i % 2 ? ['a'] : [] });
    const b = add(`tie.${i + 1}.b`, i % 5 === 4 ? { ...base, deleted: true } : { ...base, data: { title: `Mac ${next().toString(16)}` }, text: i % 3 ? null : 'b' });
    pair(`tie.${i + 1}`, a, b);
  }
  const winners = new Set(order.filter((o) => o.name.startsWith('tie.')).map((o) => o.winner));
  if (!winners.has('a') || !winners.has('b')) {
    throw new Error('the ties must be won by both sides');
  }
  return { json: jsonCases(), numbers: numberCases(), records, order };
}

let cached: RecordVectors | null = null;
/** The record vectors, as schema/vectors/records.json holds them. */
export function recordVectors(): RecordVectors {
  return (cached ??= build());
}

const NOTE =
  'GENERATED by fr gen from packages/codegen/src/emit/records.ts; do not edit. The canonical JSON of a record, its SHA-256 and the last-writer rule (docs/spec/12-records.md §12.4), for every implementation: the hub, the Swift package, any later one. Sections and conventions: the head of that source file.';

/** schema/vectors/records.json: one case a line, like the wire's vector files. */
export function emitRecordVectors(): GeneratedFile[] {
  const v = recordVectors();
  const section = (name: string, cases: unknown[]): string => `  ${JSON.stringify(name)}: [\n${cases.map((c) => `    ${JSON.stringify(c)}`).join(',\n')}\n  ]`;
  const content = `{\n  "schema": ${JSON.stringify(RECORD_VECTORS_SCHEMA)},\n  "note": ${JSON.stringify(NOTE)},\n${[
    section('json', v.json),
    section('numbers', v.numbers),
    section('records', v.records),
    section('order', v.order),
  ].join(',\n')}\n}\n`;
  return [{ path: RECORD_VECTORS_FILE, content }];
}
