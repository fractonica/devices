// The moments something changes at, or comes at (design device-apps-d3): what Slide Show's and Reader's `period` and every
// app's `wake` are written in.
//
//   helion ascent peak descent valley       all four of each Helion: 308 in a Nuclide
//   helion peak                             77
//   helion peak every 3 from 2              the 2nd, 5th, 8th … Helion's
//   helion valley at 35                     the 35th Helion's
//   preon in nuclide                        each Preon, counted in a Nuclide rather than in a Helion
//
// A unit, its moments, which of them, and the round: the longer unit they are counted in, after which the first comes
// again. The words are those of the flows (flow-spec.ts MOMENTS): ascent is where a unit begins, descent its Node.
// Counted from 1, as a photo's number is: the 1st Helion is the one a clock shows as 0η.
//
// Reckoned in Blinks from the first of all, of which every unit up to the Delta is a whole number, without the core: the
// page, the hub and the APPS pages read the same (packages/device-page/test/apps-marks.test.ts holds it to the core).

import { type AppSpan, blinksOf, formatSpan, parseSpan } from './device-apps-span.ts';

export const MARK_MOMENTS = ['ascent', 'peak', 'descent', 'valley'] as const;
export type MarkMoment = (typeof MARK_MOMENTS)[number];

/** `quarters`: its peak, Node and valley lie on a whole Blink; a shorter one has only its beginning. */
export const MARK_UNITS = [
  { unit: 'nuclide', letter: 'ε', title: 'Nuclide', blinks: 4_504_500, quarters: true, round: 'delta' },
  { unit: 'sub-nuclide', letter: 'ζ', title: 'sub-Nuclide', blinks: 643_500, quarters: true, round: 'nuclide' },
  { unit: 'helion', letter: 'η', title: 'Helion', blinks: 58_500, quarters: true, round: 'nuclide' },
  { unit: 'sub-helion', letter: 'θ', title: 'sub-Helion', blinks: 6500, quarters: true, round: 'helion' },
  { unit: 'preon', letter: 'ι', title: 'Preon', blinks: 1625, quarters: false, round: 'helion' },
  { unit: 'sub-preon', letter: 'κ', title: 'sub-Preon', blinks: 325, quarters: false, round: 'helion' },
  { unit: 'flavon', letter: 'λ', title: 'Flavon', blinks: 65, quarters: false, round: 'helion' },
] as const;
export type MarkUnit = (typeof MARK_UNITS)[number]['unit'];

export const MARK_ROUNDS = [
  { round: 'helion', letter: 'η', title: 'Helion', blinks: 58_500 },
  { round: 'nuclide', letter: 'ε', title: 'Nuclide', blinks: 4_504_500 },
  { round: 'delta', letter: 'δ', title: 'Delta', blinks: 58_558_500 },
] as const;
export type MarkRound = (typeof MARK_ROUNDS)[number]['round'];

export interface Marks {
  unit: MarkUnit;
  moments: MarkMoment[];
  /** Each N-th of the round, the first of them; 1 and 1: each. */
  every: number;
  from: number;
  /** These alone, counted from 1; none: as `every` says. */
  at: number[];
  round: MarkRound;
}

/** So many in a round are enough: a photo's number has four digits. */
export const MARKS_MAX = 9999;
/** Each phase of each Helion. */
export const PERIOD_DEFAULT = 'helion ascent peak descent valley';

export const markUnit = (unit: MarkUnit) => MARK_UNITS.find((u) => u.unit === unit)!;
const roundOf = (round: MarkRound) => MARK_ROUNDS.find((r) => r.round === round)!;
/** How many of its unit a round has. */
export const unitsIn = (unit: MarkUnit, round: MarkRound): number => roundOf(round).blinks / markUnit(unit).blinks;
/** The rounds a unit can be counted in. */
export const roundsFor = (unit: MarkUnit) => MARK_ROUNDS.filter((r) => r.blinks > markUnit(unit).blinks);

/** How many chosen units there are among the first `n` of a round. */
const chosenIn = (m: Marks, n: number): number => (m.at.length ? m.at.filter((a) => a <= n).length : Math.max(0, Math.ceil((n - m.from + 1) / m.every)));
/** The k-th chosen unit of a round, both from 0. */
const chosen = (m: Marks, k: number): number => (m.at.length ? m.at[k]! - 1 : m.from - 1 + k * m.every);

/** How many there are in a round: the photos a Slide Show needs. */
export const markCount = (m: Marks): number => chosenIn(m, unitsIn(m.unit, m.round)) * m.moments.length;

