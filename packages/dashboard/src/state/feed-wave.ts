// The Feed as one continuous wave (pages/feed/strip.tsx): time runs from left to right, the Helion's wave carries the
// entries, and the longer periods' waves lie over it (ζ, Nuclide, Delta, Gamma, …) with a ruler line each, cut into its
// quarters. Every boundary, number and name is the temporal core's; what is here is where they fall on the strip. Pure,
// so the tests run in node.

import type { RecordView } from '@fractonica/protocol/client';
import { type Core, Quarter, Unit } from '@fractonica/time/browser';

import type { FeedBlock, FeedHelion } from './feed-helions.ts';

type Level = Parameters<Core['cat']['cycleAt']>[1];

export interface Period {
  level: number;
  /** "Nuclide", or the symbol of a level between units ("ζ"). */
  name: string;
}

/** The periods the strip can draw, longest first, down to the Helion. */
export function periodsOf(core: Core): Period[] {
  const { frc } = core;
  return Array.from({ length: frc.unitLevel(Unit.HELION)! + 1 }, (_, level) => {
    const unit = frc.unitOfLevel(level as Level);
    return { level, name: unit === null ? frc.formatLevelName(level as Level) : frc.formatUnitName(unit) };
  });
}

/** One cycle of a period: its beginning, Peak, Node, Valley and end (Unix µs). */
export interface WaveCycle {
  cycle: bigint;
  /** Its number in the longer period, from 1; a Helion's is its number in its Nuclide. */
  number: number;
  /** A Helion's name; '' for the others. */
  name: string;
  points: readonly bigint[];
}

/** The most cycles of one period a strip draws; a period with more is too fine for its zoom. */
const CYCLES_MAX = 600;

/** The whole cycles of a level that touch `from`..`to`, oldest first. */
export function cyclesIn(core: Core, level: number, from: bigint, to: bigint): WaveCycle[] {
  const { cat, frc } = core;
  const out: WaveCycle[] = [];
  const helion = level === frc.unitLevel(Unit.HELION);
  for (let t = from; t <= to && out.length < CYCLES_MAX && cat.contains(t); ) {
    const c = cat.cycleAt(t, level as Level);
    const points = cat.cyclePoints(level as Level, c.cycle);
    if (points.every((p) => p !== null)) {
      const eta = helion ? cat.dateAt(t).eta : 0;
      out.push({ cycle: c.cycle, number: helion ? eta : c.local + 1, name: helion ? frc.formatHelionName(eta) : '', points: points as bigint[] });
    }
    if (c.end === null) {
      break;
    }
    t = c.end;
  }
  return out;
}

/** The running cycle's length in µs (a zoom's measure); 0 where the catalogue has no whole one. */
export function lengthAt(core: Core, level: number, t: bigint): number {
  const c = cyclesIn(core, level, t, t)[0];
  return c ? Number(c.points[4]! - c.points[0]!) : 0;
}

/** How far a cycle is at `t`, 0..1, for drawing: each quarter between its own two boundaries. */
export function phaseAt(c: Pick<WaveCycle, 'points'>, t: bigint): number {
  const q = Math.min(3, Math.max(0, c.points.findLastIndex((p) => p <= t)));
  const [a, b] = [c.points[q]!, c.points[q + 1]!];
  return Math.min(1, Math.max(0, (q + Number(t - a) / Number(b - a)) / 4));
}

/** The height of a wave at `t`, -1..1; 0 outside its cycles. */
export function heightAt(cycles: readonly WaveCycle[], t: bigint): number {
  const c = cycles.find((x) => x.points[0]! <= t && t < x.points[4]!);
  return c ? Math.sin(2 * Math.PI * phaseAt(c, t)) : 0;
}

/** Where the strip is: the instant at its left edge, and how many µs a pixel is. */
export interface Scale {
  t0: bigint;
  usPerPx: number;
}

export const xOf = (s: Scale, t: bigint): number => Number(t - s.t0) / s.usPerPx;
export const timeAt = (s: Scale, x: number): bigint => s.t0 + BigInt(Math.round(x * s.usPerPx));

