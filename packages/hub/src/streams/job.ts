// The job of a stream of blocks (fr.csi records, fr.sensor samples; design csi-c1 D11-D13, phone-p1 D2): issues a stream
// id on the generic route (route.ts), sends the instance's stream_start, and the device POSTs its blocks to the node
// HTTP listener, where the sink of the kind counts them, writes them when asked to, and hands them live to /app/stream
// (live.ts). It ends on the device's stream_ended or the POST's end (the other gets a grace; with no stream_ended its
// reason is the POST's end), at seconds + 10 s (then stream_stop: reason timeout), or when cancelled (stream_stop at
// once: reason stopped, and the job still answers what came). Once one of these came the stream is `stopping`: an app's
// `start` then begins the next one after it. Hub events: stream.started (first block) and stream.ended.
// The kinds differ in their sink, their arguments and their answer (csi/ops.ts, sensor/ops.ts); fr.camera has a job of
// its own (camera/ops.ts), whose streams carry more than one use.

import { FrError, type Job, type JobOrigin } from '@fractonica/protocol';
import type { StreamEndedReason, StreamInfo } from '@fractonica/sdk/wire';

import { EVENT_GRACE_MS, nextCapEvent, POST_GRACE_MS, sleep, startFailed, within } from '../audio/common.ts';
import type { Device, HubContext, HubEvent } from '../context.ts';
import { guarded } from '../crash.ts';
import type { JobCtx } from '../jobs.ts';
import { nowUs } from '../ring.ts';
import type { PortCap } from '../router/caps.ts';
import { sendCommandTo } from '../router/ops.ts';
import { type LiveStream, liveStreams, stopAnywhere, type StreamCounts, streamBusy } from './live.ts';
import type { StreamEndReason, StreamRoutes, StreamSink, StreamTicket } from './route.ts';

/** A command's RESULT (stream_start, stream_stop). */
export const STREAM_CMD_TIMEOUT_MS = 5000;
/** Past a stream's own length, how long the hub waits for its end (as A1's: seconds + 10 s). */
export const STREAM_DEADLINE_SLACK_MS = 10_000;

/** The generic stream route of the node HTTP listener; CAPABILITY_UNSUPPORTED when it is not running. */
export function routesOf(hub: HubContext, what: string): StreamRoutes {
  const routes = hub.ota?.streams?.();
  if (!routes || hub.ota.httpPort() === null) {
    const why = hub.ota?.listenError();
    throw new FrError('CAPABILITY_UNSUPPORTED', `the hub's node HTTP listener is not running${why ? ` (${why})` : ''}: ${what} ride it, never the hub link (design csi-c1 D11)`, {
      remediation: [{ tool: 'hub_status', cli: 'fr hub status' }],
    });
  }
  return routes;
}

export interface BlockSink extends StreamSink {
  readonly counts: StreamCounts;
  /** The finished file's path. */
  readonly path: string | null;
}

/** What the sink of a kind calls. */
export interface SinkHooks {
  /** Each block's exact bytes, after it was counted: the live fan-out. */
  onBlock?: (bytes: Uint8Array) => void;
  onFirst: () => void;
}

export interface BlockStreamRequest<S extends BlockSink, R> {
  dev: Device;
  inst: PortCap;
  /** 0: until stopped. */
  seconds: number;
  /** What the stream is, as /app/stream tells it. */
  info: Omit<StreamInfo, 'stream_id' | 'seconds'>;
  /** stream_start's arguments besides the id and the length. */
  args: Record<string, unknown>;
  /** stream.started's fields besides the ones every stream has. */
  told: Record<string, unknown>;
  /** `records` or `samples`: what it counts, and stream_ended's field of them. */
  counts: 'records' | 'samples';
  /** For the job's log. */
  says: string;
  job: Job['kind'];
  routes: StreamRoutes;
  sink(hooks: SinkHooks): S;
  answer(end: BlockStreamEnd<S>): R;
  /** The file being written. */
  out?: string;
  live: boolean;
  /** Began by an /app/stream `start` (stopped when its last starter leaves). */
  appOwned?: boolean;
  /** The hub whose client asked for it through the hubs' link (design multi-hub-m2 §8). */
  via?: string;
  /** The job may be told to finish early and keep what came (jobs.ts). */
  finish?: boolean;
  origin?: JobOrigin;
}

