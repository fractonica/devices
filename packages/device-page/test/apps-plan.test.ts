// What the content apps and the Mixer show at a moment (design device-apps-d2), against the core's own units; the flower.
import { beforeAll, describe, expect, it } from 'vitest';

import { airTime, blinksIn, checkSetting, CLOCK_APP_FACES, DEVICE_APP_KINDS, formatProgram, linesOf, MIX_DEFAULT, mixAt, PHASE_BLINKS, SPAN_UNITS } from '@fractonica/protocol/device-apps';
import { type Core, loadCore, Unit } from '@fractonica/time';

import { area, bins, CELLS, BINS, placeOf, whole } from '../src/apps/flower.ts';
import { type Moments, moments } from '../src/apps/moment.ts';
import { textAt } from '../src/apps/reader.ts';

let core: Core;
let time: Moments;
const T = 1_798_000_000_000_000n; // a moment of December 2026
beforeAll(async () => {
  core = await loadCore();
  time = moments(core);
});

describe('a moment', () => {
  it('the units have as many Blinks as the core says', () => {
    const { frc } = core;
    const blink = frc.unitLevel(Unit.BLINK)!;
    let blinks = 1;
    for (const [i, u] of SPAN_UNITS.entries()) {
      expect(u.blinks, u.title).toBe(blinks);
      blinks *= frc.factor(blink - i - 1);
    }
    expect([Unit.FLAVON, Unit.PREON, Unit.HELION].map((u) => SPAN_UNITS[blink - frc.unitLevel(u)!]!.title)).toEqual(['Flavon', 'Preon', 'Helion']);
  });

  it('308 phases in a Nuclide, each once, and it knows when a Blink of one begins', () => {
    const { frc, cat } = core;
    const n = cat.cycleAt(T, frc.unitLevel(Unit.NUCLIDE)!);
    const level = frc.unitLevel(Unit.HELION)!;
    const first = cat.cycleAt(n.start!, level).cycle;
    const seen: number[] = [];
    for (let k = 0; k < 77; k++) {
      const h = cat.cycleByIndex(level, first + BigInt(k));
      for (let q = 0; q < 4; q++) {
        const m = time.at(h.start! + ((h.end! - h.start!) * BigInt(2 * q + 1)) / 8n);
        expect([m.helion, m.phase]).toEqual([k, q]);
        seen.push(m.slot);
      }
    }
    expect(seen).toEqual(Array.from({ length: 308 }, (_, i) => i));
    const h = cat.cycleAt(T, level);
    const m = time.at(h.start!);
    expect([m.phase, m.blink]).toEqual([0, 0]);
    expect(time.when(m, 0)).toBe(h.start);
    expect(time.when({ ...m, phase: 3 }, PHASE_BLINKS)).toBe(h.end);
  });
});