/** Where in its round the n-th begins, in Blinks. */
function placeOf(m: Marks, n: number): number {
  const { blinks } = markUnit(m.unit);
  return chosen(m, Math.floor(n / m.moments.length)) * blinks + (MARK_MOMENTS.indexOf(m.moments[n % m.moments.length]!) * blinks) / 4;
}
/** The n-th of a round, from 0, in words' parts: which unit (from 1), which moment. */
export const markName = (m: Marks, n: number): { number: number; moment: MarkMoment } => ({ number: chosen(m, Math.floor(n / m.moments.length)) + 1, moment: m.moments[n % m.moments.length]! });

export interface MarkNow {
  /** Which of its round, from 0. */
  n: number;
  /** Which round, from the first of all. Before a round's first one it is still the last of the round before. */
  round: number;
  /** From its own Blink to the next one's. */
  from: number;
  to: number;
}

/** The last of them that has come at a Blink. */
export function markAt(m: Marks, blink: number): MarkNow {
  const long = roundOf(m.round).blinks;
  const { blinks } = markUnit(m.unit);
  const round = Math.floor(blink / long);
  const pos = blink - round * long;
  const u = Math.floor(pos / blinks);
  const count = markCount(m);
  const before = chosenIn(m, u);
  const here = chosenIn(m, u + 1) > before ? m.moments.filter((x) => (MARK_MOMENTS.indexOf(x) * blinks) / 4 <= pos - u * blinks).length : 0;
  const passed = before * m.moments.length + here;
  const start = round * long;
  return passed
    ? { n: passed - 1, round, from: start + placeOf(m, passed - 1), to: passed < count ? start + placeOf(m, passed) : start + long + placeOf(m, 0) }
    : { n: count - 1, round: round - 1, from: start - long + placeOf(m, count - 1), to: start + placeOf(m, 0) };
}

// ---- as it is written ----

const SAME: Readonly<Record<string, MarkMoment>> = { start: 'ascent', begin: 'ascent', node: 'descent' };

function readMarks(text: string): (Marks & { rest: string[] }) | string {
  const words = text.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
  const first = (words.shift() ?? '').replace(/^each$|^every$/, '') || (words.shift() ?? '');
  const unit = MARK_UNITS.find((u) => u.unit === first || `${u.unit}s` === first || u.letter === first || u.unit.replace('-', '') === first);
  if (!unit) {
    return `begins with a unit: ${MARK_UNITS.map((u) => u.unit).join(', ')}`;
  }
  const m: Marks & { rest: string[] } = { unit: unit.unit, moments: [], every: 1, from: 1, at: [], round: unit.round, rest: [] };
  const seen = new Set<MarkMoment>();
  while (words.length) {
    const w = words.shift()!;
    const moment = SAME[w] ?? MARK_MOMENTS.find((x) => x === w || `${x}s` === w);
    if (moment) {
      seen.add(moment);
    } else if (w === 'every' || w === 'from') {
      m[w] = Number(words.shift());
    } else if (w === 'at') {
      while (/^\d+$/.test(words[0] ?? '')) {
        m.at.push(Number(words.shift()));
      }
      if (!m.at.length) {
        return 'after "at" come numbers: at 35';
      }
    } else if (w === 'in') {
      const to = words.shift() ?? '';
      const round = MARK_ROUNDS.find((r) => r.round === to || r.letter === to);
      if (!round || round.blinks <= unit.blinks) {
        return `after "in" comes ${roundsFor(unit.unit).map((r) => r.round).join(' or ')}`;
      }
      m.round = round.round;
    } else if (w === 'for') {
      m.rest = [w, ...words.splice(0)];
    } else {
      return `"${w}" is none of ${MARK_MOMENTS.join(', ')}, every, from, at, in`;
    }
  }
  m.moments = seen.size ? MARK_MOMENTS.filter((x) => seen.has(x)) : ['ascent'];
  if (!unit.quarters && m.moments.some((x) => x !== 'ascent')) {
    return `a ${unit.title} has no ${m.moments.find((x) => x !== 'ascent')} here: it is too short`;
  }
  const units = unitsIn(m.unit, m.round);
  const whole = (n: number, most: number) => Number.isInteger(n) && n >= 1 && n <= most;
  if (m.at.length && (m.every !== 1 || m.from !== 1)) {
    return 'has either "at" or "every"';
  }
  if (!whole(m.every, units) || m.at.some((n) => !whole(n, units))) {
    return `a ${roundOf(m.round).title} has ${units} of them: a number is 1 to ${units}`;
  }
  if (!whole(m.from, m.every)) {
    return `from is 1 to ${m.every}, as every is ${m.every}`;
  }
  m.at = [...new Set(m.at)].sort((a, b) => a - b);
  return m;
}

