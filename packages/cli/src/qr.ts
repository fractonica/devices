// A QR code (ISO/IEC 18004, model 2, byte mode) for the one thing the CLI shows as a picture: a pairing link for a
// phone's camera (`fr records pair`, design unify-u1 round 3). No dependency: the encoder is the standard's steps and
// nothing more, and its tests read every code back (packages/cli/test/qr.test.ts).

/** The error-correction level: L restores about 7 % of the codewords, M about 15 %. */
export type QrLevel = 'L' | 'M';

export interface QrCode {
  /** 1 to 40: the side is `version * 4 + 17` modules. */
  version: number;
  level: QrLevel;
  size: number;
  /** The mask pattern that was chosen, 0 to 7. */
  mask: number;
  /** Whether the module at column x, row y is dark. */
  dark(x: number, y: number): boolean;
}

// Error-correction codewords per block, and the number of blocks, by version (index 0 is not a version).
const ECC_PER_BLOCK: Record<QrLevel, readonly number[]> = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
};
const BLOCKS: Record<QrLevel, readonly number[]> = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
};
/** The two bits that name the level in the format information. */
const LEVEL_BITS: Record<QrLevel, number> = { L: 1, M: 0 };

const bit = (v: number, i: number): boolean => ((v >>> i) & 1) !== 0;

/** The modules left for data and error correction once the function patterns are drawn. */
function rawModules(version: number): number {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (version >= 7) {
      n -= 36;
    }
  }
  return n;
}

/** How many bytes of data codewords a version holds at a level (the mode and length header come out of these). */
export function qrDataCodewords(version: number, level: QrLevel): number {
  return Math.floor(rawModules(version) / 8) - ECC_PER_BLOCK[level][version]! * BLOCKS[level][version]!;
}

/** The centres of the alignment patterns along one side. */
export function qrAlignment(version: number): number[] {
  if (version === 1) {
    return [];
  }
  const size = version * 4 + 17;
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const at = [6];
  for (let pos = size - 7; at.length < count; pos -= step) {
    at.splice(1, 0, pos);
  }
  return at;
}

// Reed-Solomon over GF(2^8) with the polynomial x^8 + x^4 + x^3 + x^2 + 1.
function mul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsDivisor(degree: number): number[] {
  const r = new Array<number>(degree).fill(0);
  r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      r[j] = mul(r[j]!, root);
      if (j + 1 < degree) {
        r[j]! ^= r[j + 1]!;
      }
    }
    root = mul(root, 2);
  }
  return r;
}

function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const r = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ r.shift()!;
    r.push(0);
    divisor.forEach((c, i) => {
      r[i]! ^= mul(c, factor);
    });
  }
  return r;
}

/** The data codewords with each block's error correction, in the order the modules take them. */
function interleave(data: readonly number[], version: number, level: QrLevel): number[] {
  const blocks = BLOCKS[level][version]!;
  const eccLen = ECC_PER_BLOCK[level][version]!;
  const raw = Math.floor(rawModules(version) / 8);
  const shortBlocks = blocks - (raw % blocks);
  const shortLen = Math.floor(raw / blocks);
  const divisor = rsDivisor(eccLen);
  const parts: number[][] = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < shortBlocks ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, divisor);
    if (i < shortBlocks) {
      dat.push(0); // a place holder, so every block has the same length below
    }
    parts.push([...dat, ...ecc]);
  }
  const out: number[] = [];
  for (let i = 0; i < parts[0]!.length; i++) {
    parts.forEach((block, j) => {
      if (i !== shortLen - eccLen || j >= shortBlocks) {
        out.push(block[i]!);
      }
    });
  }
  return out;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/**
 * The QR code of a text, in the smallest version that holds it. Null when it does not fit in `maxVersion` (40 holds
 * 2331 bytes at level M).
 */
