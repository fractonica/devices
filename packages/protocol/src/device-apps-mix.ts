// What a Mixer shows and when (design device-apps-d2 M1-M6). A program is a list of lines, one an app:
//
//   slide-show 1λ; clock 1μ; quotes 2ι once peak every 3 from 2
//
// app, its time, then in any order: `once` (one time at the start of a phase; else it takes turns with the others for all
// of it), the phases it is in (ascent, peak, descent, valley; none said: all four), `every N` (each N-th Helion of the
// Nuclide; else each), `from K` (the first of them, 1..N).
//
// Reckoned from the moment alone, in Blinks, without the core and without a screen: a page, a test and the APPS page's
// "air time" read the same.

import { blinksOf, formatSpan, type AppSpan, parseSpan } from './device-apps-span.ts';

/** A Helion's quarters: from its start to the peak, to the node, to the valley, to its end. */
export const MIX_PHASES = ['ascent', 'peak', 'descent', 'valley'] as const;
export type MixPhase = (typeof MIX_PHASES)[number];

export interface MixLine {
  app: string;
  for: AppSpan;
  once: boolean;
  phases: MixPhase[];
  every: number;
  from: number;
}
export const MIX_LINES_MAX = 24;
const EVERY_MAX = 77;

/** As Slide Show was when it still had the clock in it. */
export const MIX_DEFAULT = 'slide-show 1λ; clock 1μ';

export function parseProgram(text: string): { lines: MixLine[] } | { problem: string } {
  const lines: MixLine[] = [];
  for (const [i, part] of text.split(/[;\n]/).map((x) => x.trim()).filter(Boolean).entries()) {
    const wrong = (why: string) => ({ problem: `line ${i + 1} (${part}): ${why}` });
    const words = part.split(/[\s,+]+/).filter(Boolean);
    const app = words.shift()!;
    if (!/^[a-z][a-z0-9-]*$/.test(app)) {
      return wrong('begins with the name of an app');
    }
    let span = parseSpan(words[0] ?? '');
    if (span) {
      words.shift();
    } else {
      span = parseSpan(`${words[0] ?? ''}${words[1] ?? ''}`); // "1 Flavon"
      words.splice(0, 2);
    }
    if (!span || span.n < 1) {
      return wrong('after the app comes its time: 5μ, 1λ (Flavon), 2ι (Preon)');
    }
    const line: MixLine = { app, for: span, once: false, phases: [], every: 1, from: 1 };
    while (words.length) {
      const w = words.shift()!.toLowerCase();
      if (w === 'once') {
        line.once = true;
      } else if ((MIX_PHASES as readonly string[]).includes(w)) {
        line.phases.push(w as MixPhase);
      } else if (w === 'every' || w === 'from') {
        const n = Number(words.shift());
        if (!Number.isInteger(n) || n < 1 || n > EVERY_MAX) {
          return wrong(`${w} has a whole number from 1 to ${EVERY_MAX}`);
        }
        line[w] = n;
      } else {
        return wrong(`"${w}" is none of once, every, from, ${MIX_PHASES.join(', ')}`);
      }
    }
    if (line.from > line.every) {
      return wrong(`from is 1 to ${line.every}, as every is ${line.every}`);
    }
    line.phases = MIX_PHASES.filter((p) => !line.phases.length || line.phases.includes(p));
    lines.push(line);
  }
  return lines.length > MIX_LINES_MAX ? { problem: `at most ${MIX_LINES_MAX} lines` } : lines.length ? { lines } : { problem: 'has at least one app' };
}

export const formatProgram = (lines: readonly MixLine[]): string =>
  lines
    .map((l) => [l.app, formatSpan(l.for), l.once && 'once', l.phases.length < 4 && l.phases.join(' '), l.every > 1 && `every ${l.every}`, l.from > 1 && `from ${l.from}`].filter(Boolean).join(' '))
    .join('; ');

export function programProblem(text: string): { value: string } | { problem: string } {
  const p = parseProgram(text);
  return 'problem' in p ? p : { value: formatProgram(p.lines) };
}
export const linesOf = (program: string): MixLine[] => {
  const p = parseProgram(program);
  return 'problem' in p ? [] : p.lines;
};

/** A quarter of a Helion, and a Nuclide's Helions. */
export const PHASE_BLINKS = 58500 / 4;
export const NUCLIDE_HELIONS = 77;

/** The phases of a Nuclide. */
const SLOTS = NUCLIDE_HELIONS * MIX_PHASES.length;

/** One stretch of a phase: `line` is on, from and to in Blinks of the phase; null: nobody has the time. */
export interface MixTurn {
  line: number | null;
  /** The how manieth turn of the line's app this is, ever: one after another without a gap, so what it shows goes on in order. */
  turn: number;
  /** The same, in this phase alone. */
  nth: number;
  from: number;
  to: number;
  /** The other lines of this phase, in the order in which one takes over that has something to show when `line` has not. */
  others: number[];
}

