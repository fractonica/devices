// The fr.pixels panel's logic (design pixels-p1 D7), DOM-free and tested in node: the effects its buttons start, the
// 8 x 8 pictures it can draw, and how the chain reads in words. Nothing here is a number a person reads: effects and
// pictures are named, their periods and bits stay on the wire.

import { enumWords } from './cap-words.ts';

const CAP = 'fr.pixels';

/** A button that starts an effect: fr.pixels `play` args (the rest are the capability's defaults). */
export interface EffectPreset {
  key: string;
  words: string;
  args: { effect: string; period_ms?: number; size?: number; density?: number; count?: number };
}

/** The effects the panel offers, in the order of the schema's list (solid is the colour well's, test is last). */
export const EFFECTS: readonly EffectPreset[] = [
  { key: 'breathe', words: 'breathe', args: { effect: 'breathe', period_ms: 3000 } },
  { key: 'rainbow', words: 'rainbow', args: { effect: 'rainbow', period_ms: 4000 } },
  { key: 'rainbow_chase', words: 'rainbow chase', args: { effect: 'rainbow_chase', period_ms: 3000 } },
  { key: 'wipe', words: 'wipe', args: { effect: 'wipe', period_ms: 1500, count: 1 } },
  { key: 'theater', words: 'theater', args: { effect: 'theater', period_ms: 600 } },
  { key: 'comet', words: 'comet', args: { effect: 'comet', period_ms: 1500, size: 4 } },
  { key: 'scanner', words: 'scanner', args: { effect: 'scanner', period_ms: 2000, size: 3 } },
  { key: 'twinkle', words: 'twinkle', args: { effect: 'twinkle', period_ms: 1000, density: 20 } },
  { key: 'fire', words: 'fire', args: { effect: 'fire', period_ms: 1000 } },
  { key: 'test', words: 'test pattern', args: { effect: 'test', period_ms: 3000 } },
];

/** An 8 x 8 picture: eight rows, the top first, MSB the left pixel, as `bitmap`'s data (hex). */
export interface PicturePreset {
  key: string;
  words: string;
  rows: readonly number[];
}

export const PICTURES: readonly PicturePreset[] = [
  { key: 'heart', words: 'heart', rows: [0x00, 0x66, 0xff, 0xff, 0xff, 0x7e, 0x3c, 0x18] },
  { key: 'smile', words: 'smile', rows: [0x3c, 0x42, 0xa5, 0x81, 0xa5, 0x99, 0x42, 0x3c] },
  { key: 'arrow', words: 'arrow', rows: [0x18, 0x3c, 0x7e, 0xff, 0x18, 0x18, 0x18, 0x18] },
  { key: 'check', words: 'tick', rows: [0x00, 0x01, 0x03, 0x86, 0xcc, 0x78, 0x30, 0x00] },
];

/** A picture's rows as `bitmap` data: two hex digits a row. */
export function pictureData(p: PicturePreset): string {
  return p.rows.map((r) => (r & 0xff).toString(16).padStart(2, '0')).join('');
}

/** The pictures fit: an 8 x 8 matrix (a strip has no rows). */
export function picturesFit(mirror: Readonly<Record<string, unknown>>): boolean {
  return mirror.layout !== undefined && mirror.layout !== 'strip' && mirror.width === 8 && mirror.height === 8;
}

/** The running effect in words ("rainbow chase"), or null when the picture is steady or it was not reported. */
export function effectWords(v: unknown): string | null {
  return typeof v === 'string' && v !== 'none' ? enumWords(CAP, 'Effect', v) : null;
}

/** The chain in words: "a strip of 3", "8 by 8 matrix, serpentine", or null before it is reported. */
export function chainWords(mirror: Readonly<Record<string, unknown>>): string | null {
  const count = mirror.count;
  if (typeof count !== 'number') {
    return null;
  }
  const layout = mirror.layout;
  if (layout === 'progressive' || layout === 'serpentine') {
    const w = mirror.width;
    const h = mirror.height;
    if (typeof w === 'number' && typeof h === 'number') {
      return `${w} by ${h} matrix, ${enumWords(CAP, 'Layout', layout)}`;
    }
  }
  return `a strip of ${count}`;
}