export function parseMarks(text: string): { marks: Marks } | { problem: string } {
  const r = readMarks(text);
  if (typeof r === 'string') {
    return { problem: r };
  }
  const { rest, ...marks } = r;
  if (rest.length) {
    return { problem: '"for" has no place here' };
  }
  const n = markCount(marks);
  return n > MARKS_MAX ? { problem: `that is ${n} in a ${roundOf(marks.round).title}: at most ${MARKS_MAX}` } : { marks };
}
export const formatMarks = (m: Marks): string =>
  [
    m.unit,
    markUnit(m.unit).quarters && m.moments.join(' '),
    m.at.length ? `at ${m.at.join(' ')}` : m.every > 1 && `every ${m.every}`,
    !m.at.length && m.from > 1 && `from ${m.from}`,
    m.round !== markUnit(m.unit).round && `in ${m.round}`,
  ]
    .filter(Boolean)
    .join(' ');

const read = new Map<string, Marks>();
/** Of a text the hub has checked; of any other, and of none, each phase of each Helion. */
export function marksOf(text: string | undefined): Marks {
  const t = text || PERIOD_DEFAULT;
  let m = read.get(t);
  if (!m) {
    const p = parseMarks(t);
    m = 'marks' in p ? p.marks : marksOf(PERIOD_DEFAULT);
    read.set(t, m);
  }
  return m;
}

// ---- waking ----

/** `helion peak for 5λ`; without `for` it stays until somebody puts it away. */
export interface WakeLine extends Marks {
  for: AppSpan | null;
}
export const WAKE_LINES_MAX = 24;

export function parseWake(text: string): { lines: WakeLine[] } | { problem: string } {
  const lines: WakeLine[] = [];
  for (const [i, part] of text.split(/[;\n]/).map((x) => x.trim()).filter(Boolean).entries()) {
    const r = readMarks(part);
    if (typeof r === 'string') {
      return { problem: `line ${i + 1} (${part}): ${r}` };
    }
    const { rest, ...marks } = r;
    const span = rest.length ? parseSpan(rest.slice(1).join('')) : null;
    if (rest.length && (!span || span.n < 1)) {
      return { problem: `line ${i + 1} (${part}): after "for" comes a time: 5λ (Flavons), 1ι (Preon)` };
    }
    lines.push({ ...marks, for: span });
  }
  return lines.length > WAKE_LINES_MAX ? { problem: `at most ${WAKE_LINES_MAX} lines` } : { lines };
}
export const formatWake = (lines: readonly WakeLine[]): string => lines.map((l) => `${formatMarks(l)}${l.for ? ` for ${formatSpan(l.for)}` : ''}`).join('; ');
export function wakeProblem(text: string): { value: string } | { problem: string } {
  const p = parseWake(text);
  return 'problem' in p ? p : { value: formatWake(p.lines) };
}
export const wakesOf = (text: string | undefined): WakeLine[] => {
  const p = parseWake(text ?? '');
  return 'problem' in p ? [] : p.lines;
};

/** One that stays until it is put away still comes this long after its moment, if the device was not there. */
const LATE_BLINKS = 1625;

export interface Waking {
  /** The Blink it came at. */
  mark: number;
  /** The Blink it goes at; null: when somebody puts it away. */
  until: number | null;
}
/** What should be in front at a Blink, of the moments after `since`; the latest, and of two at once the one that stays longer. */
export function wakingAt(lines: readonly WakeLine[], blink: number, since: number): Waking | null {
  let best: Waking | null = null;
  for (const l of lines) {
    const { from } = markAt(l, blink);
    const until = l.for ? from + blinksOf(l.for) : null;
    const over = until ?? from + LATE_BLINKS;
    if (from > since && blink < over && (!best || from > best.mark || (from === best.mark && (until ?? Infinity) > (best.until ?? Infinity)))) {
      best = { mark: from, until };
    }
  }
  return best;
}
/** The Blink of the next moment; null: there is none. */
export const nextWake = (lines: readonly WakeLine[], blink: number): number | null => (lines.length ? Math.min(...lines.map((l) => markAt(l, blink).to)) : null);
