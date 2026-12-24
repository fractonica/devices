// Sensor op handlers (packages/protocol/src/ops/sensor.ts; design phone-p1 D2, device-app D3-D9), spread into HANDLERS:
// - sensor_read (query): the instance's `read`, asked again while a quiet one (a phone's place) gets its first value.
//   What it answers is written nowhere: no event, no log, no row.
// - sensor_record (job): fr.sensor stream_start on the shared stream job (streams/job.ts), its samples written to a CSV
//   under FR_HOME. While somebody watches the sensor it is taken from that stream instead.
// beginSensorStream is shared with /app/stream (streams/kinds.ts), whose `start` begins a stream of seconds 0.

import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { paths } from '@fractonica/host';
import { FrError, type JobOrigin, MAX_WAIT_S, NO_VALUE, QUANTITIES, type SensorChannel, sensorChannels, type SensorOpName, type SensorRead, type SensorRecord, sensorValue } from '@fractonica/protocol';
import { SAMPLE_FORMAT, type StreamEndedReason } from '@fractonica/sdk/wire';

import { onlineDevice, sleep, startFailed } from '../audio/common.ts';
import { stamp, unusedPath } from '../camera/ops.ts';
import type { Device, Handler, HubContext, OpInput } from '../context.ts';
import { underHome } from '../display/ops.ts';
import type { JobCtx } from '../jobs.ts';
import { readLockPid } from '../lock.ts';
import type { PortCap } from '../router/caps.ts';
import { routerInfo } from '../router/index.ts';
import { instancesOf, sendCommandTo } from '../router/ops.ts';
import { beginBlockStream, type BegunStream, noData, round3, routesOf } from '../streams/job.ts';
import { type LiveStream, liveStreams, streamBusy } from '../streams/live.ts';
import { SampleSink, sweepSampleTemps } from '../streams/sample-sink.ts';

export const SENSOR_CAP = 'fr.sensor';
/** `read`'s RESULT. */
const READ_TIMEOUT_MS = 5000;
/** A quiet sensor is asked again this often, for as long as it measures on for one `read` (15 s). */
const ASK_AGAIN_MS = 700;
const READ_FOR_MS = 15_000;

/**
 * The device's `name` instance (checked to be fr.sensor), else its only one: a phone has several and which one is meant
 * is not to be guessed.
 */
export function sensorInstance(hub: HubContext, dev: Device, name: string | undefined): PortCap {
  const instances = instancesOf(hub, dev);
  const sensors = instances?.filter((c) => c.cap === SENSOR_CAP) ?? [];
  const list = sensors.map((c) => c.name).join(', ');
  const remediation = [{ tool: 'capability_list', args: { device: dev.alias }, cli: `fr caps ls --device ${dev.alias}` }];
  if (name === undefined) {
    if (!sensors.length) {
      const names = instances ? instances.map((c) => `${c.name} (${c.cap})`).join(', ') || 'none' : 'unknown: no manifest or descriptor for its firmware';
      throw new FrError('CAPABILITY_UNSUPPORTED', `${dev.alias} has no ${SENSOR_CAP} instance (instances: ${names})`, { remediation });
    }
    if (sensors.length > 1) {
      throw new FrError('INVALID_ARGS', `${dev.alias} has ${sensors.length} sensors: name one (${list})`);
    }
    return sensors[0];
  }
  const inst = instances?.find((c) => c.name === name);
  if (!inst) {
    throw new FrError('NOT_FOUND', `${dev.alias} has no instance ${name}${list ? ` (its sensors: ${list})` : ''}`, { remediation });
  }
  if (inst.cap !== SENSOR_CAP) {
    throw new FrError('INVALID_ARGS', `${dev.alias} ${inst.name} is ${inst.cap}, not ${SENSOR_CAP}`);
  }
  return inst;
}

