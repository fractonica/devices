// The Feed by Helion (pages/feed.tsx): the records of the loaded pages under the Helion they came in, and inside it in
// one of its four quadrants: from its beginning, from its Peak, from its Node, from its Valley. A quadrant holds its
// first instant, so what was taken at the Peak stands under the Peak. Newest Helion first; inside a Helion the time runs
// as its wave does. Every boundary, number and name is the temporal core's. Pure, so the tests run in node.

import { feedMedium, type FeedMoment, type RecordView } from '@fractonica/protocol/client';
import { type Core, DateForm, Quarter, Unit } from '@fractonica/time/browser';

import { withinBlink } from '../time/wake.ts';
import { momentWords } from './feed-view.ts';

export interface PlacedRecord {
  record: RecordView;
  /** Where it came in its Helion, 0..1: for drawing only. */
  place: number;
  /** It came at the instant its quadrant begins, which the quadrant's own label already says. */
  onset: boolean;
}

export interface FeedQuadrant {
  /** 0..3: from the beginning, the Peak, the Node, the Valley. */
  index: number;
  /** When it begins (Unix µs), and the core's word for that moment ("" for the beginning, which has none). */
  start: bigint;
  word: string;
  /** What else begins here: a quarter of a longer period ("Node of the Delta"). */
  notes: string[];
  records: PlacedRecord[];
}

export interface FeedHelion {
  sort: 'helion';
  key: string;
  /** Its number in the catalogue. */
  cycle: bigint;
  /** Its number in its Nuclide, and its name. */
  number: number;
  name: string;
  start: bigint;
  end: bigint;
  /** The Nuclide it is in, and that in the core's short letters ("δ#2 ε#12"). */
  nuclide: bigint;
  nuclideText: string;
  quadrants: FeedQuadrant[];
  /** Curves longer than a quadrant: they run under the whole wave. `from` and `to` are places in the Helion, 0..1. */
  across: { record: RecordView; from: number; to: number }[];
  count: number;
}

export type FeedBlock =
  | FeedHelion
  /** Helions between two of the list that have no entry, and the longer periods' moments among them. */
  | { sort: 'gap'; key: string; helions: number; notes: string[] }
  /** Entries whose time the catalogue does not reach. */
  | { sort: 'outside'; key: string; records: RecordView[] };

export interface FeedPages {
  records: readonly RecordView[];
  moments: readonly FeedMoment[];
}

/** A time in seconds as Unix µs: to the µs, or an instant on a boundary would be read as the quadrant before it. */
export const feedUs = (seconds: number): bigint => BigInt(Math.round(seconds * 1e6));

/** The Helion that runs at `t`, with nothing in it yet; null where the catalogue has no whole one. */
function helionAt(core: Core, t: bigint): FeedHelion | null {
  const { frc, cat } = core;
  if (!cat.contains(t)) {
    return null;
  }
  const level = frc.unitLevel(Unit.HELION)!;
  const { cycle } = cat.cycleAt(t, level);
  const points = cat.cyclePoints(level, cycle);
  if (points.some((p) => p === null)) {
    return null;
  }
  const [start, , , , end] = points as bigint[];
  const date = cat.dateAt(start!);
  const words = ['', frc.formatQuarter(Quarter.PEAK), frc.formatQuarter(Quarter.NODE), frc.formatQuarter(Quarter.VALLEY)];
  return {
    sort: 'helion',
    key: `h:${cycle}`,
    cycle,
    number: date.eta,
    name: frc.formatHelionName(date.eta),
    start: start!,
    end: end!,
    nuclide: cat.cycleAt(start!, frc.unitLevel(Unit.NUCLIDE)!).cycle,
    nuclideText: frc.formatDate(date, DateForm.SHORT_LETTERS, Unit.NUCLIDE),
    quadrants: words.map((word, index) => ({ index, start: points[index]!, word, notes: [], records: [] })),
    across: [],
    count: 0,
  };
}

/** Where `t` is in its Helion, 0..1, for drawing. */
export const placeIn = (h: Pick<FeedHelion, 'start' | 'end'>, t: bigint): number => Math.min(1, Math.max(0, Number(t - h.start) / Number(h.end - h.start)));

