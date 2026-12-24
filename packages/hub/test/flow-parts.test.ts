// What the flows are made of, each alone (design flow-f1): the clock's moments by the temporal core, a curve from a
// board's reports, the places of a text, and what a board can be told by a flow.

import { describe, expect, it } from 'vitest';

import { MEASURES } from '@fractonica/protocol/gen';
import { loadCore } from '@fractonica/time';

import { flowClock } from '../src/flow/clock.ts';
import { curveOf } from '../src/flow/curve.ts';
import { fillText, fillValue, placesOf, textsOf } from '../src/flow/fill.ts';
import { capOf, isNumberType, mayCommand } from '../src/flow/refs.ts';

const core = await loadCore();
const clock = flowClock(core);
const T = Date.UTC(2026, 11, 22, 18, 0, 0) * 1000;
const MIN = 60_000_000;

/** The next `n` firings after T. */
function next(n: number, s: Parameters<typeof clock.schedule>[0], from = T) {
  const schedule = clock.schedule(s);
  const out = [];
  for (let us = from; out.length < n; ) {
    const o = clock.next(schedule, us)!;
    out.push(o);
    us = o.us;
  }
  return out;
}

describe('the moments of a period', () => {
  it('every Helion ascent and descent: a beginning, then its Node, and so on', () => {
    const list = next(20, { schedule: 'Helion', at: ['ascent', 'descent'] });
    expect(list.map((o) => o.moment)).toEqual(Array.from({ length: 20 }, (_, i) => (i % 2 ? list[1]!.moment : list[0]!.moment)));
    expect(new Set(list.map((o) => o.moment))).toEqual(new Set(['ascent', 'descent']));
    const begins = list.filter((o) => o.moment === 'ascent');
    const { cat, frc } = core;
    for (const o of begins) {
      // Where it begins the clock changes the Helion's number, and not before.
      expect(cat.dateAt(BigInt(o.us)).eta).not.toBe(cat.dateAt(BigInt(o.us) - 1n).eta);
      expect(clock.words(o.us).helion).toBe(frc.formatHelionName(cat.dateAt(BigInt(o.us)).eta));
    }
    for (const o of list.filter((x) => x.moment === 'descent')) {
      // The Node is inside its Helion, where the wave crosses between its peak and its valley.
      const { startUs, endUs } = clock.period('Helion', o.us);
      expect(o.us).toBeGreaterThan(startUs);
      expect(o.us).toBeLessThan(endUs);
    }
    const hours = begins.slice(1).map((o, i) => (o.us - begins[i]!.us) / 3.6e9);
    expect(Math.min(...hours)).toBeGreaterThan(5);
    expect(Math.max(...hours)).toBeLessThan(5.1);
  });

  it('the four in their order; a name, a symbol and a depth are the same period', () => {
    const order = next(8, { schedule: 'Preon', at: ['valley', 'peak', 'descent', 'ascent'] }).map((o) => o.moment).join(' ');
    expect('ascent peak descent valley ascent peak descent valley ascent peak descent valley').toContain(order);
    const us = (name: string) => next(3, { schedule: name }).map((o) => o.us);
    expect(us('η')).toEqual(us('Helion'));
    expect(us('helion')).toEqual(us('Helion'));
    expect(us(String(clock.schedule({ schedule: 'Helion' }).level + 1))).toEqual(us('Helion')); // depths count from 1
    expect(() => clock.schedule({ schedule: 'Fortnight' })).toThrow();
    expect(clock.periods()).toEqual(expect.arrayContaining(['Helion', 'Preon', 'Nuclide']));
  });

  it('every third one is counted by the clock, so a restart does not shift it', () => {
    const all = next(9, { schedule: 'Preon' });
    const third = next(3, { schedule: 'Preon', every: 3 });
    expect(all.filter((o) => third.some((t) => t.us === o.us))).toHaveLength(3);
    expect(third.every((o) => o.cycle % 3n === 0n)).toBe(true);
    // Asked again from the middle, the same ones.
    expect(next(2, { schedule: 'Preon', every: 3 }, third[0]!.us + 1).map((o) => o.us)).toEqual([third[1]!.us, third[2]!.us]);
  });

  it('an offset moves the firing and not the moment, and none is lost or doubled', () => {
    const plain = next(6, { schedule: 'Preon' });
    const early = next(6, { schedule: 'Preon', offset: '-30 s' });
    expect(early.every((o) => o.us === o.momentUs - 30e6)).toBe(true);
    expect(early.map((o) => o.momentUs).slice(0, 4)).toEqual(expect.arrayContaining(plain.map((o) => o.momentUs).slice(1, 4)));
    const flavons = next(3, { schedule: 'Helion', at: ['descent'], offset: '-2 Flavon' });
    for (const o of flavons) {
      const f = clock.period('Flavon', o.momentUs - 100e6);
      expect(o.momentUs - o.us).toBeGreaterThan(1.9 * (f.endUs - f.startUs));
      expect(o.momentUs - o.us).toBeLessThan(2.1 * (f.endUs - f.startUs));
    }
    // However far the offset reaches, the next firing is found, and it is the first one after now.
    for (const [schedule, offset] of [['Preon', '-3300 s'], ['Preon', '-1 Helion'], ['Preon', '12000 s'], ['Helion', '-172800 s'], ['Helion', '-1 Nuclide'], ['Helion', '40 Preon'], ['Preon', '-100 Preon']]) {
      const list = next(6, { schedule, offset });
      expect(list[0]!.us, offset).toBeGreaterThan(T);
      const level = clock.period(schedule!, list[0]!.momentUs + 1);
      expect(list[0]!.us - T, offset).toBeLessThanOrEqual(1.05 * (level.endUs - level.startUs));
      expect(list.slice(1).every((o, i) => o.cycle === list[i]!.cycle + 1n), offset).toBe(true);
    }
    for (const bad of ['two Flavons', '1.5 Flavon', '10', '5 Fortnights']) {
      expect(() => clock.schedule({ schedule: 'Helion', offset: bad }), bad).toThrow();
    }
  });

  it('a condition is true from one moment to the other, over the end of the period too', () => {
    const [a, p, d, v] = (['ascent', 'peak', 'descent', 'valley'] as const).map((m) => next(1, { schedule: 'Preon', at: [m] }, next(1, { schedule: 'Preon' })[0]!.us - 1)[0]!.us + MIN);
    const at = (from: 'ascent' | 'peak' | 'descent' | 'valley', to: 'ascent' | 'peak' | 'descent' | 'valley') => [a, p, d, v].map((us) => clock.within({ period: 'Preon', from, to }, us!));
    expect(at('ascent', 'peak')).toEqual([true, false, false, false]);
    expect(at('peak', 'valley')).toEqual([false, true, true, false]);
    expect(at('valley', 'descent')).toEqual([true, true, false, true]);
    const now = clock.words(T).number;
    expect(clock.within({ period: 'Helion', numbers: [now] }, T)).toBe(true);
    expect(clock.within({ period: 'Helion', numbers: [now + 1] }, T)).toBe(false);
  });

  it('"the whole period" just after one ended is that one, not the one that has just begun', () => {
    const [begin] = next(1, { schedule: 'Helion' });
    const before = clock.period('Helion', begin!.us - 1);
    expect(clock.period('Helion', begin!.us + 2e6)).toEqual(before);
    expect(before.endUs).toBe(begin!.us);
    expect(clock.period('Helion', begin!.us + 120e6).startUs).toBe(begin!.us);
  });
});