/** A device that connected this moment has this long to say what it measures. */
const SAYS_WITHIN_MS = 2000;
async function channelsSoon(hub: HubContext, dev: Device, inst: PortCap): Promise<SensorChannel[]> {
  for (const until = Date.now() + SAYS_WITHIN_MS; Date.now() < until; await sleep(50)) {
    try {
      return channelsOf(hub, dev, inst);
    } catch {
      // not yet
    }
  }
  return channelsOf(hub, dev, inst);
}

/** What each value of the instance is: it says so itself when it connects. */
export function channelsOf(hub: HubContext, dev: Device, inst: PortCap): SensorChannel[] {
  const props = routerInfo(hub.router, dev.device_id)?.properties;
  const channels = sensorChannels(props?.[`${inst.name}.names`], props?.[`${inst.name}.quantities`]);
  if (!channels) {
    throw new FrError('DEVICE_BUSY', `${dev.alias} has not said yet what its ${inst.name} measures`, { hint: 'it says so when it connects: ask again in a moment' });
  }
  return channels;
}

// ---- files ----

/** FR_HOME/sensors: where recordings go by default, and where the start sweep looks for what a killed hub left. */
export const sensorsRoot = (): string => join(resolve(paths.home()), 'sensors');

export const sweepSampleTempsAtStart = (): string[] => (readLockPid(paths.lock()) === process.pid ? sweepSampleTemps(sensorsRoot()) : []);

/** `out` checked: an absolute .csv under FR_HOME, resolved. */
export function checkSensorOut(out: string): string {
  if (!isAbsolute(out)) {
    throw new FrError('INVALID_ARGS', `out must be an absolute path (got ${out}): the hub writes it, and its working directory is not yours`);
  }
  const o = resolve(out);
  if (!/\.csv$/i.test(o)) {
    throw new FrError('INVALID_ARGS', `out ${out} must name a .csv file`);
  }
  if (!underHome(o)) {
    const home = resolve(paths.home());
    throw new FrError('INVALID_ARGS', `out ${out} is outside FR_HOME (${home}): the hub writes recordings only under FR_HOME`, {
      hint: `give a path under ${home} (e.g. ${join(home, 'sensors', 'run.csv')}) and copy the file from there`,
    });
  }
  return o;
}

// ---- sensor_read ----

async function read(hub: HubContext, dev: Device, inst: PortCap): Promise<SensorRead> {
  const until = Date.now() + READ_FOR_MS;
  for (;;) {
    const o = await sendCommandTo(hub, dev, inst.name, 'read', {}, { ack: 'result', timeoutMs: READ_TIMEOUT_MS });
    if (o.status === 'ok') {
      const channels = await channelsSoon(hub, dev, inst);
      const f = (o.fields ?? {}) as { values?: unknown; age_ms?: number };
      const raw = Array.isArray(f.values) ? f.values : [];
      return {
        device: dev.device_id,
        alias: dev.alias,
        instance: inst.name,
        channels: channels.map((c) => ({ name: c.name, quantity: c.quantity, unit: QUANTITIES[c.quantity].unit, value: sensorValue(raw[c.index] ?? NO_VALUE, c.quantity) })),
        age_ms: f.age_ms ?? 0,
      };
    }
    if (o.status !== 'busy' || o.details?.access === 'taken') {
      throw startFailed(dev, inst.name, 'read', o);
    }
    if (Date.now() + ASK_AGAIN_MS >= until) {
      throw new FrError('TIMEOUT', `${dev.alias} ${inst.name} has no value yet after ${READ_FOR_MS / 1000} s`, {
        hint: 'a place needs a view of the sky or a network it knows; the person who holds the device may also have to allow it there',
      });
    }
    await sleep(ASK_AGAIN_MS);
  }
}

// ---- streams ----

export interface SensorStreamRequest {
  dev: Device;
  inst: PortCap;
  seconds: number;
  rateHz?: number;
  out?: string;
  live: boolean;
  /** Began by an /app/stream `start` (stopped when its last starter leaves). */
  appOwned?: boolean;
  /** The hub whose client asked for it through the hubs' link (design multi-hub-m2 §8). */
  via?: string;
  origin?: JobOrigin;
}

