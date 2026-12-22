// PHONE-1, stage A at the hub (design phone-p1 D4, D7, D11-D13): live sound on /app/stream, several uses of one stream
// (two windows, a photo and a recording while somebody watches), a socket that keeps its stream through every way a
// phone goes away, and view_open. Against a fake phone (fake-phone.ts) whose streams are real HTTP POSTs.

import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AudioRecord, CameraSnap, CameraStream, Job, ViewOpen } from '@fractonica/protocol';
import { connect, type JpegBlock, type PcmBlock, type StreamEvent, type StreamSubscribeOptions } from '@fractonica/sdk';

import { accessOf, afterEnd, AGAIN_MS, BUSY_MS } from '../src/apps/keep.ts';
import { readWav } from '../src/audio/wav.ts';
import { sizeOf } from '../src/camera/ops.ts';
import { HANDLERS } from '../src/ops.ts';
import { liveStreams } from '../src/streams/live.ts';
import { crosses } from '../src/peers/events.ts';
import { peakHz } from './audio-util.ts';
import { STATUS, until } from './fake-node.ts';
import { type Instrument, PHONE, phoneHub, type PhoneHub, TOKEN } from './fake-phone.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) {
    await c();
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'fr-phone-'));
  const prev = process.env.FR_HOME;
  process.env.FR_HOME = home;
  cleanups.push(() => {
    prev === undefined ? delete process.env.FR_HOME : (process.env.FR_HOME = prev);
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const done = async (p: PhoneHub, job: Job): Promise<Job> => (['completed', 'failed', 'cancelled'].includes(job.status) ? job : p.r.jobs.wait(job.job_id, 20));

/** until(), its failure saying what was heard by then. */
const heard = (ok: () => boolean, what: string, said: () => string[]) =>
  until(ok, 8000, what).catch(() => {
    throw new Error(`timed out waiting for ${what}; heard ${said().join(', ')}`);
  });

/** One client with one subscription: what a window is. */
async function open(p: PhoneHub, on: Instrument, opts: Omit<StreamSubscribeOptions, 'onEvent'> = {}) {
  const h = await connect({ url: p.url, token: TOKEN, reconnect: { minMs: 20, maxMs: 100 } });
  const w = {
    pictures: [] as JpegBlock[],
    sound: [] as PcmBlock[],
    events: [] as StreamEvent[],
    /** The events' types (with a wait's reason), those from now on when `from` is given. */
    said: (from = 0) => w.events.slice(from).map((e) => (e.type === 'waiting' ? `waiting ${e.reason}` : e.type === 'ended' ? `ended ${e.reason}` : e.type)),
    hears: (what: string, from = 0) => heard(() => w.said(from).includes(what), what, () => w.said(from)),
    /** Blocks arrive from now on. */
    runs: async () => {
      const n = w.pictures.length + w.sound.length;
      await heard(() => w.pictures.length + w.sound.length > n + 2, 'blocks', () => w.said());
    },
    off: () => {},
  };
  const off = h.streams.subscribe(PHONE.alias, on, (b, _bytes, s) => void (s.kind === 'audio' ? w.sound.push(b as PcmBlock) : w.pictures.push(b as JpegBlock)), { ...opts, onEvent: (e) => w.events.push(e) });
  w.off = () => {
    off();
    void h.close();
  };
  cleanups.push(() => w.off());
  return w;
}
const KEEP = { start: {}, keep: true } as const;

describe('live sound (D4)', { timeout: 30_000 }, () => {
  it('a listener starts the microphone and gets blocks that play by themselves; a second shares it; the last to leave stops it', async () => {
    const p = await phoneHub(cleanups);
    p.phone.skip = 800;
    const a = await open(p, 'mic', { start: { sampleHz: 48000 } });
    await a.runs();
    expect(p.phone.starts).toMatchObject([{ on: 'mic', args: { seconds: 0, sample_hz: 48000 } }]);
    const b = await open(p, 'mic', { start: {} });
    await b.runs();
    expect(p.phone.starts).toHaveLength(1);
    await until(() => a.sound.length > 12, 5000);
    expect(a.sound[0]).toMatchObject({ seq: 0, firstSample: 0, sampleHz: 48000 });
    expect(a.sound[0]!.samples).toHaveLength(1200);
    expect(peakHz(a.sound[1]!.samples, 48000, 400, 480)).toBeCloseTo(440, -1);
    // The phone dropped 800 samples before its 6th block: a jump, not a shift.
    expect(a.sound[5]!.firstSample - (a.sound[4]!.firstSample + 1200)).toBe(800);
    const live = liveStreams(p.hub).get(PHONE.mac, 'mic')!;
    expect(live).toMatchObject({ appOwned: true, info: { kind: 'audio', format: 'pcm1', sample_hz: 48000, seconds: 0 } });
    expect(live.counts.dropped).toBe(800);
    const job = p.r.jobs.get(live.jobId!)!;
    expect(job).toMatchObject({ kind: 'audio', status: 'working' });

    a.off();
    await b.runs();
    expect(p.phone.stops).toEqual([]);
    b.off();
    await until(() => p.phone.stops.length === 1, 5000);
    const end = await done(p, p.r.jobs.get(live.jobId!)!);
    expect(end).toMatchObject({ status: 'completed', result: { instance: 'mic', sample_hz: 48000, live: true, reason: 'stopped', dropped_samples: 800 } });
    expect((end.result as { path?: string }).path).toBeUndefined();
    expect(liveStreams(p.hub).all()).toEqual([]);
  });

  it('a recording is taken from the stream somebody listens to, and holds it open; another rate is refused', async () => {
    const home = freshHome();
    const p = await phoneHub(cleanups);
    const w = await open(p, 'mic', { start: { sampleHz: 16000 } });
    await w.runs();
    const out = join(home, 'audio', 'take.wav');
    const job = (await HANDLERS.audio_record({ device: PHONE.alias, seconds: 1, out, wait_s: 0 }, p.hub)) as Job;
    await until(() => p.r.jobs.get(job.job_id)!.stage === 'recording', 5000);
    await sleep(200);
    w.off(); // the listener leaves in the middle: the recording goes on
    const end = await done(p, job);
    expect(end.error).toBeUndefined();
    expect(end.result as AudioRecord).toMatchObject({ instance: 'mic', path: out, sample_hz: 16000, seconds: 1, samples: 16000, dropped_samples: 0, reason: 'done', shared: true });
    expect(p.phone.starts).toHaveLength(1);
    const wav = readWav(out);
    expect(wav.sampleHz).toBe(16000);
    expect(peakHz(wav.mono, 16000, 400, 480)).toBeCloseTo(440, -1);
    await until(() => p.phone.stops.length === 1, 5000); // the last one to hold it left

    const again = await open(p, 'mic', { start: { sampleHz: 16000 } });
    await again.runs();
    const no = await done(p, (await HANDLERS.audio_record({ device: PHONE.alias, seconds: 1, sample_hz: 48000, out: join(home, 'no.wav'), wait_s: 5 }, p.hub)) as Job);
    expect(no).toMatchObject({ status: 'failed', error: { code: 'DEVICE_BUSY' } });
    expect(existsSync(join(home, 'no.wav'))).toBe(false);
    await again.runs();
  });

  it('a recording nobody listens to is heard by whoever opens the microphone meanwhile', async () => {
    const home = freshHome();
    const p = await phoneHub(cleanups);
    const w = await open(p, 'mic');
    await w.hears('welcome');
    const out = join(home, 'solo.wav');
    const job = await done(p, (await HANDLERS.audio_record({ device: PHONE.alias, seconds: 1, out, wait_s: 10 }, p.hub)) as Job);
    expect(job.result as AudioRecord).toMatchObject({ samples: 16000, reason: 'done' });
    expect((job.result as { shared?: boolean }).shared).toBeUndefined();
    await w.hears('ended done');
    expect(w.sound.reduce((n, b) => n + b.samples.length, 0)).toBe(16000);
    expect(w.said()).toEqual(['open', 'welcome', 'started', 'ended done']);
  });
});

describe('photos and recordings while somebody watches (D12)', { timeout: 30_000 }, () => {
  it('camera_snap and camera_stream take frames from the running view; the phone hears nothing of it', async () => {
    const home = freshHome();
    const p = await phoneHub(cleanups);
    const w = await open(p, 'back', { start: { frameSize: 'hd' } });
    await w.runs();
    const snap = await done(p, (await HANDLERS.camera_snap({ device: PHONE.alias, instance: 'back', flash: false, wait_s: 10 }, p.hub)) as Job);
    expect(snap.error).toBeUndefined();
    expect(snap.result as CameraSnap).toMatchObject({ width: 720, height: 1280, frame_size: 'hd', flash: false });
    expect(existsSync((snap.result as CameraSnap).path)).toBe(true);

    const out = join(home, 'captures', 'run');
    const rec = await done(p, (await HANDLERS.camera_stream({ device: PHONE.alias, instance: 'back', seconds: 1, interval_ms: 100, to: 'hub', live: true, out, wait_s: 10 }, p.hub)) as Job);
    expect(rec.error).toBeUndefined();
    const got = rec.result as CameraStream;
    expect(got).toMatchObject({ path: out, reason: 'done', dropped: 0, shared: true });
    expect(got.frames).toBeGreaterThan(5);
    expect(got.frames).toBeLessThan(13);
    expect(readdirSync(out)).toHaveLength(got.frames);
    expect(p.phone.starts).toHaveLength(1);
    await w.runs();

    // What needs the camera itself is still refused: other settings.
    await expect((async () => done(p, (await HANDLERS.camera_snap({ device: PHONE.alias, instance: 'back', frame_size: 'vga', flash: false, wait_s: 5 }, p.hub)) as Job))()).rejects.toMatchObject({ code: 'DEVICE_BUSY' });
    // The view leaves in the middle of a recording: it goes on to its end.
    const job = (await HANDLERS.camera_stream({ device: PHONE.alias, instance: 'back', seconds: 1, interval_ms: 0, to: 'hub', live: true, wait_s: 0 }, p.hub)) as Job;
    await sleep(200);
    w.off();
    expect((await done(p, job)).result as CameraStream).toMatchObject({ reason: 'done' });
    await until(() => p.phone.stops.length === 1, 5000);
  });

  it('both cameras and the microphone at once, each its own stream', async () => {
    const p = await phoneHub(cleanups);
    const all = [await open(p, 'back', KEEP), await open(p, 'front', KEEP), await open(p, 'mic', KEEP)];
    await Promise.all(all.map((w) => w.runs()));
    expect(p.phone.starts.map((s) => s.on).sort()).toEqual(['back', 'front', 'mic']);
    // The microphone does not make the cameras' names necessary, two cameras do.
    const h = await connect({ url: p.url, token: TOKEN, reconnect: false });
    cleanups.push(() => h.close());
    const errors: StreamEvent[] = [];
    h.streams.subscribe(PHONE.alias, undefined, () => undefined, { onEvent: (e) => errors.push(e) });
    await until(() => errors.some((e) => e.type === 'error'), 5000);
    expect(errors.find((e) => e.type === 'error')).toMatchObject({ code: 'AMBIGUOUS_SELECTOR', message: expect.stringContaining('back (fr.camera), front (fr.camera)') });
  });

  it('a size by its pixels, as they lie or turned', () => {
    expect(sizeOf({ width: 1280, height: 720 })).toBe('hd');
    expect(sizeOf({ width: 720, height: 1280 })).toBe('hd');
    expect(sizeOf({ width: 1080, height: 1920 })).toBe('fhd');
    expect(sizeOf({ width: 480, height: 640 })).toBe('vga');
    expect(sizeOf({ width: 640, height: 360 })).toBe('vga'); // half of hd: the smallest that holds as many
    expect(sizeOf({ width: 4032, height: 3024 })).toBe('fhd');
  });
});

describe('a kept stream (D7, D12)', { timeout: 40_000 }, () => {
  it('what follows an end, by its reason and the switch', () => {
    expect(['open', 'off', 'taken', 1, 2, 0, undefined, 'x'].map(accessOf)).toEqual(['open', 'off', 'taken', 'off', 'taken', 'open', 'open', 'open']);
    expect(afterEnd({ reason: 'net_lost' }, 'open', 0)).toEqual({ reason: 'again', inMs: AGAIN_MS[0] });
    expect(afterEnd({ reason: 'timeout' }, 'open', 99)).toEqual({ reason: 'again', inMs: AGAIN_MS.at(-1) });
    expect(afterEnd({ reason: 'done' }, 'open', 1)).toEqual({ reason: 'again', inMs: AGAIN_MS[1] });
    expect(afterEnd({ reason: 'interrupted' }, 'open', 0)).toEqual({ reason: 'busy', inMs: BUSY_MS[0] });
    expect(afterEnd({ reason: 'interrupted' }, 'taken', 0)).toEqual({ reason: 'busy', inMs: null });
    expect(afterEnd({ code: 'DEVICE_BUSY', message: 'm' }, 'open', 1)).toEqual({ reason: 'busy', message: 'm', inMs: BUSY_MS[1] });
    expect(afterEnd({ reason: 'stopped' }, 'open', 0)).toEqual({ reason: 'stopped', inMs: null });
    expect(afterEnd({ reason: 'stopped' }, 'off', 0)).toEqual({ reason: 'off', inMs: null });
    expect(afterEnd({ reason: 'error', code: 'CAPABILITY_UNSUPPORTED' }, 'off', 0)).toEqual({ reason: 'off', inMs: null });
    expect(afterEnd({ reason: 'error', code: 'INVALID_ARGS', message: 'too large' }, 'open', 0)).toEqual({ reason: 'refused', message: 'too large', inMs: null });
  });

  it('the network goes away and comes back: the picture does too, by itself, in every window', async () => {
    const p = await phoneHub(cleanups);
    const a = await open(p, 'back', KEEP);
    const b = await open(p, 'back', KEEP);
    await Promise.all([a.runs(), b.runs()]);
    const n = a.events.length;
    p.phone.lose();
    await a.hears('waiting offline', n);
    await b.hears('waiting offline');
    const t0 = Date.now();
    await p.phone.back();
    await Promise.all([a.hears('started', n), a.runs(), b.runs()]);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(a.said(n).filter((s) => s === 'started')).toHaveLength(1);
    expect(p.phone.starts).toHaveLength(2); // one start for both windows
  });

  it('the app is left and opened again: the hub says it sleeps, then the stream runs again', async () => {
    const p = await phoneHub(cleanups);
    const w = await open(p, 'mic', KEEP);
    await w.runs();
    await p.phone.leave();
    await w.hears('waiting sleep');
    await p.phone.back();
    await w.runs();
    expect(w.said().at(-1)).toBe('started');
  });

  it('switched off on the phone, then on: said, and running again at once; the phone taking its camera likewise', async () => {
    const p = await phoneHub(cleanups);
    const w = await open(p, 'front', KEEP);
    await w.runs();
    let n = w.events.length;
    p.phone.set('front', 'off');
    await w.hears('waiting off', n);
    expect(w.said(n)).toEqual(['ended stopped', 'waiting off']);
    const starts = p.phone.starts.length;
    await sleep(1500);
    expect(p.phone.starts).toHaveLength(starts); // nothing is asked while the switch is off
    // A window opened meanwhile is told at once, and starts nothing either.
    const late = await open(p, 'front', KEEP);
    await late.hears('waiting off');
    expect(p.phone.starts).toHaveLength(starts);
    let t0 = Date.now();
    p.phone.set('front', 'open');
    await Promise.all([w.runs(), late.runs()]);
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(p.phone.starts).toHaveLength(starts + 1);

    n = w.events.length;
    p.phone.set('front', 'taken');
    await w.hears('waiting busy', n);
    expect(w.said(n)[0]).toBe('ended interrupted');
    t0 = Date.now();
    p.phone.set('front', 'open');
    await w.runs();
    expect(Date.now() - t0).toBeLessThan(2500);
  });

  it('a photo, a recording and a level asked while the phone does not allow it say why, not that the board cannot', async () => {
    const home = freshHome();
    const p = await phoneHub(cleanups);
    const w = await open(p, 'back');
    await w.hears('welcome');
    const snap = async () => done(p, (await HANDLERS.camera_snap({ device: PHONE.alias, instance: 'back', flash: false, wait_s: 5 }, p.hub)) as Job);
    const record = async () => done(p, (await HANDLERS.audio_record({ device: PHONE.alias, seconds: 1, out: join(home, 'x.wav'), wait_s: 5 }, p.hub)) as Job);
    p.phone.set('back', 'off');
    p.phone.set('mic', 'off');
    await sleep(200);
    expect(await snap()).toMatchObject({ status: 'failed', error: { code: 'CAPABILITY_UNSUPPORTED', message: expect.stringContaining('iphone back is switched off on the device') } });
    expect(await record()).toMatchObject({ status: 'failed', error: { code: 'CAPABILITY_UNSUPPORTED', message: expect.stringContaining('iphone mic is switched off on the device') } });
    p.phone.set('back', 'taken');
    await sleep(200);
    expect(await snap()).toMatchObject({ status: 'failed', error: { code: 'DEVICE_BUSY', message: expect.stringContaining('iphone back is in use on the device itself') } });
  });

  it('stopped on the phone on purpose: not started again by itself, not even when the phone comes back; another START starts it for all', async () => {
    const p = await phoneHub(cleanups);
    const w = await open(p, 'back', KEEP);
    await w.runs();
    p.phone.end('back', 'stopped');
    await w.hears('waiting stopped');
    const starts = p.phone.starts.length;
    await p.phone.leave();
    await until(() => p.r.router.presence(PHONE.mac) === 'offline', 8000);
    await p.phone.back();
    await sleep(1500);
    expect(p.phone.starts).toHaveLength(starts);

    const other = await open(p, 'back', KEEP);
    await Promise.all([other.runs(), w.runs()]);
    other.off(); // the window that was told `stopped` holds it open now
    await sleep(300);
    await w.runs();
    expect(p.phone.stops).toEqual([]);
  });

  it('`held`: a socket that reconnects after it was told `stopped` starts nothing', async () => {
    const p = await phoneHub(cleanups);
    const ws = new WebSocket(`${p.url}/stream`);
    cleanups.push(() => ws.close());
    const got: any[] = [];
    ws.onmessage = (e) => typeof e.data === 'string' && got.push(JSON.parse(e.data));
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ t: 'stream.hello', v: 1, token: TOKEN, device: PHONE.alias, instance: 'back', start: {}, keep: true, held: true }));
    await until(() => got.length === 2, 5000);
    expect(got).toMatchObject([{ t: 'stream.welcome', stream: null }, { t: 'stream.waiting', reason: 'stopped' }]);
    await sleep(500);
    expect(p.phone.starts).toEqual([]);
  });

  it('a start the phone does not take is refused once; a busy one is asked again', async () => {
    const p = await phoneHub(cleanups);
    p.phone.answers = [STATUS.INVALID_ARGS];
    const w = await open(p, 'back', { start: { frameSize: 'fhd' }, keep: true });
    await w.hears('waiting refused');
    const e = w.events.find((x) => x.type === 'waiting');
    expect(e).toMatchObject({ message: expect.stringContaining('stream_start') });
    expect(w.events.find((x) => x.type === 'ended')).toMatchObject({ reason: 'error', code: 'INVALID_ARGS' });
    await sleep(800);
    expect(p.phone.starts).toHaveLength(1);
    w.off();

    p.phone.answers = [STATUS.BUSY];
    const v = await open(p, 'front', KEEP);
    await v.hears('waiting busy');
    await v.runs();
    expect(p.phone.starts.filter((s) => s.on === 'front')).toHaveLength(2);
  });

  it('a hub that started a moment ago and never heard of the phone\'s instruments waits for it, by the names it is given', async () => {
    const p = await phoneHub(cleanups, { connect: false });
    const w = await open(p, 'mic', KEEP);
    await w.hears('waiting offline');
    expect(w.events[1]).toMatchObject({ type: 'welcome', alias: PHONE.alias, instance: 'mic', stream: null });
    await p.phone.node.connected(p.r.events);
    await w.runs();
  });

  it('opened and closed ten times, nothing is left running', async () => {
    const p = await phoneHub(cleanups);
    for (let i = 0; i < 10; i++) {
      const w = await open(p, i % 2 ? 'back' : 'mic', KEEP);
      await (i % 3 ? w.runs() : w.hears('welcome'));
      w.off();
    }
    await until(() => !p.phone.running('back') && !p.phone.running('mic') && !liveStreams(p.hub).all().length, 8000, 'nothing running');
    expect(p.app.streamSockets()).toBe(0);
    await until(() => p.r.jobs.list(100).every((j) => ['completed', 'failed', 'cancelled'].includes(j.status)), 8000);
  });
});

