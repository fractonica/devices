// The moments of a period (protocol device-apps-marks.ts, design device-apps-d3) against the core.
import { beforeAll, describe, expect, it } from 'vitest';

import { MARK_ROUNDS, MARK_UNITS, markAt, markCount, markName, marksOf, nextWake, PERIOD_DEFAULT, wakesOf, wakingAt } from '@fractonica/protocol/device-apps';
import { type Core, loadCore, Unit } from '@fractonica/time';

import { moments } from '../src/apps/moment.ts';

let core: Core;
const T = 1_798_000_000_000_000n;
beforeAll(async () => {
  core = await loadCore();
});
const level = (of: { letter: string }) => core.frc.unitLevel(Unit.DELTA)! + 'δεζηθικλ'.indexOf(of.letter);

describe('the moments', () => {
  it('units and rounds are as long as the core says, and begin where its do', () => {
    const { cat, frc } = core;
    const blink = frc.unitLevel(Unit.BLINK)!;
    for (const u of [...MARK_UNITS, ...MARK_ROUNDS]) {
      const c = cat.cycleAt(T, level(u));
      const first = Number(cat.cycleAt(c.start!, blink).cycle);
      expect(first, u.title).toBe(Number(c.cycle) * u.blinks);
      expect(Number(cat.cycleAt(c.end!, blink).cycle) - first, u.title).toBe(u.blinks);
      expect(!('quarters' in u) || u.quarters === (u.blinks % 4 === 0)).toBe(true);
    }
  });

  it('are as many as anybody would count', () => {
    const of = (t: string) => markCount(marksOf(t));
    expect([PERIOD_DEFAULT, 'helion peak', 'helion peak valley', 'helion', 'nuclide peak', 'nuclide ascent peak descent valley', 'preon', 'preon in nuclide', 'sub-nuclide', 'helion peak every 3', 'helion peak every 3 from 3', 'helion valley at 35', 'sub-helion in nuclide'].map(of)).toEqual([
      308, 77, 154, 77, 13, 52, 36, 2772, 7, 26, 25, 1, 693,
    ]);
    expect(markName(marksOf('helion peak valley at 3 35'), 3)).toEqual({ number: 35, moment: 'valley' });
  });

  it('from the start it is the 308 phases', () => {
    const time = moments(core);
    for (let k = 0; k < 400; k++) {
      const t = T + BigInt(k) * 4_600_000_000n;
      const m = time.at(t);
      const b = Number(core.cat.cycleAt(t, core.frc.unitLevel(Unit.BLINK)!).cycle);
      expect(markAt(marksOf(PERIOD_DEFAULT), b)).toMatchObject({ n: m.slot, round: m.nuclide, from: b - m.blink });
    }
  });

  it('follow one another without a gap, each at its place, also over a round’s end', () => {
    for (const text of ['helion peak', 'helion peak valley', 'helion valley at 35', 'helion descent every 5 from 3', 'nuclide peak', 'sub-nuclide valley', 'preon', 'sub-helion peak at 1 9', 'nuclide valley at 13']) {
      const m = marksOf(text);
      const count = markCount(m);
      let at = markAt(m, 41_979_200_497);
      for (let k = 0; k < Math.min(2 * count + 2, 400); k++) {
        expect(markAt(m, at.from), text).toEqual(at);
        expect(markAt(m, at.to - 1), text).toEqual(at);
        const next = markAt(m, at.to);
        expect(next.from, text).toBe(at.to);
        expect([next.round, next.n], text).toEqual(at.n + 1 < count ? [at.round, at.n + 1] : [at.round + 1, 0]);
        at = next;
      }
    }
  });

  it('the peak of a Helion is a quarter into it, the 35th is the one a clock shows as 34', () => {
    const { frc, cat } = core;
    const blink = frc.unitLevel(Unit.BLINK)!;
    const helion = frc.unitLevel(Unit.HELION)!;
    const m = markAt(marksOf('helion peak at 35'), Number(cat.cycleAt(T, blink).cycle));
    const h = cat.cycleAt(cat.cycleByIndex(blink, BigInt(m.from)).start!, helion);
    expect(Number(h.cycle) % 77).toBe(34);
    expect(m.from - Number(cat.cycleAt(h.start!, blink).cycle)).toBe(58_500 / 4);
  });
});

describe('waking', () => {
  const H = 58_500;
  const N = 77 * H * 1000;
  it('is due from its moment until its time is over; without one, a while', () => {
    const w = wakesOf('helion peak for 5λ; helion valley at 2');
    const peak = N + H / 4;
    expect(wakingAt(w, peak - 1, 0)).toBeNull();
    expect(wakingAt(w, peak, 0)).toEqual({ mark: peak, until: peak + 325 });
    expect(wakingAt(w, peak + 324, 0)).not.toBeNull();
    expect(wakingAt(w, peak + 325, 0)).toBeNull();
    expect(wakingAt(w, peak + 9, peak)).toBeNull(); // it was closed after that
    const valley = N + H + (3 * H) / 4;
    expect(wakingAt(w, valley + 9, 0)).toEqual({ mark: valley, until: null });
    expect(wakingAt(w, valley + 1625, 0)).toBeNull();
    expect(nextWake(w, peak)).toBe(peak + H);
    expect(nextWake(w, peak + H)).toBe(valley);
    expect(nextWake([], peak)).toBeNull();
  });
});
