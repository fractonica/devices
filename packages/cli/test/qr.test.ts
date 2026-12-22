// The QR encoder behind `fr records pair` (packages/cli/src/qr.ts, design unify-u1 round 3). Every code is read back
// here by a reader that shares nothing with the encoder but the standard: the alignment centres and the block
// structure are the standard's tables written out, the masks are its formulas by row and column, and each block must
// pass its Reed-Solomon check before the text is taken out. (On the Mac the codes were also read by Core Image's
// detector, all 40 versions at both levels: the design note has the count.)

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { type QrCode, qrAlignment, qrDataCodewords, qrEncode, type QrLevel, qrText } from '../src/qr.ts';
import { pairingQr } from '../src/render-records.ts';

// ISO/IEC 18004 Annex E: the centres of the alignment patterns, by version.
const ALIGNMENT: readonly number[][] = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
  [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90], [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106], [6, 32, 58, 84, 110], [6, 30, 58, 86, 114], [6, 34, 62, 90, 118], [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126], [6, 26, 52, 78, 104, 130], [6, 30, 56, 82, 108, 134], [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142], [6, 34, 62, 90, 118, 146], [6, 30, 54, 78, 102, 126, 150], [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158], [6, 32, 58, 84, 110, 136, 162], [6, 26, 54, 82, 110, 138, 166], [6, 30, 58, 86, 114, 142, 170],
];

// ISO/IEC 18004 Table 9, some rows: version-level -> the data codewords of each block and the error-correction
// codewords every block has.
const STRUCTURE: Record<string, { data: number[]; ecc: number }> = {
  '1-L': { data: [19], ecc: 7 },
  '1-M': { data: [16], ecc: 10 },
  '2-M': { data: [28], ecc: 16 },
  '3-M': { data: [44], ecc: 26 },
  '4-M': { data: [32, 32], ecc: 18 },
  '5-L': { data: [108], ecc: 26 },
  '5-M': { data: [43, 43], ecc: 24 },
  '6-M': { data: [27, 27, 27, 27], ecc: 16 },
  '7-M': { data: [31, 31, 31, 31], ecc: 18 },
  '8-M': { data: [38, 38, 39, 39], ecc: 22 },
  '9-M': { data: [36, 36, 36, 37, 37], ecc: 22 },
  '10-L': { data: [68, 68, 69, 69], ecc: 18 },
  '10-M': { data: [43, 43, 43, 43, 44], ecc: 26 },
  '14-M': { data: [40, 40, 40, 40, 41, 41, 41, 41, 41], ecc: 24 },
  '20-L': { data: [107, 107, 107, 108, 108, 108, 108, 108], ecc: 28 },
};

// The masks as the standard writes them, with i the row and j the column.
const MASK: readonly ((i: number, j: number) => boolean)[] = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

// GF(2^8) by its tables of powers and logarithms of 2.
const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) {
    x ^= 0x11d;
  }
}
const gmul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[(LOG[a]! + LOG[b]!) % 255]!);

/** Whether a block (data then error correction) is a multiple of the generator: it is zero at 2^0 … 2^(ecc-1). */
function blockIsSound(block: readonly number[], ecc: number): boolean {
  for (let r = 0; r < ecc; r++) {
    let v = 0;
    for (const c of block) {
      v = gmul(v, EXP[r]!) ^ c;
    }
    if (v !== 0) {
      return false;
    }
  }
  return true;
}

/** The modules that hold no data, drawn from the standard's description. */
function functionModules(version: number): Uint8Array {
  const size = version * 4 + 17;
  const f = new Uint8Array(size * size);
  const fill = (x0: number, y0: number, w: number, h: number): void => {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        f[y * size + x] = 1;
      }
    }
  };
  fill(0, 0, 9, 9); // a finder, its separator and the format information beside it
  fill(size - 8, 0, 8, 9);
  fill(0, size - 8, 9, 8);
  fill(6, 0, 1, size); // timing
  fill(0, 6, size, 1);
  const centres = ALIGNMENT[version]!;
  for (const cx of centres) {
    for (const cy of centres) {
      const corner = (cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6);
      if (!corner) {
        fill(cx - 2, cy - 2, 5, 5);
      }
    }
  }
  if (version >= 7) {
    fill(size - 11, 0, 3, 6);
    fill(0, size - 11, 6, 3);
  }
  return f;
}

