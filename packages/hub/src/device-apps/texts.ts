// Reader's texts (design device-apps-d2 R1-R6): whatever somebody points it at, a JSON, CSV or text file or a folder with
// such files, is searched for separate texts. What a file has is found by looking at it, and can be said instead
// (`fields`, `divide`). Nothing is ever changed, and no name or path goes to a device.

import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import type { ReaderText } from '@fractonica/protocol';

const TEXT = new Set(['.txt', '.text', '.md', '.markdown']);
const TABLE = new Set(['.csv', '.tsv']);
const JSONS = new Set(['.json', '.jsonl', '.ndjson']);
export const isText = (name: string): boolean => {
  const e = extname(name).toLowerCase();
  return !name.startsWith('.') && (TEXT.has(e) || TABLE.has(e) || JSONS.has(e));
};

/** A folder is searched this deep, for so many files; together with their texts they are not endless. */
const DEEP = 4;
const FILES_MAX = 5000;
const FILE_MAX = 16 * 1024 * 1024;
const ALL_MAX = 64 * 1024 * 1024;
const TEXTS_MAX = 20_000;
const LETTERS_MAX = 4_000_000;

export interface ReadHow {
  /** The fields to show, the text first; empty: found by themselves. */
  fields: readonly string[];
  divide: string;
  length: number;
}
/** From a Reader's settings. */
export const howOf = (set: Readonly<Record<string, string>>): ReadHow => ({ fields: (set.fields ?? '').split(',').map((f) => f.trim()).filter(Boolean), divide: set.divide ?? 'auto', length: Number(set.length) || 400 });

export interface Texts {
  texts: ReaderText[];
  /** The fields its JSON and CSV files have. */
  fields: string[];
  /** Files that could not be read as texts. */
  ignored: number;
  /** Another one when the files are. */
  key: string;
}

// ---- one file ----

