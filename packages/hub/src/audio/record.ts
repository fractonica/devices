// A device's microphone at the hub (design audio-a1 D3, D8; phone-p1 D4): one stream an instance, listened to on
// /app/stream, recorded into a WAV, or both.
// - openSound() issues the stream id (streams.ts) and registers the stream with the live registry (streams/live.ts), so
//   every /app/stream socket on the instance hears it, whoever began it. Its blocks go out as pcm1 (@fractonica/sdk
//   wire.ts): the device's block with the rate its POST's head named.
// - runSound() sends fr.audio_in stream_start and waits for the end: the zero chunk or the device's stream_ended,
//   whichever comes first (the other gets a grace), or seconds + 10 s (then stream_stop).
// - beginSoundStream() is an app's live stream: no file, no length, ended when its last starter leaves.
// - recordJob() is audio_record. A device has one stream, so while somebody listens the recording is taken from that
//   stream (it then holds the stream open as a listener would); otherwise it begins its own, which others may hear.

import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

import { paths } from '@fractonica/host';
import { type AudioInEndReason, type AudioRecord, FrError, type JobOrigin } from '@fractonica/protocol';
import { encodePcmBlock, parsePcmBlock } from '@fractonica/sdk/audio';
import { PCM_FORMAT, type StreamEndedFrame, type StreamInfo } from '@fractonica/sdk/wire';

import type { Device, HubContext, HubEvent, OpInput } from '../context.ts';
import { underHome } from '../display/ops.ts';
import type { JobCtx } from '../jobs.ts';
import type { PortCap } from '../router/caps.ts';
import { sendCommandTo } from '../router/ops.ts';
import { type LiveStream, liveStreams, type StreamCounts, stopAnywhere, streamBusy } from '../streams/live.ts';
import {
  AUDIO_CMD_TIMEOUT_MS,
  AUDIO_DEADLINE_SLACK_MS,
  configRate,
  EVENT_GRACE_MS,
  nextCapEvent,
  POST_GRACE_MS,
  publish,
  round3,
  sleep,
  startFailed,
  streamsOf,
  ticker,
  within,
} from './common.ts';
import type { RecordEnd, RecordTicket } from './streams.ts';
import { WavWriter } from './wav.ts';

/** `out` checked: an absolute .wav path under FR_HOME (as the display ops' `out`), resolved. */
export function checkWavOut(out: string): string {
  if (!isAbsolute(out)) {
    throw new FrError('INVALID_ARGS', `out must be an absolute path (got ${out}): the hub writes it, and its working directory is not yours`);
  }
  const o = resolve(out);
  if (!/\.wav$/i.test(o)) {
    throw new FrError('INVALID_ARGS', `out ${out} must name a .wav file`);
  }
  if (!underHome(o)) {
    const home = resolve(paths.home());
    throw new FrError('INVALID_ARGS', `out ${out} is outside FR_HOME (${home}): the hub writes recordings only under FR_HOME`, {
      hint: `give a path under ${home} (e.g. ${resolve(home, 'audio', 'take.wav')}) and copy the WAV from there`,
    });
  }
  return o;
}

// ---- one stream ----

interface SoundRequest {
  dev: Device;
  inst: PortCap;
  /** 0: until stopped. */
  seconds: number;
  /** The WAV to write (its directory is made). */
  out?: string;
  sampleHz?: number;
  /** Began by an /app/stream `start` (stopped when its last starter leaves). */
  appOwned?: boolean;
  /** The hub whose client asked for it through the hubs' link (design multi-hub-m2 §8). */
  via?: string;
}

interface OpenSound {
  req: SoundRequest;
  ticket: RecordTicket;
  stream: LiveStream;
  /** Aborted when the last starter of an app's stream left. */
  stopper: AbortSignal;
}

