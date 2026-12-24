// The hub's face of the clock: the iOS app's NOW (the owner, 2026-12-24), so that the hub's page, a browser that is a
// device and a phone's screen show one clock. Above, the running Helion's name and what it means, between the two discs of
// the mirrored Earth; under it the Helion's ring with the Earth as the Moon sees it in its middle. No counter rings, no
// words on the bezel and no glyph: the app gave them up for the Earth.
//
// Every arc is the core's (frc.arcChild, frc.arcPoint, frc.arcSvgPath) and every count and phase is read from it
// (cat.cycleAt, cat.nextThreshold): this module only decides which arcs exist and which of them are lit, as the site's
// app/drawing/arcs.js and app/instrument/reading.js do, and writes SVG path data. createFace() puts it together as a flat
// list of marks, which the dashboard (pages/hub/instrument.tsx) and the device page (packages/device-page clock.ts) turn
// into their elements. The Earth's pixels are hub-earth.ts. No DOM here, so it is tested in node.
//
// Coordinates: SVG user units with the ring's centre at (0, 0), y down, 0 rad at 3 o'clock, clockwise. All of it is drawn
// in one viewBox, so it scales with its box (marks and type with it, as the site's markScale).

import type { Core } from '@fractonica/time/browser';
import { type HelionReading, Quarter, readHelion, Unit } from '@fractonica/time/browser';

import type { Theme } from '../design/tokens.js';

type Frc = Core['frc'];
type Cycle = ReturnType<Core['cat']['cycleAt']>;

/** An arc as the core gives it (frc_arc_t). */
export interface Arc {
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly start: number;
  readonly sweep: number;
}

/** The inner bezel sits at this multiple of the hero radius (DESIGN.md §5). */
export const BEZEL = 0.71;
/** Stop nesting when an arc's radius would fall under this (design ruling 9). */
export const MIN_ARC_RADIUS = 3;
/** The phone reference (DESIGN.md §7): hero R 102, two nested levels, bezel ticks. */
export const REFERENCE = Object.freeze({ R: 102, depth: 2, longTick: 4.6, shortTick: 2.4, thresholdTick: 6 });

/** The share of the bezel's radius left between the Earth and the threshold ticks (the app's earthClearance). */
const EARTH_CLEARANCE = 0.06;
/** A disc of the Earth stands in a square of so many radii (hub-earth.ts EARTH_BOX, the core's own for the mirrored pair). */
const BOX = 2.24;
/** The row above the ring: the mirrored pair's radius, and how far the row stands from the ring. */
const PAIR = 25;
const TITLE_GAP = 6;

/** The four thresholds in their places on the bezel: end at 12, peak at 3, node at 6, valley at 9 o'clock. */
export const BEZEL_QUARTERS = Object.freeze([Quarter.END, Quarter.PEAK, Quarter.NODE, Quarter.VALLEY]);
export const BEZEL_FRACTIONS: Readonly<Record<number, number>> = Object.freeze({ [Quarter.END]: 0, [Quarter.PEAK]: 0.25, [Quarter.NODE]: 0.5, [Quarter.VALLEY]: 0.75 });

/** The level the instrument shows: the Helion, as the site's NOW opens. */
export function hubFocus(frc: Frc): number {
  return frc.unitLevel(Unit.HELION) ?? 6;
}

/** A whole cycle drawn as a closed ring: a circle from 12 o'clock, clockwise; a fraction along it is a phase. */
export function ringCarrier(frc: Frc, radius: number, cx = 0, cy = 0): Arc {
  const pi = frc.constants.PI;
  return { cx, cy, radius, start: -pi / 2, sweep: 2 * pi };
}

// ------------------------------------------------------------------------------------------------- the nest

export interface NestLayer {
  level: number;
  /** Arcs per parent arc. */
  m: number;
  /** Flat and in time order: arc i is child i mod m of arc floor(i / m) of the layer above. */
  arcs: Arc[];
  odd: Uint8Array;
}

export interface Nest {
  carrier: Arc;
  level: number;
  layers: NestLayer[];
  /** Parity of the first arc's global half index (0 for a ring). */
  lead: number;
}

