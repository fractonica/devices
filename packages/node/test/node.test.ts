// @fractonica/node without a hub (design web-device-w1 D6): the link a page pairs by, its made-up id, and `watch`, a
// board's stream on a screen: what it asks for, what it says while nothing comes, when it tries again and when it stops.
// With a hub: packages/hub/test/web-w1.test.ts; in a browser: tools/device-page-check.ts.

import { describe, expect, it } from 'vitest';

import { type InstrumentPort, type OutStream, Refused } from '../src/instrument.ts';
import { microphone, type MicrophoneRun } from '../src/instruments/microphone.ts';
import { screen, type Show } from '../src/instruments/screen.ts';
import { madeUpId, parsePairLink } from '../src/node.ts';
import { watch } from '../src/watch.ts';

describe('the link', () => {
  it('is a page\'s own address, the app\'s link, or the code alone', () => {
    expect(parsePairLink('http://hub.local:7424/device#code=K7QF-2M9X')).toEqual({ hub: 'http://hub.local:7424', code: 'K7QF-2M9X' });
    expect(parsePairLink('http://192.0.2.7:7424/device#code=K7QF-2M9X&name=Kitchen%20wall')).toEqual({ hub: 'http://192.0.2.7:7424', code: 'K7QF-2M9X', name: 'Kitchen wall' });
    expect(parsePairLink('fractonica://pair?hub=http%3A%2F%2F192.0.2.7%3A7424&code=K7QF-2M9X')).toEqual({ hub: 'http://192.0.2.7:7424', code: 'K7QF-2M9X' });
    expect(parsePairLink(' k7qf 2m9x ')).toEqual({ code: 'k7qf 2m9x' });
    // A page that goes on over https brings who it is; nobody else's word for that is taken.
    expect(parsePairLink('https://hub.local:7425/device#code=K7QF-2M9X&id=02ab12cd34ef')).toEqual({ hub: 'https://hub.local:7425', code: 'K7QF-2M9X', id: '02ab12cd34ef' });
    expect(parsePairLink('https://hub.local:7425/device#code=K7QF-2M9X&id=1cdbd40002c4')).toEqual({ hub: 'https://hub.local:7425', code: 'K7QF-2M9X' });
  });

  it('an id made up here is never a board\'s', () => {
    const ids = Array.from({ length: 50 }, madeUpId);
    expect(new Set(ids).size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{12}$/);
      expect(parseInt(id.slice(0, 2), 16) & 3).toBe(2); // locally administered, and one device
    }
  });
});

/** A socket the test speaks for, and a clock it turns by hand. */
function rig() {
  const sockets: (EventTarget & { sent: string[]; closed: boolean; hello: unknown; send(t: string): void; close(): void })[] = [];
  const later: { ms: number; run: () => void; off: boolean }[] = [];
  const said: (string | null)[] = [];
  const blocks: number[] = [];
  const port = {
    socket(_path: string, hello: Record<string, unknown>) {
      const s = Object.assign(new EventTarget(), { sent: [] as string[], closed: false, hello, send: (t: string) => void s.sent.push(t), close: () => void (s.closed = true) });
      sockets.push(s);
      return s as unknown as WebSocket;
    },
    after(ms: number, run: () => void) {
      const t = { ms, run, off: false };
      later.push(t);
      return () => void (t.off = true);
    },
  };
  const stop = watch(port as never, { device: 'aabbcc2b0001', instance: 'cam' }, { block: (b) => blocks.push(b.length), note: (w) => said.push(w) });
  const tell = (data: unknown) => sockets.at(-1)!.dispatchEvent(Object.assign(new Event('message'), { data }));
  const close = (code: number, reason = '') => sockets.at(-1)!.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
  return { sockets, later, said, blocks, stop, tell, close };
}

