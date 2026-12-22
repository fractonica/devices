// What a trace draws (design phone-p1 D8, D12): the last moments of one or more numbers, newest at the right. Pure and
// tested in node (test/trace.test.ts); views/trace.tsx draws it.
//
// The newest value is the right edge, not the time now: when a stream stops, its trace stays as it was, and the view
// dims it and says why. A hole in what came (a lost network, a stream that began again) is a break in the line, never a
// straight line across it.

export interface TracePoint {
  t: number;
  v: number;
}

/** One number's last values in time, at most `max` of them. */
export class TraceBuffer {
  readonly #t: Float64Array;
  readonly #v: Float64Array;
  #next = 0;
  #size = 0;

  constructor(max: number) {
    this.#t = new Float64Array(max);
    this.#v = new Float64Array(max);
  }

  get size(): number {
    return this.#size;
  }

  /** The newest point's time, or null before the first. */
  get last(): number | null {
    return this.#size ? this.#t[(this.#next - 1 + this.#t.length) % this.#t.length]! : null;
  }

  /** `t` in ms, not before the last one's. */
  push(t: number, v: number): void {
    this.#t[this.#next] = t;
    this.#v[this.#next] = v;
    this.#next = (this.#next + 1) % this.#t.length;
    this.#size = Math.min(this.#size + 1, this.#t.length);
  }

  clear(): void {
    this.#next = 0;
    this.#size = 0;
  }

  /** The points from `from` on, oldest first. */
  since(from: number): TracePoint[] {
    const out: TracePoint[] = [];
    const n = this.#t.length;
    for (let i = this.#size; i > 0; i--) {
      const k = (this.#next - i + n) % n;
      if (this.#t[k]! >= from) {
        out.push({ t: this.#t[k]!, v: this.#v[k]! });
      }
    }
    return out;
  }
}

export interface TraceFrame {
  width: number;
  height: number;
  /** ms from the left edge to the right one. */
  spanMs: number;
  /** The values at the bottom and at the top. */
  low: number;
  high: number;
  /** Two points further apart than this are not joined. */
  gapMs: number;
  /** Kept free above and below the line. */
  pad?: number;
}

/** The lines to draw: each a run of [x, y] without a hole in it, newest at the right edge. */
export function traceRuns(points: readonly TracePoint[], f: TraceFrame): [number, number][][] {
  const end = points.at(-1)?.t;
  if (end === undefined) {
    return [];
  }
  const pad = f.pad ?? 2;
  const range = f.high - f.low || 1;
  const runs: [number, number][][] = [];
  let before: number | null = null;
  for (const p of points) {
    if (end - p.t > f.spanMs) {
      continue;
    }
    if (before === null || p.t - before > f.gapMs) {
      runs.push([]);
    }
    before = p.t;
    const share = Math.min(1, Math.max(0, (p.v - f.low) / range));
    runs.at(-1)!.push([f.width - ((end - p.t) / f.spanMs) * f.width, pad + (1 - share) * (f.height - 2 * pad)]);
  }
  return runs;
}

/** Low and high for values whose range nothing says: theirs, with room, never thinner than `least`. */
export function traceRange(points: readonly TracePoint[], least = 0): { low: number; high: number } {
  let low = Infinity;
  let high = -Infinity;
  for (const p of points) {
    low = Math.min(low, p.v);
    high = Math.max(high, p.v);
  }
  if (low > high) {
    return { low: 0, high: 1 };
  }
  const room = Math.max((high - low) * 0.08, (least - (high - low)) / 2, low === high ? Math.abs(low) * 0.05 || 0.5 : 0);
  return { low: low - room, high: high + room };
}