/** A stream that ended, for the kind's answer. */
export interface BlockStreamEnd<S> {
  streamId: number;
  sink: S;
  reason: StreamEndedReason;
  /** The device's own figure when it gave one, else the hub's count. */
  dropped: number;
  /** Wall time from the first block to the last. */
  seconds: number;
  /** What the device counted (stream_ended). */
  device?: { records: number | undefined; dropped: number | undefined };
  /** How its POST ended, when that was not the last chunk. */
  http?: { http_end: StreamEndReason; http_error?: string };
}

export interface BegunStream {
  jobId: string;
  stream: LiveStream;
}

export const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** The stream's end reason from its POST's end, when the device sent no stream_ended (`revoked` is the hub's failure). */
export const reasonOfPost = (r: StreamEndReason): Exclude<StreamEndReason, 'revoked'> => (r === 'revoked' ? 'error' : r);

/**
 * Starts the job: refuses DEVICE_BUSY while a stream runs on the instance, issues its id, registers it with the live
 * registry (subscribers waiting on the instance hear stream.started now), then runs it.
 */
export function beginBlockStream<S extends BlockSink, R>(hub: HubContext, req: BlockStreamRequest<S, R>): BegunStream {
  const live = liveStreams(hub);
  const { dev, inst } = req;
  const running = live.get(dev.device_id, inst.name);
  if (running) {
    throw streamBusy(running);
  }
  let firstBlock = () => {};
  const sink = req.sink({ ...(req.live ? { onBlock: (bytes: Uint8Array) => live.block(dev.device_id, inst.name, bytes) } : {}), onFirst: () => firstBlock() });
  const ticket = req.routes.issue({ device: dev.device_id, kind: req.info.kind, format: req.info.format, sink });
  const stopper = new AbortController();
  const stream: LiveStream = {
    device: dev.device_id,
    alias: dev.alias,
    instance: inst.name,
    info: { stream_id: ticket.id, ...req.info, seconds: req.seconds },
    counts: sink.counts,
    ...(req.out ? { path: req.out } : {}),
    appOwned: req.appOwned === true,
    ...(req.via ? { via: req.via } : {}),
    live: req.live,
    stop: () => stopper.abort(),
    cut: () => ticket.stop('net_lost'),
    pastGaps: 0,
  };
  live.register(stream);
  let job;
  try {
    job = hub.jobs.start(
      req.job,
      [dev.device_id],
      [`${req.job}:${dev.device_id}:${inst.name}`],
      (ctx) => streamJob(hub, ctx, req, { ticket, sink, stream, stopper: stopper.signal, onFirst: (fn) => (firstBlock = fn) }) as Promise<Record<string, unknown>>,
      req.origin,
      { finish: req.finish === true },
    );
  } catch (e) {
    ticket.stop('revoked');
    live.end(dev.device_id, inst.name, { t: 'stream.ended', stream_id: ticket.id, reason: 'error', records: 0, dropped: 0 });
    throw e;
  }
  stream.jobId = job.job_id;
  return { jobId: job.job_id, stream };
}

function publish(hub: HubContext, dev: Device, type: 'stream.started' | 'stream.ended', fields: Record<string, unknown>): void {
  hub.events.publish({ type, device: dev.device_id, alias: dev.alias, t_hub_us: nowUs(), fields });
}

interface StreamParts<S> {
  ticket: StreamTicket;
  sink: S;
  stream: LiveStream;
  /** Aborted when the last starter of an app's stream left. */
  stopper: AbortSignal;
  onFirst(fn: () => void): void;
}

async function streamJob<S extends BlockSink, R>(hub: HubContext, ctx: JobCtx, req: BlockStreamRequest<S, R>, p: StreamParts<S>): Promise<R> {
  const { dev, inst } = req;
  const { ticket, sink, stream } = p;
  const id = ticket.id;
  const live = liveStreams(hub);
  const base = { kind: req.info.kind, instance: inst.name, stream_id: id, job_id: ctx.jobId };
  let announced = false;
  p.onFirst(() => {
    if (!announced) {
      announced = true;
      publish(hub, dev, 'stream.started', { ...base, format: req.info.format, ...req.told, seconds: req.seconds, ...(req.out ? { path: req.out } : {}), live: req.live });
    }
  });
  /** stream.ended, once and only after its stream.started (a failure after a told end tells none). */
  let endTold = false;
  const tellEnd = (e: { reason: StreamEndedReason; records: number; dropped: number }, seconds: number, path: string | undefined) => {
    if (announced && !endTold) {
      endTold = true;
      publish(hub, dev, 'stream.ended', { ...base, reason: e.reason, records: e.records, dropped: e.dropped, blocks: sink.counts.blocks, seconds, ...(path ? { path } : {}) });
    }
  };
  const ended = nextCapEvent(hub, dev, `${inst.name}.stream_ended`, (f) => f.stream_id === id);
  const waiting = new AbortController(); // ends the deadline's timer once the stream ended sooner
  const t0 = Date.now();
  const tick = setInterval(guarded(`${req.job}.progress`, () => {
    const c = sink.counts;
    const s = c.firstAt === null ? 0 : (Date.now() - c.firstAt) / 1000;
    const pct = req.seconds > 0 ? Math.min(99, Math.round(((Date.now() - t0) / (req.seconds * 1000)) * 100)) : 0;
    ctx.progress(pct, `${c.records} ${req.counts}, ${c.dropped} dropped, ${s > 0 ? (c.records / s).toFixed(1) : '0.0'}/s`);
  }), 1000);
  let started = false;
  let endFrame: { reason: StreamEndedReason; records: number; dropped: number; code?: string; message?: string } = { reason: 'error', records: 0, dropped: 0 };
  try {
    ctx.stage('stream_start');
    const o = await sendCommandTo(hub, dev, inst.name, 'stream_start', { stream_id: id, seconds: req.seconds, ...req.args }, { ack: 'result', timeoutMs: STREAM_CMD_TIMEOUT_MS });
    if (o.status !== 'ok') {
      throw startFailed(dev, inst.name, 'stream_start', o);
    }
    started = true;
    ctx.stage('streaming');
    ctx.log(`stream ${id}: ${req.seconds ? `${req.seconds} s` : 'until stopped'}, ${req.says}${req.out ? ` to ${req.out}` : ''}${req.live ? ', live' : ''}`);
    const deadline = req.seconds > 0 ? req.seconds * 1000 + STREAM_DEADLINE_SLACK_MS : 2 ** 31 - 1;
    const stopSignal = AbortSignal.any([ctx.signal, ctx.finish, p.stopper, waiting.signal]);
    const first = await Promise.race([
      ticket.ended.then(() => 'post' as const),
      ended.event.then(() => 'event' as const),
      (async () => {
        let left = deadline;
        // sleep() caps nothing, but a timer past 2^31 ms fires at once: wait in slices for seconds 0.
        while (left > 0 && !stopSignal.aborted) {
          const step = Math.min(left, 3_600_000);
          await sleep(step, stopSignal);
          left -= step;
        }
        return ctx.signal.aborted || ctx.finish.aborted || p.stopper.aborted ? ('stop' as const) : ('deadline' as const);
      })(),
    ]);
    stream.stopping = true; // it is ending, whichever came first: a `start` now waits for the next stream
    let event: HubEvent | undefined;
    if (first === 'post') {
      event = await within(ended.event, EVENT_GRACE_MS);
    } else if (first === 'event') {
      event = await ended.event;
      // A device that ended with no POST under way sends none now (net_lost: it could not connect).
      if (!ticket.claimed || (await within(ticket.ended, POST_GRACE_MS)) === undefined) {
        ticket.stop('stopped');
      }
    } else {
      // Out of time, cancelled, or the app's last starter left: the device is told to stop, and what came is kept.
      ctx.stage('stopping');
      await stopAnywhere(hub, dev, inst.name, id, STREAM_CMD_TIMEOUT_MS);
      event = await within(ended.event, EVENT_GRACE_MS);
      if ((await within(ticket.ended, event ? POST_GRACE_MS : 0)) === undefined) {
        ticket.stop(first === 'deadline' ? 'timeout' : 'stopped');
      }
    }
    const end = await ticket.ended;
    const f = (event?.fields ?? {}) as { reason?: string; dropped?: number } & Record<string, unknown>;
    const told = f[req.counts];
    const reason: StreamEndedReason =
      event && typeof f.reason === 'string' ? (f.reason as StreamEndedReason) : first === 'stop' ? 'stopped' : first === 'post' ? reasonOfPost(end.reason) : 'timeout';
    const c = sink.counts;
    const dropped = typeof f.dropped === 'number' ? f.dropped : c.dropped;
    const seconds = c.firstAt === null ? 0 : round3(((c.lastAt ?? c.firstAt) - c.firstAt) / 1000);
    endFrame = { reason, records: c.records, dropped };
    if (end.error) {
      ctx.log(`stream ${id}: ${end.reason}: ${end.error}`, 'err');
    }
    if (!end.claimed && first !== 'stop') {
      throw noData(dev, id, req.counts, end.reason === 'error' ? end.error : undefined, event ? f.reason : undefined);
    }
    if (end.reason === 'error' && !c.blocks) {
      throw new FrError('DELIVERY_FAILED', `${dev.alias}'s POST of stream ${id} was refused: ${end.error ?? 'bad request'}`);
    }
    tellEnd(endFrame, seconds, sink.path ?? undefined);
    return req.answer({
      streamId: id,
      sink,
      reason,
      dropped,
      seconds,
      ...(event ? { device: { records: typeof told === 'number' ? told : undefined, dropped: f.dropped } } : {}),
      ...(end.reason !== 'done' ? { http: { http_end: end.reason, ...(end.error ? { http_error: end.error } : {}) } } : {}),
    });
  } catch (e) {
    endFrame = { ...endFrame, ...(e instanceof FrError ? { code: e.code } : {}), message: (e as Error).message };
    tellEnd(endFrame, 0, undefined); // started, then failed: its end is told too
    throw e;
  } finally {
    clearInterval(tick);
    waiting.abort();
    ended.off();
    ticket.stop(started ? 'stopped' : 'revoked'); // a no-op once it ended; a failed start leaves no file
    live.end(dev.device_id, inst.name, { t: 'stream.ended', stream_id: id, ...endFrame });
  }
}

/** No POST came for the stream. */
export function noData(dev: Device, id: number, what: string, httpError: string | undefined, deviceReason: string | undefined): FrError {
  if (httpError) {
    return new FrError('DELIVERY_FAILED', `${dev.alias}'s POST of stream ${id} was refused: ${httpError}`);
  }
  if (deviceReason === 'net_lost') {
    return new FrError('DELIVERY_FAILED', `${dev.alias} could not open its HTTP connection to the hub for stream ${id} (stream_ended net_lost, no ${what} arrived)`, {
      hint: "the board POSTs to the hub's node HTTP port (7422) at the address of its hub session: check hub_status and the Mac's firewall",
      remediation: [{ tool: 'hub_status', cli: 'fr hub status' }],
    });
  }
  return new FrError('TIMEOUT', `no ${what} of stream ${id} arrived from ${dev.alias}${deviceReason ? ` (stream_ended ${deviceReason})` : ''}`, {
    remediation: [{ tool: 'events_read', args: { selector: dev.alias, types: '*.stream_ended' }, cli: `fr events ${dev.alias} --types '*.stream_ended'` }],
  });
}
