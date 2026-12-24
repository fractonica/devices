// The numbers of a chart: where its lines of measure stand, and how a value is written.

/** As a person writes it: no more digits than it has, and a comma from ten thousand on. */
export const fmt = (n: number): string => Number(n.toPrecision(10)).toLocaleString('en-US', { maximumFractionDigits: 6, useGrouping: Math.abs(n) >= 10_000 });

export interface Axis {
  lo: number;
  hi: number;
  ticks: number[];
}

/**
 * An axis that holds these values, about `want` steps long, each a 1, 2, 2.5 or 5 of its size. `zero`: it has to hold 0
 * (whatever is drawn as a length does). `min` and `max` are kept as they were asked for.
 */
export function axis(values: readonly number[], o: { want?: number; zero?: boolean; min?: number; max?: number } = {}): Axis {
  const { want = 4, zero = false } = o;
  let lo = o.min ?? Math.min(...values, ...(zero ? [0] : []));
  let hi = o.max ?? Math.max(...values, ...(zero ? [0] : []));
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (lo >= hi) {
    const room = Math.abs(lo) * 0.1 || 1;
    if (o.max === undefined) {
      hi = lo + room;
    }
    if (o.min === undefined && !(zero && lo === 0)) {
      lo -= room;
    }
    if (lo >= hi) {
      hi = lo + room;
    }
  }
  const raw = (hi - lo) / want;
  const size = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * size).find((x) => x >= raw * 0.999)!;
  if (o.min === undefined) {
    lo = Math.floor(lo / step + 1e-9) * step;
  }
  if (o.max === undefined) {
    hi = Math.ceil(hi / step - 1e-9) * step;
  }
  const ticks: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) {
    ticks.push(Number((k * step).toPrecision(12)));
  }
  return { lo, hi, ticks };
}
