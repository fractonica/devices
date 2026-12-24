// The clock a flow goes by (design flow-f1 D2, D5): when a period's moment comes, whether a period is where a condition
// asks, and the words an entry can be written with. Every answer is the temporal core's (@fractonica/time); the only
// thing made here is the choice of moments: ascent is where a period begins (the core's `end` of the one before) and
// descent is its Node.

import { type MomentName, MOMENTS } from '@fractonica/protocol';
import { type Core, DateForm, loadCore, parseLevel, Quarter, TimeError, toInstant, Unit } from '@fractonica/time';

type Level = Parameters<Core['cat']['cycleAt']>[1];

const QUARTER_OF: Readonly<Record<MomentName, number>> = { ascent: Quarter.END, peak: Quarter.PEAK, descent: Quarter.NODE, valley: Quarter.VALLEY };
const MOMENT_OF = new Map(MOMENTS.map((m) => [QUARTER_OF[m], m]));

/** A length of time as a trigger's offset gives it: so many of a level's spans, or seconds. */
type Offset = { n: number; level: number } | { us: bigint };

/** A schedule read once: its level, its moments, how often, how far off. */
export interface Schedule {
  level: number;
  moments: ReadonlySet<MomentName>;
  every: number;
  offset: Offset | null;
}

/** One moment of a period. */
export interface Occurrence {
  /** When the trigger fires (the moment, moved by the offset), Unix µs. */
  us: number;
  /** The moment itself. */
  momentUs: number;
  moment: MomentName;
  /** The period's index by the core, the one that begins for an ascent. */
  cycle: bigint;
}

export interface FlowClock {
  now(): number;
  schedule(s: { schedule: string; at?: readonly MomentName[]; every?: number; offset?: string }): Schedule;
  /** The first occurrence that fires after `afterUs`; null past the catalogue's end. */
  next(s: Schedule, afterUs: number): Occurrence | null;
  /** An instant of a trigger (`time`), Unix µs. */
  instant(v: number | string): number;
  /** Whether `us` is where the condition asks: between two moments of its period, and in a period of these numbers. */
  within(c: { period: string; from?: MomentName; to?: MomentName; numbers?: readonly number[] }, us: number): boolean;
  /** The period of a level that runs at `us` (at its very first instants: the one that has just ended), Unix µs. */
  period(name: string, us: number): { startUs: number; endUs: number };
  /** The level's unit name, or its symbol. */
  periodName(name: string): string;
  /** The Helion at `us` and the stamp, as an entry can say them. */
  words(us: number): { helion: string; number: number; stamp: string };
  /** What a schedule's moment gives to the blocks after it. */
  about(s: Schedule, o: Occurrence): Record<string, unknown>;
  /** The names a schedule takes, longest first. */
  periods(): string[];
}

/** A run set off by a moment comes a little after it: "the period that has just ended" is looked for this far back. */
const JUST_US = 60_000_000n;