/** The wave of a period from `left` to `right` px as an SVG path about `mid`, x counted from `left`. */
export function waveLine(cycles: readonly WaveCycle[], s: Scale, left: number, right: number, mid: number, amp: number): string {
  let d = '';
  for (const c of cycles) {
    const [a, b] = [xOf(s, c.points[0]!), xOf(s, c.points[4]!)];
    // a point for each twenty-fourth of the cycle, at least one in 12 px: the long waves are as smooth as the short
    const step = Math.min(12, (b - a) / 24);
    const [from, to] = [Math.max(a, left), Math.min(b, right)];
    for (let x = from; x < to + step; x += step) {
      const at = Math.min(x, to);
      const y = mid - amp * Math.sin(2 * Math.PI * phaseAt(c, timeAt(s, at)));
      d += `${d ? 'L' : 'M'}${(at - left).toFixed(1)} ${y.toFixed(1)}`;
    }
  }
  return d;
}

export interface RulerPart {
  key: string;
  start: bigint;
  x: number;
  width: number;
  text: string;
  /** The quarter it is, 0..3; null for a whole cycle, whose quarters are too narrow to name. */
  quarter: number | null;
}

/**
 * A period's ruler: its quarters, each named by the two moments it lies between ("Nuclide 12, Node → Valley"). A quarter
 * is never called after one of them alone: the core's date words name it after its end, a reader after its beginning.
 */
export function rulerOf(core: Core, period: Period, cycles: readonly WaveCycle[], s: Scale): RulerPart[] {
  const word = (q: number) => core.frc.formatQuarter(q as Quarter);
  const quarters = [`begins → ${word(Quarter.PEAK)}`, `${word(Quarter.PEAK)} → ${word(Quarter.NODE)}`, `${word(Quarter.NODE)} → ${word(Quarter.VALLEY)}`, `${word(Quarter.VALLEY)} → ${word(Quarter.END)}`];
  return cycles.flatMap((c): RulerPart[] => {
    const xs = c.points.map((p) => xOf(s, p));
    const whole = xs[4]! - xs[0]!;
    const name = c.name ? `${c.number}η ${c.name}` : `${period.name} ${c.number}`;
    if (c.name || whole < 4 * 92) {
      return [{ key: `${c.cycle}`, start: c.points[0]!, x: xs[0]!, width: whole, quarter: null, text: whole >= 92 ? name : whole >= 26 ? `${c.number}` : '' }];
    }
    return quarters.map((q, i) => {
      const width = xs[i + 1]! - xs[i]!;
      return { key: `${c.cycle}.${i}`, start: c.points[i]!, x: xs[i]!, width, quarter: i, text: width >= 184 ? `${name}, ${q}` : q };
    });
  });
}

/** Entries that fall on one place of the strip. */
export interface Cluster {
  key: string;
  /** The instant it stands at: its first entry's. */
  time: bigint;
  records: RecordView[];
}

const timeOf = (r: RecordView): bigint => BigInt(Math.round(r.time * 1e6));

/** Every entry the blocks hold inside the catalogue, oldest first. */
export const entriesOf = (blocks: readonly FeedBlock[]): RecordView[] =>
  blocks
    .filter((b): b is FeedHelion => b.sort === 'helion')
    .flatMap((h) => [...h.across.map((a) => a.record), ...h.quadrants.flatMap((q) => q.records.map((p) => p.record))])
    .sort((a, b) => a.time - b.time || a.created - b.created);

/** Entries (oldest first) gathered where they would lie on each other: within `px` of the first of them. */
export function clustersOf(entries: readonly RecordView[], s: Scale, px: number): Cluster[] {
  const out: Cluster[] = [];
  for (const r of entries) {
    const time = timeOf(r);
    const last = out.at(-1);
    if (last && xOf(s, time) - xOf(s, last.time) < px) {
      last.records.push(r);
    } else {
      out.push({ key: r.id, time, records: [r] });
    }
  }
  return out;
}