/** Issues the stream and registers it; DEVICE_BUSY while one runs on the instance. */
function openSound(hub: HubContext, req: SoundRequest): OpenSound {
  const live = liveStreams(hub);
  const { dev, inst } = req;
  const running = live.get(dev.device_id, inst.name);
  if (running) {
    throw streamBusy(running);
  }
  const streams = streamsOf(hub);
  if (req.out !== undefined) {
    mkdirSync(dirname(req.out), { recursive: true });
  }
  const counts: StreamCounts = { records: 0, dropped: 0, blocks: 0, bytes: 0, firstAt: null, lastAt: null };
  const stopper = new AbortController();
  const ticket = streams.issueRecord({
    device: dev.device_id,
    seconds: req.seconds,
    ...(req.out !== undefined ? { path: req.out } : {}),
    onStart: (hz) =>
      publish(hub, dev, 'audio.stream_started', {
        instance: inst.name,
        direction: 'in',
        ...(stream.jobId ? { job_id: stream.jobId } : {}),
        stream_id: ticket.id,
        sample_hz: hz,
        seconds: req.seconds,
        ...(req.out !== undefined ? { path: req.out } : {}),
        live: true,
      }),
    onBlock: (b, hz, gap) => {
      counts.firstAt ??= Date.now();
      counts.lastAt = Date.now();
      counts.blocks++;
      counts.records += b.pcm.length / 2;
      counts.dropped += gap;
      counts.bytes += b.pcm.length;
      if (live.subscribers(dev.device_id, inst.name) > 0) {
        live.block(dev.device_id, inst.name, encodePcmBlock({ seq: b.seq, firstSample: b.firstSample, sampleHz: hz }, b.pcm));
      }
    },
  });
  const info: StreamInfo = { stream_id: ticket.id, kind: 'audio', format: PCM_FORMAT, ...(req.sampleHz !== undefined ? { sample_hz: req.sampleHz } : {}), seconds: req.seconds };
  const stream: LiveStream = {
    device: dev.device_id,
    alias: dev.alias,
    instance: inst.name,
    info,
    counts,
    ...(req.out !== undefined ? { path: req.out } : {}),
    appOwned: req.appOwned === true,
    ...(req.via ? { via: req.via } : {}),
    live: true,
    stop: () => stopper.abort(),
    cut: () => ticket.stop('net_lost'),
    pastGaps: 0,
  };
  live.register(stream);
  return { req, ticket, stream, stopper: stopper.signal };
}

interface SoundEnd {
  end: RecordEnd;
  /** The device's stream_ended, when it came. */
  event: HubEvent | undefined;
  reason: AudioInEndReason;
  sampleHz: number;
}

