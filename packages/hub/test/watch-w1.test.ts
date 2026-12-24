// WATCH-1 (design watch-w1): what a paired app does with a board it shows. Two real hub processes joined into one
// network, a phone with cameras and a microphone at this one (tools/fake-phone.ts: real JPEGs, a sound), a camera at the
// other, and an app that knows only this hub's client port: `GET /v1/stream` with its token, then capture_take,
// job_finish and the owner's own captures. Films need ffmpeg and skip without it.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { Job, RecordView } from '@fractonica/protocol';
import { findCap } from '@fractonica/protocol/gen';
import { parsePcmBlock } from '@fractonica/sdk/audio';
import { parseJpegBlock } from '@fractonica/sdk/camera';

import { type FakeCamera, startFakeCamera } from '../../../tools/fake-camera.ts';
import { type FakePhoneHandle, startFakePhone } from '../../../tools/fake-phone.ts';
import { ffmpegPath } from '../src/flow/video.ts';
import { FakeNode } from './fake-node.ts';
import { type RealHub, startRealHub } from './real-hub.ts';
import { api, type Api } from './records-util.ts';

const CAM = 'aabbcc2a0001';
const PHONE = 'aabbcc2a0003';
const RADIO = 'aabbcc2a0004';
const FFMPEG = ffmpegPath();
let here: RealHub;
let there: RealHub;
let cam: FakeCamera;
let phone: FakePhoneHandle;
let radio: FakeNode;