/** The quadrant `t` is in: the last one that has begun. */
export const quadrantOf = (h: Pick<FeedHelion, 'quadrants'>, t: bigint): number => h.quadrants.findLastIndex((q) => q.start <= t);

/**
 * The loaded pages as Helions, newest first.
 * @param now  a moment whose Helion is shown even with nothing in it (the running one), or null
 * @param more the hub has earlier entries: the oldest Helion may be cut by the page's end, and its empty quadrants would
 *             say what is not known, so it waits for the next page (unless it is the only one)
 */
export function feedHelions(core: Core, pages: readonly FeedPages[], now: bigint | null, more: boolean): FeedBlock[] {
  const helions = new Map<bigint, FeedHelion>();
  const outside: RecordView[] = [];
  const seen = new Set<string>();
  const level = core.frc.unitLevel(Unit.HELION)!;
  const get = (t: bigint): FeedHelion | null => {
    const known = core.cat.contains(t) ? helions.get(core.cat.cycleAt(t, level).cycle) : undefined;
    const h = known ?? helionAt(core, t);
    if (h && !known) {
      helions.set(h.cycle, h);
    }
    return h;
  };
  for (const r of pages.flatMap((p) => p.records)) {
    if (seen.has(r.id)) {
      continue;
    }
    seen.add(r.id);
    const t = feedUs(r.time);
    const h = get(t);
    if (!h) {
      outside.push(r);
      continue;
    }
    h.count++;
    const q = h.quadrants[quadrantOf(h, t)]!;
    const until = r.end === null ? t : feedUs(r.end);
    if (r.kind.startsWith('feed.') && feedMedium(r.data) === 'curve' && until > (h.quadrants[q.index + 1]?.start ?? h.end)) {
      h.across.push({ record: r, from: placeIn(h, t), to: placeIn(h, until) });
    } else {
      q.records.push({ record: r, place: placeIn(h, t), onset: withinBlink(core, q.start, t) });
    }
  }
  const byAge = [...helions.values()].sort((a, b) => (a.cycle < b.cycle ? 1 : -1));
  if (more && byAge.length > 1) {
    byAge.pop();
  }
  if (now !== null) {
    const running = get(now);
    if (running && !byAge.includes(running)) {
      byAge.push(running);
      byAge.sort((a, b) => (a.cycle < b.cycle ? 1 : -1));
    }
  }
  for (const h of byAge) {
    for (const q of h.quadrants) {
      q.records.sort((a, b) => a.place - b.place || a.record.created - b.record.created);
    }
  }

  // The moments of longer periods: on the quadrant they open, or among the Helions left out.
  const longer = new Map(pages.flatMap((p) => p.moments).filter((m) => m.level < level).map((m) => [feedUs(m.time), momentWords(m)]));
  const out: FeedBlock[] = [];
  byAge.forEach((h, i) => {
    const newer = byAge[i - 1];
    if (newer && newer.cycle - h.cycle > 1n) {
      out.push({ sort: 'gap', key: `g:${h.cycle}`, helions: Number(newer.cycle - h.cycle - 1n), notes: [...longer].filter(([t]) => t >= h.end && t < newer.start).map(([, w]) => w) });
    }
    for (const q of h.quadrants) {
      const note = longer.get(q.start);
      if (note) {
        q.notes.push(note);
      }
    }
    out.push(h);
  });
  if (outside.length) {
    out.push({ sort: 'outside', key: 'outside', records: outside });
  }
  return out;
}

/** A quarter of the wave in a 100 x 100 box (its middle line at 50), quadrant by quadrant: up, back, down, back. */
export const WAVE_QUARTERS: readonly string[] = ['M0 50C32.6 26.9 63.8 4 100 4', 'M0 4C36.2 4 67.4 26.9 100 50', 'M0 50C32.6 73.1 63.8 96 100 96', 'M0 96C36.2 96 67.4 73.1 100 50'];

/** The wave's height at a place of the Helion, in the same box. */
export const waveY = (place: number): number => 50 - 46 * Math.sin(2 * Math.PI * place);
