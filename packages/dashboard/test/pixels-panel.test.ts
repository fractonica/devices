// The fr.pixels panel's logic (design pixels-p1 D7) in node: the effects and pictures against the catalog, the chain
// and the effect in words, and the capability's words.

import { describe, expect, it } from 'vitest';

import { CATALOG } from '@fractonica/protocol/gen';

import { enumWords, memberWords } from '../src/state/cap-words.ts';
import { capWord } from '../src/state/instruments.ts';
import { chainWords, EFFECTS, effectWords, PICTURES, pictureData, picturesFit } from '../src/state/pixels.ts';
import { pureSafe } from '../src/state/pure-text.ts';

const cap = CATALOG.capabilities.find((c) => c.name === 'fr.pixels');

describe('the fr.pixels panel', () => {
  it('is in the catalog with play and bitmap', () => {
    expect(cap).toBeDefined();
    const commands = cap!.commands.map((c) => c.name);
    expect(commands).toEqual(['configure', 'set', 'fill', 'pixels', 'bitmap', 'play', 'stop']);
  });

  it('offers only effects the schema has', () => {
    const known = new Set(Object.keys((cap!.types as Record<string, Record<string, number>>).Effect ?? {}));
    expect(known.size).toBeGreaterThan(0);
    for (const e of EFFECTS) {
      expect(known.has(e.args.effect), e.key).toBe(true);
    }
  });

  it('draws 8 x 8 pictures as eight bytes', () => {
    for (const p of PICTURES) {
      expect(p.rows).toHaveLength(8);
      expect(pictureData(p)).toMatch(/^[0-9a-f]{16}$/);
    }
    expect(pictureData(PICTURES[0]!)).toBe('0066ffffff7e3c18');
    expect(picturesFit({ layout: 'serpentine', width: 8, height: 8 })).toBe(true);
    expect(picturesFit({ layout: 'strip', width: 0, height: 0 })).toBe(false);
    expect(picturesFit({ layout: 'progressive', width: 16, height: 16 })).toBe(false);
  });

  it('says the chain and the effect in words, pure-safe', () => {
    expect(chainWords({})).toBeNull();
    expect(chainWords({ count: 3, layout: 'strip' })).toBe('a strip of 3');
    expect(chainWords({ count: 64, layout: 'serpentine', width: 8, height: 8 })).toBe('8 by 8 matrix, serpentine');
    expect(effectWords('none')).toBeNull();
    expect(effectWords('rainbow_chase')).toBe('rainbow chase');
    for (const w of [...EFFECTS.map((e) => e.words), ...PICTURES.map((p) => p.words), 'a strip of 3']) {
      expect(pureSafe(w), w).toBe(true);
    }
  });

  it('has words for the capability and its members', () => {
    expect(capWord('fr.pixels')).toBe('pixels');
    expect(memberWords('fr.pixels', { name: 'period_ms', unit: 'ms' }).words).toBe('one cycle');
    expect(enumWords('fr.pixels', 'Effect', 'test')).toBe('test pattern');
  });
});