async function eventually<T>(what: string, get: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(get).catch(() => null);
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Row { addr: number; net: number; alias: string; alias_rev: number; presence: string; at: string | null }
const row = (hub: RealHub, device: string) => hub.api.ok<Row>('device_get', { device });
const portOf = (h: RealHub) => `http://127.0.0.1:${Number(h.lines.findLast((l) => l.event === 'listening')!.client_port)}`;

type App = Api & { id: string; token: string; op<T = any>(name: string, input?: unknown): Promise<T> };
/** An app paired with this hub, as the phone's is unless `scopes` or `kinds` say otherwise. */
async function app(o: { scopes?: string[]; kinds?: string[] } = {}): Promise<App> {
  const { code } = await here.api.ok<{ code: string }>('pairing_make', o);
  const r = await api(portOf(here)).post('/v1/pair', { code, name: 'App' });
  const a = api(portOf(here), r.body.token);
  return Object.assign(a, {
    id: r.body.client.id as string,
    token: r.body.token as string,
    op: async (name: string, input: unknown = {}) => {
      const x = await a.post(`/v1/op/${name}`, input);
      if (x.status !== 200 || !x.body.ok) {
        throw new Error(`${name}: ${x.status} ${JSON.stringify(x.body.error)}`);
      }
      return x.body.data;
    },
  });
}

const sockets: { off(): void }[] = [];
/** What an app shows: one socket on `/v1/stream`. */
function watch(token: string, device: string, instance: string | undefined, more: Record<string, unknown> = { start: {}, keep: true }) {
  const ws = new WebSocket(`${portOf(here).replace('http', 'ws')}/v1/stream`);
  ws.binaryType = 'arraybuffer';
  const w = {
    frames: [] as any[],
    blocks: [] as ArrayBuffer[],
    closed: null as { code: number; reason: string } | null,
    said: () => w.frames.map((f) => (f.t === 'stream.waiting' ? `waiting ${f.reason}` : f.t === 'error' ? `error ${f.code}` : f.t)),
    /** Blocks go on arriving from now. */
    runs: async () => {
      const n = w.blocks.length;
      await eventually(`blocks of ${device} (heard ${w.said().join(', ')}${w.closed ? `, closed ${w.closed.code} ${w.closed.reason}` : ''})`, () => w.blocks.length > n + 3, 15_000);
    },
    ended: () => eventually('the socket to close', () => w.closed, 10_000),
    off: () => ws.close(),
  };
  ws.onopen = () => ws.send(JSON.stringify({ t: 'stream.hello', v: 1, token, device, ...(instance ? { instance } : {}), ...more }));
  ws.onmessage = (m) => {
    if (typeof m.data !== 'string') {
      w.blocks.push(m.data as ArrayBuffer);
      return;
    }
    const f = JSON.parse(m.data);
    if (f.t === 'ping') {
      ws.send(JSON.stringify({ t: 'pong', id: f.id }));
      return;
    }
    w.frames.push(f);
  };
  ws.onclose = (e) => (w.closed = { code: e.code, reason: e.reason });
  sockets.push(w);
  return w;
}
const starts = (on: string) => phone.phone.starts.filter((s) => s.on === on).length;
const work = () => {
  try {
    return readdirSync(join(here.home, 'captures', '.flow'));
  } catch {
    return [];
  }
};
const entry = async (a: App, job: Job) => (await a.get(`/v1/records/${(job.result as { entry: string }).entry}`)).body as RecordView & { source: string; data: any; blobs: any[] };
/** A film or a recording that runs: its job once it takes something. */
const running = async (a: App, input: Record<string, unknown>, stage: string) => {
  const j = await a.op<Job>('capture_take', input);
  await eventually(`stage ${stage}`, async () => (await a.op<Job>('job_get', { job_id: j.job_id })).stage === stage);
  return j.job_id;
};

beforeAll(async () => {
  [here, there] = await Promise.all([startRealHub(), startRealHub()]);
  await here.api.ok('network_set', { ssid: 'lab-wifi' });
  await here.api.ok('device_enroll', { device_id: CAM, chip: 'esp32', profile: 'cam', alias: 'cam' });
  await here.api.ok('device_enroll', { device_id: PHONE, chip: 'esp32c6', profile: 'phone', alias: 'phone' });
  await here.api.ok('device_enroll', { device_id: RADIO, chip: 'esp32c6', profile: 'radio', alias: 'radio' });
  await here.api.ok('hub_name_set', { name: 'here' });
  await there.api.ok('hub_name_set', { name: 'there' });
  await there.api.ok('network_join', { hub: here.url });
  await there.restart();
  const c = await eventually('the rows at the other hub', async () => ((await row(there, 'cam')).alias === 'cam' ? row(here, 'cam') : null));
  cam = await startFakeCamera({ mac: CAM, addr: c.addr, net: c.net, alias: 'cam', aliasRev: c.alias_rev, epoch: 21, hub: there.node });
  const p = await row(here, 'phone');
  phone = await startFakePhone({ mac: PHONE, addr: p.addr, net: p.net, alias: 'phone', aliasRev: p.alias_rev, epoch: 21, hub: here.node });
  const r = await row(here, 'radio');
  radio = new FakeNode({ mac: RADIO, addr: r.addr, net: r.net, alias: 'radio', aliasRev: r.alias_rev, epoch: 21, fwPrefix: '0a0b0c0d0e0f0a0b', hub: { tcp: here.node.tcp, udp: here.node.udp } });
  radio.describeAs([{ port: 1, cap_id: findCap('fr.csi')!.id, name: 'csi' }]);
  await radio.connect();
  await eventually('all online', async () => (await Promise.all(['cam', 'phone', 'radio'].map((d) => row(here, d)))).every((x) => x.presence === 'online'));
}, 90_000);
afterEach(async () => {
  sockets.splice(0).forEach((s) => s.off());
  await eventually('the phone to rest', () => !(['back', 'front', 'mic'] as const).some((on) => phone.phone.running(on)), 15_000);
});
afterAll(async () => {
  radio?.close();
  await phone?.stop();
  await cam?.stop();
  await Promise.all([here?.stop(), there?.stop()]);
}, 30_000);

describe('the door', { timeout: 30_000 }, () => {
  it('takes a client\'s token and the scope devices, for cameras and microphones only', async () => {
    const a = await app();
    expect(await watch('nonsense', 'phone', 'back').ended()).toMatchObject({ code: 4401 });
    const journal = await app({ scopes: ['read', 'write'] });
    expect(await watch(journal.token, 'phone', 'back').ended()).toEqual({ code: 4403, reason: 'this client lacks the devices scope' });
    const csi = watch(a.token, 'radio', 'csi');
    expect(await csi.ended()).toMatchObject({ code: 4403, reason: expect.stringContaining('fr.csi') });
    expect(csi.blocks).toEqual([]);
    expect(await watch(a.token, 'radio', undefined).ended()).toMatchObject({ code: 4403 }); // the one it would choose itself
    expect(await watch(a.token, 'nobody', 'back').ended()).toMatchObject({ code: 4400 });
    const plain = await a.get('/v1/stream');
    expect([plain.status, plain.body.error.message]).toEqual([400, expect.stringContaining('/v1/stream is a WebSocket')]);
    expect(starts('back')).toBe(0);
  });

  it('gives the picture and the sound of one board at once, and lets the board rest when the app leaves', async () => {
    const a = await app();
    const [see, hear] = [watch(a.token, 'phone', 'back'), watch(a.token, 'phone', 'mic')];
    await Promise.all([see.runs(), hear.runs()]);
    expect(see.frames[0]).toMatchObject({ t: 'stream.welcome', device: PHONE, alias: 'phone', instance: 'back' });
    expect(parseJpegBlock(see.blocks[0]!)).toMatchObject({ width: 720, height: 1280 });
    expect(parsePcmBlock(hear.blocks[0]!).sampleHz).toBe(16000);
    see.off();
    await eventually('the camera to be told', () => phone.phone.stops.includes('back'));
    await hear.runs();
  });

  it('a revoked app sees nothing more; one whose rights changed connects again', async () => {
    const a = await app();
    const w = watch(a.token, 'phone', 'back');
    await w.runs();
    await here.api.ok('client_update', { id: a.id, scopes: ['read'] });
    expect(await w.ended()).toMatchObject({ code: 1001 });
    expect(await watch(a.token, 'phone', 'back').ended()).toMatchObject({ code: 4403 });
    const b = await app();
    const v = watch(b.token, 'phone', 'back');
    await v.runs();
    await here.api.ok('client_revoke', { id: b.id });
    expect(await v.ended()).toMatchObject({ code: 4401 });
    await eventually('the camera to rest', () => !phone.phone.running('back'));
  });

  it('a board of the other hub is seen the same way', async () => {
    const a = await app();
    const w = watch(a.token, 'cam', 'cam');
    await w.runs();
    expect(w.frames[0]).toMatchObject({ t: 'stream.welcome', device: CAM, alias: 'cam' });
    expect(parseJpegBlock(w.blocks[0]!).jpeg.length).toBeGreaterThan(100);
  });
});

describe('capturing', { timeout: 60_000 }, () => {
  it('a photo of the picture that is watched: the app\'s own entry, which it can delete', async () => {
    const a = await app();
    const other = await app();
    const w = watch(a.token, 'phone', 'back');
    await w.runs();
    const n = starts('back');
    const job = await a.op<Job>('capture_take', { device: 'phone', take: 'photo', from: 'back', tags: ['porch'], wait_s: 30 });
    expect(job).toMatchObject({ kind: 'capture', status: 'completed', client: a.id, result: { type: 'photo', medium: 'photo', width: 720, height: 1280 } });
    expect(starts('back')).toBe(n); // taken from what runs
    await w.runs();
    const e = await entry(a, job);
    expect(e).toMatchObject({ kind: 'feed.photo', source: a.id, data: { medium: 'photo', alias: 'phone', instance: 'back' }, tags: [`board:${PHONE}`, 'cap:fr.camera', 'porch'], blobs: [{ role: 'photo', type: 'image/jpeg' }] });
    expect(String(e.data.emoji)).toMatch(/\p{Extended_Pictographic}|\p{Regional_Indicator}/u);
    expect((await a.get(`/v1/blobs/${e.blobs[0].hash}`)).status).toBe(200);
    expect((await other.del(`/v1/records/${encodeURIComponent(e.id)}`)).status).toBe(403);
    expect((await a.del(`/v1/records/${encodeURIComponent(e.id)}`)).status).toBe(200);
  });

  it.skipIf(!FFMPEG)('a film without a length runs until it is ended, and is kept; the picture goes on', async () => {
    const a = await app();
    const w = watch(a.token, 'phone', 'back');
    await w.runs();
    const id = await running(a, { device: 'phone', take: 'video', from: 'back', emoji: '🚲' }, 'filming');
    await pause(2500);
    const job = await a.op<Job>('job_finish', { job_id: id, wait_s: 60 });
    expect(job).toMatchObject({ status: 'completed', result: { medium: 'video', width: 720, height: 1280 } });
    const e = await entry(a, job);
    expect(e).toMatchObject({ kind: 'feed.video', source: a.id, data: { emoji: '🚲' }, blobs: [{ role: 'video', type: 'video/mp4' }, { role: 'poster' }] });
    expect(e.data.duration).toBeGreaterThan(1.5);
    expect(e.data.duration).toBeLessThan(6);
    expect(starts('back')).toBeGreaterThan(0);
    await w.runs();
    expect(await a.op<Job>('job_finish', { job_id: id })).toMatchObject({ status: 'completed' }); // twice does no harm
    expect(work()).toEqual([]);
  });

  it.skipIf(!FFMPEG)('a film nobody watched can be looked at while it runs, and outlives the one who looks', async () => {
    const a = await app();
    const id = await running(a, { device: 'phone', take: 'video', from: 'front' }, 'filming');
    const w = watch(a.token, 'phone', 'front');
    await w.runs();
    expect(starts('front')).toBe(1);
    w.off();
    await pause(500);
    expect(phone.phone.running('front')).toBe(true);
    expect(await a.op<Job>('job_finish', { job_id: id, wait_s: 60 })).toMatchObject({ status: 'completed', result: { medium: 'video', width: 1280, height: 720 } });
  });

  it('a recording: small, with how loud it was, and as long as it ran; heard or not', async () => {
    const a = await app();
    for (const listens of [true, false]) {
      if (listens) {
        await watch(a.token, 'phone', 'mic').runs();
      }
      const id = await running(a, { device: 'phone', take: 'audio' }, 'recording');
      await pause(2200);
      const job = await a.op<Job>('job_finish', { job_id: id, wait_s: 60 });
      expect(job, JSON.stringify(job.error)).toMatchObject({ status: 'completed', result: { medium: 'audio', type: 'audio', device: 'phone' } });
      const e = await entry(a, job);
      expect(e).toMatchObject({ kind: 'feed.audio', source: a.id, data: { medium: 'audio', instance: 'mic', cap: 'fr.audio_in', sample_hz: 16000 }, blobs: [{ role: 'audio', type: FFMPEG ? 'audio/mp4' : 'audio/wav' }] });
      expect(e.data.duration).toBeGreaterThan(1.2);
      expect(e.data.duration).toBeLessThan(6);
      expect(e.data.levels.length).toBe(96);
      expect(Math.max(...e.data.levels)).toBeLessThanOrEqual(100);
      expect(Math.max(...e.data.levels)).toBeGreaterThan(Math.min(...e.data.levels));
      expect((e as unknown as { end: number }).end - e.time!).toBeCloseTo(e.data.duration, 1);
      if (FFMPEG) {
        const bytes = (await a.get(`/v1/blobs/${e.blobs[0].hash}`)).body as Buffer;
        const dir = mkdtempSync(join(tmpdir(), 'fr-watch-'));
        writeFileSync(join(dir, 's.m4a'), bytes);
        const p = spawnSync(join(FFMPEG, '..', 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_name,channels:format=duration', '-of', 'json', join(dir, 's.m4a')], { encoding: 'utf8' });
        rmSync(dir, { recursive: true });
        const said = JSON.parse(p.stdout);
        expect(said.streams).toEqual([{ codec_name: 'aac', channels: 1 }]);
        expect(Number(said.format.duration)).toBeCloseTo(e.data.duration, 0);
        expect(bytes.length).toBeLessThan(e.data.duration * 16_000); // the WAV is 32,000 bytes a second
      }
      sockets.splice(0).forEach((s) => s.off());
    }
    expect(work()).toEqual([]);
  });

  it('thrown away, it leaves nothing; and what cannot be ended early says so', async () => {
    const a = await app();
    const before = (await here.api.ok<{ records: unknown[] }>('feed_list', { type: ['audio'], limit: 50 })).records.length;
    const id = await running(a, { device: 'phone', take: 'audio', length_s: 30 }, 'recording');
    await a.op('job_cancel', { job_id: id });
    await eventually('the end', async () => (await a.op<Job>('job_get', { job_id: id })).status === 'cancelled');
    await eventually('the folder to go', () => work().length === 0);
    expect((await here.api.ok<{ records: unknown[] }>('feed_list', { type: ['audio'], limit: 50 })).records).toHaveLength(before);
    const other = await app();
    const mine = await running(a, { device: 'phone', take: 'audio', length_s: 30 }, 'recording');
    const no = await other.post('/v1/op/job_finish', { job_id: mine });
    expect([no.status, no.body.error.message]).toEqual([403, expect.stringContaining('only the jobs it started')]);
    await a.op('job_finish', { job_id: mine, wait_s: 30 });
    const photo = await a.op<Job>('capture_take', { device: 'phone', take: 'photo', from: 'back' });
    const r = await a.post('/v1/op/job_finish', { job_id: photo.job_id });
    expect(r.body.ok ? r.body.data.status : r.body.error.message).toMatch(/completed|keeps nothing when it ends early/);
    await eventually('the photo', async () => (await a.op<Job>('job_get', { job_id: photo.job_id })).status === 'completed');
  });

  it('an app that may not write the entry is told before anything is taken; so is a wrong wish', async () => {
    const reader = await app({ scopes: ['read', 'devices'] });
    const journal = await app({ kinds: ['journal.*'] });
    const said = async (a: App, input: object) => {
      const r = await a.post('/v1/op/capture_take', input);
      return [r.status, String(r.body.error?.message)];
    };
    expect(await said(reader, { device: 'phone', take: 'photo' })).toEqual([403, 'this client lacks the write scope']);
    expect(await said(journal, { device: 'phone', take: 'photo' })).toEqual([403, 'this client may not write feed.photo']);
    const a = await app();
    expect(await said(a, { device: 'phone', take: 'audio', from: 'back' })).toEqual([200, expect.stringContaining('not fr.audio_in')]);
    expect(await said(a, { device: 'cam', take: 'audio' })).toEqual([200, expect.stringContaining('no fr.audio_in')]);
    expect(await said(a, { device: 'phone', take: 'photo', every_s: 2 })).toEqual([200, expect.stringContaining('every_s does not go with photo')]);
    const at = await a.post('/v1/op/capture_take', { device: 'cam', take: 'photo' }, { 'X-Fr-At': 'there' });
    expect(at.status).toBe(403);
    expect(starts('front') + starts('back')).toBeGreaterThan(0);
  });

  it('the owner\'s own captures can be listed and taken, not made; their entries stay the hub\'s', async () => {
    await here.api.ok('capture_set', { device: 'phone', name: 'note', take: 'audio', length_s: 1, title: 'From {device}', keep: 1 });
    const a = await app();
    expect((await a.op('capture_list', { device: 'phone' })).captures).toMatchObject([{ capture: 'phone/note', take: 'audio', words: 'a recording of 1 s from phone, the last 1 kept' }]);
    const job = await a.op<Job>('capture_run', { device: 'phone', name: 'note', wait_s: 60 });
    expect(job).toMatchObject({ status: 'completed', result: { medium: 'audio' } });
    const e = await entry(a, job);
    expect(e).toMatchObject({ kind: 'feed.audio', data: { title: 'From phone', capture: 'note' } });
    expect(e.source).not.toBe(a.id);
    expect((await a.post('/v1/op/capture_set', { device: 'phone', name: 'x', take: 'photo' })).status).toBe(403);
    expect((await a.post('/v1/op/capture_remove', { device: 'phone', name: 'note' })).status).toBe(403);
  });

  it.skipIf(!FFMPEG)('a camera of the other hub: a photo while it is watched, and a film that is ended here', async () => {
    const a = await app();
    const w = watch(a.token, 'cam', 'cam');
    await w.runs();
    const photo = await a.op<Job>('capture_take', { device: 'cam', take: 'photo', wait_s: 60 });
    expect(photo, JSON.stringify(photo.error)).toMatchObject({ status: 'completed', result: { medium: 'photo' } });
    expect(await entry(a, photo)).toMatchObject({ source: a.id, data: { alias: 'cam' } });
    const id = await running(a, { device: 'cam', take: 'video' }, 'filming');
    await pause(3000);
    const film = await a.op<Job>('job_finish', { job_id: id, wait_s: 60 });
    expect(film, JSON.stringify(film.error)).toMatchObject({ status: 'completed', result: { medium: 'video', device: 'cam' } });
    expect((film.result as { frames: number }).frames).toBeGreaterThan(5);
    await w.runs();
  });
});

it('a hub that stops says so to who watches', async () => {
  const a = await app();
  const w = watch(a.token, 'phone', 'back');
  await w.runs();
  await here.halt();
  expect(await w.ended()).toMatchObject({ code: 1001 });
  await here.start();
}, 60_000);