/** What a recording says of its channels: a place's range would put the place itself into the job's row, so it is left to the file. */
function told(channels: readonly SensorChannel[], sink: SampleSink): SensorRecord['channels'] {
  const ranges = sink.ranges();
  return channels.map((c, i) => {
    const { min, mean, max } = ranges[i];
    const head = { name: c.name, quantity: c.quantity, unit: QUANTITIES[c.quantity].unit };
    // The mean of angles that turn over at a full circle is none.
    return c.quantity === 'position' ? { ...head, min: null, max: null } : { ...head, min, ...(c.quantity === 'angle' ? {} : { mean }), max };
  });
}

/** What fr.sensor's config gives a stream that names no rate. */
const RATE_HZ = 50;
/** The rate to expect of a stream: a sensor gives no more than its `max_hz`. */
export function expectedRate(inst: PortCap, asked?: number): number {
  const max = (inst.traits as { max_hz?: number } | undefined)?.max_hz;
  return Math.min(asked ?? RATE_HZ, max || Number.POSITIVE_INFINITY);
}

const rateOf = (samples: number, seconds: number): number => (seconds > 0 && samples > 1 ? round3((samples - 1) / seconds) : 0);

/** Starts a stream of samples (streams/job.ts): DEVICE_BUSY while one runs on the instance. */
export function beginSensorStream(hub: HubContext, req: SensorStreamRequest): BegunStream {
  const { dev, inst } = req;
  const channels = channelsOf(hub, dev, inst);
  const rate = req.rateHz !== undefined ? { rate_hz: req.rateHz } : {};
  return beginBlockStream<SampleSink, SensorRecord>(hub, {
    dev,
    inst,
    seconds: req.seconds,
    live: req.live,
    job: 'sensor',
    counts: 'samples',
    routes: routesOf(hub, 'sensor streams'),
    info: { kind: 'samples', format: SAMPLE_FORMAT, rate_hz: expectedRate(inst, req.rateHz), channels: channels.map(({ name, quantity }) => ({ name, quantity, unit: QUANTITIES[quantity].unit, per: QUANTITIES[quantity].per })) },
    args: rate,
    told: rate,
    says: req.rateHz !== undefined ? `${req.rateHz} samples a second` : "at the device's own rate",
    finish: true,
    sink(hooks) {
      if (req.out) {
        mkdirSync(dirname(req.out), { recursive: true });
      }
      return new SampleSink({ channels, ...(req.out ? { path: req.out } : {}), ...hooks });
    },
    answer: ({ streamId, sink, reason, dropped, device, http }) => ({
      device: dev.device_id,
      alias: dev.alias,
      instance: inst.name,
      stream_id: streamId,
      ...(sink.path ? { path: sink.path } : {}),
      channels: told(channels, sink),
      seconds: round3(sink.seconds),
      samples: sink.counts.records,
      dropped,
      rate_hz: rateOf(sink.counts.records, sink.seconds),
      reason,
      ...(device ? { device_samples: device.records, device_dropped: device.dropped } : {}),
      ...http,
    }),
    ...(req.out ? { out: req.out } : {}),
    ...(req.appOwned ? { appOwned: true } : {}),
    ...(req.via ? { via: req.via } : {}),
    ...(req.origin ? { origin: req.origin } : {}),
  });
}

/**
 * A recording of a stream somebody watches: a watcher that writes, and holds the stream open until it has its seconds.
 * No stream.* events: the stream began before it and may go on after it.
 */
