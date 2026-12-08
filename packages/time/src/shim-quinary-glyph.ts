/**
 * shim-quinary-glyph.ts - TEMPORARY SHIM: the two-stroke balanced QUINARY phase glyph (48 states).
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ THIS FILE IS A SHIM. The core draws and counts the ternary glyphs of    │
 * │ SPEC 4 and 9 (frc_glyph_*, frc_odometer_at); the owner replaced the pair │
 * │ of two-stroke ternary glyphs (16 x 16 states) with ONE two-stroke       │
 * │ quinary glyph (2026-12-08, settled in web/lab/quinary-glyphs), and the  │
 * │ Sun's three with two of them, which no core function counts or         │
 * │ outlines yet. Requested:                                                │
 * │   frc_status_t frc_glyph5_at(const frc_catalogue_t *, frc_time_t t,     │
 * │       uint8_t level, uint8_t strokes, frc_glyph5_t *out);               │
 * │       // state, value, dot, digits, next_change                          │
 * │   frc_status_t frc_sync_glyph5_odometer(const frc_catalogue_t *,        │
 * │       frc_time_t t, uint8_t strokes, uint8_t digits, frc_odometer_t *); │
 * │   frc_status_t frc_glyph5_path(uint16_t index, uint8_t strokes,         │
 * │       const frc_glyph_style_t *, frc_path_t *out);                      │
 * │ When they exist, delete this file and call them.                        │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * A port of the web repository's declared shim, public/app/model/shim-quinary-glyph.js, line for line: the same
 * count, the same outline, the same numbers. It counts only from the core's answers (the cycle's and the sync's
 * frc_frac_t phase, cat.timeAtPhase, cat.timeAtSyncPhase); it names nothing and words nothing.
 *
 * THE COUNT is SPEC 4.1 with base 5: two strokes hold -M..M with M = (5^2 - 1) / 2 = 12, so a cycle has 4M = 48
 * states, rising 0..12, falling 11. .. -11. (dotted), -12, rising -11 .. -1. The state of a cycle at phase p (the
 * core's frc_frac_t, 0.32 fixed point) is floor(48 p), worked in integers; the next state begins at the first
 * microsecond the core gives for its phase (`cat.timeAtPhase`), the last one at the cycle's end.
 *
 * THE GLYPH (the owner's settled defaults): one stem 5 u long; the least significant digit at its top end, the other
 * at its bottom end; 0 a bar across the stem 0.75 u in from the end (half width 1); 1 / -1 a convex half circle
 * (radius 1, bulging away from the glyph), drawn in by its radius so every glyph has one height; 2 / -2 a concave
 * half circle (bulging into the glyph); positive digits on the left, negative on the right; ink 0.3 u with round caps;
 * the derivative dot (radius 0.3 at y = -1.75) on the falling branch, as SPEC 9.1. Same construction as the iOS
 * app's `ShimCoreGaps.quinaryOutline`.
 *
 * Pure-safe: nothing here is an Earth unit. No Node and no browser API: the CLI, the hub and the dashboard share it.
 */

import type { Catalogue, Cycle, Sync } from '../vendor/lib/fractonica.js';

/** Strokes, the extreme value and the states of the glyph. */
export const QUINARY_STROKES = 2;
const BASE = 5;
const M = (BASE ** QUINARY_STROKES - 1) / 2; // 12
export const QUINARY_STATES = 4 * M; // 48

/** The geometry in design units (y down, the stem's top at y = 0). */
export const QUINARY_GEOMETRY = Object.freeze({ stem: 5, reach: 2, bar: 1, cross: 0.75, ink: 0.3, dotY: -1.75, dotR: 0.3 });