describe('watch', () => {
  it('asks to be kept, answers a ping, and says why nothing comes', () => {
    const r = rig();
    expect(r.sockets[0]!.hello).toEqual({ t: 'stream.hello', device: 'aabbcc2b0001', instance: 'cam', start: {}, keep: true });
    r.tell(JSON.stringify({ t: 'ping', id: 7 }));
    expect(r.sockets[0]!.sent).toEqual(['{"t":"pong","id":7}']);
    for (const reason of ['offline', 'busy', 'something new']) {
      r.tell(JSON.stringify({ t: 'stream.waiting', reason }));
    }
    r.tell(new Uint8Array(5).buffer);
    r.tell(new Uint8Array(6).buffer);
    expect(r.said).toEqual(['starting', 'offline', 'in use by something else', 'waiting', null]);
    expect(r.blocks).toEqual([5, 6]);
  });

  it('comes back by itself, later each time, and at once again after it worked', () => {
    const r = rig();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      r.close(1006);
      waits.push(r.later.at(-1)!.ms);
      r.later.at(-1)!.run();
    }
    expect(r.sockets).toHaveLength(8);
    const mean = [500, 1000, 2000, 4000, 8000, 8000, 8000];
    waits.forEach((w, i) => expect(w / mean[i]!).toBeGreaterThanOrEqual(0.7));
    waits.forEach((w, i) => expect(w / mean[i]!).toBeLessThanOrEqual(1.3));
    r.tell(new Uint8Array(1).buffer);
    r.close(1006);
    expect(r.later.at(-1)!.ms).toBeLessThanOrEqual(650);
    expect(r.said.at(-1)).toBe('the hub does not answer');
  });

  it('stops for good at the hub\'s no, and when it is let go', () => {
    const no = rig();
    no.close(4403, 'this screen does not show it');
    expect(no.said.at(-1)).toBe('this screen does not show it');
    expect(no.later).toHaveLength(0);
    const r = rig();
    r.close(1006);
    r.stop();
    expect(r.later.at(-1)!.off).toBe(true);
    const open = rig();
    open.stop();
    expect(open.sockets[0]!.closed).toBe(true);
    open.tell(new Uint8Array(4).buffer);
    expect(open.blocks).toEqual([]);
  });
});

/** A microphone with a port and a source the test speaks for, and a clock it turns by hand. */
function ear(o: { access?: 'open' | 'off' | 'taken'; fails?: boolean } = {}) {
  const told: [string, unknown][] = [];
  const events: [string, Record<string, unknown>][] = [];
  const later: { ms: number; run: () => void; off: boolean }[] = [];
  const blocks: { seq: number; first: number; pcm: Int16Array }[] = [];
  const line = { open: true, behind: 0, format: '', ended: false, cut: false };
  let run: MicrophoneRun | null = null;
  let closed = 0;
  let over!: (how: 'done' | 'lost') => void;
  const port = {
    changed: (p: string, v: unknown) => void told.push([p, v]),
    event: (e: string, f: Record<string, unknown>) => void events.push([e, f]),
    after(ms: number, fn: () => void) {
      const t = { ms, run: fn, off: false };
      later.push(t);
      return () => void (t.off = true);
    },
    stream(_id: number, s: { format: string }): OutStream {
      line.format = s.format;
      return {
        send(b) {
          if (!line.open) {
            return false;
          }
          const v = new DataView(b.buffer);
          blocks.push({ seq: v.getUint32(0, true), first: v.getUint32(4, true), pcm: new Int16Array(b.slice(8).buffer) });
          return true;
        },
        get behind() {
          return line.behind;
        },
        end: async () => void ((line.ended = true), over('done')),
        cut: () => void (line.cut = true),
        over: new Promise((r) => (over = r)),
      };
    },
  };
  const mic = microphone({
    ...(o.access ? { access: o.access } : {}),
    open: async (r) => {
      if (o.fails) {
        throw new Error('no microphone');
      }
      run = r;
      return { close: () => void closed++ };
    },
  });
  mic.attach!(port as unknown as InstrumentPort);
  const tick = async () => {
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
  };
  return {
    mic,
    told,
    events,
    later,
    blocks,
    line,
    tick,
    lose: () => over('lost'),
    closed: () => closed,
    ended: () => run!.ended(),
    hear: (n: number, value = 1000) => run!.heard(new Int16Array(n).fill(value)),
    start: async (a: Record<string, unknown> = {}) => {
      const r = await mic.command!('stream_start', { stream_id: 5, seconds: 0, ...a });
      await tick();
      return r;
    },
  };
}

