// Reader's texts (design device-apps-d2 §3): what is found in files as people have them.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cutLong, type ReadHow, readTexts, textsOf } from '../src/device-apps/texts.ts';

const HOW: ReadHow = { fields: [], divide: 'auto', length: 400 };
const from = (name: string, raw: unknown, how: Partial<ReadHow> = {}, alone = true) =>
  textsOf(name, typeof raw === 'string' ? raw : JSON.stringify(raw), { ...HOW, ...how }, alone).texts.map((t) => (t.by ? `${t.text} (${t.by})` : t.text));

describe('JSON', () => {
  it('a list of texts, a list of things, lists under names, things under names', () => {
    expect(from('a.json', ['one', ' two ', '', 3])).toEqual(['one', 'two']);
    expect(from('a.json', [{ quote: 'one', author: 'A', id: 7 }, { quote: 'two' }])).toEqual(['one (A)', 'two']);
    expect(from('a.json', { version: 'v1', data: { quotes: [{ text: 'one', source: 'S' }] } })).toEqual(['one (S)']);
    expect(from('a.json', { love: ['a', 'b'], death: ['c'] })).toEqual(['a', 'b', 'c']);
    expect(from('a.json', { mon: 'one', tue: 'two' })).toEqual(['one', 'two']);
    expect(from('a.json', [{ title: 'Book', chapters: [{ text: 'one' }, { text: 'two' }] }, { title: 'Next', chapters: [{ text: 'three' }] }])).toEqual(['Book', 'Next']);
    expect(from('a.json', [{ chapters: [{ text: 'one' }] }, { chapters: [{ text: 'two' }] }])).toEqual(['one', 'two']);
    expect(from('a.json', { text: 'one', author: 'A' })).toEqual(['one (A)']);
  });

  it('a field without a known name is found by its words, or said', () => {
    const rows = [{ k: 'x1', inhalt: 'A long line of words', wer: 'Ada' }, { k: 'x2', inhalt: 'Another one of them', wer: 'Bea' }];
    expect(from('a.json', rows)).toEqual(['A long line of words', 'Another one of them']);
    expect(from('a.json', rows, { fields: ['inhalt', 'wer', 'k'] })).toEqual(['A long line of words (Ada · x1)', 'Another one of them (Bea · x2)']);
    expect(from('a.json', [{ lines: ['a', 'b'] }])).toEqual(['a\nb']);
  });

  it('one thing a line', () => {
    expect(from('a.jsonl', '{"text":"one"}\n\n{"text":"two"}\n')).toEqual(['one', 'two']);
    expect(() => from('a.json', '{oops')).toThrow();
  });
});

describe('CSV', () => {
  it('with names and without, whatever stands between, quotes with anything in them', () => {
    expect(from('a.csv', 'quote,author\r\n"One, ""two""\r\nthree",A\r\nFour,\r\n')).toEqual(['One, "two"\nthree (A)', 'Four']);
    expect(from('a.csv', 'id;text\n1;eins, zwei\n2;drei\n')).toEqual(['eins, zwei', 'drei']);
    expect(from('a.tsv', 'A\tthe first of them\nB\tthe second of them\n')).toEqual(['the first of them', 'the second of them']);
    expect(from('a.csv', 'Just a line\nAnd, well, another\nAnd a third\n')).toEqual(['Just a line', 'And, well, another', 'And a third'].map((x) => x));
    expect(from('a.csv', 'satz,wer\nThis is a long sentence with many words,Ada\nAnd this one is long as well you see,Bea\n', { fields: ['satz', 'wer'] })).toHaveLength(2);
  });
});

describe('text files', () => {
  it('are divided at rules, at empty lines, at lines; in a folder a file is one; or as is said', () => {
    expect(from('a.txt', 'one\n\nstill one\n---\ntwo\n***\n')).toEqual(['one\n\nstill one', 'two']);
    expect(from('a.txt', 'one\nline\n\n\n two\n')).toEqual(['one\nline', 'two']);
    expect(from('a.txt', 'one\ntwo\n')).toEqual(['one', 'two']);
    expect(from('a.txt', 'one\n\ntwo\n', {}, false)).toEqual(['one\n\ntwo']);
    expect(from('a.txt', 'one\n\ntwo\nthree', { divide: 'line' })).toEqual(['one', 'two', 'three']);
    expect(from('a.txt', 'one\n\ntwo', { divide: 'file' })).toEqual(['one\n\ntwo']);
    expect(from('a.md', '---\ntags: x\n---\n# Head\n\n> **Bold** and *so* with [a link](http://x) and a_b_c\n')).toEqual(['Head', 'Bold and so with a link and a_b_c']);
  });

  it('a long one is several, nothing lost, no word cut', () => {
    const text = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const parts = cutLong(text, 200);
    expect(parts.every((p) => p.length <= 200 && p.endsWith('.'))).toBe(true);
    expect(parts.join(' ')).toBe(text);
    expect(cutLong('x'.repeat(95), 40).map((p) => p.length)).toEqual([40, 40, 15]);
    expect(cutLong('😀'.repeat(30), 41).join('')).toBe('😀'.repeat(30));
  });
});

describe('a folder', () => {
  let dir: string;
  beforeAll(() => (dir = mkdtempSync(join(tmpdir(), 'texts-'))));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is searched with the folders in it, in order; what is broken is counted; a file changed is read again', async () => {
    mkdirSync(join(dir, 'more'));
    writeFileSync(join(dir, '10.txt'), 'ten');
    writeFileSync(join(dir, '2.txt'), Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])); // Привет, as Windows wrote it
    writeFileSync(join(dir, 'broken.json'), '{');
    writeFileSync(join(dir, 'photo.jpg'), 'no');
    writeFileSync(join(dir, '.hidden.txt'), 'no');
    writeFileSync(join(dir, 'more', 'q.json'), '["in"]');
    const a = await readTexts(dir, HOW);
    expect(a.texts.map((t) => t.text)).toEqual(['Привет', 'ten', 'in']);
    expect(a.ignored).toBe(1);
    expect((await readTexts(dir, HOW)).key).toBe(a.key);
    writeFileSync(join(dir, '10.txt'), 'ten and more');
    expect((await readTexts(dir, HOW)).texts[1]!.text).toBe('ten and more');
    await expect(readTexts(join(dir, 'broken.json'), HOW)).rejects.toThrow('JSON');
  });
});
