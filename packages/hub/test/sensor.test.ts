// A device's sensors at the hub (design phone-p1 D2, device-app D3-D9): live samples on /app/stream, sensor_read and
// sensor_record, one stream for a watcher and a recording, a channel as a value of a flow, and that a place is kept
// nowhere. Against a fake phone (fake-phone.ts `sensors`) whose streams are real HTTP POSTs.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Job, SensorChannel, SensorRead, SensorRecord } from '@fractonica/protocol';
import { connect, encodeSampleBlock, type SampleBlock, type StreamDescription, type StreamEvent, type StreamSubscribeOptions } from '@fractonica/sdk';

import { streamInstance } from '../src/apps/stream.ts';
import { FramingError } from '../src/audio/chunked.ts';
import { valueOn } from '../src/flow/refs.ts';
import { HANDLERS } from '../src/ops.ts';
import { liveStreams } from '../src/streams/live.ts';
import { SampleSink, sweepSampleTemps } from '../src/streams/sample-sink.ts';
import { until } from './fake-node.ts';
import { PHONE, phoneHub, type PhoneHub, TOKEN } from './fake-phone.ts';
import { NONE, type SensorName } from './fake-sensors.ts';
import { flowRig, POCKET } from './flow-rig.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) {
    await c();
  }
});
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'fr-sensor-'));
  const prev = process.env.FR_HOME;
  process.env.FR_HOME = home;
  cleanups.push(() => {
    prev === undefined ? delete process.env.FR_HOME : (process.env.FR_HOME = prev);
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}
const phone = () => phoneHub(cleanups, { sensors: true });
const ended = async (p: PhoneHub, job: Job): Promise<Job> => (['completed', 'failed', 'cancelled'].includes(job.status) ? job : p.r.jobs.wait(job.job_id, 20));
const record = async (p: PhoneHub, input: Record<string, unknown>): Promise<Job> => (await HANDLERS.sensor_record({ device: PHONE.alias, seconds: 1, ...input } as never, p.hub)) as Job;
const read = async (p: PhoneHub, instance?: string) => (await HANDLERS.sensor_read({ device: PHONE.alias, ...(instance ? { instance } : {}) }, p.hub)) as SensorRead;
const problem = async (f: () => unknown): Promise<{ code: string; message: string }> => {
  try {
    await f();
  } catch (e) {
    return e as never;
  }
  throw new Error('it was not refused');
};
const rows = (path: string): string[][] => readFileSync(path, 'utf8').trimEnd().split('\n').map((l) => l.split(','));

async function watch(p: PhoneHub, on: SensorName, opts: Omit<StreamSubscribeOptions, 'onEvent'> = {}) {
  const h = await connect({ url: p.url, token: TOKEN, reconnect: { minMs: 20, maxMs: 100 } });
  const w = { blocks: [] as SampleBlock[], stream: null as StreamDescription | null, events: [] as StreamEvent[], off: () => {} };
  const off = h.streams.subscribe(PHONE.alias, on, (b, _bytes, s) => (w.blocks.push(b as SampleBlock), (w.stream = s)), { ...opts, onEvent: (e) => w.events.push(e) });
  w.off = () => {
    off();
    void h.close();
  };
  cleanups.push(() => w.off());
  return w;
}
const waits = (w: { events: StreamEvent[] }) => w.events.flatMap((e) => (e.type === 'waiting' ? [e.reason] : []));

const CHANNELS: SensorChannel[] = [
  { name: 'pressure', quantity: 'pressure', index: 0 },
  { name: 'height', quantity: 'length', index: 1 },
  { name: 'near', quantity: 'near', index: 2 },
];

describe('the CSV of a recording', () => {
  const block = (firstIndex: number, samples: [number, number[]][]) => encodeSampleBlock({ seq: 0, firstIndex }, samples.map(([tUs, values]) => ({ tUs, values })));

  it('a row a sample in the units people read, over the turn of the device\'s clock; a lost sample is counted, not made up', () => {
    const path = join(freshHome(), 'a.csv');
    const s = new SampleSink({ channels: CHANNELS, path });
    s.begin();
    expect(existsSync(path)).toBe(false); // whole or not there
    const before = Date.now() / 1000;
    s.chunk(block(0, [[2 ** 32 - 500_000, [101_325_000, NONE, 0]], [0, [101_330_000, -3400, 1]]]));
    s.chunk(block(5, [[1_000_000, [101_320_000, 0, 1]]]));
    s.finish('done');
    expect(s.path).toBe(path);
    expect(s.counts).toMatchObject({ records: 3, dropped: 3, blocks: 2 });
    expect(s.seconds).toBe(1.5);
    const [head, ...body] = rows(path);
    expect(head).toEqual(['time', 'seconds', 'pressure (hPa)', 'height (m)', 'near']);
    expect(body.map((r) => r.slice(1))).toEqual([
      ['0.000000', '1013.25', '', '0'],
      ['0.500000', '1013.3', '-3.4', '1'],
      ['1.500000', '1013.2', '0', '1'],
    ]);
    // The first sample was taken as long before its block came as the block spans.
    expect(Math.abs(Number(body[0]![0]) - (before - 0.5))).toBeLessThan(0.2);
    expect(s.ranges()).toEqual([
      { min: 1013.2, mean: 1013.25, max: 1013.3 },
      { min: -3.4, mean: -1.7, max: 0 },
      { min: 0, mean: 1, max: 1 },
    ]);
  });

  it('a recording of a stream that goes on takes its seconds and no more, from where it came in', () => {
    const s = new SampleSink({ channels: CHANNELS.slice(0, 1), spanUs: 1_000_000 });
    s.chunk(block(700, [[0, [1]], [400_000, [2]]]));
    expect([s.full, s.counts.dropped]).toEqual([false, 0]);
    s.chunk(block(702, [[800_000, [3]], [1_200_000, [4]]]));
    s.chunk(block(704, [[1_600_000, [5]]]));
    expect([s.full, s.counts.records]).toEqual([true, 3]);
  });

  it('blocks of other channels than the device named are refused, and what a killed hub left is swept', () => {
    expect(() => new SampleSink({ channels: CHANNELS }).chunk(block(0, [[0, [1, 2]]]))).toThrow(FramingError);
    expect(() => new SampleSink({ channels: CHANNELS }).chunk(new Uint8Array(5))).toThrow(FramingError);
    const home = freshHome();
    const left = join(home, 'sensors', 'iphone', 'motion.csv.12-0badf00d.tmp');
    mkdirSync(dirname(left), { recursive: true });
    writeFileSync(left, 'x');
    writeFileSync(join(home, 'sensors', 'iphone', 'motion.csv'), 'kept');
    expect(sweepSampleTemps(join(home, 'sensors'))).toEqual([left]);
    expect(readdirSync(dirname(left))).toEqual(['motion.csv']);
  });
});

describe('live samples', { timeout: 30_000 }, () => {
  it('a watcher starts the sensor and is told what each value is; a second shares it; the last to leave stops it', async () => {
    const p = await phone();
    p.phone.sensors!.skip = 7;
    const a = await watch(p, 'motion', { start: { rateHz: 100 } });
    await until(() => a.blocks.length > 6, 8000, 'samples');
    expect(p.phone.sensors!.starts).toMatchObject([{ on: 'motion', args: { seconds: 0, rate_hz: 100 } }]);
    expect(a.stream).toMatchObject({ kind: 'samples', format: 'smp1', rateHz: 100, seconds: 0 });
    expect(a.stream!.channels!.map((c) => `${c.name} ${c.quantity} ${c.unit} ${c.per}`)).toEqual([
      ...['ax', 'ay', 'az'].map((n) => `${n} acceleration m/s² 1000`),
      ...['gx', 'gy', 'gz'].map((n) => `${n} turn_rate °/s 1000`),
      ...['roll', 'pitch', 'yaw'].map((n) => `${n} angle ° 1000`),
    ]);
    expect(a.blocks[0]).toMatchObject({ seq: 0, firstIndex: 0, channels: 9 });
    expect(a.blocks[3]!.firstIndex - (a.blocks[2]!.firstIndex + a.blocks[2]!.tUs.length)).toBe(7);
    const b = await watch(p, 'motion', { start: {} });
    await until(() => b.blocks.length > 2, 8000, 'the second one\'s samples');
    expect(p.phone.sensors!.starts).toHaveLength(1);
    expect(liveStreams(p.hub).get(PHONE.mac, 'motion')).toMatchObject({ appOwned: true, counts: { dropped: 7 } });
    a.off();
    b.off();
    await until(() => p.phone.sensors!.stops.length === 1, 8000, 'the stop');
  });

  it('a socket that keeps it hears that it was switched off, and has it again when it is on', async () => {
    const p = await phone();
    const w = await watch(p, 'compass', { start: {}, keep: true });
    await until(() => w.blocks.length > 2, 8000, 'samples');
    p.phone.sensors!.set('compass', 'off');
    await until(() => waits(w).includes('off'), 8000, 'waiting off');
    const n = w.blocks.length;
    p.phone.sensors!.set('compass', 'open');
    await until(() => w.blocks.length > n + 2, 8000, 'samples again');
  });

  it('a start takes a rate and nothing of a camera; without a name a sensor is the last thing meant', async () => {
    const p = await phone();
    const w = await watch(p, 'motion', { start: { quality: 10 } });
    await until(() => w.events.some((e) => e.type === 'error'), 8000, 'the refusal');
    expect(w.events.find((e) => e.type === 'error')).toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining('start takes rate_hz, not quality') });
    const dev = p.hub.registry.get(PHONE.mac)!;
    expect((await problem(() => streamInstance(p.hub, dev, undefined))).message).toMatch(/2 streaming instances \(back .*, front .*\)/);
  });
});