describe('a microphone', () => {
  it('sends what is heard in even blocks, each saying where it is, and how loud it is', async () => {
    const e = ear();
    expect(await e.start()).toEqual({ sample_hz: 16_000 });
    expect(e.line.format).toBe('s16le;rate=16000;ch=1');
    for (let i = 0; i < 40; i++) {
      e.hear(100, i % 2 ? 3277 : -3277);
    }
    expect(e.blocks.map((b) => [b.seq, b.first, b.pcm.length])).toEqual([0, 1, 2, 3, 4, 5].map((i) => [i, i * 640, 640]));
    expect(e.told.filter(([p]) => p === 'level')).toEqual([['level', -200]]); // a tenth of the most there is: 20 dB down
    await expect(e.mic.command!('stream_start', { stream_id: 6 })).rejects.toMatchObject({ status: 'busy' });
    expect(await e.mic.command!('level_get', {})).toEqual({ dbfs_x10: -200, peak_dbfs_x10: -200, clipping: 0 });
    await e.mic.command!('stream_stop', { stream_id: 5 });
    await e.tick();
    expect([e.line.ended, e.closed(), e.mic.streaming]).toEqual([true, 1, false]);
    expect(e.events).toEqual([['stream_ended', { stream_id: 5, reason: 'stopped', samples: 4000, dropped_samples: 0 }]]);
    expect(e.blocks.at(-1)).toMatchObject({ first: 3840 });
  });

  it('ends to the sample when it was asked for so many seconds', async () => {
    const e = ear();
    await e.start({ seconds: 1, sample_hz: 8000 });
    for (let i = 0; i < 9; i++) {
      e.hear(1000);
    }
    await e.tick();
    expect(e.blocks.reduce((n, b) => n + b.pcm.length, 0)).toBe(8000);
    expect(e.events).toEqual([['stream_ended', { stream_id: 5, reason: 'done', samples: 8000, dropped_samples: 0 }]]);
  });

  it('keeps the first seconds for a socket that is still opening, and loses the oldest of what it cannot send', async () => {
    const e = ear();
    e.line.open = false;
    await e.start();
    e.hear(16_000);
    expect(e.blocks).toEqual([]);
    e.line.open = true;
    e.hear(640);
    expect(e.blocks).toHaveLength(26);
    e.line.behind = 1_000_000;
    e.hear(16_000 * 5);
    expect(e.blocks).toHaveLength(26);
    e.line.behind = 0;
    e.hear(640);
    expect(e.blocks[26]!.first).toBe(16_640 + 16_000 * 2); // three seconds were held, of five
    e.lose();
    await e.tick();
    expect(e.events[0]![1]).toMatchObject({ reason: 'net_lost', dropped_samples: 16_000 * 2 });
    expect(e.line.cut).toBe(true);
  });

  it('does what the person’s switch says: off is off, and STOP is no view’s to undo', async () => {
    const e = ear({ access: 'off' });
    await expect(e.mic.command!('stream_start', { stream_id: 5 })).rejects.toMatchObject({ status: 'unsupported' });
    await expect(e.mic.command!('level_get', {})).rejects.toMatchObject({ status: 'unsupported' });
    e.mic.allow('open');
    await e.start();
    e.mic.allow('taken');
    await e.tick();
    expect(e.told.map(([p, v]) => `${p}=${String(v)}`)).toEqual(['access=open', 'streaming=true', 'access=taken', 'streaming=false', 'level=-900']);
    expect(e.events[0]![1]).toMatchObject({ reason: 'interrupted' });
    await expect(e.mic.command!('stream_start', { stream_id: 6 })).rejects.toMatchObject({ status: 'busy' });
    e.mic.allow('open');
    await e.start({ stream_id: 7 });
    e.mic.stop();
    await e.tick();
    expect(e.events[1]![1]).toMatchObject({ stream_id: 7, reason: 'stopped' });
  });

  it('says so when there is none, or when it went away', async () => {
    const none = ear({ fails: true });
    await none.start();
    expect(none.events[0]![1]).toMatchObject({ reason: 'error', samples: 0 });
    const e = ear();
    await e.start();
    e.ended();
    await e.tick();
    expect(e.events[0]![1]).toMatchObject({ reason: 'error' });
    expect(e.closed()).toBe(1);
  });

  it('listens for a moment when only its level is asked for, and lets go', async () => {
    const e = ear();
    const asked = Promise.resolve(e.mic.command!('level_get', {}));
    await e.tick();
    e.hear(3200, 32767);
    expect(await asked).toEqual({ dbfs_x10: 0, peak_dbfs_x10: 0, clipping: 3200 });
    await e.tick();
    expect([e.closed(), e.mic.streaming]).toEqual([1, false]);
    const silent = ear();
    const nothing = expect(Promise.resolve(silent.mic.command!('level_get', {}))).rejects.toMatchObject({ status: 'failed' });
    await silent.tick();
    silent.later.at(-1)!.run();
    await nothing;
    expect(silent.closed()).toBe(1);
  });
});

