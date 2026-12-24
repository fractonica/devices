// Captures and flows against a real hub process (real-hub.ts: loopback, ephemeral ports, a temp FR_HOME), a fake
// ESP32-CAM that streams real JPEGs (tools/fake-camera.ts) and a fake board with a button (fake-node.ts), as the first
// real test is meant to go (design flow-f1 D9): a photo, a timelapse and a video into the Feed; a press that takes a
// photo and beeps once, or three times with the camera away; and a hub restart in the middle of a timelapse.
// The two that make a video need ffmpeg and skip without it.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CaptureView, Job, RecordView, RunView } from '@fractonica/protocol';
import { decodeMember, encodeMember, findCap } from '@fractonica/protocol/gen';

import { type FakeCamera, startFakeCamera } from '../../../tools/fake-camera.ts';
import { ffmpegPath } from '../src/flow/video.ts';
import { FakeNode } from './fake-node.ts';
import { type RealHub, startRealHub } from './real-hub.ts';

const CAM = 'a0b1c2d3e403';
const PAD = 'a0b1c2d3e401';
const FFMPEG = ffmpegPath();
const button = findCap('fr.button')!;
const buzzer = findCap('fr.buzzer')!;
const beep = buzzer.commands.find((c) => c.name === 'beep')!;
let hub: RealHub;
let cam: FakeCamera | null = null;
let pad: FakeNode | null = null;
let epoch = 10;
/** The `count` of every beep the board was told to make. */
const beeps: number[] = [];