describe('sensor_read', { timeout: 30_000 }, () => {
  it('every channel in its unit; a place that rests is waited for, and what it says is kept nowhere', async () => {
    const p = await phone();
    const air = await read(p, 'air');
    expect(air).toMatchObject({ alias: 'iphone', instance: 'air', age_ms: 12, channels: [{ name: 'pressure', quantity: 'pressure', unit: 'hPa' }, { name: 'height', quantity: 'length', unit: 'm' }] });
    expect(air.channels[0]!.value).toBeGreaterThan(1012);
    const place = await read(p, 'place');
    expect(place.channels.map((c) => [c.name, c.unit])).toEqual([['lat', '°'], ['lon', '°'], ['height', 'm'], ['speed', 'm/s'], ['accuracy', 'm']]);
    expect(place.channels[1]!.value).toBe(-40);
    expect(place.channels[2]!.value).toBeNull();
    const all = JSON.stringify([p.r.events.query({ after: 0, limit: 5000 } as never), p.r.jobs.list(100)]);
    expect(all).toContain('air.values');
    expect(all).not.toContain('place.values');
    expect(all).not.toContain('-400000000');
  });

  it('says what stands in the way: which sensor, none such, a camera, one switched off, one the phone uses', async () => {
    const p = await phone();
    expect(await problem(() => read(p))).toMatchObject({ code: 'INVALID_ARGS', message: expect.stringMatching(/6 sensors: name one \(motion, compass, air, near, light, place\)/) });
    expect(await problem(() => read(p, 'soul'))).toMatchObject({ code: 'NOT_FOUND' });
    expect(await problem(() => read(p, 'back'))).toMatchObject({ code: 'INVALID_ARGS', message: 'iphone back is fr.camera, not fr.sensor' });
    p.phone.sensors!.set('place', 'off');
    await until(() => /off/.test(String((p.hub.router as any).info(PHONE.mac)?.properties['place.access'])), 5000);
    expect(await problem(() => read(p, 'place'))).toMatchObject({ code: 'CAPABILITY_UNSUPPORTED', message: 'iphone place is switched off on the device' });
    p.phone.sensors!.set('air', 'taken');
    await until(() => /taken/.test(String((p.hub.router as any).info(PHONE.mac)?.properties['air.access'])), 5000);
    expect(await problem(() => read(p, 'air'))).toMatchObject({ code: 'DEVICE_BUSY', message: 'iphone air is in use on the device itself' });
  });
});