/** The nested half-cycle arcs of a whole cycle of `level` on `carrier` (the site's buildNest, ring form). */
export function buildNest(frc: Frc, carrier: Arc, level: number, depth: number, minRadius = MIN_ARC_RADIUS): Nest {
  const layers: NestLayer[] = [];
  let parents: Arc[] = [carrier];
  let parentOdd = Uint8Array.of(0);
  for (let d = 0; d < depth; d++) {
    const m = (d === 0 ? 2 : 1) * frc.factor(level + d);
    const arcs: Arc[] = new Array(parents.length * m);
    const odd = new Uint8Array(arcs.length);
    let total = 0;
    for (let p = 0; p < parents.length; p++) {
      for (let j = 0; j < m; j++) {
        const isOdd = (parentOdd[p]! * m + j) & 1;
        const arc = frc.arcChild(parents[p]!, m, j, isOdd) as Arc;
        arcs[p * m + j] = arc;
        odd[p * m + j] = isOdd;
        total += arc.radius;
      }
    }
    // judged by the layer's mean, as the site does (an inward bulge is smaller than an outward one)
    if (d > 0 && total / arcs.length < minRadius) {
      break;
    }
    layers.push({ level: level + 1 + d, m, arcs, odd });
    parents = arcs;
    parentOdd = odd;
  }
  return { carrier, level, layers, lead: layers.length > 0 ? layers[0]!.odd[0]! : 0 };
}

/** Where now is in a nest: per layer the flat index of the arc being drawn and how far along it is. */
export type NestPath = { index: number; progress: number }[];

export function nestPath(nest: Nest, steps: readonly { local: number; progress: number }[]): NestPath {
  const path: NestPath = [];
  let flat = 0;
  for (let d = 0; d < nest.layers.length && d < steps.length; d++) {
    flat = flat * nest.layers[d]!.m + steps[d]!.local;
    path.push({ index: flat, progress: steps[d]!.progress });
  }
  return path;
}

/** The point of now: on the deepest arc drawn, at its own fraction. */
export function nowPoint(frc: Frc, nest: Nest, path: NestPath | null): { x: number; y: number } | null {
  if (!path || path.length === 0) {
    return null;
  }
  const last = path[path.length - 1]!;
  return frc.arcPoint(nest.layers[path.length - 1]!.arcs[last.index]!, last.progress);
}

// --------------------------------------------------------------------------------------------- geometry

/** A square of the picture's box, for a picture laid over it: percent of the box's width and height. */
export interface Square {
  left: number;
  top: number;
  width: number;
  /** Its radius in the drawing's units, for the width of a line in it. */
  radius: number;
}

export interface FaceGeometry {
  focus: number;
  /** The carrier's radius (the Helion's: the reference's R) and the inner bezel's. */
  carrier: number;
  bezel: number;
  nest: Nest;
  /** How far the arcs reach. */
  outer: number;
  /** The viewBox: x, y, width, height. */
  box: readonly [number, number, number, number];
  /** Where the Earth lies in the ring, and the two discs of the mirrored pair beside the name. */
  earth: Square;
  pair: readonly [Square, Square];
  /** The baselines of the name and of what it means, and the room for them. */
  title: { name: number; meaning: number; width: number };
}

/** Reach of the nested arcs of `focus` on a carrier of radius 1, per layer (the site's unitReach). */
function unitReach(frc: Frc, focus: number, depth: number): { outer: number; inner: number; meanRadius: number }[] {
  const nest = buildNest(frc, ringCarrier(frc, 1), focus, depth, 0);
  const found: { outer: number; inner: number; meanRadius: number }[] = [];
  let outer = 1;
  let inner = 1;
  for (const layer of nest.layers) {
    let sum = 0;
    for (const arc of layer.arcs) {
      const distance = Math.hypot(arc.cx, arc.cy);
      outer = Math.max(outer, distance + arc.radius);
      inner = Math.min(inner, distance - arc.radius);
      sum += arc.radius;
    }
    found.push({ outer, inner, meanRadius: sum / layer.arcs.length });
  }
  return found;
}