/** Reads a code back: its level, its mask and its text. Throws with the reason when the code is not sound. */
function read(code: QrCode): { level: QrLevel; mask: number; text: string } {
  const { size, version } = code;
  expect(size).toBe(version * 4 + 17);
  const d = (x: number, y: number): number => (code.dark(x, y) ? 1 : 0);

  // Finders, by their middle row: dark 1, light 1, dark 3, light 1, dark 1.
  for (const [x0, y0] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
    expect([0, 1, 2, 3, 4, 5, 6].map((k) => d(x0 + k, y0 + 3)).join('')).toBe('1011101');
    expect([0, 1, 2, 3, 4, 5, 6].map((k) => d(x0 + 3, y0 + k)).join('')).toBe('1011101');
  }
  for (let i = 8; i < size - 8; i++) {
    expect(d(i, 6)).toBe(i % 2 === 0 ? 1 : 0);
    expect(d(6, i)).toBe(i % 2 === 0 ? 1 : 0);
  }
  expect(d(8, size - 8)).toBe(1);

  // The format information, both copies; 15 bits, the most significant first.
  const first = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]] as const;
  const second = [...Array.from({ length: 8 }, (_, i) => [size - 1 - i, 8] as const), ...Array.from({ length: 7 }, (_, i) => [8, size - 7 + i] as const)];
  const word = (cells: readonly (readonly [number, number])[]): number => cells.reduce((w, [x, y], i) => w | (d(x, y) << i), 0);
  const format = word(first) ^ 0x5412;
  expect(word(second) ^ 0x5412).toBe(format);
  let rem = format >>> 10;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  expect(format & 0x3ff).toBe(rem & 0x3ff);
  const level = (['M', 'L', 'H', 'Q'] as const)[format >>> 13]!;
  const mask = (format >>> 10) & 7;
  if (level !== 'L' && level !== 'M') {
    throw new Error(`level ${level}`);
  }

  // The codewords: unmask, then walk the columns from the right edge.
  const fn = functionModules(version);
  const bits: number[] = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) {
      right -= 1;
    }
    for (let k = 0; k < size; k++) {
      const y = up ? size - 1 - k : k;
      for (const x of [right, right - 1]) {
        if (!fn[y * size + x]) {
          bits.push(d(x, y) ^ (MASK[mask]!(y, x) ? 1 : 0));
        }
      }
    }
    up = !up;
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  }

  // The blocks: data codewords are dealt out in turn (the longer blocks get one more at the end), then the rest.
  const shape = STRUCTURE[`${version}-${level}`];
  if (!shape) {
    throw new Error(`no structure written out for ${version}-${level}`);
  }
  const blocks = shape.data.map(() => [] as number[]);
  let at = 0;
  for (let i = 0; i < Math.max(...shape.data); i++) {
    shape.data.forEach((len, b) => {
      if (i < len) {
        blocks[b]!.push(codewords[at++]!);
      }
    });
  }
  for (let i = 0; i < shape.ecc; i++) {
    blocks.forEach((b) => b.push(codewords[at++]!));
  }
  expect(at).toBe(shape.data.reduce((a, b) => a + b, 0) + shape.ecc * shape.data.length);
  blocks.forEach((b, i) => {
    if (!blockIsSound(b, shape.ecc)) {
      throw new Error(`block ${i} fails its Reed-Solomon check`);
    }
  });

  // The text: byte mode, a length, the bytes.
  const data = blocks.flatMap((b, i) => b.slice(0, shape.data[i]));
  const stream = data.flatMap((c) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (c >>> i) & 1));
  let p = 0;
  const take = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++) {
      v = (v << 1) | stream[p++]!;
    }
    return v;
  };
  expect(take(4)).toBe(0b0100);
  const length = take(version < 10 ? 8 : 16);
  const bytes = Uint8Array.from({ length }, () => take(8));
  return { level, mask, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
}

/** A text of exactly as many bytes as a version holds at a level, so that version is the one chosen. */
function filling(version: number, level: QrLevel): string {
  const n = Math.floor((qrDataCodewords(version, level) * 8 - 4 - (version < 10 ? 8 : 16)) / 8);
  let seed = version * 7 + (level === 'L' ? 1 : 2);
  let s = '';
  while (s.length < n) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    s += 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/?#&=%'[(seed >>> 8) % 73];
  }
  return s;
}

const LINK = 'fractonica://pair?hub=http%3A%2F%2F192.0.2.10%3A7424&code=7VJK-32PX';