describe('sensor_record', { timeout: 40_000 }, () => {
  it('its seconds, by default to FR_HOME/sensors, with each channel\'s range; whoever watches meanwhile joins it', async () => {
    const home = freshHome();
    const p = await phone();
    const job = await record(p, { instance: 'motion', rate_hz: 100, seconds: 2 });
    await until(() => p.phone.sensors!.running('motion'), 5000);
    const w = await watch(p, 'motion');
    await until(() => w.blocks.length > 2, 5000, 'samples for the watcher');
    expect((await problem(() => record(p, { instance: 'motion' }))).code).toBe('DEVICE_BUSY');
    const end = await ended(p, job);
    expect(end.error).toBeUndefined();
    const r = end.result as unknown as SensorRecord;
    expect(r).toMatchObject({ alias: 'iphone', instance: 'motion', samples: 200, dropped: 0, reason: 'done', device_samples: 200 });
    expect(r.path!.startsWith(join(home, 'sensors', 'iphone', 'motion-'))).toBe(true);
    expect(r.seconds).toBeCloseTo(1.99, 2);
    expect(r.rate_hz).toBeCloseTo(100, 0);
    const [ax, , az] = r.channels;
    expect(ax).toMatchObject({ name: 'ax', unit: 'm/s²' });
    expect(az!.mean).toBeCloseTo(-9.4, 0);
    expect(r.channels.find((c) => c.name === 'yaw')).not.toHaveProperty('mean');
    const csv = rows(r.path!);
    expect(csv).toHaveLength(201);
    expect(csv[0]!.slice(0, 3)).toEqual(['time', 'seconds', 'ax (m/s²)']);
    expect(Number(csv.at(-1)![1]) - Number(csv[1]![1])).toBeCloseTo(1.99, 2);
    const told = p.r.events.query({ after: 0, limit: 5000 } as never).filter((e) => e.type.startsWith('stream.'));
    expect(told.map((e) => [e.type, e.fields!.kind, e.fields!.rate_hz ?? null])).toEqual([['stream.started', 'samples', 100], ['stream.ended', 'samples', null]]);
  });

  it('is taken from the stream somebody watches, and holds it open; told to finish it keeps what came', async () => {
    const home = freshHome();
    const p = await phone();
    const w = await watch(p, 'compass', { start: { rateHz: 20 } });
    await until(() => w.blocks.length > 1, 5000);
    const out = join(home, 'way.csv');
    const job = await record(p, { instance: 'compass', seconds: 0, out });
    await until(() => p.r.jobs.get(job.job_id)!.stage === 'streaming', 5000);
    const n = w.blocks.length;
    await until(() => w.blocks.length > n + 3, 5000);
    w.off();
    await new Promise((r) => setTimeout(r, 300));
    expect(p.phone.sensors!.stops).toEqual([]);
    p.r.jobs.finish(job.job_id);
    const end = await ended(p, job);
    expect(end.result).toMatchObject({ path: out, shared: true, reason: 'stopped', dropped: 0 });
    expect(rows(out).length - 1).toBe((end.result as unknown as SensorRecord).samples);
    expect(p.phone.sensors!.starts).toHaveLength(1);
    await until(() => p.phone.sensors!.stops.length === 1, 5000); // the last to hold it left
  });

  it('a place recorded on purpose is in its file, not in the job', async () => {
    const home = freshHome();
    const p = await phone();
    const end = await ended(p, await record(p, { instance: 'place', seconds: 1, out: join(home, 'walk.csv') }));
    const r = end.result as unknown as SensorRecord;
    expect(r.channels.slice(0, 2)).toEqual([{ name: 'lat', quantity: 'position', unit: '°', min: null, max: null }, { name: 'lon', quantity: 'position', unit: '°', min: null, max: null }]);
    expect(r.channels[4]).toMatchObject({ name: 'accuracy', min: 8, max: 8 });
    expect(rows(r.path!)[1]!.slice(3, 5)).toEqual(['-40', '']);
  });

  it('refuses a path outside FR_HOME and another kind of file, and leaves nothing when the sensor is off', async () => {
    const home = freshHome();
    const p = await phone();
    for (const out of ['/tmp/x.csv', 'x.csv', join(home, 'x.txt')]) {
      expect((await problem(() => record(p, { instance: 'air', out }))).code).toBe('INVALID_ARGS');
    }
    p.phone.sensors!.set('air', 'off');
    await until(() => /off/.test(String((p.hub.router as any).info(PHONE.mac)?.properties['air.access'])), 5000);
    const end = await ended(p, await record(p, { instance: 'air', out: join(home, 'no.csv') }));
    expect(end).toMatchObject({ status: 'failed', error: { code: 'CAPABILITY_UNSUPPORTED' } });
    expect(readdirSync(home).filter((f) => f.includes('no.csv'))).toEqual([]);
  });
});

