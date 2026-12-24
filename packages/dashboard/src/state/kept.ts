// A view's stream (design phone-p1 D7, D12): one kept `/app/stream` subscription as what a person needs to know of it.
// Pure and tested in node (test/kept.test.ts); api/kept-stream.ts feeds it, views/frame.tsx says it.
//
// The rule it keeps: a view never lies and never goes blank. `live` only while blocks arrive. The moment they do not
// (STILL_MS without one: the hub notices a lost network only seconds later), the last picture or trace is dimmed and the
// view says why and since when: the time of the last block, kept through every wait until the next one.

import type { StreamInfo, StreamWaitReason } from '@fractonica/sdk/wire';

import type { StreamClientEvent } from '../api/stream.ts';

export type KeptPhase =
  /** Not asked for, or stopped here. */
  | 'off'
  /** The socket opens, or the stream was asked for and no block came yet. */
  | 'starting'
  | 'live'
  /** A stream runs, but no block came for a while. */
  | 'still'
  /** No stream runs; the hub starts it when it can (`wait`). */
  | 'waiting'
  /** The hub does not answer; the page tries again by itself. */
  | 'lost'
  /** Nobody has seen the page for a while, so it let the stream go; it goes on when the page shows again. */
  | 'paused'
  /** Final: the hub refuses this page or this instrument (`code`, `message`). */
  | 'refused';

export interface Kept {
  phase: KeptPhase;
  stream: StreamInfo | null;
  wait: { reason: StreamWaitReason; message: string | null } | null;
  /** Date.now() of the last block; null before the first. */
  lastAt: number | null;
  /** Since when it is not live: the last block, or when it was asked for. */
  since: number | null;
  /** The close code of a refusal, or its error's code. */
  code: string | null;
  message: string | null;
}

export const KEPT_OFF: Kept = { phase: 'off', stream: null, wait: null, lastAt: null, since: null, code: null, message: null };

/** Each says when it happened (`at`) and when the last block came (`lastAt`), Date.now() ms. */
export type KeptAction = { at: number; lastAt: number | null } & (
  | { t: 'open' }
  /** What the client told (api/stream.ts). */
  | { t: 'event'; e: StreamClientEvent }
  /** A block came (sent for a stream's first, and for the first after `still`: not for each). */
  | { t: 'block' }
  /** A stream runs, and none came for a while. */
  | { t: 'still' }
  /** Closed here: by the person, or because nobody sees the page. */
  | { t: 'stop' }
  | { t: 'pause' }
);

/** A stream is still after this long without a block; one paced slower than that after two and a half of its intervals (a sensor's rate says them). */
export const STILL_MS = 1500;
export function stillAfter(stream: StreamInfo | null): number {
  return Math.max(STILL_MS, (stream?.interval_ms ?? (stream?.rate_hz ? 1000 / stream.rate_hz : 0)) * 2.5);
}

/** How long a stream that began may take to its first block (a camera wakes up) before the view says none comes. */
export const FIRST_BLOCK_MS = 5000;

export function keptReducer(s: Kept, a: KeptAction): Kept {
  // since when it is not live: the last block's time, and it stays through every wait after it
  const since = s.phase === 'live' ? (a.lastAt ?? a.at) : (s.since ?? a.lastAt ?? a.at);
  const now = { ...s, lastAt: a.lastAt, since };
  switch (a.t) {
    case 'open':
      return { ...now, phase: 'starting', stream: null, wait: null, code: null, message: null };
    case 'block':
      return { ...s, phase: 'live', wait: null, lastAt: a.lastAt, since: null, code: null, message: null };
    case 'still':
      return s.phase === 'live' || (s.phase === 'starting' && s.stream) ? { ...now, phase: 'still' } : s;
    case 'stop':
      return { ...KEPT_OFF, lastAt: a.lastAt, since };
    case 'pause':
      return { ...KEPT_OFF, phase: 'paused', lastAt: a.lastAt, since };
    case 'event':
      return s.phase === 'off' || s.phase === 'paused' ? s : event(s, a.e, now);
  }
}

/** `now` is the state with its times as of the event. */
function event(s: Kept, e: StreamClientEvent, now: Kept): Kept {
  switch (e.type) {
    case 'welcome':
      // without a stream the hub says next what it waits for
      return { ...now, phase: 'starting', stream: e.stream, wait: null, code: null, message: null };
    case 'started':
      return { ...now, phase: 'starting', stream: e.stream, wait: null };
    case 'ended':
      // what follows comes with `waiting`; a stream that never ran says why
      return { ...now, phase: 'starting', stream: null, code: e.frame.code ?? null, message: e.frame.message ?? null };
    case 'waiting':
      return { ...now, phase: 'waiting', stream: null, wait: { reason: e.reason, message: e.message ?? s.message } };
    case 'error':
      return { ...s, code: e.code, message: e.message };
    case 'closed':
      return e.final ? { ...now, phase: 'refused', stream: null, wait: null, code: s.code ?? String(e.code) } : { ...now, phase: 'lost', stream: null, wait: null };
    default:
      return s;
  }
}

// ---- the words ----

export type KeptBead = 'online' | 'waiting' | 'offline' | 'fault' | 'idle';

export interface KeptWords {
  /** The caps word: LIVE, LEFT THE APP… */
  word: string;
  /** A sentence under it, when the word does not say enough. */
  line: string | null;
  bead: KeptBead;
  /** "since …" makes sense after the word. */
  since: boolean;
  /** A START here may help (it was stopped, refused, or not asked for). */
  start: boolean;
}

export interface WordsContext {
  /** The device is an app on a phone (the registry's tag `app`), not a board. */
  phone: boolean;
  /** The device's presence as the page may say it (shell/link.ts). */
  presence: string | null | undefined;
  /** What the stream carries. */
  of: 'picture' | 'sound' | 'readings';
}