/** Where everything is, at the phone reference: the carrier, the bezel that lets the focus's arcs fit, the Earth inside it and the row above. */
export function faceGeometry(frc: Frc, focus = hubFocus(frc)): FaceGeometry {
  const R = REFERENCE.R;
  const reach = unitReach(frc, focus, REFERENCE.depth);
  let layers = reach.length;
  while (layers > 1 && reach[layers - 1]!.meanRadius * R < MIN_ARC_RADIUS) {
    layers--;
  }
  const bezel = Math.min(BEZEL * R, R * reach[0]!.inner - R * 0.03);
  const outer = R * reach[layers - 1]!.outer;
  const E = outer + 8; // the halo of the point of now, and a little of its light
  const disc = PAIR * BOX;
  const top = -E - TITLE_GAP - disc;
  const box = [-E, top, 2 * E, E - top] as const;
  const square = (cx: number, cy: number, radius: number): Square => ({
    left: (100 * (cx - (radius * BOX) / 2 - box[0])) / box[2],
    top: (100 * (cy - (radius * BOX) / 2 - box[1])) / box[3],
    width: (100 * radius * BOX) / box[2],
    radius,
  });
  const row = top + disc / 2;
  return {
    focus,
    carrier: R,
    bezel,
    nest: buildNest(frc, ringCarrier(frc, R), focus, layers, 0),
    outer,
    box,
    earth: square(0, 0, bezel * (1 - EARTH_CLEARANCE) - REFERENCE.thresholdTick),
    pair: [square(-E + disc / 2, row, PAIR), square(E - disc / 2, row, PAIR)],
    title: { name: row + 4, meaning: row + 18, width: 2 * E - 2 * disc - 4 },
  };
}

// ---------------------------------------------------------------------------------------------- reading

export interface FaceReading {
  /** False outside the catalogue: the instrument stays engraved (design ruling 7). */
  lit: boolean;
  focus: number;
  t: bigint;
  /** The running Helion's name and what it means. */
  helion: HelionReading | null;
  /** Phase of the focused cycle, 0..1: the carrier's lit part. */
  fraction: number;
  /** The path to now (per nested layer: the running half-cycle's index inside its parent arc and its progress). */
  steps: { local: number; progress: number }[] | null;
  beads: { count: number; lit: number };
  graduations: { count: number; every: number; lit: number };
  /** The next threshold's quarter, or -1. */
  next: number;
  /** The start of the running Flavon: the Earth is drawn as it stands then, once a Flavon. */
  flavon: bigint | null;
  /** Instants at which something above next changes state. */
  changes: bigint[];
  /** The instrument in words for assistive technology: core notation only, nothing Earth (design ruling 11). */
  label: string;
}

/**
 * Everything the face shows at `t`, asked of the core: plain data, so one object describes one frame and a test can check
 * it without drawing.
 */
export function readFace(core: Core, t: bigint, focus: number, depth: number): FaceReading {
  const { frc, cat } = core;
  const lit = cat.contains(t);
  const cache = new Map<number, Cycle>();
  const cycle = (level: number): Cycle => {
    let c = cache.get(level);
    if (!c) {
      c = cat.cycleAt(t, level);
      cache.set(level, c);
    }
    return c;
  };
  const unit = frc.unitOfLevel(focus);
  const word = unit === null ? frc.formatLevelWord(focus) : frc.formatUnitName(unit);
  const reading: FaceReading = {
    lit,
    focus,
    t,
    helion: null,
    fraction: 0,
    steps: null,
    beads: { count: frc.factor(focus), lit: -1 },
    graduations: { count: frc.factor(focus) * frc.factor(focus + 1), every: frc.factor(focus + 1), lit: -1 },
    next: -1,
    flavon: null,
    changes: [],
    label: `The present, ${word}: nothing lit, outside the catalogue.`,
  };
  if (!lit) {
    return reading;
  }
  const own = cycle(focus);
  reading.helion = readHelion(core, t);
  reading.fraction = own.fraction;
  reading.steps = ringSteps(core, t, focus, depth, cycle);
  reading.beads.lit = cycle(focus + 1).local;
  reading.graduations.lit = Number(cycle(focus + 2).cycle - own.cycle * BigInt(frc.factor(focus) * frc.factor(focus + 1)));
  const threshold = cat.nextThreshold(t, focus);
  reading.next = threshold.name;
  const flavon = cycle(frc.unitLevel(Unit.FLAVON) ?? focus + 3);
  reading.flavon = flavon.start;
  for (const at of [own.end, threshold.time, cycle(focus + 1).end, cycle(focus + 2).end, flavon.end]) {
    if (at !== null && at > t) {
      reading.changes.push(at);
    }
  }
  const parts = [`The present, ${word} ${frc.formatCycleName(focus, own.cycle)}`];
  if (reading.helion) {
    parts.push(reading.helion.meaning ? `${reading.helion.name}, ${reading.helion.meaning}` : reading.helion.name);
  }
  if (threshold.time !== null) {
    parts.push(`${frc.formatQuarter(threshold.name)} in ${frc.formatSpan(cat.spanBetween(t, threshold.time), 2)}`);
  }
  parts.push(`${reading.beads.lit + 1} of ${reading.beads.count} ${frc.formatLevelName(focus + 1)} cycles begun`);
  parts.push('In the middle the Earth as the Moon sees it');
  reading.label = `${parts.join('. ')}.`;
  return reading;
}