async function recordShared(hub: HubContext, ctx: JobCtx, dev: Device, inst: PortCap, seconds: number, out: string, s: LiveStream): Promise<SensorRecord> {
  const id = s.info.stream_id;
  const channels = channelsOf(hub, dev, inst);
  mkdirSync(dirname(out), { recursive: true });
  const sink = new SampleSink({ channels, path: out, spanUs: seconds > 0 ? seconds * 1e6 : Number.POSITIVE_INFINITY });
  ctx.stage('streaming');
  ctx.log(`stream ${id}, which is being watched: ${seconds ? `${seconds} s` : 'until stopped'} of it to ${out}`);
  let failed: unknown;
  let finish!: (reason: StreamEndedReason) => void;
  const over = new Promise<StreamEndedReason>((res) => (finish = res));
  try {
    sink.begin();
    const off = liveStreams(hub).subscribe(
      dev.device_id,
      inst.name,
      {
        gaps: 0,
        started: () => finish('net_lost'), // another stream: the one recorded is over
        ended: (f) => finish(f.reason),
        block: (bytes) => {
          try {
            sink.chunk(bytes);
          } catch (e) {
            failed ??= e; // the disk full, say: the recording's failure, not the watchers'
            finish('error');
          }
          if (sink.full) {
            finish('done');
          }
        },
      },
      true,
    );
    let reason: StreamEndedReason;
    try {
      const enough = AbortSignal.any([ctx.signal, ctx.finish]);
      reason = await Promise.race([
        over,
        new Promise<StreamEndedReason>((res) => (enough.aborted ? res('stopped') : enough.addEventListener('abort', () => res('stopped'), { once: true }))),
        // The device's clock says when it is full; a stream that gives nothing any more is not waited for.
        ...(seconds > 0 ? [sleep(seconds * 1000 + 10_000, enough).then((): StreamEndedReason => (enough.aborted ? 'stopped' : 'timeout'))] : []),
      ]);
    } finally {
      off();
    }
    if (failed) {
      throw failed;
    }
    if (!sink.counts.blocks && reason !== 'stopped') {
      throw noData(dev, id, 'samples', undefined, reason === 'timeout' ? undefined : reason);
    }
    sink.finish(reason === 'stopped' || reason === 'timeout' ? reason : 'done');
    return {
      device: dev.device_id,
      alias: dev.alias,
      instance: inst.name,
      stream_id: id,
      ...(sink.path ? { path: sink.path } : {}),
      channels: told(channels, sink),
      seconds: round3(sink.seconds),
      samples: sink.counts.records,
      dropped: sink.counts.dropped,
      rate_hz: rateOf(sink.counts.records, sink.seconds),
      reason,
      shared: true,
    };
  } catch (e) {
    sink.finish('revoked'); // a failed job leaves no file (a no-op once finished)
    throw e;
  }
}

export const SENSOR_HANDLERS: Record<SensorOpName, Handler> = {
  sensor_read: (input: OpInput<'sensor_read'>, hub) => {
    const dev = onlineDevice(hub, input.device);
    return read(hub, dev, sensorInstance(hub, dev, input.instance));
  },

  sensor_record: async (input: OpInput<'sensor_record'>, hub) => {
    const given = input.out !== undefined ? checkSensorOut(input.out) : undefined;
    routesOf(hub, 'sensor streams');
    const dev = onlineDevice(hub, input.device);
    const inst = sensorInstance(hub, dev, input.instance);
    await channelsSoon(hub, dev, inst);
    const out = given ?? unusedPath(join(sensorsRoot(), dev.alias, `${inst.name}-${stamp()}.csv`));
    const running = liveStreams(hub).get(dev.device_id, inst.name);
    let jobId: string;
    if (running) {
      if (!running.appOwned || running.stopping) {
        throw streamBusy(running);
      }
      jobId = hub.jobs.start('sensor', [dev.device_id], [`sensor.shared:${dev.device_id}:${inst.name}`], (ctx) => recordShared(hub, ctx, dev, inst, input.seconds, out, running), undefined, { finish: true }).job_id;
    } else {
      jobId = beginSensorStream(hub, { dev, inst, seconds: input.seconds, out, live: true, ...(input.rate_hz !== undefined ? { rateHz: input.rate_hz } : {}) }).jobId;
    }
    return hub.jobs.wait(jobId, Math.min(input.wait_s ?? 0, MAX_WAIT_S));
  },
};