describe('view_open (D11)', () => {
  it('names each view\'s page, tells the walls that are open, and stays at this hub', async () => {
    const p = await phoneHub(cleanups);
    let walls = 0;
    p.hub.wsServer = { ...p.hub.wsServer!, listeners: (t: string) => (t === 'view.open' ? walls : 0) };
    const seen: any[] = [];
    cleanups.push(p.hub.events.subscribe((e) => e.type === 'view.open' && seen.push(e)));
    const all = HANDLERS.view_open({ device: PHONE.alias, wall: true }, p.hub) as ViewOpen;
    expect(all).toEqual({
      views: [
        { device: PHONE.mac, alias: 'iphone', instance: 'back', cap: 'fr.camera', url: 'http://127.0.0.1:7420/#/view/iphone/back' },
        { device: PHONE.mac, alias: 'iphone', instance: 'front', cap: 'fr.camera', url: 'http://127.0.0.1:7420/#/view/iphone/front' },
      ],
      walls: 0,
    });
    walls = 2;
    expect(HANDLERS.view_open({ device: PHONE.alias, instances: ['mic', 'battery', 'mic'], wall: true }, p.hub)).toMatchObject({ views: [{ instance: 'mic' }, { instance: 'battery' }], walls: 2 });
    expect(HANDLERS.view_open({ device: PHONE.alias, instances: ['mic'], wall: false }, p.hub)).toMatchObject({ walls: 0 });
    expect(seen.map((e) => e.fields.views.map((v: any) => v.instance))).toEqual([['back', 'front'], ['mic', 'battery']]);
    expect(crosses(seen[0])).toBe(false);
    p.r.events.flush();
    expect(p.r.events.query({ types: ['view.open'], limit: 10 })).toEqual([]);
    expect(p.phone.starts).toEqual([]); // it starts nothing
    expect(() => HANDLERS.view_open({ device: PHONE.alias, instances: ['nose'], wall: true }, p.hub)).toThrow(/no instance nose \(it has battery \(fr.battery\), back/);
  });
});
