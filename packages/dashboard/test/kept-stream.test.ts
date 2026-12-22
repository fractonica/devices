// A view's stream (src/api/kept-stream.ts, src/state/kept.ts; design phone-p1 D7, D12): live only while blocks come,
// else why and since when, in words; a page nobody sees lets a picture stream go and takes it up again.

import { describe, expect, it } from 'vitest';

import type { StreamInfo } from '@fractonica/sdk/wire';

import { HIDDEN_MS, KeptStream } from '../src/api/kept-stream.ts';
import type { StreamClientEvent } from '../src/api/stream.ts';
import { blockDelayMs, FIRST_BLOCK_MS, keptWords, lessWords, PaceMeter, STILL_MS, stillAfter, type WordsContext } from '../src/state/kept.ts';
import { ManualTimers } from './fakes.ts';

const INFO: StreamInfo = { stream_id: 7, kind: 'jpeg', format: 'mjpg1', to: 'hub', interval_ms: 0, seconds: 0 };
const PHONE: WordsContext = { phone: true, presence: 'online', of: 'picture' };
const T0 = 1_000_000;

function rig(o: { hidden?: () => boolean } = {}) {
  const timers = new ManualTimers();
  const opened: { event(e: StreamClientEvent): void; block(): void; stopped: boolean; woken: number }[] = [];
  const s = new KeptStream({
    open: (on) => {
      const c = { ...on, stopped: false, woken: 0, stop: () => void (c.stopped = true), wake: () => void c.woken++ };
      opened.push(c);
      return c;
    },
    now: () => T0 + timers.now,
    timers,
    ...o,
  });
  const word = (c: Partial<WordsContext> = {}) => keptWords(s.state, { ...PHONE, ...c }).word;
  /** A stream runs and its blocks come. */
  const live = () => {
    s.start();
    opened.at(-1)!.event({ type: 'welcome', stream: INFO, alias: 'iphone', instance: 'back' });
    opened.at(-1)!.block();
  };
  return { s, timers, opened, word, live };
}

