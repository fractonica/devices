// The clock and the timers a node runs on. A page gives its own (a worker's: a browser slows the timers of a page nobody
// looks at, and a device that is late with its heartbeat is a device that is gone); a test gives a clock it turns itself.

export interface Timers {
  /** Milliseconds that only go forward. */
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const hostTimers: Timers = {
  now: () => performance.now(),
  set: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return t;
  },
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};