/** UTF-8, UTF-16 with its mark, else the older Cyrillic and Western way: a text file does not say. */
function decode(b: Buffer): string {
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) {
    return new TextDecoder(b[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(b);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    const cyrillic = b.filter((x) => x >= 0xc0).length > b.length / 4;
    return new TextDecoder(cyrillic ? 'windows-1251' : 'windows-1252').decode(b);
  }
}

const clean = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** What a field is called that has the text, and one that says whose it is; the first that is there. */
const TEXT_NAMES = ['text', 'quote', 'quotation', 'content', 'body', 'message', 'entry', 'note', 'verse', 'poem', 'saying', 'phrase', 'description', 'title', 'текст', 'цитата', 'запись'];
const BY_NAMES = ['author', 'by', 'source', 'from', 'book', 'who', 'name', 'автор', 'источник', 'книга'];

type Row = Readonly<Record<string, unknown>>;
const plain = (v: unknown): string => (typeof v === 'string' ? clean(v) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string') ? clean(v.join('\n')) : '');

/** Which field of these rows is the text, and which says whose it is: by its name, else the one with the longest words. */
function chooseFields(rows: readonly Row[], names: readonly string[]): { text: string | null; by: string | null } {
  const letters = new Map<string, number>();
  for (const r of rows.slice(0, 500)) {
    for (const n of names) {
      const v = r[n];
      if (typeof v === 'string' || Array.isArray(v)) {
        letters.set(n, (letters.get(n) ?? 0) + (plain(v).match(/\p{L}/gu)?.length ?? 0));
      }
    }
  }
  const named = (list: readonly string[]) => list.map((x) => names.find((n) => n.toLowerCase().trim() === x && (letters.get(n) ?? 0) > 0)).find((x) => x !== undefined) ?? null;
  const longest = [...letters].sort((a, b) => b[1] - a[1])[0];
  const text = named(TEXT_NAMES) ?? (longest && longest[1] > 0 ? longest[0] : null);
  const by = named(BY_NAMES);
  return { text, by: by === text ? null : by };
}

/** Texts of rows with fields: of a table, or of a list of things in a JSON file. */
function fromRows(rows: readonly Row[], names: readonly string[], how: ReadHow): ReaderText[] {
  const asked = how.fields.map((f) => names.find((n) => n.toLowerCase().trim() === f.toLowerCase())).filter((n): n is string => n !== undefined);
  const { text, by } = asked.length ? { text: asked[0]!, by: null } : chooseFields(rows, names);
  const also = asked.length ? asked.slice(1) : by ? [by] : [];
  return rows.flatMap((r) => {
    const t = text === null ? '' : plain(r[text]);
    const b = also.map((n) => plain(r[n]).replace(/\n+/g, ' ')).filter(Boolean).join(' · ');
    return t ? [{ text: t, ...(b ? { by: b } : {}) }] : [];
  });
}

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every text in a JSON value, wherever it stands: a list of texts, a list of things with fields, lists under names. */
export function textsOfJson(v: unknown, how: ReadHow, fields: Set<string>, deep = 0): ReaderText[] {
  if (deep > 12) {
    return [];
  }
  if (typeof v === 'string') {
    const t = clean(v);
    return t ? [{ text: t }] : [];
  }
  if (Array.isArray(v)) {
    const rows = v.filter(isRow);
    const names = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const flat = names.some((n) => rows.some((r) => plain(r[n]) !== '' && typeof r[n] !== 'number' && typeof r[n] !== 'boolean'));
    if (rows.length && rows.length >= v.length / 2 && flat) {
      // Things with texts among their fields; one that has only more lists in it is looked into instead.
      names.filter((n) => rows.some((r) => plain(r[n]) !== '')).forEach((n) => fields.add(n));
      const own = fromRows(rows, names, how);
      if (own.length * 2 >= rows.length) {
        return own;
      }
    }
    return v.flatMap((x) => textsOfJson(x, how, fields, deep + 1));
  }
  if (isRow(v)) {
    const values = Object.values(v);
    // Lists inside are what the file is for; what stands beside them (a name, a version) is about the file.
    const inside = values.filter((x) => Array.isArray(x) || isRow(x));
    if (inside.length) {
      const found = inside.flatMap((x) => textsOfJson(x, how, fields, deep + 1));
      if (found.length) {
        return found;
      }
    }
    const names = Object.keys(v).filter((n) => plain(v[n]) !== '');
    const known = chooseFields([v], names);
    if (how.fields.some((f) => names.some((n) => n.toLowerCase() === f.toLowerCase())) || (known.text !== null && TEXT_NAMES.includes(known.text.toLowerCase()))) {
      names.forEach((n) => fields.add(n));
      return fromRows([v], names, how); // one thing with fields
    }
    return values.flatMap((x) => (typeof x === 'string' ? textsOfJson(x, how, fields, deep + 1) : [])); // texts under names: { "mon": "…", "tue": "…" }
  }
  return [];
}

/** The rows of a table: fields in quotes with anything in them, whatever stands between them. */
export function readTable(text: string): string[][] {
  const head = text.slice(0, 20_000).replace(/"(?:[^"]|"")*"/g, '').replace(/"[^"]*$/, '');
  const lines = head.split('\n').filter((l) => l.trim());
  // A table has it as many times in (nearly) every line; a comma that is only a sentence's has not.
  const found = [',', ';', '\t', '|']
    .map((d) => {
      const counts = new Map<number, number>();
      lines.forEach((l) => counts.set(l.split(d).length - 1, (counts.get(l.split(d).length - 1) ?? 0) + 1));
      const [n, times] = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [0, 0];
      return { d, n, share: times / Math.max(1, lines.length) };
    })
    .filter((x) => x.n > 0 && x.share >= 0.8)
    .sort((a, b) => b.share - a.share || b.n - a.n)[0];
  const d = found?.d ?? null; // null: one field a line
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        cell += c;
      }
    } else if (c === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (c === d) {
      row.push(cell);
      cell = '';
    } else if (c === '\n') {
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else {
      cell += c;
    }
  }
  if (cell !== '' || row.length) {
    rows.push([...row, cell]);
  }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ''));
}
function textsOfTable(text: string, how: ReadHow, fields: Set<string>): ReaderText[] {
  const all = readTable(text);
  const wide = Math.max(0, ...all.map((r) => r.length));
  const first = all[0] ?? [];
  const known = [...TEXT_NAMES, ...BY_NAMES, 'id', 'date', 'tags', 'number', '#', ...how.fields.map((f) => f.toLowerCase())];
  // A first line of names: a known one, or short words over a column of long texts.
  const rest = all.slice(1);
  const long = (rows: string[][]) => Math.max(0, ...first.map((_, i) => rows.reduce((a, r) => a + (r[i]?.length ?? 0), 0) / Math.max(1, rows.length)));
  const head = first.some((x) => known.includes(x.toLowerCase())) || (wide > 1 && rest.length > 1 && first.every((x) => x !== '' && x.length <= 24 && !/[.!?…]$/.test(x)) && long(rest) > 3 * Math.max(...first.map((x) => x.length)));
  const names = Array.from({ length: wide }, (_, i) => (head && first[i]) || String(i + 1));
  names.forEach((n) => fields.add(n));
  const rows = (head ? rest : all).map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? ''])));
  return fromRows(rows, names, how);
}

/** Lines of their own that stand between texts. */
const RULE = /\n[ \t]*(?:-{3,}|\*{3,}|={3,}|_{3,}|~{3,}|%%?|\* \* \*|§)[ \t]*(?=\n|$)/;

function textsOfPlain(raw: string, how: ReadHow, alone: boolean): ReaderText[] {
  const text = raw.replace(/\r\n?/g, '\n');
  const cut = (by: RegExp) => text.split(by).map(clean).filter(Boolean);
  let parts: string[];
  if (how.divide === 'file') {
    parts = [clean(text)];
  } else if (how.divide === 'line') {
    parts = cut(/\n/);
  } else if (how.divide === 'paragraph') {
    parts = cut(/\n[ \t]*\n/);
  } else if (RULE.test(`\n${text}`)) {
    parts = `\n${text}`.split(new RegExp(RULE.source, 'g')).map(clean).filter(Boolean);
  } else if (!alone) {
    parts = [clean(text)]; // one of a folder's: a file is a text
  } else {
    parts = cut(/\n[ \t]*\n/);
    if (parts.length === 1) {
      parts = cut(/\n/);
    }
  }
  return parts.filter((p) => /[\p{L}\p{N}]/u.test(p)).map((t) => ({ text: t }));
}