describe('a screen', () => {
  /** One with a hub that keeps two pictures, and a program that puts up what it is given. */
  function wall(kept = new Map<string, string>(), widget?: (n: number) => Promise<string>) {
    const put: Show[] = [];
    const told: Record<string, unknown> = {};
    const port = {
      name: 'screen',
      changed: (k: string, v: unknown) => void (told[k] = v),
      after: () => () => undefined,
      url: (p: string) => `http://hub${p}`,
      fetch: (path: string) => Promise.resolve(path === '/v1/node/shown/7' ? Response.json({ what: 'image', name: 'porch.jpg', type: 'image/jpeg', url: '/v1/shown/x' }) : new Response(null, { status: 404 })),
    };
    const make = () => {
      const s = screen({
        width: 100,
        height: 100,
        show: (x) => {
          if (x.what === 'clock' && x.face === 'sundial') {
            throw new Refused('invalid_args');
          }
          put.push(x);
        },
        ...(widget ? { widget } : {}),
        remember: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) },
      });
      s.attach!(port as unknown as InstrumentPort);
      return s;
    };
    return { put, told, kept, make, s: make() };
  }
  const show = (s: ReturnType<typeof screen>, a: Record<string, unknown>) => Promise.resolve(s.command!('show', a));

  it('keeps the clock\'s face: after a text, and after the program was started anew', async () => {
    const w = wall();
    await show(w.s, { what: 'clock', text: 'earth-phase' });
    await show(w.s, { what: 'text', text: 'Dinner' });
    expect(w.told).toEqual({ showing: 'text', shown: 'Dinner' });
    await show(w.s, { what: 'clock' });
    expect(w.put.at(-1)).toEqual({ what: 'clock', face: 'earth-phase' });
    await expect(show(w.s, { what: 'clock', text: 'sundial' })).rejects.toMatchObject({ status: 'invalid_args' });
    await show(w.s, { what: 'clock' });
    expect(w.put.at(-1)).toEqual({ what: 'clock', face: 'earth-phase' }); // what it does not know changed nothing
    w.make();
    await Promise.resolve();
    expect(w.put).toHaveLength(5);
    expect(w.put.at(-1)).toEqual({ what: 'clock', face: 'earth-phase' });
  });

  it('says a widget lies on it, and what it lies on once it is gone', async () => {
    const w = wall(undefined, (n) => Promise.resolve(n ? `question ${n}` : ''));
    await show(w.s, { what: 'image', show_id: 7 });
    await show(w.s, { what: 'widget', show_id: 3 });
    expect(w.told).toEqual({ showing: 'widget', shown: 'question 3' });
    await show(w.s, { what: 'text', text: 'under it' }); // goes under it
    expect(w.told).toEqual({ showing: 'widget', shown: 'question 3' });
    w.s.widgetGone(2); // another one, long over
    expect(w.told.showing).toBe('widget');
    w.s.widgetGone(3);
    expect(w.told).toEqual({ showing: 'text', shown: 'under it' });
    await show(w.s, { what: 'widget', show_id: 4 });
    await show(w.s, { what: 'widget', show_id: 0 });
    expect(w.told.showing).toBe('text');
    // It is the hub that keeps a widget, and sends it again: nothing of it is remembered here.
    expect(JSON.stringify([...w.kept])).not.toContain('widget');
  });

  it('without widgets it says so', async () => {
    await expect(show(wall().s, { what: 'widget', show_id: 3 })).rejects.toMatchObject({ status: 'unsupported' });
  });
});