export function flowClock(core: Core, nowUs: () => number = () => Date.now() * 1000): FlowClock {
  const { frc, cat } = core;

  const cycleAt = (t: bigint, level: number) => cat.cycleAt(t, level as Level);
  const spanAt = (t: bigint, level: number): { start: bigint; end: bigint } => {
    const c = cycleAt(t, level);
    if (c.start === null || c.end === null) {
      throw new TimeError('range', `the clock's catalogue does not hold the whole ${levelName(level)}`);
    }
    return { start: c.start, end: c.end };
  };
  const levelName = (level: number): string => {
    const unit = frc.unitOfLevel(level as Level);
    return unit === null ? frc.formatLevelName(level as Level) : frc.formatUnitName(unit);
  };
  const T = (us: number): bigint => BigInt(Math.floor(us));

  function offset(text: string): Offset {
    const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*([\p{L}]+)\s*$/u.exec(text);
    if (!m) {
      throw new TimeError('parse', `offset ${JSON.stringify(text)}: a number and a unit, like "-2 Flavon" or "30 s"`);
    }
    const n = Number(m[1]);
    if (/^s(ec(onds?)?)?$/i.test(m[2])) {
      return { us: BigInt(Math.round(n * 1e6)) };
    }
    if (!Number.isInteger(n)) {
      throw new TimeError('parse', `offset ${JSON.stringify(text)}: a whole number of ${m[2]}`);
    }
    return { n, level: parseLevel(core, m[2]) };
  }

  /** `t` moved by the offset: by so many of the level's own spans, each as long as the clock makes it there. */
  function moved(t: bigint, o: Offset | null): bigint {
    if (!o) {
      return t;
    }
    if ('us' in o) {
      return t + o.us;
    }
    const span = spanAt(o.n < 0 && cat.contains(t - 1n) ? t - 1n : t, o.level);
    return t + BigInt(o.n) * (span.end - span.start);
  }

  function next(s: Schedule, afterUs: number): Occurrence | null {
    const after = T(afterUs);
    let t = after;
    if (!cat.contains(t)) {
      return null;
    }
    if (s.offset) {
      // An offset moves the firing, not the moment: look from the moment whose firing would be now. The spans an offset
      // counts are not all alike, so it is found by trying, and the earlier of the last two tries is taken.
      let before = t;
      for (let n = 0; n < 6; n++) {
        before = t;
        t = after - (moved(t, s.offset) - t);
        if (!cat.contains(t)) {
          return null;
        }
      }
      t = before < t ? before : t;
      t = spanAt(t, s.level).start - 1n;
      if (!cat.contains(t)) {
        return null;
      }
    }
    // Four thresholds a period, and every n-th period: bounded by that many steps, and more for an offset's uneven spans.
    for (let step = 0; step < 4 * (s.every + 2) + 4096; step++) {
      const th = cat.nextThreshold(t, s.level as Level);
      if (th.time === null) {
        return null;
      }
      t = th.time;
      const moment = MOMENT_OF.get(th.name)!;
      if (!s.moments.has(moment)) {
        continue;
      }
      if (moment === 'ascent' && !cat.contains(t)) {
        return null;
      }
      const cycle = moment === 'ascent' ? cycleAt(t, s.level).cycle : cycleAt(t - 1n, s.level).cycle;
      if (BigInt(cycle) % BigInt(s.every) !== 0n) {
        continue;
      }
      const at = moved(t, s.offset);
      if (at > after) {
        return { us: Number(at), momentUs: Number(t), moment, cycle: BigInt(cycle) };
      }
    }
    return null;
  }

  /** The number the clock shows a period by, for the levels that have one in a date; else its index. */
  function numberOf(level: number, t: bigint): number {
    const d = cat.dateAt(t);
    const shown = [d.alpha, d.beta, d.gamma, d.delta, d.epsilon][level];
    const by = new Map<number | null, number>([
      [frc.unitLevel(Unit.HELION), d.eta],
      [frc.unitLevel(Unit.PREON), d.iota],
      [frc.unitLevel(Unit.FLAVON), d.lambda],
      [frc.unitLevel(Unit.BLINK), d.nu],
    ]).get(level);
    return by ?? shown ?? Number(cycleAt(t, level).cycle);
  }

  const words = (us: number) => {
    const d = cat.dateAt(T(us));
    return { helion: frc.formatHelionName(d.eta), number: d.eta, stamp: frc.formatDate(d, DateForm.LETTERS, Unit.PREON) };
  };

  return {
    now: nowUs,
    schedule: (s) => ({
      level: parseLevel(core, s.schedule),
      moments: new Set(s.at ?? ['ascent']),
      every: s.every ?? 1,
      offset: s.offset === undefined ? null : offset(s.offset),
    }),
    next,
    instant: (v) => (typeof v === 'number' ? v * 1e6 : Number(toInstant(core, v).t)),
    within: (c, us) => {
      const t = T(us);
      const level = parseLevel(core, c.period);
      if (!cat.contains(t)) {
        return false;
      }
      if (c.numbers && !c.numbers.includes(numberOf(level, t))) {
        return false;
      }
      if (c.from === undefined || c.to === undefined) {
        return true;
      }
      // Which quarter runs: the threshold it ends at. A quarter is named here by the moment it began with.
      const ends = MOMENT_OF.get(cat.nextThreshold(t, level as Level).name)!;
      const running = (MOMENTS.indexOf(ends) + 3) % 4;
      const from = MOMENTS.indexOf(c.from);
      const length = (MOMENTS.indexOf(c.to) - from + 4) % 4;
      return (running - from + 4) % 4 < length;
    },
    period: (name, us) => {
      const level = parseLevel(core, name);
      let c = spanAt(T(us), level);
      if (T(us) - c.start < JUST_US && cat.contains(c.start - 1n)) {
        c = spanAt(c.start - 1n, level);
      }
      return { startUs: Number(c.start), endUs: Number(c.end) };
    },
    periodName: (name) => levelName(parseLevel(core, name)),
    words,
    about: (s, o) => {
      const t = o.moment === 'ascent' ? o.momentUs : o.momentUs - 1;
      return { period: levelName(s.level), moment: o.moment, number: numberOf(s.level, T(t)), at: o.momentUs / 1e6, ...{ helion: words(o.momentUs).helion, stamp: words(o.momentUs).stamp } };
    },
    periods: () => {
      const out: string[] = [];
      for (let level = 0; level <= frc.unitLevel(Unit.PREON)!; level++) {
        out.push(levelName(level));
      }
      return out;
    },
  };
}

let clock: Promise<FlowClock> | null = null;
export const loadFlowClock = (): Promise<FlowClock> => (clock ??= loadCore().then((core) => flowClock(core)));