/**
 * The path from the focused cycle down to now (the site's model/halves.js ringSteps): the core returns cycles, the
 * arcs are half-cycles; half index = 2 x cycle + (phase >= FRAC_HALF), progress = phase << 1; child half index =
 * parent half index x m + j. Index bookkeeping on the core's exact answers, no clock arithmetic.
 */
export function ringSteps(core: Core, t: bigint, focus: number, depth: number, cycle: (level: number) => Cycle = (l) => core.cat.cycleAt(t, l)): { local: number; progress: number }[] {
  const { frc } = core;
  const steps: { local: number; progress: number }[] = [];
  const first = 2n * cycle(focus).cycle * BigInt(frc.factor(focus));
  let parent: bigint | null = null;
  for (let d = 0; d < depth; d++) {
    const level = focus + 1 + d;
    if (level > frc.constants.CLOCK_MAX_LEVEL) {
      break;
    }
    const c = cycle(level);
    const second = c.phase >= frc.constants.FRAC_HALF;
    const index = 2n * c.cycle + (second ? 1n : 0n);
    const progress = frc.fracToDouble((c.phase << 1) >>> 0);
    const base = parent === null ? first : parent * BigInt(frc.factor(level - 1));
    steps.push({ local: Number(index - base), progress });
    parent = index;
  }
  return steps;
}

// -------------------------------------------------------------------------------------------------- ink

/** Per nested layer: arcs to come, elapsed, the near ones (the child cycle that holds now), and the lit part of the running arc. */
export interface LayerInk {
  depth: number;
  toCome: string;
  elapsed: string;
  near: string;
  current: string;
}

/**
 * The nest as SVG path data in two parts, as the site's paintNest splits it: `settled` changes only when an arc is
 * completed (the running arc engraved whole), `current` is only the lit part of the running arcs, laid over it.
 * `path` null paints everything as to come (engraved, out of the catalogue).
 */
export function nestInk(frc: Frc, nest: Nest, path: NestPath | null, part: 'settled' | 'current'): LayerInk[] {
  const out: LayerInk[] = [];
  const lead = nest.lead;
  const nearCycle = path && path.length > 0 ? (path[0]!.index + lead) >> 1 : -1;
  const firstCount = nest.layers[0]?.arcs.length ?? 1;
  nest.layers.forEach((layer, d) => {
    const step = path && d < path.length ? path[d]! : null;
    const perFirst = layer.arcs.length / firstCount;
    const ink: LayerInk = { depth: d, toCome: '', elapsed: '', near: '', current: '' };
    if (part === 'current') {
      if (step && step.progress > 0) {
        ink.current = frc.arcSvgPath(layer.arcs[step.index]!, 0, step.progress);
      }
      out.push(ink);
      return;
    }
    for (let i = 0; i < layer.arcs.length; i++) {
      const arc = layer.arcs[i]!;
      if (step === null || i >= step.index) {
        ink.toCome += frc.arcSvgPath(arc); // the running arc is engraved whole; `current` lights its elapsed part
      } else if (d > 0 && (Math.floor(i / perFirst) + lead) >> 1 === nearCycle) {
        ink.near += frc.arcSvgPath(arc);
      } else {
        ink.elapsed += frc.arcSvgPath(arc);
      }
    }
    out.push(ink);
  });
  return out;
}

/** The key under which nestInk(…, 'settled') stays the same: the running arc's index per layer. */
export function settledKey(path: NestPath | null): string {
  return path ? path.map((s) => s.index).join('.') : '-';
}

const f2 = (n: number) => (Math.round(n * 100) / 100).toString();

/** The carrier's elapsed and to-come parts. */
export function carrierInk(frc: Frc, carrier: Arc, fraction: number): { elapsed: string; toCome: string } {
  const f = Math.max(0, Math.min(1, fraction));
  return { elapsed: f > 0 ? frc.arcSvgPath(carrier, 0, f) : '', toCome: f < 1 ? frc.arcSvgPath(carrier, f, 1) : '' };
}