/** The box every state's ink fits in, design units (it does not depend on the state). */
export const QUINARY_BOUNDS = Object.freeze({
  minX: -QUINARY_GEOMETRY.reach - QUINARY_GEOMETRY.ink / 2,
  maxX: QUINARY_GEOMETRY.reach + QUINARY_GEOMETRY.ink / 2,
  minY: QUINARY_GEOMETRY.dotY - QUINARY_GEOMETRY.dotR,
  maxY: QUINARY_GEOMETRY.stem + QUINARY_GEOMETRY.ink / 2,
});

/** Distance from the top of the stem to the vertical centre of the glyph (stem end to the dot's top), design units. */
export const QUINARY_BOX_CENTRE = (QUINARY_GEOMETRY.stem + QUINARY_BOUNDS.minY) / 2;

const PHASE_ONE = 4294967296n; // 2^32: one whole cycle in frc_frac_t
const mod = (n: number, m: number) => ((n % m) + m) % m;

/** A quinary state and the instant the next one begins (null: never, at the catalogue's end). */
export interface QuinaryReading {
  /** 0..47 */
  state: number;
  nextChange: bigint | null;
}

/**
 * The quinary state a cycle shows and when the next begins (requested: `frc_glyph5_at`).
 * @param cycle the core's cycle at the instant (`cat.cycleAt(t, level)`)
 */
export function quinaryAt(cat: Catalogue, level: number, cycle: Pick<Cycle, 'cycle' | 'phase' | 'end'>): QuinaryReading {
  const state = Number((BigInt(cycle.phase) * BigInt(QUINARY_STATES)) / PHASE_ONE);
  if (state + 1 >= QUINARY_STATES) {
    return { state, nextChange: cycle.end };
  }
  // the first phase of the next state: ceil((state + 1) / 48 of a cycle)
  const phase = (BigInt(state + 1) * PHASE_ONE + BigInt(QUINARY_STATES) - 1n) / BigInt(QUINARY_STATES);
  return { state, nextChange: cat.timeAtPhase(level, cycle.cycle, Number(phase)) ?? cycle.end };
}

/** Glyphs of the Sun's quinary odometer: 48 x 48 = 2304 states of a sync (about 2.5 minutes each). */
export const SUN_QUINARY_DIGITS = 2;

/** The Sun's odometer: its glyph states, coarsest first, and the instant the next state begins. */
export interface QuinaryOdometer {
  digits: number[];
  nextChange: bigint | null;
}

/**
 * The sync's phase as an odometer of `digits` two-stroke quinary glyphs (SPEC 7.3's sync odometer, base 48 in place
 * of the ternary glyphs' 16; requested: `frc_sync_glyph5_odometer`). The state is floor(48^digits x phase), worked in
 * integers from the core's sync phase; the digits are its base-48 digits, coarsest first, as the core's odometers give
 * them; the next state begins at the core's first microsecond of its phase (`cat.timeAtSyncPhase`), the last one at
 * the sync's end.
 * @param sync the core's sync at the instant (`cat.syncAt(t)`)
 */
export function quinarySyncOdometer(cat: Catalogue, sync: Pick<Sync, 'sync' | 'phase' | 'end'>, digits = SUN_QUINARY_DIGITS): QuinaryOdometer {
  const base = BigInt(QUINARY_STATES);
  const states = base ** BigInt(digits);
  const state = (BigInt(sync.phase) * states) / PHASE_ONE;
  const shown: number[] = [];
  for (let k = 0, rest = state; k < digits; k += 1, rest /= base) {
    shown.unshift(Number(rest % base));
  }
  if (state + 1n >= states) {
    return { digits: shown, nextChange: sync.end };
  }
  const phase = ((state + 1n) * PHASE_ONE + states - 1n) / states;
  return { digits: shown, nextChange: cat.timeAtSyncPhase(sync.sync, Number(phase)) ?? sync.end };
}

/**
 * The state a cycle shows from the threshold that ends `quarter` on (the core's Quarter: PEAK 0, NODE 1, VALLEY 2,
 * END 3): 12, 24, 36, 0, as `frc.glyphAtQuarter` gives M, 2M, 3M, 0 for the ternary glyphs.
 */