const away = (p: string | null | undefined) => p === 'offline' || p === 'unknown';

/** What the view says of its stream; pure mode's words (no Earth unit in them). */
export function keptWords(k: Kept, c: WordsContext): KeptWords {
  const w = (word: string, bead: KeptBead, o: Partial<KeptWords> = {}): KeptWords => ({ word, bead, line: null, since: true, start: false, ...o });
  const here = c.phone ? 'on the phone' : 'on the board';
  switch (k.phase) {
    case 'off':
      return w(k.lastAt === null ? 'not started' : 'stopped here', 'idle', { since: k.lastAt !== null, start: true });
    case 'live':
      return w('live', 'online', { since: false });
    case 'starting':
      return w('starting', 'waiting', { since: k.lastAt !== null });
    case 'still':
      return away(c.presence) ? w('no network', 'offline') : w(c.of === 'readings' ? 'no readings come' : `no ${c.of} comes`, 'waiting');
    case 'lost':
      return w('the hub does not answer', 'offline');
    case 'paused':
      return w('paused while hidden', 'waiting');
    case 'refused':
      return refused(k, w);
    case 'waiting':
      break;
  }
  const message = k.wait?.message ?? null;
  switch (k.wait?.reason) {
    case 'sleep':
      return w(c.phone ? 'left the app' : 'asleep', 'offline');
    case 'offline':
      return w(c.phone ? 'no network' : 'offline', 'offline');
    case 'off':
      return w(`off ${here}`, 'idle', { line: c.phone ? 'Its switch in the app is off.' : null });
    case 'busy':
      return w(c.phone ? 'in use on the phone' : 'busy', 'waiting', { line: c.phone ? null : message });
    case 'stopped':
      return w('stopped', 'idle', { start: true });
    case 'refused':
      return w('not possible', 'fault', { line: message, start: true });
    default:
      return w('starting again', 'waiting', { line: message });
  }
}

function refused(k: Kept, w: (word: string, bead: KeptBead, o?: Partial<KeptWords>) => KeptWords): KeptWords {
  switch (k.code) {
    case '4401':
      return w('reload this page', 'fault', { line: 'The hub’s stream key changed.' });
    case '4409':
      return w('reload this page', 'fault', { line: 'It is older than the hub.' });
    default:
      return w('not possible', 'fault', { line: k.message, start: true });
  }
}

/** The device sends less than was asked (property `less` of fr.camera 1.1): why, or null. */
export function lessWords(less: unknown, phone: boolean): string | null {
  return less === 'network' || less === 1 ? 'less detail: slow network' : less === 'heat' || less === 2 ? `less detail: the ${phone ? 'phone' : 'board'} is hot` : null;
}

// ---- how it runs (Earth mode's line) ----

/** What was counted over the last moments of a stream. */
export interface Pace {
  /** Blocks a second (pictures), or null before there is a rate. */
  perS: number | null;
  /** ms from the device's capture to here, or null when the clocks cannot say. */
  delayMs: number | null;
  /** Blocks (or samples) of this stream that never came here: dropped on the device, or by the hub for this page. */
  lost: number;
}

const PACE_WINDOW_MS = 3000;
const U32 = 2 ** 32;

/** Counts one stream's blocks. */
export class PaceMeter {
  #times: number[] = [];
  #delays: number[] = [];
  #next: number | null = null;
  #lost = 0;

  /** A new stream: what was counted belongs to the last one. */
  reset(): void {
    this.#times = [];
    this.#delays = [];
    this.#next = null;
    this.#lost = 0;
  }

  /**
   * One block at `now` (ms): `index` its number (a picture's, or a sound block's first sample), `span` how many of them
   * it holds; `delayMs` how old it was, when known. A block's own gap covers what the hub skipped for this page too.
   */
  block(now: number, index: number, span = 1, delayMs: number | null = null): void {
    if (this.#next !== null) {
      const gap = (index - this.#next) >>> 0;
      this.#lost += gap < U32 / 2 ? gap : 0;
    }
    this.#next = (index + span) >>> 0;
    this.#times.push(now);
    if (delayMs !== null) {
      this.#delays.push(delayMs);
    }
    while (this.#times.length && now - this.#times[0]! > PACE_WINDOW_MS) {
      this.#times.shift();
    }
    if (this.#delays.length > 60) {
      this.#delays.shift();
    }
  }

  get(now: number): Pace {
    const t = this.#times.filter((x) => now - x <= PACE_WINDOW_MS);
    const ms = t.length > 1 ? t.at(-1)! - t[0]! : 0;
    const d = [...this.#delays].sort((a, b) => a - b);
    return { perS: ms > 0 ? ((t.length - 1) * 1000) / ms : null, delayMs: d.length ? d[d.length >> 1]! : null, lost: this.#lost };
  }
}

/**
 * How old a picture is on arrival: the hub's µs now, put on the device's clock (`offsetUs`: device µs − hub µs, the
 * router's), less the block's own µs; both wrap at 2^32. Null when the answer cannot be true (another hub holds the
 * device, whose clock this page does not know).
 */
export function blockDelayMs(tUs: number, hubMs: number, offsetUs: number | null | undefined): number | null {
  if (offsetUs === null || offsetUs === undefined || !Number.isFinite(offsetUs)) {
    return null;
  }
  const node = BigInt.asUintN(32, BigInt(Math.round(hubMs * 1000)) + BigInt(Math.round(offsetUs)));
  const d = Number(BigInt.asIntN(32, node - BigInt(tUs >>> 0))) / 1000;
  return d > -50 && d < 60_000 ? Math.max(0, d) : null;
}
