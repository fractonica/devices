// The node's timers (packages/node Timers) in a worker (ticker.worker.ts); the page's own where there is no worker.

import { hostTimers, type Timers } from '@fractonica/node';

import Ticker from './ticker.worker.ts?worker';

export function workerTimers(): Timers {
  let worker: Worker;
  try {
    worker = new Ticker();
  } catch {
    return hostTimers;
  }
  const waiting = new Map<number, () => void>();
  let last = 0;
  worker.addEventListener('message', (e: MessageEvent<number>) => {
    const fn = waiting.get(e.data);
    waiting.delete(e.data);
    fn?.();
  });
  return {
    now: () => performance.now(),
    set(fn, ms) {
      const id = ++last;
      waiting.set(id, fn);
      worker.postMessage({ id, ms: Math.max(0, ms) });
      return id;
    },
    clear(id) {
      if (typeof id === 'number' && waiting.delete(id)) {
        worker.postMessage({ id, ms: null });
      }
    },
  };
}