describe('a curve', () => {
  const S = 1_000_000;

  it('holds a value until the next, and says which parts nothing was reported in', () => {
    const c = curveOf([{ us: -5 * S, v: 10 }, { us: 15 * S, v: 20 }, { us: 17 * S, v: 30 }], 0, 40 * S, 4)!;
    expect(c.points).toEqual([[10, 10, 10, 0], [20, 25, 30, 2], [30, 30, 30, 0], [30, 30, 30, 0]]);
    expect(c).toMatchObject({ n: 2, min: 10, max: 30, mean: 23.75 });
  });

  it('has a gap while the board was away, and is nothing without a value', () => {
    const c = curveOf([{ us: 1 * S, v: 5 }, { us: 12 * S, v: null }, { us: 35 * S, v: 7 }], 0, 40 * S, 4)!;
    expect(c.points.map((p) => p === null)).toEqual([false, true, true, false]);
    expect(curveOf([], 0, 40 * S, 4)).toBeNull();
    expect(curveOf([{ us: 1 * S, v: null }], 0, 40 * S, 4)).toBeNull();
    // Reports after the end are of another curve.
    expect(curveOf([{ us: 41 * S, v: 3 }], 0, 40 * S, 4)).toBeNull();
  });
});

describe('what an entry and a command are filled with', () => {
  const values = { value: 3900, reading: '3.90 V', device: 'desk', press: { hold_ms: 740, count: 2 }, off: false, nothing: null };

  it('a place alone keeps its type; within a text it is written out; an unknown one is left empty', () => {
    expect(fillText('{device}: {reading}{missing}{nothing} at {press.hold_ms}', values)).toBe('desk: 3.90 V at 740');
    expect(fillValue({ count: '{press.count}', on: '{off}', say: ['{device}!'], n: 3 }, values)).toEqual({ count: 2, on: false, say: ['desk!'], n: 3 });
    expect(fillValue('{missing}', values)).toBeNull();
    // Not a way into an object's own machinery.
    expect(fillText('{press.constructor}{press.count.toFixed}', values)).toBe('');
    expect(placesOf('{a.b} and {c}, {not one} {}')).toEqual(['a.b', 'c']);
    expect(textsOf({ a: ['x', { b: 'y' }], n: 1 })).toEqual(['x', 'y']);
  });
});

describe('what a board can be asked for and told', () => {
  it('every measured property is a number the hub can read, in every capability that has one', () => {
    expect(Object.keys(MEASURES).length).toBeGreaterThan(5);
    for (const [cap, named] of Object.entries(MEASURES)) {
      for (const member of Object.keys(named)) {
        const p = capOf(cap)!.properties.find((x) => x.name === member)!;
        expect(isNumberType(p.type), `${cap}.${member}`).toBe(true);
      }
    }
  });

  it('a flow may do what a client with the scope devices may, and no more', () => {
    expect([mayCommand('fr.buzzer', 'beep'), mayCommand('fr.led', 'blink')]).toEqual([true, true]);
    expect([mayCommand('fr.diag', 'exec'), mayCommand('fr.ota', 'begin')]).toEqual([false, false]);
  });
});