describe('the Mixer', () => {
  /** All turns of some phases, one after another. */
  const turns = (program: string, slots: readonly number[], nuclide = 0) => {
    const lines = linesOf(program);
    return slots.flatMap((slot) => {
      const out: { app: string | null; slot: number; long: number; turn: number; nth: number }[] = [];
      for (let b = 0; b < PHASE_BLINKS; ) {
        const t = mixAt(lines, nuclide, slot, b);
        if (t.from !== b || t.to <= b) {
          throw new Error(`${program}, phase ${slot}: from ${t.from} to ${t.to} at ${b}`);
        }
        out.push({ app: t.line === null ? null : lines[t.line]!.app, slot, long: t.to - b, turn: t.turn, nth: t.nth });
        b = t.to;
      }
      return out;
    });
  };

  it('from the start it is Slide Show as it was: a Flavon the photo, a sub-Flavon the clock, first and last the photo', () => {
    const one = turns(MIX_DEFAULT, [5]);
    expect(one.slice(0, 3).map((t) => [t.app, t.long])).toEqual([['slide-show', 65], ['clock', 13], ['slide-show', 65]]);
    expect(one.at(-1)!.app).toBe('slide-show');
    expect(one.filter((t) => t.app === 'clock').every((t) => t.long === 13)).toBe(true);
  });

  it('counts the turns of an app without a gap, over phases, Helions and Nuclides', () => {
    for (const program of [MIX_DEFAULT, 'a 7κ; b 1λ peak every 3 from 2; a 2μ valley; c 5ι once ascent; b 1ι once', 'x 3η once every 5']) {
      const all = Array.from({ length: 308 }, (_, i) => i);
      for (const app of new Set(linesOf(program).map((l) => l.app))) {
        const seen = [0, 1].flatMap((n) => turns(program, all, n)).filter((t) => t.app === app).map((t) => t.turn);
        expect(seen.length).toBeGreaterThan(1);
        expect(seen.every((t, i) => t === i), `${app} in ${program}`).toBe(true);
      }
    }
  });

  it('once at the start of chosen phases in every third Helion, the others for the rest', () => {
    const p = 'slides 1λ; quotes 2ι once peak every 3 from 2';
    const has = (slot: number) => turns(p, [slot]).filter((t) => t.app === 'quotes');
    expect(has(1 * 4 + 1)).toEqual([{ app: 'quotes', slot: 5, long: blinksIn('2ι'), turn: 0, nth: 0 }]);
    expect(turns(p, [5])[0]!.app).toBe('quotes');
    expect(has(4 * 4 + 1)[0]!.turn).toBe(1);
    for (const slot of [0, 1, 4, 6, 9]) {
      expect(has(slot), `${slot}`).toEqual([]);
    }
    expect(turns('a 1λ valley', [0])).toEqual([{ app: null, slot: 0, long: PHASE_BLINKS, turn: 0, nth: 0 }]);
  });

  it('air time is what the turns come to', () => {
    for (const p of [MIX_DEFAULT, 'a 7κ; b 1λ peak every 3 from 2; c 9θ once ascent; d 1θ once', 'a 1ι once peak']) {
      const lines = linesOf(p);
      const air = airTime(lines);
      const sum = new Map<string | null, number>();
      turns(p, Array.from({ length: 308 }, (_, i) => i)).forEach((t) => sum.set(t.app, (sum.get(t.app) ?? 0) + t.long));
      expect(air.lines).toEqual(lines.map((l) => sum.get(l.app) ?? 0));
      expect(air.nobody).toBe(sum.get(null) ?? 0);
      expect(air.lines.reduce((a, b) => a + b, air.nobody)).toBe(air.of);
    }
  });

  it('a program is read as people write it, and written one way', () => {
    const p = 'slide-show 1 Flavon; clock 1 mu\nquotes 2iota valley peak once from 2 every 3;';
    expect(formatProgram(linesOf(p))).toBe('slide-show 1λ; clock 1μ; quotes 2ι once peak valley every 3 from 2');
    const program = DEVICE_APP_KINDS.find((k) => k.kind === 'mixer')!.settings[0];
    for (const bad of ['', 'clock', 'clock 0λ', 'clock 1λ sometimes', 'clock 1λ every 0', 'clock 1λ every 2 from 3', 'clock 78η', '1λ clock']) {
      expect(checkSetting(program, bad), bad).toHaveProperty('problem');
    }
  });
});

describe('what is set', () => {
  it('every default is a value of its setting, in its written form; the faces are those the page has', async () => {
    for (const k of DEVICE_APP_KINDS) {
      for (const s of k.settings) {
        if ('default' in s && s.default !== '') {
          expect(checkSetting(s, s.default), `${k.kind} ${s.name}`).toEqual({ value: s.default });
        }
      }
    }
    const { FACE_ORDER } = await import('../src/apps/faces.ts');
    expect(CLOCK_APP_FACES.map((f) => f.value)).toEqual([...FACE_ORDER]);
  });
});

describe('the Reader', () => {
  it('gives each phase its text, and in time shows every one', () => {
    expect([0, 9, 10, 307].map((slot) => textAt(10, 308, { round: 3, n: slot }, 5))).toEqual([0, 9, 0, 7]);
    for (const count of [308, 309, 700, 1000]) {
      const seen = new Set<number>();
      for (let slot = 0; slot < 308; slot++) {
        for (let nth = 0; nth < 9; nth++) {
          const k = textAt(count, 308, { round: 1, n: slot }, nth);
          expect(k % 308).toBe(slot);
          seen.add(k);
        }
      }
      expect(seen.size).toBe(count);
    }
  });
});

describe('the flower', () => {
  it('the bins of a cell have one area, and together the cell', () => {
    for (const cell of [1, 6, CELLS]) {
      const all = area(whole(cell, cell));
      let sum = 0;
      for (let k = 0; k < BINS; k++) {
        const a = area(bins(cell, k, k + 1));
        expect(a).toBeCloseTo(all / BINS, 6);
        sum += a;
      }
      expect(sum).toBeCloseTo(all, 5);
    }
  });

  it('every second ζ clears what the one before filled', () => {
    const c = { nuclide: 4, helion: 2, preon: 10, fraction: 0.25 };
    expect(placeOf({ ...c, zeta: 0 })).toEqual({ stop: 4, anchor: 4, cell: 9, lit: { first: 10, last: 11 }, bin: 10, level: 0.25 });
    expect(placeOf({ ...c, zeta: 1 })).toEqual({ stop: 4, anchor: 6, cell: 9, lit: { first: 1, last: 8 }, bin: 25, level: 0.75 });
  });
});
