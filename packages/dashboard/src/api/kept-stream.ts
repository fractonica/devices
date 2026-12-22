// One view's stream, for as long as the view is open (design phone-p1 D7, D12): it opens the client (api/stream.ts) with
// `keep`, watches whether blocks still come, and holds what the view says of it (state/kept.ts). DOM-free, tested in
// node (test/kept-stream.test.ts); a React view reads it through subscribe() and state (views/use-kept.ts).
//
// A page nobody sees lets a picture stream go after HIDDEN_MS (the phone's battery and Wi-Fi are not free) and takes it
// up again when it shows; sound goes on, since it is heard, not seen.

import { FIRST_BLOCK_MS, type Kept, KEPT_OFF, type KeptAction, keptReducer, stillAfter } from '../state/kept.ts';
import type { StreamClientEvent } from './stream.ts';
import type { Timers } from './ws.ts';

export const HIDDEN_MS = 60_000;
const TICK_MS = 500;

/** The client a view opened. */
export interface OpenClient {
  stop(): void;
  /** The page is seen again (StreamClient.wake). */
  wake?(): void;
}

export interface KeptStreamOptions {
  /** Opens the client: its events go to `on.event`, every block it hands over calls `on.block`. */
  open(on: { event(e: StreamClientEvent): void; block(): void }): OpenClient;
  /** Whether nobody sees the page now. Absent: a stream that does not care (sound). */
  hidden?: () => boolean;
  now?: () => number;
  timers?: Timers;
}

export class KeptStream {
  readonly #o: KeptStreamOptions;
  readonly #now: () => number;
  readonly #timers: Timers;
  readonly #listeners = new Set<() => void>();
  #state: Kept = KEPT_OFF;
  #client: OpenClient | null = null;
  #lastAt: number | null = null;
  /** When the stream that runs began. */
  #beganAt: number | null = null;
  #hiddenAt: number | null = null;
  #tick: unknown = null;

  constructor(o: KeptStreamOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
    this.#timers = o.timers ?? { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: (h) => globalThis.clearTimeout(h as number) };
  }

  get state(): Kept {
    return this.#state;
  }

  readonly subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };

  /** Asks for the stream; again when one was stopped or refused. */
  readonly start = (): void => {
    this.#shut();
    this.#hiddenAt = null;
    this.#do({ t: 'open' });
    let mine: OpenClient | null = null;
    let early = true; // the client may tell something before open() has returned it
    const current = () => early || this.#client === mine;
    mine = this.#o.open({ event: (e) => current() && this.#event(e), block: () => current() && this.#block() });
    early = false;
    if (this.#state.phase !== 'refused') {
      this.#client = mine;
    }
    this.#arm();
  };

  /** Lets it go, until start(). */
  readonly stop = (): void => {
    this.#shut();
    this.#disarm();
    if (this.#state.phase !== 'off') {
      this.#do({ t: 'stop' });
    }
  };

  /** The page may have shown or hidden itself (a visibilitychange; the tick looks by itself too). */
  readonly look = (): void => {
    const hidden = this.#o.hidden?.() ?? false;
    if (!hidden) {
      this.#hiddenAt = null;
      if (this.#state.phase === 'paused') {
        this.start();
      } else {
        this.#client?.wake?.();
      }
      return;
    }
    this.#hiddenAt ??= this.#now();
    if (this.#client && this.#now() - this.#hiddenAt >= HIDDEN_MS) {
      this.#shut();
      this.#do({ t: 'pause' });
    }
  };

  #do(a: { t: 'open' | 'block' | 'still' | 'stop' | 'pause' } | { t: 'event'; e: StreamClientEvent }): void {
    const next = keptReducer(this.#state, { ...a, at: this.#now(), lastAt: this.#lastAt } as KeptAction);
    if (next !== this.#state) {
      this.#state = next;
      for (const l of [...this.#listeners]) {
        l();
      }
    }
  }

  #event(e: StreamClientEvent): void {
    if (e.type === 'started' || (e.type === 'welcome' && e.stream)) {
      this.#beganAt = this.#now();
    }
    if (e.type !== 'skipped' && e.type !== 'connecting') {
      this.#do({ t: 'event', e });
    }
    if (e.type === 'closed' && e.final) {
      this.#client = null;
    }
  }

  #block(): void {
    this.#lastAt = this.#now();
    if (this.#state.phase !== 'live') {
      this.#do({ t: 'block' });
    }
  }

  #look(): void {
    const { phase, stream } = this.#state;
    const quiet = (since: number | null, ms: number) => since !== null && this.#now() - since > ms;
    if ((phase === 'live' && quiet(this.#lastAt, stillAfter(stream))) || (phase === 'starting' && stream && quiet(this.#beganAt, FIRST_BLOCK_MS + stillAfter(stream)))) {
      this.#do({ t: 'still' });
    }
    if (this.#o.hidden) {
      this.look();
    }
  }

  #arm(): void {
    this.#tick ??= this.#timers.setTimeout(() => {
      this.#tick = null;
      this.#look();
      this.#arm();
    }, TICK_MS);
  }

  #disarm(): void {
    if (this.#tick !== null) {
      this.#timers.clearTimeout(this.#tick);
      this.#tick = null;
    }
  }

  #shut(): void {
    const c = this.#client;
    this.#client = null;
    this.#beganAt = null;
    c?.stop();
  }
}