describe('a channel as a value of a flow', { timeout: 30_000 }, () => {
  it('sets a trigger off in the unit people read, is captured as a value and as a curve, and is listed', async () => {
    const r = await flowRig({ sensors: true });
    cleanups.push(() => r.close());
    // Set before the phone ever said what it measures: the name is taken as it is.
    await r.op('trigger_set', { name: 'storm', value: 'pocket.air.pressure', below: 1000 });
    await r.op('flow_set', { name: 'warn', blocks: { low: { trigger: 'storm' }, keep: { after: 'low', entry: { title: '{low.measures} {low.reading}' } } } });
    r.say(POCKET, 'air', 'names', 'pressure height');
    r.say(POCKET, 'air', 'quantities', ['pressure', 'length']);
    r.say(POCKET, 'air', 'values', [101_325_000, NONE]);
    expect(r.entries()).toHaveLength(0);
    r.say(POCKET, 'air', 'values', [99_912_000, 12_000]);
    await until(() => r.entries().length === 1, 5000, 'the entry');
    expect(r.entries()[0]!.data).toMatchObject({ title: 'air pressure 999.12 hPa' });

    const blocks = (await r.op('flow_blocks', { device: 'pocket' })).devices[0];
    expect(blocks.values).toEqual(expect.arrayContaining([
      { value: 'pocket.air.pressure', unit: 'hPa', measures: 'air pressure', now: 999.12 },
      { value: 'pocket.air.height', unit: 'm', measures: 'air height', now: 12 },
    ]));
    expect(JSON.stringify(blocks.values)).not.toContain('air.names');
    expect(blocks.captures).toContainEqual({ take: 'curve', from: 'air.pressure' });
    expect(await problem(() => r.op('trigger_set', { name: 'no', value: 'pocket.air.presure', below: 1 }))).toMatchObject({ code: 'NOT_FOUND', message: expect.stringContaining('measures no presure: pressure, height') });

    const take = async (spec: Record<string, unknown>) => {
      const job = (await r.op('capture_take', { device: 'pocket', ...spec, wait_s: 10 })) as Job;
      expect(job.error).toBeUndefined();
      return r.entries().find((e) => e.id === (job.result as any).entry)!.data as Record<string, any>;
    };
    expect(await take({ take: 'value', from: 'air.height' })).toMatchObject({ value: 12, unit: 'm', measures: 'air height' });
    expect(await take({ take: 'curve', from: 'air.pressure', length_s: 60 })).toMatchObject({ min: 999.12, max: 1013.25, unit: 'hPa', measures: 'air pressure' });
  });

  it('a sensor that says nothing by itself is no value of a flow', async () => {
    const p = await phone();
    const dev = p.hub.registry.get(PHONE.mac)!;
    await until(() => (p.hub.router as any).info(PHONE.mac)?.properties['place.names'], 5000);
    expect((await problem(() => valueOn(p.hub, dev, 'place.lat', true))).message).toMatch(/only when somebody asks/);
    expect(valueOn(p.hub, dev, 'compass.heading', true)).toMatchObject({ member: 'heading', property: { unit: '°' }, channel: { quantity: 'angle' } });
  });
});