interface Phase {
  once: { i: number; from: number; long: number }[];
  /** Where the round begins, and how long it is; 0: there is none. */
  begins: number;
  round: number;
  loop: { i: number; from: number; long: number }[];
}
/** What a phase of the Nuclide (0..307) is made of. */
function phaseOf(lines: readonly MixLine[], slot: number): Phase {
  const helion = Math.floor(slot / 4);
  const on = lines.map((l, i) => ({ l, i, long: blinksOf(l.for) })).filter(({ l }) => helion % l.every === l.from - 1 && l.phases.includes(MIX_PHASES[slot % 4]!));
  let at = 0;
  const lay = (once: boolean) =>
    on.filter((x) => x.l.once === once).map(({ i, long }) => {
      const from = at;
      at += long;
      return { i, from, long };
    });
  const once = lay(true).filter((x) => x.from < PHASE_BLINKS);
  const begins = Math.min(at, PHASE_BLINKS);
  at = 0;
  const loop = begins < PHASE_BLINKS ? lay(false) : [];
  return { once, begins, round: at, loop };
}
/** So many rounds of a phase reach the place `from` of a round. */
const roundsTo = (p: Phase, from: number, until = PHASE_BLINKS): number => Math.max(0, Math.ceil((until - p.begins - from) / p.round));

/** How many turns an app has in a phase before a Blink of it. */
const turnsOf = (lines: readonly MixLine[], p: Phase, app: string, until = PHASE_BLINKS): number =>
  p.once.filter((x) => lines[x.i]!.app === app && x.from < until).length + p.loop.filter((x) => lines[x.i]!.app === app).reduce((a, x) => a + roundsTo(p, x.from, until), 0);

/** By program and app: its turns before each phase of the Nuclide, and in all of it. */
const counted = new WeakMap<readonly MixLine[], Map<string, number[]>>();
function turnsBefore(lines: readonly MixLine[], app: string): number[] {
  let all = counted.get(lines);
  if (!all) {
    counted.set(lines, (all = new Map()));
  }
  let sums = all.get(app);
  if (!sums) {
    sums = [0];
    for (let slot = 0; slot < SLOTS; slot++) {
      sums.push(sums[slot]! + turnsOf(lines, phaseOf(lines, slot), app));
    }
    all.set(app, sums);
  }
  return sums;
}

/** What is on in a phase of the Nuclide (`slot` 0..307) at a Blink of it; `nuclide`: how many there were before. */
export function mixAt(lines: readonly MixLine[], nuclide: number, slot: number, blink: number): MixTurn {
  const p = phaseOf(lines, slot);
  const cut = (n: number) => Math.min(PHASE_BLINKS, n);
  const found = (i: number, from: number, long: number, others: number[]): MixTurn => {
    const { app } = lines[i]!;
    const sums = turnsBefore(lines, app);
    const nth = turnsOf(lines, p, app, from);
    return { line: i, nth, turn: nuclide * sums[SLOTS]! + sums[slot]! + nth, from, to: cut(from + long), others };
  };
  const loop = p.loop.map((x) => x.i);
  const once = p.once.find((x) => blink < x.from + x.long);
  if (once) {
    return found(once.i, once.from, once.long, [...loop, ...p.once.map((x) => x.i).filter((i) => i !== once.i)]);
  }
  if (!p.loop.length) {
    return { line: null, turn: 0, nth: 0, from: p.begins, to: PHASE_BLINKS, others: [] };
  }
  const start = p.begins + Math.floor((blink - p.begins) / p.round) * p.round;
  const k = p.loop.findIndex((x) => blink < start + x.from + x.long);
  const x = p.loop[k]!;
  return found(x.i, start + x.from, x.long, [...loop.slice(k + 1), ...loop.slice(0, k)]);
}

/** How many Blinks each line has in a whole Nuclide, and how many nobody has. */
export function airTime(lines: readonly MixLine[]): { lines: number[]; nobody: number; of: number } {
  const out = lines.map(() => 0);
  let nobody = 0;
  for (let slot = 0; slot < SLOTS; slot++) {
    const p = phaseOf(lines, slot);
    const give = (i: number, from: number, long: number) => (out[i]! += Math.max(0, Math.min(PHASE_BLINKS, from + long) - from));
    p.once.forEach((x) => give(x.i, x.from, x.long));
    for (const x of p.loop) {
      const n = roundsTo(p, x.from);
      if (n) {
        out[x.i]! += (n - 1) * x.long; // all but the last, which the end of the phase may cut
        give(x.i, p.begins + (n - 1) * p.round + x.from, x.long);
      }
    }
    nobody += p.loop.length ? 0 : PHASE_BLINKS - p.begins;
  }
  return { lines: out, nobody, of: SLOTS * PHASE_BLINKS };
}
