// One flow over two hubs (design flow-f1 D7), with two real hub processes joined into one network: the button is a board
// of this hub, the camera one of the other. The press, the question whether the camera is there, the photo, the beep and
// the entry all work across the hubs' link, and the flow acts once: the other hub knows nothing of it. A film of that
// camera outlives a break of the link, and one that is cancelled leaves nothing behind (ffmpeg, else skipped).

import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Job, RecordView, RunView } from '@fractonica/protocol';
import { encodeMember, findCap } from '@fractonica/protocol/gen';

import { type FakeCamera, startFakeCamera } from '../../../tools/fake-camera.ts';
import { ffmpegPath } from '../src/flow/video.ts';
import { FakeNode } from './fake-node.ts';
import { type RealHub, startRealHub } from './real-hub.ts';

const CAM = 'aabbcc2a0001';
const PAD = 'aabbcc2a0002';
const button = findCap('fr.button')!;
const buzzer = findCap('fr.buzzer')!;
let here: RealHub;
let there: RealHub;
let cam: FakeCamera | null = null;
let pad: FakeNode | null = null;
let beeps = 0;

async function eventually<T>(what: string, get: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = await get().catch(() => null);
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
let epoch = 20;
/** The camera switched on, or on again. */
async function camera(): Promise<void> {
  await cam?.stop();
  const c = await row(here, 'cam');
  cam = await startFakeCamera({ mac: CAM, addr: c.addr, net: c.net, alias: 'cam', aliasRev: c.alias_rev, epoch: ++epoch, hub: there.node });
}
interface Row { addr: number; net: number; alias: string; alias_rev: number; presence: string; at: string | null }
const row = (hub: RealHub, device: string) => hub.api.ok<Row>('device_get', { device });

beforeAll(async () => {
  [here, there] = await Promise.all([startRealHub(), startRealHub()]);
  await here.api.ok('network_set', { ssid: 'lab-wifi' });
  await here.api.ok('device_enroll', { device_id: CAM, chip: 'esp32', profile: 'cam', alias: 'cam' });
  await here.api.ok('device_enroll', { device_id: PAD, chip: 'esp32c6', profile: 'c6-pad', alias: 'pad' });
  await here.api.ok('hub_name_set', { name: 'here' });
  await there.api.ok('hub_name_set', { name: 'there' });
  await there.api.ok('network_join', { hub: here.url });
  await there.restart();
  await eventually('the rows at the other hub', async () => (await row(there, 'cam')).alias === 'cam' && (await row(there, 'pad')).alias === 'pad');
  await camera();
  const p = await row(here, 'pad');
  pad = new FakeNode({ mac: PAD, addr: p.addr, net: p.net, alias: 'pad', aliasRev: p.alias_rev, epoch: 12, fwPrefix: '0a0b0c0d0e0f0a0b', hub: { tcp: here.node.tcp, udp: here.node.udp } });
  pad.describeAs([{ port: 1, cap_id: button.id, name: 'button' }, { port: 2, cap_id: buzzer.id, name: 'buzzer' }]);
  pad.handlers.set(`2/${buzzer.commands.find((x) => x.name === 'beep')!.id}`, () => void beeps++);
  await pad.connect();
  await eventually('both boards online', async () => (await row(here, 'cam')).presence === 'online' && (await row(here, 'pad')).presence === 'online');
}, 90_000);
afterAll(async () => {
  pad?.close();
  await cam?.stop();
  await Promise.all([here?.stop(), there?.stop()]);
}, 30_000);

it('a press here takes a photo there, once', async () => {
  expect((await row(here, 'cam')).at).toBe('there');
  const blocks = {
    press: { trigger: { event: 'pad.button.click' } },
    is: { if: { device: 'cam', is: 'online' }, after: 'press' },
    shot: { capture: { device: 'cam', take: 'photo', size: 'vga' }, after: 'is.yes' },
    good: { command: 'pad.buzzer.beep', args: { count: 1 }, after: 'shot.done' },
  };
  await here.api.ok('flow_set', { name: 'press', blocks });
  const press = () => pad!.event(1, button.events.find((e) => e.name === 'click')!.id, (encodeMember('fr.button', 'event', 'click', { count: 1 }) as { value: Uint8Array }).value);
  press();
  const run = await eventually('the run', async () => {
    const [r] = (await here.api.ok<{ runs: RunView[] }>('flow_runs', { name: 'press' })).runs;
    return r && r.state !== 'running' && r;
  });
  expect(Object.fromEntries(run.blocks.map((b) => [b.block, b.out]))).toEqual({ press: 'fired', is: 'yes', shot: 'done', good: 'done' });
  expect(beeps).toBe(1);
  const mine = (await here.api.ok<{ records: RecordView[] }>('feed_list', {})).records;
  expect(mine).toMatchObject([{ id: run.entries[0], kind: 'feed.photo', data: { alias: 'cam' }, blobs: [{ role: 'photo', width: 640, height: 480 }] }]);
  expect((await there.api.ok<{ flows: unknown[] }>('flow_list')).flows).toEqual([]);
  expect((await there.api.ok<{ records: RecordView[] }>('feed_list', {})).records).toEqual([]);

  // The same flow the other way round: made at the hub that has the camera, set off by the button that is not there.
  await here.api.ok('flow_set', { name: 'press', turn: 'off' });
  await there.api.ok('flow_set', { name: 'press', blocks });
  press();
  const other = await eventually('the run at the other hub', async () => {
    const [r] = (await there.api.ok<{ runs: RunView[] }>('flow_runs', { name: 'press' })).runs;
    return r && r.state !== 'running' && r;
  });
  expect(other).toMatchObject({ state: 'done', entries: [expect.any(String)] });
  expect(beeps).toBe(2);
}, 60_000);

describe.skipIf(!ffmpegPath())('a film of the camera there', () => {
  const start = async (name: string, length_s: number) => {
    await here.api.ok('capture_set', { device: 'cam', name, take: 'video', length_s, size: 'vga' });
    return here.api.ok<Job>('capture_run', { device: 'cam', name });
  };
  const job = (id: string) => here.api.ok<Job>('job_get', { job_id: id });
  const pictures = () => {
    try {
      return readdirSync(join(here.home, 'captures', '.flow'));
    } catch {
      return [];
    }
  };

  it('goes on when the link breaks for a while', async () => {
    const { job_id } = await start('film', 14);
    await new Promise((r) => setTimeout(r, 3000));
    process.kill(there.pid()!, 'SIGSTOP');
    try {
      await eventually('the other hub away', async () => (await row(here, 'cam')).presence === 'unknown', 15_000);
    } finally {
      process.kill(there.pid()!, 'SIGCONT');
    }
    const done = await eventually('the film', async () => {
      const j = await job(job_id);
      return !['queued', 'working'].includes(j.status) && j;
    }, 60_000);
    expect(done).toMatchObject({ status: 'completed', result: { medium: 'video', device: 'cam', width: 640, height: 480 } });
    const [film] = (await here.api.ok<{ records: RecordView[] }>('feed_list', { type: ['video'] })).records;
    expect((film!.blobs as { role: string }[]).map((b) => b.role)).toEqual(['video', 'poster']);
    expect(pictures()).toEqual([]);
  }, 100_000);

  it('cancelled, it stops there too and leaves no pictures here', async () => {
    await camera(); // the stand-in does not connect again by itself, as a board does
    await eventually('the camera back', async () => (await row(here, 'cam')).presence === 'online');
    const { job_id } = await start('film', 30);
    await new Promise((r) => setTimeout(r, 3000));
    await here.api.ok('job_cancel', { job_id });
    await eventually('the end', async () => (await job(job_id)).status === 'cancelled');
    // The camera is free at once: a photo does not wait for the thirty seconds to pass.
    await here.api.ok('capture_set', { device: 'cam', name: 'still', take: 'photo', size: 'vga' });
    expect(await here.api.ok<Job>('capture_run', { device: 'cam', name: 'still', wait_s: 15 })).toMatchObject({ status: 'completed' });
    expect(pictures()).toEqual([]);
    expect((await here.api.ok<{ records: RecordView[] }>('feed_list', { type: ['video'] })).records).toHaveLength(1);
  }, 60_000);
});
