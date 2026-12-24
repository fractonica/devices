// The clock's own moments between the Feed's rows (design feed-f1 F5): where a Helion begins, peaks, crosses its Node and
// lies lowest. Every answer is the temporal core's (@fractonica/time).

import { type Core, DateForm, loadCore, Quarter, Unit } from '@fractonica/time';

/** One moment of the clock: a quarter of a Helion, named after the longest period it belongs to. */
export interface Moment {
  /** Unix seconds. */
  time: number;
  /** The period's symbol, unit name (null for a level between units) and depth (0 is the longest). */
  symbol: string;
  unit: string | null;
  level: number;
  quarter: 'begins' | 'peak' | 'node' | 'valley';
  /** The core's word for the quarter ("Peak"); "" for a beginning, which the core has no word for. */
  word: string;
  /** The Helion that runs from this moment on (its number in its Nuclide and its name). */
  helion: { number: number; name: string };
  stamp: string;
}

export interface FeedClock {
  /**
   * The moments from `fromUs` to `toUs`, oldest first: a Helion's beginning, Peak, Node and Valley. A stretch too long
   * for `max` of them has those of a longer period only.
   */
  moments(fromUs: number, toUs: number, max?: number): Moment[];
}

/** The most moments one answer holds. */
export const MOMENTS_MAX = 200;

const QUARTERS = { [Quarter.PEAK]: 'peak', [Quarter.NODE]: 'node', [Quarter.VALLEY]: 'valley', [Quarter.END]: 'begins' } as const;

export function feedClock(core: Core): FeedClock {
  const { frc, cat } = core;
  const helionLevel = frc.unitLevel(Unit.HELION)!;

  /** The longest period that has a quarter at `t`, and which one. */
  const longestAt = (t: bigint): { level: number; quarter: number } | null => {
    for (let level = 0; level <= helionLevel; level++) {
      const th = cat.nextThreshold(t - 1n, level as Parameters<typeof cat.nextThreshold>[1]);
      if (th.time === t) {
        return { level, quarter: th.name };
      }
    }
    return null;
  };

  const momentAt = (t: bigint): Moment | null => {
    const at = longestAt(t);
    if (!at) {
      return null;
    }
    const level = at.level as Parameters<typeof frc.formatLevelName>[0];
    const unit = frc.unitOfLevel(level);
    const date = cat.dateAt(t);
    return {
      time: Number(t) / 1e6,
      symbol: frc.formatLevelName(level),
      unit: unit === null ? null : frc.formatUnitName(unit),
      level: at.level,
      quarter: QUARTERS[at.quarter as keyof typeof QUARTERS],
      word: at.quarter === Quarter.END ? '' : frc.formatQuarter(at.quarter),
      helion: { number: date.eta, name: frc.formatHelionName(date.eta) },
      stamp: frc.formatDate(date, DateForm.LETTERS, Unit.PREON),
    };
  };

  return {
    moments: (fromUs, toUs, max = MOMENTS_MAX) => {
      const from = BigInt(Math.floor(fromUs));
      if (!(toUs >= fromUs) || !cat.contains(from)) {
        return [];
      }
      for (let level = helionLevel as number; level >= 0; level--) {
        const span = cat.cycleAt(from, level as Parameters<typeof cat.cycleAt>[1]);
        if (level > 0 && span.start !== null && span.end !== null && (4 * (toUs - fromUs)) / Number(span.end - span.start) > max) {
          continue;
        }
        const out: Moment[] = [];
        for (let t = cat.nextThreshold(from - 1n, level as Parameters<typeof cat.nextThreshold>[1]).time; t !== null && Number(t) <= toUs && out.length <= max; ) {
          const m = momentAt(t);
          if (m) {
            out.push(m);
          }
          t = cat.nextThreshold(t, level as Parameters<typeof cat.nextThreshold>[1]).time;
        }
        return out;
      }
      return [];
    },
  };
}

export async function loadFeedClock(): Promise<FeedClock> {
  return feedClock(await loadCore());
}

let clock: Promise<FeedClock> | null = null;
/** The clock, loaded once for the process. */
export const theFeedClock = (): Promise<FeedClock> => (clock ??= loadFeedClock());
