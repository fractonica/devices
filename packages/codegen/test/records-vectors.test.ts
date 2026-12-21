// The record vectors' emitter (design unify-u1 D16): schema/vectors/records.json is what `fr gen` writes from
// packages/codegen/src/emit/records.ts, the same on every run, and safe for any JSON parser.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { emitRecordVectors, GENERATED_ROOTS, RECORD_VECTORS_FILE, RECORD_VECTORS_SCHEMA, recordVectors } from '@fractonica/codegen';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('record vectors', () => {
  it('the committed file is what the emitter writes, in a folder fr gen owns', () => {
    const [file] = emitRecordVectors();
    expect(file.path).toBe(RECORD_VECTORS_FILE);
    expect(GENERATED_ROOTS.some((r) => file.path.startsWith(`${r}/`))).toBe(true);
    expect(readFileSync(join(ROOT, file.path), 'utf8')).toBe(file.content);
    expect(emitRecordVectors()[0].content).toBe(file.content);
    const parsed = JSON.parse(file.content) as { schema: string; json: unknown[]; numbers: unknown[]; records: unknown[]; order: unknown[] };
    expect(parsed.schema).toBe(RECORD_VECTORS_SCHEMA);
    const v = recordVectors();
    expect([parsed.json.length, parsed.numbers.length, parsed.records.length, parsed.order.length]).toEqual([v.json.length, v.numbers.length, v.records.length, v.order.length]);
  });

  it('holds what a parser in any language can read back: well-formed strings, finite numbers, distinct names', () => {
    const { content } = emitRecordVectors()[0];
    // No unpaired surrogate anywhere, raw or escaped.
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(content)).toBe(false);
    expect(content).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
    const v = recordVectors();
    for (const n of v.numbers) {
      expect(n.bits).toMatch(/^[0-9a-f]{16}$/);
      const x = Buffer.from(n.bits, 'hex').readDoubleBE();
      expect(Number.isFinite(x)).toBe(true);
      // The text reads back as the same number (negative zero is written 0).
      expect(Object.is(Number(n.text), x) || (Object.is(x, -0) && n.text === '0')).toBe(true);
    }
    expect(v.numbers.some((n) => n.bits === '8000000000000000' && n.text === '0')).toBe(true);
    expect(new Set(v.numbers.map((n) => n.bits)).size).toBe(v.numbers.length);
    for (const list of [v.json, v.records, v.order]) {
      expect(new Set(list.map((c) => c.name)).size).toBe(list.length);
    }
  });

  it('pins the rule from both sides: every tie has two contents, and each side wins some', () => {
    const v = recordVectors();
    const byName = new Map(v.records.map((c) => [c.name, c]));
    const ties = v.order.filter((o) => o.name.startsWith('tie.'));
    expect(ties.length).toBe(16);
    for (const o of v.order) {
      const a = byName.get(o.a)!;
      const b = byName.get(o.b)!;
      expect(a.fields.id).toBe(b.fields.id);
      if (o.name.startsWith('tie.')) {
        expect(a.fields.updated).toBe(b.fields.updated);
        expect(a.hash).not.toBe(b.hash);
        expect(o.winner).toBe(a.hash > b.hash ? 'a' : 'b');
      }
    }
    expect(new Set(ties.map((o) => o.winner))).toEqual(new Set(['a', 'b']));
    expect(v.order.filter((o) => o.winner === 'same')).toHaveLength(1);
    // The key order that differs between UTF-16 units and code points is in the file.
    expect(v.json.find((c) => c.name === 'object.keys_sorted_by_utf16_units')!.text.indexOf('\u{1F600}')).toBeLessThan(v.json.find((c) => c.name === 'object.keys_sorted_by_utf16_units')!.text.indexOf('\ue000'));
  });
});