export function qrEncode(text: string, level: QrLevel = 'M', maxVersion = 40): QrCode | null {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 1;
  while (4 + (version < 10 ? 8 : 16) + bytes.length * 8 > qrDataCodewords(version, level) * 8) {
    version += 1;
    if (version > Math.min(40, maxVersion)) {
      return null;
    }
  }

  // The bit stream: byte mode, the length, the bytes, a terminator, then padding to the version's capacity.
  const capacity = qrDataCodewords(version, level) * 8;
  const bits: number[] = [];
  const put = (value: number, count: number): void => {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) {
    put(b, 8);
  }
  put(0, Math.min(4, capacity - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) {
    put(pad, 8);
  }
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  }
  const codewords = interleave(data, version, level);

  const size = version * 4 + 17;
  const modules = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);
  const set = (x: number, y: number, dark: boolean): void => {
    modules[y * size + x] = dark ? 1 : 0;
    reserved[y * size + x] = 1;
  };

  const drawFormat = (mask: number): void => {
    const info = (LEVEL_BITS[level] << 3) | mask;
    let rem = info;
    for (let i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    const word = ((info << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) {
      set(8, i, bit(word, i));
    }
    set(8, 7, bit(word, 6));
    set(8, 8, bit(word, 7));
    set(7, 8, bit(word, 8));
    for (let i = 9; i < 15; i++) {
      set(14 - i, 8, bit(word, i));
    }
    for (let i = 0; i < 8; i++) {
      set(size - 1 - i, 8, bit(word, i));
    }
    for (let i = 8; i < 15; i++) {
      set(8, size - 15 + i, bit(word, i));
    }
    set(8, size - 8, true); // the module that is always dark
  };

  // Function patterns: timing, the three finders with their separators, alignment, format, version.
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) {
          const ring = Math.max(Math.abs(dx), Math.abs(dy));
          set(x, y, ring !== 2 && ring !== 4);
        }
      }
    }
  }
  const align = qrAlignment(version);
  align.forEach((cx, i) => {
    align.forEach((cy, j) => {
      const last = align.length - 1;
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) {
        return; // a finder is there
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });
  drawFormat(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    const word = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, bit(word, i));
      set(b, a, bit(word, i));
    }
  }

  // The codewords, in two-module columns from the right edge, up and down in turn.
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5; // the vertical timing pattern's column is skipped
    }
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!reserved[y * size + x] && n < codewords.length * 8) {
          modules[y * size + x] = bit(codewords[n >>> 3]!, 7 - (n & 7)) ? 1 : 0;
          n += 1;
        }
      }
    }
  }

  const applyMask = (mask: number): void => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!reserved[y * size + x] && MASKS[mask]!(x, y)) {
          modules[y * size + x]! ^= 1;
        }
      }
    }
  };

  // The standard's four penalty rules; the mask with the lowest score reads best.
  const penalty = (): number => {
    let score = 0;
    const finderLike = (h: readonly number[]): number => {
      const u = h[1]!;
      const core = u > 0 && h[2] === u && h[3] === u * 3 && h[4] === u && h[5] === u;
      return (core && h[0]! >= u * 4 && h[6]! >= u ? 1 : 0) + (core && h[6]! >= u * 4 && h[0]! >= u ? 1 : 0);
    };
    const line = (get: (i: number) => number): void => {
      const history = [0, 0, 0, 0, 0, 0, 0];
      const push = (run: number): void => {
        history.pop();
        history.unshift(history[0] === 0 ? run + size : run);
      };
      let color = 0;
      let run = 0;
      for (let i = 0; i < size; i++) {
        if (get(i) === color) {
          run += 1;
          score += run === 5 ? 3 : run > 5 ? 1 : 0;
        } else {
          push(run);
          if (!color) {
            score += finderLike(history) * 40;
          }
          color = get(i);
          run = 1;
        }
      }
      if (color) {
        push(run);
        run = 0;
      }
      push(run + size);
      score += finderLike(history) * 40;
    };
    for (let y = 0; y < size; y++) {
      line((x) => modules[y * size + x]!);
    }
    for (let x = 0; x < size; x++) {
      line((y) => modules[y * size + x]!);
    }
    let dark = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const c = modules[y * size + x]!;
        dark += c;
        if (x + 1 < size && y + 1 < size && c === modules[y * size + x + 1] && c === modules[(y + 1) * size + x] && c === modules[(y + 1) * size + x + 1]) {
          score += 3;
        }
      }
    }
    const total = size * size;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return score;
  };

  let best = 0;
  let least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(mask);
    drawFormat(mask);
    const score = penalty();
    if (score < least) {
      least = score;
      best = mask;
    }
    applyMask(mask); // the same mask again takes it off
  }
  applyMask(best);
  drawFormat(best);

  return { version, level, size, mask: best, dark: (x, y) => x >= 0 && y >= 0 && x < size && y < size && modules[y * size + x] === 1 };
}

/**
 * A QR code as lines of text, two rows of modules to a line of half blocks, with the quiet zone around it.
 *
 * A camera needs dark modules on a light ground whatever the terminal's theme is, so with `color` each line sets
 * black on white itself, by the fixed entries of the 256-colour table. Without it the text's own colours are used:
 * right on a light theme, inverted on a dark one.
 */
export function qrText(code: QrCode, opts: { color?: boolean; quiet?: number } = {}): string[] {
  const quiet = opts.quiet ?? 4;
  const lines: string[] = [];
  for (let y = -quiet; y < code.size + quiet; y += 2) {
    let row = '';
    for (let x = -quiet; x < code.size + quiet; x++) {
      const top = code.dark(x, y);
      const bottom = code.dark(x, y + 1);
      row += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(opts.color ? `\x1b[38;5;16;48;5;231m${row}\x1b[0m` : row);
  }
  return lines;
}