export function quinaryAtQuarter(quarter: number): number {
  return mod((quarter + 1) * M, QUINARY_STATES);
}

/** State `index` (taken mod 48): its value (-12..12) and whether it carries the dot (the falling branch). */
export function quinaryState(index: number): { index: number; value: number; dotted: boolean } {
  const i = mod(index, QUINARY_STATES);
  if (i <= M) {
    return { index: i, value: i, dotted: false };
  }
  if (i < 3 * M) {
    return { index: i, value: 2 * M - i, dotted: true };
  }
  return { index: i, value: i - 4 * M, dotted: false };
}

/** The balanced quinary digits (-2..2) of `value`, least significant first. */
export function quinaryDigits(value: number): number[] {
  const digits: number[] = [];
  let rest = value;
  for (let k = 0; k < QUINARY_STROKES; k += 1) {
    const digit = mod(rest + 2, BASE) - 2;
    digits.push(digit);
    rest = (rest - digit) / BASE;
  }
  return digits;
}

const n = (value: number) => Number(value.toFixed(4));

/** The stroke of `digit` at the top or bottom end, an SVG path in px (`u` px per unit, the stem's top at y0). */
function endStroke(digit: number, at: 'top' | 'bottom', u: number, x0: number, y0: number): string {
  const { stem, reach, bar, cross } = QUINARY_GEOMETRY;
  const r = reach / 2;
  const convex = Math.abs(digit) === 1;
  const y = at === 'top' ? (convex ? r : 0) : convex ? stem - r : stem;
  if (digit === 0) {
    const across = at === 'top' ? y + cross : y - cross;
    return `M ${n(x0 - bar * u)} ${n(y0 + across * u)} L ${n(x0 + bar * u)} ${n(y0 + across * u)}`;
  }
  const side = digit > 0 ? -1 : 1; // positive arcs on the left
  const outward = at === 'top' ? -1 : 1; // convex bulges away from the glyph: up at the top, down at the bottom
  const bulge = convex ? outward : -outward;
  // SVG's sweep flag 1 turns clockwise on the screen: going right, that bulges up
  const sweep = side > 0 === bulge < 0 ? 1 : 0;
  return `M ${n(x0)} ${n(y0 + y * u)} A ${n(r * u)} ${n(r * u)} 0 0 ${sweep} ${n(x0 + side * reach * u)} ${n(y0 + y * u)}`;
}

/** What is drawn for one state (requested: `frc_glyph5_path`). */
export interface QuinaryOutline {
  /** The stem and the two end strokes as one SVG path, px. */
  stroke: string;
  /** The derivative dot, or null off the falling branch. */
  dot: { x: number; y: number; r: number } | null;
  lineWidth: number;
  value: number;
  dotted: boolean;
}

/**
 * What is drawn for state `index`: the stem and the two end strokes as one SVG path, the dot (or null), the ink width.
 * @param index state 0..47 (taken mod 48)
 * @param place `u` px per design unit; (x, y) the top of the stem in px
 */
export function quinaryOutline(index: number, { u, x = 0, y = 0 }: { u: number; x?: number; y?: number }): QuinaryOutline {
  const state = quinaryState(index);
  const [low, high] = quinaryDigits(state.value) as [number, number];
  const { stem, reach, ink, dotY, dotR } = QUINARY_GEOMETRY;
  const r = reach / 2;
  const top = Math.abs(low) === 1 ? r : 0;
  const bottom = Math.abs(high) === 1 ? stem - r : stem;
  const path = [`M ${n(x)} ${n(y + top * u)} L ${n(x)} ${n(y + bottom * u)}`, endStroke(low, 'top', u, x, y), endStroke(high, 'bottom', u, x, y)];
  return {
    stroke: path.join(' '),
    dot: state.dotted ? { x, y: y + dotY * u, r: dotR * u } : null,
    lineWidth: ink * u,
    value: state.value,
    dotted: state.dotted,
  };
}