describe('the QR encoder', () => {
  it('places the alignment patterns where the standard does, for every version', () => {
    for (let v = 1; v <= 40; v++) {
      expect(qrAlignment(v), `version ${v}`).toEqual(ALIGNMENT[v]);
    }
  });

  it('holds what the standard says a version holds', () => {
    for (const [key, shape] of Object.entries(STRUCTURE)) {
      const [v, level] = key.split('-') as [string, QrLevel];
      expect(qrDataCodewords(Number(v), level), key).toBe(shape.data.reduce((a, b) => a + b, 0));
    }
    expect(qrDataCodewords(40, 'L')).toBe(2956);
    expect(qrDataCodewords(40, 'M')).toBe(2334);
  });

  it('writes codes that read back: a full code of each written-out version and level', () => {
    for (const key of Object.keys(STRUCTURE)) {
      const [v, level] = key.split('-') as [string, QrLevel];
      const text = filling(Number(v), level);
      const code = qrEncode(text, level)!;
      expect([code.version, code.level], key).toEqual([Number(v), level]);
      const back = read(code);
      expect(back, key).toEqual({ level, mask: code.mask, text });
    }
  });

  it('reads back short texts, text in UTF-8, the empty text, and the pairing link', () => {
    for (const text of ['', 'a', 'Місяць 🌙 and Ünïcödé', LINK, 'x'.repeat(17), 'x'.repeat(18)]) {
      const code = qrEncode(text)!;
      expect(read(code).text).toBe(text);
    }
    // One byte more than a version holds moves to the next one.
    expect(qrEncode('x'.repeat(14))!.version).toBe(1);
    expect(qrEncode('x'.repeat(15))!.version).toBe(2);
    expect(qrEncode('x'.repeat(17), 'L')!.version).toBe(1);
    expect(qrEncode('x'.repeat(18), 'L')!.version).toBe(2);
  });

  it('the pairing link is the code Core Image read: version 5, level M, the same modules', () => {
    const code = qrEncode(LINK)!;
    expect([code.version, code.level, code.size, code.mask]).toEqual([5, 'M', 37, 2]);
    let rows = '';
    for (let y = 0; y < code.size; y++) {
      for (let x = 0; x < code.size; x++) {
        rows += code.dark(x, y) ? '1' : '0';
      }
      rows += '\n';
    }
    expect(createHash('sha256').update(rows).digest('hex')).toBe('eba410446a3eee5997854b1e273171c82f0b1c9e75bd28174b9184f0e3a9b53b');
  });

  it('answers null for a text no version up to the limit holds', () => {
    expect(qrEncode('x'.repeat(2331))!.version).toBe(40);
    expect(qrEncode('x'.repeat(2332))).toBeNull();
    expect(qrEncode('x'.repeat(2953), 'L')!.version).toBe(40);
    expect(qrEncode('x'.repeat(2954), 'L')).toBeNull();
    expect(qrEncode(LINK, 'M', 4)).toBeNull();
    expect(qrEncode(LINK, 'M', 5)!.version).toBe(5);
  });

  it('nothing is dark outside the code', () => {
    const code = qrEncode('a')!;
    expect([code.dark(-1, 0), code.dark(0, -1), code.dark(code.size, 0), code.dark(0, code.size)]).toEqual([false, false, false, false]);
    expect(code.dark(0, 0)).toBe(true);
  });
});

describe('the QR code as text', () => {
  it('draws two rows of modules to a line, with the quiet zone, in half blocks', () => {
    const code = qrEncode(LINK)!;
    const lines = qrText(code);
    expect(lines).toHaveLength(Math.ceil((37 + 8) / 2));
    expect(new Set(lines.map((l) => [...l].length))).toEqual(new Set([45]));
    expect(lines[0]).toBe(' '.repeat(45)); // the quiet zone
    expect(lines[1]).toBe(' '.repeat(45));
    expect([...lines.join('')].every((c) => ' ▀▄█'.includes(c))).toBe(true);
    // The top-left finder's first row is seven dark modules over the second row's dark, five light, dark.
    expect(lines[2]!.slice(4, 11)).toBe('█▀▀▀▀▀█');
    // Reading the text back gives the code's modules.
    for (let y = 0; y < code.size; y++) {
      for (let x = 0; x < code.size; x++) {
        const c = [...lines[(y + 4) >> 1]!][x + 4]!;
        const top = c === '█' || c === '▀';
        const bottom = c === '█' || c === '▄';
        expect((y + 4) % 2 === 0 ? top : bottom).toBe(code.dark(x, y));
      }
    }
    expect(qrText(code, { quiet: 1 })).toHaveLength(Math.ceil((37 + 2) / 2));
  });

  it('with colour, every line sets black on white itself and ends it', () => {
    const lines = qrText(qrEncode('a')!, { color: true });
    for (const l of lines) {
      expect(l.startsWith('\x1b[38;5;16;48;5;231m')).toBe(true);
      expect(l.endsWith('\x1b[0m')).toBe(true);
    }
  });
});

describe('the QR code of a pairing link', () => {
  it('is drawn under a line of words, indented as the lines above it', () => {
    const text = pairingQr({ code: '7VJK-32PX', link: LINK });
    const lines = text.split('\n');
    expect(lines.slice(0, 3)).toEqual(['', '  or scan this with the app:', '']);
    expect(lines).toHaveLength(3 + 23);
    expect(lines.slice(3).every((l) => l.startsWith('  ') && [...l].length === 47)).toBe(true);
    expect(pairingQr({ link: LINK }, { color: true })).toContain('\x1b[38;5;16;48;5;231m');
    expect(pairingQr({ link: LINK }, { columns: 47 })).toBe(text);
  });

  it('says so when the terminal is too narrow, and draws nothing without a link or for a very long one', () => {
    expect(pairingQr({ link: LINK }, { columns: 46 })).toBe('  (the QR code needs a terminal 47 columns wide; this one has 46)');
    expect(pairingQr({ code: '7VJK-32PX' })).toBe('');
    expect(pairingQr(null)).toBe('');
    expect(pairingQr({ link: '' })).toBe('');
    expect(pairingQr({ link: `fractonica://pair?hub=${'h'.repeat(200)}&code=7VJK-32PX` })).toBe('');
  });
});