/** The bezel's graduations, one per grandchild cycle (a long one at each child cycle), lit through `lit`. */
export function graduationInk(frc: Frc, bezel: number, g: { count: number; every: number; lit: number }, k = 1): { on: string; off: string } {
  const ring = ringCarrier(frc, bezel);
  const long = ringCarrier(frc, bezel + REFERENCE.longTick * k);
  const short = ringCarrier(frc, bezel + REFERENCE.shortTick * k);
  let on = '';
  let off = '';
  for (let i = 0; i < g.count; i++) {
    const a = frc.arcPoint(ring, i / g.count);
    const b = frc.arcPoint(i % g.every === 0 ? long : short, i / g.count);
    const d = `M${f2(a.x)} ${f2(a.y)}L${f2(b.x)} ${f2(b.y)}`;
    if (i <= g.lit) {
      on += d;
    } else {
      off += d;
    }
  }
  return { on, off };
}

/** A radial tick at a fraction of the ring, from radius r0 to r1. */
export function tickAt(frc: Frc, fraction: number, r0: number, r1: number): string {
  const a = frc.arcPoint(ringCarrier(frc, r0), fraction);
  const b = frc.arcPoint(ringCarrier(frc, r1), fraction);
  return `M${f2(a.x)} ${f2(a.y)}L${f2(b.x)} ${f2(b.y)}`;
}

/** The point on the ring of radius r at a fraction from 12 o'clock. */
export function pointAt(frc: Frc, radius: number, fraction: number): { x: number; y: number } {
  return frc.arcPoint(ringCarrier(frc, radius), fraction);
}

// ------------------------------------------------------------------------------------------------- marks

/** One mark of the face, back to front: a path or a circle, in a class of the ink it is drawn with. */
export interface Mark {
  id: string;
  cls: string;
  d?: string;
  cx?: number;
  cy?: number;
  r?: number;
  /** The line's width; 0: filled, no line. */
  w: number;
  o?: number;
  /** With the lit ink's light around it. */
  glow?: boolean;
}

/** A line of the row above the ring. */
export interface TitleLine {
  text: string;
  y: number;
  size: number;
}

export interface Face {
  readonly geometry: FaceGeometry;
  read(t: bigint): FaceReading;
  marks(reading: FaceReading, theme: Theme): Mark[];
  title(reading: FaceReading): { name: TitleLine; meaning: TitleLine } | null;
  /** When it is to be drawn again; null: never, by itself. */
  next(reading: FaceReading): bigint | null;
}

