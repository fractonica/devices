// The hub's record code against the shared vectors (design unify-u1 D16, spec 12 §12.4): schema/vectors/records.json,
// written by `fr gen` from a reference that shares no code with packages/hub/src/records. The Swift package reads
// the same file, so a hub and an app that both pass agree on every record's hash and on who wins a tie.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { canonicalRecord, contentHash, normalizeRecord, type RecordFields } from '../src/records/record.ts';
import { canonicalJSON } from '../src/records/util.ts';
import { closeTestHubs, testHub } from './records-util.ts';

afterEach(closeTestHubs);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

interface RecordCase {
  name: string;
  record: Record<string, any>;
  fields: RecordFields;
  canonical: string;
  hash: string;
  equals?: string;
}
interface Vectors {
  schema: string;
  json: { name: string; value: unknown; text: string }[];
  numbers: { bits: string; text: string }[];
  records: RecordCase[];
  order: { name: string; a: string; b: string; winner: 'a' | 'b' | 'same' }[];
}
const V = JSON.parse(readFileSync(join(ROOT, 'schema/vectors/records.json'), 'utf8')) as Vectors;
const byName = new Map(V.records.map((c) => [c.name, c]));
/** The written fields of a stored record: what the hub adds is taken off. */
const written = ({ source: _s, editor: _e, rev: _r, fx: _f, ...rest }: Record<string, unknown>) => rest;

describe('records: the shared vectors', () => {
  it('the file is the one this suite knows, and holds every section', () => {
    expect(V.schema).toBe('fractonica/record-vectors@1');
    expect(V.json.length).toBeGreaterThan(20);
    expect(V.numbers.length).toBeGreaterThan(250);
    expect(V.records.length).toBeGreaterThan(50);
    expect(V.order.length).toBeGreaterThan(20);
    expect(new Set(V.records.map((c) => c.name)).size).toBe(V.records.length);
  });

  it('canonical JSON: keys by UTF-16 units, strings and numbers as ECMAScript writes them', () => {
    for (const c of V.json) {
      expect(canonicalJSON(c.value), c.name).toBe(c.text);
    }
    for (const c of V.numbers) {
      expect(canonicalJSON(Buffer.from(c.bits, 'hex').readDoubleBE()), c.bits).toBe(c.text);
    }
  });

  it('a record: its normalised fields, their canonical JSON and its hash', () => {
    for (const c of V.records) {
      const f = normalizeRecord(c.record.id, c.record);
      expect(f, c.name).toEqual(c.fields);
      expect(canonicalRecord(f), c.name).toBe(c.canonical);
      expect(contentHash(f), c.name).toBe(c.hash);
      // Normalising what is normal already changes nothing.
      expect(canonicalRecord(normalizeRecord(c.fields.id, c.fields)), c.name).toBe(c.canonical);
      if (c.equals) {
        expect(c.hash, c.name).toBe(byName.get(c.equals)!.hash);
      }
    }
  });

  it('the hub answers a written record as its normalised fields, plus its own', async () => {
    const h = await testHub();
    const seen = new Set<string>();
    for (const c of V.records) {
      // One case an id here: a second version of an id is the last-writer rule's business (the next test).
      if (seen.has(c.fields.id)) {
        continue;
      }
      seen.add(c.fields.id);
      for (const b of c.fields.blobs) {
        h.store.blobAdded(b.hash, b.type, b.size);
      }
      const r = await h.admin.put(`/v1/records/${encodeURIComponent(c.fields.id)}`, c.record);
      expect(r.status, c.name).toBe(201);
      expect(written(r.body), c.name).toEqual(c.fields);
      expect(r.body.source, c.name).toBe(h.adminClient.id);
      const back = await h.admin.get(`/v1/records/${encodeURIComponent(c.fields.id)}`);
      expect(written(back.body), c.name).toEqual(c.fields);
    }
    expect(seen.size).toBeGreaterThan(20);
  });

  it('the last-writer rule: both arrival orders end with the same version, by the statuses of spec 12 §12.4', async () => {
    const h = await testHub();
    let n = 0;
    const winners = new Set<string>();
    for (const c of V.order) {
      const a = byName.get(c.a)!;
      const b = byName.get(c.b)!;
      winners.add(c.winner);
      for (const [first, second, secondIs] of [
        [a, b, 'b'],
        [b, a, 'a'],
      ] as const) {
        // The hash covers the id, so each arrival order is tried under the vectors' own id, in a store of its own.
        const id = first.fields.id;
        const t = n++ === 0 ? h : await testHub();
        expect((await t.admin.put(`/v1/records/${id}`, first.record)).status, c.name).toBe(201);
        const r = await t.admin.put(`/v1/records/${id}`, second.record);
        const kept = written((await t.admin.get(`/v1/records/${id}`)).body);
        if (c.winner === 'same') {
          expect(r.status, c.name).toBe(200);
          expect(r.body.rev, c.name).toBe(1); // nothing was written
          expect(kept, c.name).toEqual(a.fields);
        } else if (c.winner === secondIs) {
          expect(r.status, c.name).toBe(200);
          expect(r.body.rev, c.name).toBe(2);
          expect(kept, c.name).toEqual(second.fields);
        } else {
          expect(r.status, c.name).toBe(409);
          expect(written(r.body.error.details.current), c.name).toEqual(first.fields);
          expect(kept, c.name).toEqual(first.fields);
        }
        expect(kept, c.name).toEqual(c.winner === 'b' ? b.fields : a.fields);
        await t.close();
      }
    }
    expect([...winners].sort()).toEqual(['a', 'b', 'same']);
  });
});