/** A Markdown file's marks go, its words stay. */
const unmark = (s: string): string =>
  s
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^>[ \t]?/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[\s(])[*_](?=\S)([^*_\n]*\S)[*_](?=[\s).,;:!?]|$)/gm, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1');

/** The texts of one file; `alone`: it was chosen itself, not found in a folder. */
export function textsOf(name: string, raw: string, how: ReadHow, alone = true): { texts: ReaderText[]; fields: string[] } {
  const e = extname(name).toLowerCase();
  const fields = new Set<string>();
  const text = raw.replace(/^\ufeff/, '');
  let texts: ReaderText[];
  if (e === '.json') {
    texts = textsOfJson(JSON.parse(text), how, fields);
  } else if (JSONS.has(e)) {
    texts = textsOfJson(text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as unknown), how, fields);
  } else if (TABLE.has(e)) {
    texts = textsOfTable(text.replace(/\r\n?/g, '\n'), how, fields);
  } else {
    texts = textsOfPlain(e.startsWith('.m') ? unmark(text.replace(/\r\n?/g, '\n')) : text, how, alone);
  }
  return { texts, fields: [...fields] };
}

/** A long text as several, cut where it may be: between paragraphs, sentences, words; at worst in one. */
export function cutLong(text: string, most: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > most) {
    const head = rest.slice(0, most + 1);
    const at = [/\n\n(?![\s\S]*\n\n)/, /[.!?…]["”»)]?\s(?![\s\S]*[.!?…]["”»)]?\s)/, /\n(?![\s\S]*\n)/, /[,;:]\s(?![\s\S]*[,;:]\s)/, /\s(?![\s\S]*\s)/]
      .map((re) => re.exec(head))
      .find((m) => m && m.index + m[0].length > most * 0.4);
    let n = at ? at.index + at[0].length : most;
    if (/[\ud800-\udbff]/.test(rest[n - 1]!)) {
      n--; // not in the middle of one sign
    }
    out.push(rest.slice(0, n).trim());
    rest = rest.slice(n).trim();
  }
  return rest ? [...out, rest] : out;
}

// ---- what somebody chose ----

async function filesIn(dir: string, deep: number, out: string[]): Promise<void> {
  const all = await readdir(dir, { withFileTypes: true });
  for (const e of all.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
    if (out.length >= FILES_MAX || e.name.startsWith('.')) {
      continue;
    }
    const path = join(dir, e.name);
    if (e.isDirectory() && deep > 1 && e.name !== 'node_modules') {
      await filesIn(path, deep - 1, out).catch(() => undefined); // one it may not read is passed over
    } else if (!e.isDirectory() && isText(e.name)) {
      out.push(path);
    }
  }
}

const kept = new Map<string, Texts>();

/** The texts at a path, as they will be shown. Read again only when a file or a setting is another. */
export async function readTexts(path: string, how: ReadHow): Promise<Texts> {
  const alone = !(await stat(path)).isDirectory();
  const files: string[] = [];
  if (alone) {
    files.push(path);
  } else {
    await filesIn(path, DEEP, files);
  }
  const marks: { file: string; size: number }[] = [];
  const h = createHash('sha256').update(JSON.stringify([path, how]));
  for (const file of files) {
    const s = await stat(file).catch(() => null);
    if (s?.isFile()) {
      h.update(`\0${file}\0${s.size}\0${s.mtimeMs}`);
      marks.push({ file, size: s.size });
    }
  }
  const key = h.digest('hex').slice(0, 24);
  const before = kept.get(key);
  if (before) {
    return before;
  }
  const texts: ReaderText[] = [];
  const fields = new Set<string>();
  let ignored = 0;
  let bytes = 0;
  let letters = 0;
  for (const { file, size } of marks) {
    bytes += size;
    if (size > FILE_MAX || bytes > ALL_MAX) {
      ignored++;
      continue;
    }
    let one: ReturnType<typeof textsOf>;
    try {
      one = textsOf(basename(file), decode(await readFile(file)), how, alone);
    } catch (e) {
      if (alone) {
        throw new Error(e instanceof SyntaxError ? `it is no JSON that can be read: ${e.message}` : (e as Error).message);
      }
      ignored++;
      continue;
    }
    ignored += one.texts.length ? 0 : 1;
    one.fields.forEach((f) => fields.add(f));
    for (const t of one.texts) {
      for (const part of cutLong(t.text, how.length)) {
        if (texts.length < TEXTS_MAX && letters < LETTERS_MAX) {
          letters += part.length;
          texts.push(t.by ? { text: part, by: t.by.slice(0, 200) } : { text: part });
        }
      }
    }
  }
  const out = { texts, fields: [...fields], ignored, key };
  if (kept.size > 20) {
    kept.delete(kept.keys().next().value!);
  }
  kept.set(key, out);
  return out;
}