/** Starts the stream on the device and waits for its end; the live registry and the bus hear of both. */
async function runSound(hub: HubContext, ctx: JobCtx, open: OpenSound): Promise<SoundEnd> {
  const { req, ticket, stream, stopper } = open;
  const { dev, inst } = req;
  const id = ticket.id;
  const ended = nextCapEvent(hub, dev, `${inst.name}.stream_ended`, (f) => f.stream_id === id);
  const waiting = new AbortController(); // ends the deadline's timer once the stream ended sooner
  let ok = false; // the op got as far as a result: what came is kept; else (it fails) its WAV is dropped
  let last: Omit<StreamEndedFrame, 't' | 'stream_id'> = { reason: 'error', records: 0, dropped: 0 };
  try {
    ctx.stage('stream_start');
    const args = { stream_id: id, seconds: req.seconds, ...(req.sampleHz !== undefined ? { sample_hz: req.sampleHz } : {}) };
    const started = await sendCommandTo(hub, dev, inst.name, 'stream_start', args, { ack: 'result', timeoutMs: AUDIO_CMD_TIMEOUT_MS });
    if (started.status !== 'ok') {
      throw startFailed(dev, inst.name, 'stream_start', started);
    }
    const rate = Number(started.fields?.sample_hz) || req.sampleHz || configRate(hub, dev, inst);
    ctx.stage(req.out !== undefined ? 'recording' : 'live');
    ctx.log(`stream ${id}: ${req.seconds > 0 ? `${req.seconds} s` : 'until stopped'} at ${rate} Hz${req.out !== undefined ? ` to ${req.out}` : ''}`);
    const deadline = req.seconds > 0 ? req.seconds * 1000 + AUDIO_DEADLINE_SLACK_MS : Infinity;
    const enough = AbortSignal.any([ctx.signal, ctx.finish, stopper, waiting.signal]);
    const first = await Promise.race([
      ticket.ended.then(() => 'post' as const),
      ended.event.then(() => 'event' as const),
      (async () => {
        // A timer past 2^31 ms fires at once: wait in slices when there is no deadline.
        for (let left = deadline; left > 0 && !enough.aborted; left -= 3_600_000) {
          await sleep(Math.min(left, 3_600_000), enough);
        }
        return ctx.signal.aborted ? ('cancel' as const) : stopper.aborted || ctx.finish.aborted ? ('left' as const) : ('deadline' as const);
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
        ticket.stop('stopped'); // the device says it ended, its connection did not: what came is kept
      }
    } else {
      // Out of time, cancelled, ended early, or the last listener left: the device is told to stop, and what came is kept.
      const stop = stopAnywhere(hub, dev, inst.name, id, AUDIO_CMD_TIMEOUT_MS);
      if (first === 'cancel') {
        ticket.stop('stopped');
      } else {
        await stop;
        event = await within(ended.event, EVENT_GRACE_MS);
        if ((await within(ticket.ended, event ? POST_GRACE_MS : 0)) === undefined) {
          ticket.stop(first === 'deadline' ? 'timeout' : 'stopped');
        }
      }
    }
    const end = await ticket.ended;
    const said = event?.fields?.reason as AudioInEndReason | undefined;
    // Without the device's word: what the hub did to it, or how its connection ended.
    const reason: AudioInEndReason = said ?? (first === 'cancel' || first === 'left' ? 'stopped' : req.out === undefined && end.reason === 'net_lost' ? 'net_lost' : 'timeout');
    last = { reason, records: end.samples, dropped: end.droppedSamples };
    if (end.error) {
      ctx.log(`stream ${id}: ${end.reason}: ${end.error}`, 'err');
    }
    publish(hub, dev, 'audio.stream_ended', {
      instance: inst.name,
      direction: 'in',
      job_id: ctx.jobId,
      stream_id: id,
      reason,
      sample_hz: end.sampleHz ?? rate,
      samples: end.samples,
      dropped_samples: end.droppedSamples,
      ...(end.path ? { peak_dbfs: end.peakDbfs, rms_dbfs: end.rmsDbfs, path: end.path } : {}),
    });
    ok = true;
    return { end, event, reason, sampleHz: end.sampleHz ?? rate };
  } catch (e) {
    last = { ...last, ...(e instanceof FrError ? { code: e.code } : {}), message: (e as Error).message };
    throw e;
  } finally {
    waiting.abort();
    ended.off();
    ticket.stop(ok ? 'stopped' : 'revoked'); // a no-op once it ended
    liveStreams(hub).end(dev.device_id, inst.name, { t: 'stream.ended', stream_id: id, ...last });
  }
}

/** An app's live stream (streams/kinds.ts); throws when none starts. */
export function beginSoundStream(hub: HubContext, req: SoundRequest & { origin?: JobOrigin }): void {
  const open = openSound(hub, req);
  const { dev, inst } = req;
  // Not audio_record's lock: a recording is taken from this stream, it must not wait for it to end.
  const job = hub.jobs.start(
    'audio',
    [dev.device_id],
    [`audio.live:${dev.device_id}:${inst.name}`],
    async (ctx) => {
      const { end, event, reason, sampleHz } = await runSound(hub, ctx, open);
      if (!end.claimed && reason !== 'stopped' && reason !== 'interrupted') {
        throw noAudio(dev, open.ticket.id, end, event ? reason : undefined);
      }
      return {
        device: dev.device_id,
        alias: dev.alias,
        instance: inst.name,
        stream_id: open.ticket.id,
        sample_hz: sampleHz,
        seconds: round3(end.samples / sampleHz),
        samples: end.samples,
        dropped_samples: end.droppedSamples,
        reason,
        live: true,
      };
    },
    req.origin,
  );
  open.stream.jobId = job.job_id;
}

// ---- audio_record ----

export async function recordJob(hub: HubContext, ctx: JobCtx, dev: Device, inst: PortCap, input: OpInput<'audio_record'>, out: string): Promise<AudioRecord> {
  const stopTicker = ticker(ctx, input.seconds * 1000, `recording ${input.seconds} s`);
  try {
    const live = liveStreams(hub);
    // One that is ending is waited for; what begins after it (a view that starts again at once) is looked at anew.
    for (let s = live.get(dev.device_id, inst.name); s; s = live.get(dev.device_id, inst.name)) {
      if (!s.stopping && s.appOwned) {
        return await recordShared(hub, ctx, dev, inst, input, out, s);
      }
      if (!s.stopping) {
        throw streamBusy(s);
      }
      await new Promise<void>((res) => live.afterEnd(dev.device_id, inst.name, res));
      ctx.signal.throwIfAborted();
    }
    const open = openSound(hub, { dev, inst, seconds: input.seconds, out, ...(input.sample_hz !== undefined ? { sampleHz: input.sample_hz } : {}) });
    open.stream.jobId = ctx.jobId;
    const { end, event, reason, sampleHz } = await runSound(hub, ctx, open);
    ctx.signal.throwIfAborted();
    if (!end.path) {
      throw noAudio(dev, open.ticket.id, end, event ? reason : undefined);
    }
    const f = (event?.fields ?? {}) as { samples?: number; dropped_samples?: number };
    return {
      device: dev.device_id,
      alias: dev.alias,
      instance: inst.name,
      path: end.path,
      stream_id: open.ticket.id,
      sample_hz: sampleHz,
      seconds: round3(end.samples / sampleHz),
      samples: end.samples,
      dropped_samples: end.droppedSamples,
      peak_dbfs: end.peakDbfs,
      rms_dbfs: end.rmsDbfs,
      clipping: end.clipping,
      reason,
      // What the board counted (stream_ended), beside the WAV's own figures.
      ...(event ? { device_samples: f.samples, device_dropped_samples: f.dropped_samples } : {}),
      ...(end.reason !== 'done' ? { http_end: end.reason, ...(end.error ? { http_error: end.error } : {}) } : {}),
    };
  } finally {
    stopTicker();
  }
}

/**
 * A recording of a stream somebody listens to: a listener that writes, and holds the stream open until it has its
 * seconds. No audio.stream_* events: the stream began before it and may go on after it.
 */
async function recordShared(hub: HubContext, ctx: JobCtx, dev: Device, inst: PortCap, input: OpInput<'audio_record'>, out: string, s: LiveStream): Promise<AudioRecord> {
  mkdirSync(dirname(out), { recursive: true });
  const id = s.info.stream_id;
  ctx.stage('recording');
  ctx.log(`stream ${id}, which is being listened to: ${input.seconds} s of it to ${out}`);
  let wav: WavWriter | null = null;
  let base = 0;
  let dropped = 0;
  let failed: unknown;
  let kept = false;
  let finish!: (reason: AudioInEndReason) => void;
  const over = new Promise<AudioInEndReason>((res) => (finish = res));
  const off = liveStreams(hub).subscribe(
    dev.device_id,
    inst.name,
    {
      gaps: 0,
      started: () => finish('net_lost'), // another stream: the one recorded is over
      ended: (f) => finish(f.reason),
      block: (bytes) => {
        try {
          const b = parsePcmBlock(bytes);
          if (!wav) {
            if (input.sample_hz !== undefined && input.sample_hz !== b.sampleHz) {
              throw new FrError('DEVICE_BUSY', `${dev.alias} ${inst.name} is being listened to at ${b.sampleHz} Hz: record at that rate, or stop listening first`);
            }
            wav = new WavWriter(out, b.sampleHz);
            base = b.firstSample;
          }
          const want = input.seconds * wav.sampleHz;
          const gap = Math.min(Math.max(0, ((b.firstSample - base) >>> 0) - wav.samples), want - wav.samples);
          wav.silence(gap);
          dropped += gap;
          wav.write(b.samples.subarray(0, want - wav.samples));
          if (wav.samples >= want) {
            finish('done');
          }
        } catch (e) {
          failed ??= e; // the disk full under the WAV, say: the recording's failure, not the listeners'
          finish('error');
        }
      },
    },
    true,
  );
  try {
    const reason = await Promise.race([
      over,
      sleep(input.seconds * 1000 + AUDIO_DEADLINE_SLACK_MS, AbortSignal.any([ctx.signal, ctx.finish])).then(() => (ctx.finish.aborted ? ('stopped' as const) : ('timeout' as const))),
    ]);
    ctx.signal.throwIfAborted();
    if (failed) {
      throw failed;
    }
    const w = wav as WavWriter | null;
    if (!w) {
      throw new FrError('TIMEOUT', `no audio of stream ${id} arrived from ${dev.alias} (${reason})`);
    }
    w.finish();
    kept = true;
    const figures = { peak_dbfs: w.stats.peakDbfs(), rms_dbfs: w.stats.rmsDbfs() };
    return {
      device: dev.device_id,
      alias: dev.alias,
      instance: inst.name,
      path: out,
      stream_id: id,
      sample_hz: w.sampleHz,
      seconds: round3(w.samples / w.sampleHz),
      samples: w.samples,
      dropped_samples: dropped,
      ...figures,
      clipping: w.stats.clipping,
      reason,
      /** Taken from a stream somebody listens to: the device has no figures of its own for it. */
      shared: true,
    };
  } finally {
    off();
    if (!kept) {
      (wav as WavWriter | null)?.abort();
    }
  }
}

/** No POST came for the stream (or it was refused before a WAV began). */
function noAudio(dev: Device, id: number, end: RecordEnd, boardReason: string | undefined): FrError {
  if (end.reason === 'error') {
    return new FrError('DELIVERY_FAILED', `${dev.alias}'s POST of stream ${id} was refused: ${end.error ?? 'bad request'}`);
  }
  if (boardReason === 'net_lost') {
    return new FrError('DELIVERY_FAILED', `${dev.alias} could not open its HTTP connection to the hub for stream ${id} (stream_ended net_lost, no audio arrived)`, {
      hint: "the board POSTs to the hub's node HTTP port (7422) at the address of its hub session: check hub_status node_http_port and the Mac's firewall",
      remediation: [{ tool: 'hub_status', cli: 'fr hub status' }],
    });
  }
  return new FrError('TIMEOUT', `no audio of stream ${id} arrived from ${dev.alias}${boardReason ? ` (stream_ended ${boardReason})` : ''}`, {
    remediation: [{ tool: 'events_read', args: { selector: dev.alias, types: '*.stream_ended' }, cli: `fr events ${dev.alias} --types '*.stream_ended'` }],
  });
}