describe('a kept stream', () => {
  it('is live from its first block, and says it is not started before, starting meanwhile', () => {
    const r = rig();
    expect(r.word()).toBe('not started');
    expect(keptWords(r.s.state, PHONE).start).toBe(true);
    let told = 0;
    r.s.subscribe(() => told++);
    r.s.start();
    expect(r.word()).toBe('starting');
    r.opened[0]!.event({ type: 'welcome', stream: INFO, alias: 'iphone', instance: 'back' });
    expect(r.word()).toBe('starting');
    r.opened[0]!.block();
    expect(r.s.state).toMatchObject({ phase: 'live', since: null, lastAt: T0 });
    const before = told;
    r.opened[0]!.block(); // no redraw for each block
    expect(told).toBe(before);
  });

  it('says why nothing comes and since the last block, through every wait, until it goes on', () => {
    const r = rig();
    r.live();
    r.timers.advance(400);
    r.opened[0]!.block();
    r.timers.advance(STILL_MS + 600);
    expect(r.s.state).toMatchObject({ phase: 'still', since: T0 + 400 });
    expect(r.word()).toBe('no picture comes');
    expect(r.word({ of: 'sound' })).toBe('no sound comes');
    expect(r.word({ presence: 'offline' })).toBe('no network');
    const c = r.opened[0]!;
    c.event({ type: 'ended', frame: { t: 'stream.ended', stream_id: 7, reason: 'net_lost', records: 9, dropped: 0 } });
    c.event({ type: 'waiting', reason: 'offline' });
    expect(r.word()).toBe('no network');
    c.event({ type: 'waiting', reason: 'sleep' });
    expect(r.word()).toBe('left the app');
    expect(r.word({ phone: false })).toBe('asleep');
    expect(r.s.state.since).toBe(T0 + 400);
    c.event({ type: 'started', stream: { ...INFO, stream_id: 8 } });
    c.block();
    expect(r.s.state).toMatchObject({ phase: 'live', since: null });
    expect(r.opened).toHaveLength(1); // the hub started it again, not the page
  });

  it('says each reason in words, and offers START only where a start helps', () => {
    const r = rig();
    r.live();
    const c = r.opened[0]!;
    const says = (reason: Extract<StreamClientEvent, { type: 'waiting' }>['reason'], message?: string) => {
      c.event({ type: 'waiting', reason, ...(message ? { message } : {}) });
      const w = keptWords(r.s.state, PHONE);
      return [w.word, w.start];
    };
    expect(says('off')).toEqual(['off on the phone', false]);
    expect(says('busy')).toEqual(['in use on the phone', false]);
    expect(says('again')).toEqual(['starting again', false]);
    expect(says('stopped')).toEqual(['stopped', true]);
    expect(says('refused', 'no size fhd')).toEqual(['not possible', true]);
    expect(keptWords(r.s.state, PHONE).line).toBe('no size fhd');
    expect(r.word({ phone: false })).toBe('not possible');
    r.s.start();
    expect(c.stopped).toBe(true);
    expect(r.opened).toHaveLength(2);
    c.block(); // of the client that was left
    expect(r.s.state.phase).toBe('starting');
  });

  it('says that a stream which began gives nothing', () => {
    const r = rig();
    r.s.start();
    r.opened[0]!.event({ type: 'welcome', stream: INFO, alias: 'iphone', instance: 'back' });
    r.timers.advance(FIRST_BLOCK_MS);
    expect(r.s.state.phase).toBe('starting');
    r.timers.advance(STILL_MS + 1000);
    expect(r.s.state.phase).toBe('still');
  });

  it('waits longer for a slow pace', () => {
    expect(stillAfter({ ...INFO, interval_ms: 10_000 })).toBe(25_000);
    expect(stillAfter(null)).toBe(STILL_MS);
  });

  it('the hub gone: says so, and goes on by itself; a refusal is final until START', () => {
    const r = rig();
    r.live();
    r.opened[0]!.event({ type: 'closed', code: 1006, reason: '', final: false });
    expect(r.word()).toBe('the hub does not answer');
    r.opened[0]!.event({ type: 'welcome', stream: INFO, alias: 'iphone', instance: 'back' });
    r.opened[0]!.block();
    expect(r.word()).toBe('live');
    r.opened[0]!.event({ type: 'error', code: 'NOT_FOUND', message: 'no device iphone' });
    r.opened[0]!.event({ type: 'closed', code: 4400, reason: '', final: true });
    expect(keptWords(r.s.state, PHONE)).toMatchObject({ word: 'not possible', line: 'no device iphone', start: true });
    r.s.start();
    r.opened[1]!.event({ type: 'closed', code: 4401, reason: '', final: true });
    expect(r.word()).toBe('reload this page');
  });

  it('stops here, keeps when the last block came, and no timer runs on', () => {
    const r = rig();
    r.live();
    r.s.stop();
    expect(r.opened[0]!.stopped).toBe(true);
    expect(r.s.state).toMatchObject({ phase: 'off', since: T0 });
    expect(r.word()).toBe('stopped here');
    expect(r.timers.pending()).toEqual([]);
  });

  it('hidden for long: lets the stream go, and takes it up when the page shows', () => {
    let hidden = false;
    const r = rig({ hidden: () => hidden });
    r.live();
    hidden = true;
    const run = (ms: number) => {
      for (let i = 0; i < ms; i += 500) {
        r.opened.at(-1)!.block();
        r.timers.advance(500);
      }
    };
    run(HIDDEN_MS - 5000);
    expect(r.s.state.phase).toBe('live');
    run(10_000);
    expect(r.word()).toBe('paused while hidden');
    expect(r.opened[0]!.stopped).toBe(true);
    hidden = false;
    r.s.look();
    expect(r.opened).toHaveLength(2);
    expect(r.word()).toBe('starting');
  });

  it('hidden for a moment: the newest picture shows at once when it is seen again', () => {
    let hidden = true;
    const r = rig({ hidden: () => hidden });
    r.live();
    r.s.look();
    expect(r.opened[0]!.woken).toBe(0);
    hidden = false;
    r.s.look();
    expect(r.opened[0]!.woken).toBe(1);
  });
});

describe('how a stream runs', () => {
  it('counts pictures a second and what never came', () => {
    const m = new PaceMeter();
    for (let i = 0; i < 60; i++) {
      m.block(i * 40, i < 30 ? i : i + 2, 1, 80 + (i % 3));
    }
    const p = m.get(59 * 40);
    expect(p.perS).toBeCloseTo(25, 5);
    expect(p.lost).toBe(2);
    expect(p.delayMs).toBe(81);
    expect(m.get(60_000).perS).toBeNull(); // nothing came lately
    m.reset();
    m.block(0, 0xfffffff0, 32);
    m.block(20, 16, 32); // the counter went round
    expect(m.get(20).lost).toBe(0);
  });

  it('a picture’s age on the device’s clock, and none that cannot be true', () => {
    const hubMs = 1_800_000_000_000;
    const offset = -(hubMs * 1000) + 5_000_000; // the device booted 5 s ago
    expect(blockDelayMs(4_900_000, hubMs, offset)).toBe(100);
    expect(blockDelayMs(4_900_000, hubMs, null)).toBeNull();
    expect(blockDelayMs(4_900_000, hubMs, offset + 3_000_000_00)).toBeNull();
    const wrapped = -(hubMs * 1000) + 2 ** 32 + 50_000;
    expect(blockDelayMs(2 ** 32 - 50_000, hubMs, wrapped)).toBe(100);
  });

  it('less detail says why', () => {
    expect(lessWords('network', true)).toBe('less detail: slow network');
    expect(lessWords(2, true)).toBe('less detail: the phone is hot');
    expect(lessWords('none', true)).toBeNull();
    expect(lessWords(undefined, false)).toBeNull();
  });
});