async function eventually<T>(what: string, get: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
const online = (device: string) => eventually(`${device} online`, async () => (await hub.api.ok<{ presence: string }>('device_get', { device })).presence === 'online');
const identity = (mac: string) => {
  const row = hub.rows.get(mac)!;
  return { mac, addr: row.addr, net: row.net, alias: row.alias, aliasRev: row.alias_rev, epoch: ++epoch };
};
async function camera(): Promise<void> {
  cam = await startFakeCamera({ ...identity(CAM), hub: hub.node });
  await online('cam');
}
async function board(): Promise<void> {
  pad = new FakeNode({ ...identity(PAD), fwPrefix: '0a0b0c0d0e0f0a0b', hub: { tcp: hub.node.tcp, udp: hub.node.udp } });
  pad.describeAs([{ port: 1, cap_id: button.id, name: 'button' }, { port: 2, cap_id: buzzer.id, name: 'buzzer' }]);
  pad.handlers.set(`2/${beep.id}`, (args) => {
    const d = decodeMember('fr.buzzer', 'args', beep.id, args);
    beeps.push(d.ok ? Number(d.value.count) : -1);
  });
  await pad.connect();
  await online('pad');
}
const press = () => pad!.event(1, button.events.find((e) => e.name === 'click')!.id, (encodeMember('fr.button', 'event', 'click', { count: 1 }) as { value: Uint8Array }).value);
const entries = async (input: Record<string, unknown> = {}) => (await hub.api.ok<{ records: RecordView[] }>('feed_list', input)).records;
const runs = async (name: string) => (await hub.api.ok<{ runs: RunView[] }>('flow_runs', { name })).runs;
/** Makes the capture `once` and runs it. */
const take = async (spec: Record<string, unknown>, wait_s?: number) => {
  await hub.api.ok('capture_set', { device: 'cam', name: 'once', ...spec });
  return hub.api.ok<Job>('capture_run', { device: 'cam', name: 'once', ...(wait_s ? { wait_s } : {}) });
};
const outs = (r: RunView) => Object.fromEntries(r.blocks.map((b) => [b.block, b.out]));

beforeAll(async () => {
  hub = await startRealHub({ devices: [{ mac: CAM, alias: 'cam', net: 42 }, { mac: PAD, alias: 'pad', net: 42 }] });
  await camera();
  await board();
}, 60_000);
afterAll(async () => {
  pad?.close();
  await cam?.stop();
  await hub?.stop();
}, 30_000);

/** What a file really is: its size, pictures and length, from ffprobe's own reading of it. */
async function probe(hash: string): Promise<{ width: number; height: number; nb_read_frames: string; codec_name: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'fr-flow-video-'));
  try {
    const file = join(dir, 'v.mp4');
    writeFileSync(file, Buffer.from(await (await fetch(`${hub.url}/records/blobs/${hash}`)).arrayBuffer()));
    const r = spawnSync(join(FFMPEG!, '..', 'ffprobe'), ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'json', file], { encoding: 'utf8' });
    return JSON.parse(r.stdout).streams[0];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('captures', () => {
  it('a photo is an entry with its picture, and the oldest beyond `keep` go', async () => {
    const view = await hub.api.ok<CaptureView>('capture_set', { device: 'cam', name: 'photo', take: 'photo', size: 'vga', flash: true, emoji: 'random', title: 'At {stamp}', tags: ['porch'], keep: 2 });
    expect(view).toMatchObject({ capture: 'cam/photo', words: 'a photo from cam, vga, the last 2 kept', entries: 0, flows: [] });
    const took: string[] = [];
    for (let i = 0; i < 3; i++) {
      const job = await hub.api.ok<Job>('capture_run', { device: 'cam', name: 'photo', wait_s: 30 });
      expect(job).toMatchObject({ kind: 'capture', status: 'completed', result: { type: 'photo', medium: 'photo', device: 'cam', width: 640, height: 480 } });
      took.push((job.result as { entry: string }).entry);
    }
    const kept = await entries({ type: ['photo'] });
    expect(kept.map((r) => r.id)).toEqual([took[2], took[1]]);
    expect(kept[0]).toMatchObject({ kind: 'feed.photo', tags: [`board:${CAM}`, 'cap:fr.camera', `capture:${CAM}/photo`, 'porch'], blobs: [{ role: 'photo', type: 'image/jpeg', width: 640, height: 480 }] });
    expect(kept[0]!.data!.title).toBe(`At ${(kept[0]!.fx as { stamp: string }).stamp}`);
    expect(String(kept[0]!.data!.emoji)).toMatch(/\p{Extended_Pictographic}|\p{Regional_Indicator}/u);
    const picture = await fetch(`${hub.url}/records/blobs/${(kept[0]!.blobs as { hash: string }[])[0]!.hash}`);
    expect([picture.status, picture.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect([...Buffer.from(await picture.arrayBuffer()).subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect((await hub.api.ok<{ captures: CaptureView[] }>('capture_list', { device: 'cam' })).captures).toMatchObject([{ capture: 'cam/photo', entries: 2 }]);
    // Its work folder is gone, and nothing went where a snap of a person goes.
    expect(readdirSync(join(hub.home, 'captures')).filter((f) => f !== '.flow' && !f.startsWith('.'))).toEqual([]);
    expect(existsSync(join(hub.home, 'captures', '.flow')) ? readdirSync(join(hub.home, 'captures', '.flow')) : []).toEqual([]);
  }, 60_000);

  it.skipIf(!FFMPEG)('a video plays as long as it was filmed, a timelapse has a picture for each step', async () => {
    const video = await take({ take: 'video', length_s: 3, size: 'vga' }, 60);
    expect(video).toMatchObject({ status: 'completed', result: { medium: 'video', width: 640, height: 480 } });
    const [v] = await entries({ type: ['video'] });
    const blobs = v!.blobs as { role: string; hash: string; type: string; duration?: number }[];
    expect(blobs.map((b) => [b.role, b.type])).toEqual([['video', 'video/mp4'], ['poster', 'image/jpeg']]);
    expect(blobs[0]!.duration).toBeGreaterThan(2.5);
    expect(blobs[0]!.duration).toBeLessThan(3.6);
    expect(v!.end! - v!.time!).toBeGreaterThan(2);
    const film = await probe(blobs[0]!.hash);
    expect(film).toMatchObject({ codec_name: 'h264', width: 640, height: 480 });
    expect(Number(film.nb_read_frames)).toBe((video.result as { frames: number }).frames);

    const lapse = await take({ take: 'timelapse', length_s: 4, every_s: 1, type: 'sky' }, 60);
    expect(lapse).toMatchObject({ status: 'completed', result: { type: 'sky', medium: 'timelapse', every_s: 1 } });
    expect((lapse.result as { frames: number }).frames).toBeGreaterThanOrEqual(3);
    expect((lapse.result as { frames: number }).frames).toBeLessThanOrEqual(5);
    expect(await entries({ type: ['sky'] })).toMatchObject([{ kind: 'feed.sky', data: { medium: 'timelapse' } }]);
  }, 120_000);

  it('a capture that is cancelled, or whose camera goes, leaves no entry', async () => {
    const before = (await entries()).length;
    const job = await take({ take: 'timelapse', length_s: 600, every_s: 20 });
    await eventually('it runs', async () => (await hub.api.ok<Job>('job_get', { job_id: job.job_id })).status === 'working');
    await hub.api.ok('job_cancel', { job_id: job.job_id });
    expect(await hub.api.ok<Job>('job_wait', { job_id: job.job_id, wait_s: 20 })).toMatchObject({ status: 'cancelled' });
    await cam!.stop();
    await eventually('cam gone', async () => (await hub.api.ok<{ presence: string }>('device_get', { device: 'cam' })).presence !== 'online');
    await expect(hub.api.ok('capture_run', { device: 'cam', name: 'photo', wait_s: 30 })).rejects.toThrow('DEVICE_OFFLINE cam is offline');
    expect(await entries()).toHaveLength(before);
    await camera();
  }, 90_000);
});

describe('a press', () => {
  it('takes a photo and beeps once; three times when the camera is away; a restart loses only what ran', async () => {
    await hub.api.ok('flow_set', {
      name: 'press',
      blocks: {
        press: { trigger: { event: 'pad.button.click' } },
        there: { if: { device: 'cam', is: 'online' }, after: 'press' },
        shot: { capture: 'cam/photo', after: 'there.yes' },
        good: { command: 'pad.buzzer.beep', args: { count: 1 }, after: 'shot.done' },
        bad: { command: 'pad.buzzer.beep', args: { count: 3 }, after: ['there.no', 'shot.failed'] },
      },
    });
    press();
    const first = await eventually('the run', async () => { const [r] = await runs('press'); return r?.state !== 'running' && r; });
    expect(outs(first)).toEqual({ press: 'fired', there: 'yes', shot: 'done', good: 'done' });
    expect(beeps).toEqual([1]);
    expect((await entries({ type: ['photo'], limit: 1 }))[0]).toMatchObject({ id: first.entries[0], data: { flow: 'press', run: first.run } });

    await cam!.stop();
    await eventually('cam gone', async () => (await hub.api.ok<{ presence: string }>('device_get', { device: 'cam' })).presence !== 'online');
    press();
    const second = await eventually('the second run', async () => { const [r] = await runs('press'); return r?.run !== first.run && r?.state !== 'running' && r; });
    expect(outs(second)).toEqual({ press: 'fired', there: 'no', bad: 'done' });
    expect(beeps).toEqual([1, 3]);
    await camera();

    // A timelapse runs, the hub stops and comes back: that run is marked, nothing is taken twice, and a press works.
    await hub.api.ok('trigger_set', { name: 'long', api: true });
    await hub.api.ok('flow_set', { name: 'long', blocks: { t: { trigger: 'long' }, film: { capture: { device: 'cam', take: 'timelapse', length_s: 600, every_s: 20 }, after: 't' }, bad: { command: 'pad.buzzer.beep', args: { count: 5 }, after: 'film.failed' } } });
    await hub.api.ok('trigger_fire', { name: 'long' });
    await eventually('it films', async () => (await hub.api.ok<{ jobs: Job[] }>('job_list')).jobs.some((j) => j.kind === 'capture' && j.status === 'working'));
    const count = (await entries()).length;
    pad!.close();
    await cam!.stop();
    await hub.restart();
    await camera();
    await board();
    expect((await runs('long'))[0]).toMatchObject({ state: 'interrupted' });
    expect(beeps).toEqual([1, 3]);
    expect(await entries()).toHaveLength(count);
    press();
    const third = await eventually('the run after', async () => { const [r] = await runs('press'); return r?.run !== second.run && r?.state !== 'running' && r; });
    expect(outs(third)).toEqual({ press: 'fired', there: 'yes', shot: 'done', good: 'done' });
  }, 150_000);
});