/** The face of the clock on `core`: one for each place that draws it, since it keeps the arcs that are done. */
export function createFace(core: Core): Face {
  const { frc } = core;
  const g = faceGeometry(frc);
  let settled = { key: '', ink: nestInk(frc, g.nest, null, 'settled') };
  return {
    geometry: g,
    read: (t) => readFace(core, t, g.focus, g.nest.layers.length),
    next: (reading) => nextDraw(core, g, reading),
    title(reading) {
      const h = reading.helion;
      if (!h) {
        return null;
      }
      // the longest names and meanings are set smaller, by their letters: the row is as wide as the app's
      const fit = (text: string, size: number, em: number) => Math.min(size, g.title.width / (text.length * em));
      const meaning = (h.meaning ?? '').toUpperCase();
      return {
        name: { text: h.name, y: g.title.name, size: fit(h.name, 27, 0.6) },
        meaning: { text: meaning, y: g.title.meaning, size: fit(meaning, 7.6, 1.02) },
      };
    },
    marks(r, { line, alpha }) {
      const path = r.lit && r.steps ? nestPath(g.nest, r.steps) : null;
      const key = settledKey(path);
      if (key !== settled.key) {
        settled = { key, ink: nestInk(frc, g.nest, path, 'settled') };
      }
      const out: Mark[] = [];
      const stroke = (id: string, cls: string, d: string, w: number, o?: number, glow?: boolean) => {
        if (d) {
          out.push({ id, cls, d, w, ...(o === undefined ? {} : { o }), ...(glow ? { glow } : {}) });
        }
      };
      // the carrier: the Helion itself
      const carrier = carrierInk(frc, ringCarrier(frc, g.carrier), r.lit ? r.fraction : 0);
      stroke('carrier', 'etch2', carrier.toCome, line.engrave);
      stroke('carrier-lit', 'lumen-dim', carrier.elapsed, line.carrierLit);
      // the nested arcs, deepest first: [width, elapsed, its opacity, to come, its width] (DESIGN.md §5)
      const current = nestInk(frc, g.nest, path, 'current');
      const styles = [
        { w: line.heroPhone, lit: 'lumen', a: 1, rest: 'etch3', rw: line.tick },
        { w: line.engrave, lit: 'lumen-mid', a: alpha.grand, rest: 'etch2', rw: line.engrave },
      ];
      for (let d = settled.ink.length - 1; d >= 0; d--) {
        const s = styles[Math.min(d, styles.length - 1)]!;
        const k = settled.ink[d]!;
        stroke(`rest-${d}`, s.rest, k.toCome, s.rw);
        stroke(`done-${d}`, s.lit, k.elapsed, s.w, s.a, d === 0 && r.lit);
        stroke(`near-${d}`, d === 1 ? 'lumen' : s.lit, k.near, s.w, Math.min(1, s.a + 0.25));
        stroke(`now-${d}`, 'lumen', current[d]?.current ?? '', d === 0 ? s.w : s.w * 1.2, undefined, r.lit);
      }
      // beads: one per child cycle, bone through the running one
      for (let j = 0; j < r.beads.count; j++) {
        const at = pointAt(frc, g.carrier, j / r.beads.count);
        out.push({ id: `bead-${j}`, cls: r.lit && j <= r.beads.lit ? 'bead on' : 'bead', cx: at.x, cy: at.y, r: 1.8, w: 0.8 });
      }
      // the inner bezel: its graduations and the ticks of the four thresholds, the next one lit
      const grads = graduationInk(frc, g.bezel, r.graduations);
      out.push({ id: 'bezel', cls: 'etch2', cx: 0, cy: 0, r: g.bezel, w: line.engrave });
      stroke('grads', 'etch3', grads.off, 0.8);
      stroke('grads-lit', 'lumen-mid', grads.on, line.tick);
      for (const quarter of BEZEL_QUARTERS) {
        const next = quarter === r.next;
        stroke(`threshold-${quarter}`, next ? 'now' : 'etch3', tickAt(frc, BEZEL_FRACTIONS[quarter]!, g.bezel - REFERENCE.thresholdTick, g.bezel), next ? 1.3 : line.tick);
      }
      // the point of now
      const now = nowPoint(frc, g.nest, path);
      if (now) {
        out.push(
          { id: 'halo', cls: 'now', cx: now.x, cy: now.y, r: 2.6 * 2.6, w: 0.6, o: alpha.nowHalo },
          { id: 'point', cls: 'fill-now', cx: now.x, cy: now.y, r: 2.6, w: 0, glow: true },
          { id: 'core', cls: 'fill-core', cx: now.x, cy: now.y, r: 2.6 * 0.45, w: 0 },
        );
      }
      return out;
    },
  };
}

/**
 * When the instrument should be drawn again after `t`: the next state change of the reading, or sooner when its
 * fastest ink (the point of now on the deepest arc) has moved about half a unit.
 * Never a fixed poll: on a slow focus this is seconds apart.
 */
export function nextDraw(core: Core, geometry: FaceGeometry, reading: FaceReading): bigint | null {
  if (!reading.lit) {
    return null;
  }
  const { cat } = core;
  const t = reading.t;
  let wake: bigint | null = null;
  for (const c of reading.changes) {
    if (c > t && (wake === null || c < wake)) {
      wake = c;
    }
  }
  const deepest = geometry.nest.layers[geometry.nest.layers.length - 1];
  const steps: number[] = [];
  if (deepest) {
    const c = cat.cycleAt(t, deepest.level);
    if (c.start !== null && c.end !== null) {
      const half = Number(c.end - c.start) / 2;
      const mean = deepest.arcs.reduce((s, a) => s + a.radius, 0) / deepest.arcs.length;
      steps.push((half * 0.5) / Math.max(1, mean * Math.PI));
    }
  }
  if (steps.length) {
    const step = BigInt(Math.round(Math.max(250_000, Math.min(60_000_000, Math.min(...steps)))));
    if (wake === null || t + step < wake) {
      wake = t + step;
    }
  }
  return wake;
}
