// The Nuclide's flower (the owner's design, 2026-12-07) as arcs: the geometry of web/lab/nuclide-phase/model.js, where it
// is explained, as far as a clock face needs it. The rim is the circle of radius 1 round (0, 0) with the anchor at the
// top; 13 points of it, clockwise. Between two neighbouring ribs lies a cell with its petal: eleven cells, the Helions of
// a ζ, each cut into 36 bins of one area, its Preons.

export interface Arc {
  x: number;
  y: number;
  r: number;
  start: number;
  sweep: number;
}
interface Point {
  x: number;
  y: number;
}
type Circle = Point & { r: number };

export const STOPS = 13;
export const CELLS = STOPS - 2;
export const BINS = 36;
const N = STOPS;

const petalReach = 1 / Math.cos(Math.PI / N);
/** The flower fits in a circle of this radius. */
export const FLOWER_RADIUS = petalReach + Math.tan(Math.PI / N);
const FULL = 1 + petalReach;

const rimPoint = (i: number): Point => ({ x: Math.sin((2 * Math.PI * i) / N), y: -Math.cos((2 * Math.PI * i) / N) });
const fromAnchor = (p: number, q: number): Point => ({ x: p / (p * p + q * q), y: q / (p * p + q * q) - 1 });
const ribLine = (i: number): number => 1 / (2 * Math.tan((Math.PI * i) / N));
const crossing = (i: number, s: number): Point => (i <= 0 || i >= N || s <= 0 ? { x: 0, y: -1 } : fromAnchor(ribLine(i), 1 / (2 * s)));
const turn = (a: number): number => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

function arcOn(c: Circle, from: Point, to: Point, via: Point): Arc | null {
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-12) {
    return null;
  }
  const angle = (p: Point) => Math.atan2(p.y - c.y, p.x - c.x);
  const start = angle(from);
  const rising = turn(angle(to) - start);
  return { x: c.x, y: c.y, r: c.r, start, sweep: turn(angle(via) - start) <= rising ? rising : rising - 2 * Math.PI };
}
const backward = (a: Arc | null): Arc | null => a && { ...a, start: a.start + a.sweep, sweep: -a.sweep };

export function rib(i: number, from = 0, to = 1): Arc | null {
  if (i <= 0 || i >= N) {
    return null;
  }
  const reach = Math.tan((Math.PI * i) / N);
  return arcOn({ x: reach, y: -1, r: Math.abs(reach) }, crossing(i, from), crossing(i, to), crossing(i, (from + to) / 2));
}
export const rim = (i: number, j: number): Arc | null => arcOn({ x: 0, y: 0, r: 1 }, rimPoint(i), rimPoint(j), rimPoint((i + j) / 2));

const tide = (cell: number, s: number): Arc | null => arcOn({ x: 0, y: s - 1, r: s }, crossing(cell, s), crossing(cell + 1, s), fromAnchor((ribLine(cell) + ribLine(cell + 1)) / 2, 1 / (2 * s)));

function swell(cell: number, t: number): Arc | null {
  const tip = rimPoint(cell + 0.5);
  const r = Math.sqrt(1 + t * t - 2 * t * Math.cos(Math.PI / N));
  return arcOn({ x: t * tip.x, y: t * tip.y, r }, rimPoint(cell), rimPoint(cell + 1), { x: tip.x * (t + r), y: tip.y * (t + r) });
}
export const petal = (cell: number): Arc | null => swell(cell, petalReach);

const there = (all: (Arc | null)[]): Arc[] => all.filter((a): a is Arc => a !== null);

/** The part of a cell between two fronts, as a closed shape. */
function band(cell: number, from: number, to: number): Arc[] {
  const lo = Math.max(0, from);
  const hi = Math.min(FULL, to);
  if (hi <= lo) {
    return [];
  }
  if (lo >= 1) {
    return there([swell(cell, hi - 1), backward(swell(cell, lo - 1))]);
  }
  const top = Math.min(hi, 1);
  return there([rib(cell, lo, top), hi <= 1 ? tide(cell, hi) : swell(cell, hi - 1), backward(rib(cell + 1, lo, top)), lo > 0 ? backward(tide(cell, lo)) : null]);
}

/** The cells `first`..`last` whole, as one shape. */
export const whole = (first: number, last: number): Arc[] => there([rib(first), ...Array.from({ length: last - first + 1 }, (_, k) => petal(first + k)), backward(rib(last + 1))]);

export function area(arcs: readonly Arc[]): number {
  let twice = 0;
  for (const { x, y, r, start, sweep } of arcs) {
    const end = start + sweep;
    twice += r * r * sweep + r * (x * (Math.sin(end) - Math.sin(start)) - y * (Math.cos(end) - Math.cos(start)));
  }
  return Math.abs(twice) / 2;
}

const waysOf = new Map<number, number[]>();
/** The fronts that bound the bins of a cell: 37 of them. */
export function ways(cell: number): number[] {
  let w = waysOf.get(cell);
  if (!w) {
    const all = area(band(cell, 0, FULL));
    w = Array.from({ length: BINS + 1 }, (_, k) => {
      let low = 0;
      let high = FULL;
      if (k === 0 || k === BINS) {
        return k === 0 ? 0 : FULL;
      }
      for (let i = 0; i < 40; i++) {
        const mid = (low + high) / 2;
        if (area(band(cell, 0, mid)) < (all * k) / BINS) {
          low = mid;
        } else {
          high = mid;
        }
      }
      return (low + high) / 2;
    });
    waysOf.set(cell, w);
  }
  return w;
}

/** The bins `from`..`to - 1` of a cell, as one shape. */
export const bins = (cell: number, from: number, to: number): Arc[] => band(cell, ways(cell)[from]!, ways(cell)[to]!);

/** Where the Nuclide stands in its flower. */
export interface Place {
  /** The Nuclide of its Delta: the stop outside. */
  stop: number;
  /** The stop the fan is drawn from: two on at each ζ. */
  anchor: number;
  /** The cell that changes; the Helions of a ζ go down from the last one. */
  cell: number;
  /** Cells that are lit whole, `first`..`last`; none when last < first. */
  lit: { first: number; last: number };
  /** The bin that changes: those before it are lit. */
  bin: number;
  /** How far lit it is, 0..1. */
  level: number;
}

/** From the counts of the running units, each from 0; every second ζ clears what the one before filled. */
export function placeOf(c: { nuclide: number; zeta: number; helion: number; preon: number; fraction: number }): Place {
  const clearing = c.zeta % 2 === 1;
  const cell = CELLS - c.helion;
  return {
    stop: c.nuclide,
    anchor: (c.nuclide + 2 * c.zeta) % STOPS,
    cell,
    lit: clearing ? { first: 1, last: cell - 1 } : { first: cell + 1, last: CELLS },
    bin: clearing ? BINS - 1 - c.preon : c.preon,
    level: clearing ? 1 - c.fraction : c.fraction,
  };
}
