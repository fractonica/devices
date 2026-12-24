// Taking a capture (design flow-f1 D3): what one device gives, made into one entry of the Feed. A capture is a job, so it
// can be watched and cancelled like any other, and two of the same camera wait for each other. The camera's own ops do
// the work (camera_snap, camera_stream, audio_record, through runOp: the board may be another hub's); this file joins
// them into a photo, a timelapse, a video or a recording, and reads a value or a curve from what the hub already holds.
// What lasts can be ended early and is then kept as far as it came (job_finish; design watch-w1 D3, D6).
//
// A new kind of thing to take is one entry in TAKERS, and its capability in CAP_MEDIA (packages/protocol).

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { type AudioRecord, type CaptureMedium, type CaptureSpec, type FeedMedium, findOp, FrError, type Job, MAX_WAIT_S, TIMELAPSE_STREAM_BELOW_S, type ToolError } from '@fractonica/protocol';

import { audioInstance } from '../audio/common.ts';
import { levelsOf } from '../audio/wav.ts';
import { cameraInstance, capturesRoot, flashInstance } from '../camera/ops.ts';
import type { Device, HubContext } from '../context.ts';
import type { JobCtx } from '../jobs.ts';
import { runOp } from '../peers/passing.ts';
import { hashFile } from '../records/blobs.ts';
import { jpegDimensions } from '../streams/jpeg-sink.ts';
import type { FlowClock } from './clock.ts';
import { curveOf, reportsOf } from './curve.ts';
import { type EntrySource, writeEntry } from './entry.ts';
import type { Values } from './fill.ts';
import { pause, unless } from './pause.ts';
import { channelValue, deviceOf, isOnline, readingOf, readValue, valueOn, wordsOf } from './refs.ts';
import { ffmpegPath, makeSound, makeVideo, needFfmpeg } from './video.ts';

const TIMELAPSE_FPS = 12;
/** How long a capture waits for a camera that someone else is using. */
const BUSY_MS = 20_000;
/** How long the way to another hub may be broken before a capture of its camera gives up. */
const LINK_BACK_MS = 120_000;
/** The parts of a recording whose loudness its entry holds, for a page to draw. */
const SOUND_PARTS = 96;
/** As long as it takes: a timer's longest. */
const WAIT_ALL_S = 2_000_000;

/** What was taken. */
interface Taken {
  time: number;
  end?: number;
  cap: string;
  instance: string;
  data: Record<string, unknown>;
  blobs?: Record<string, unknown>[];
  /** For the title and the text. */
  own?: Values;
}

interface Take {
  hub: HubContext;
  clock: FlowClock;
  spec: CaptureSpec;
  dev: Device;
  ctx: JobCtx;
  /** A folder of its own, gone when the capture ends. */
  dir: string;
}

/** What a capture's job answers, and what a flow's later blocks can use of it. */
export interface CaptureResult {
  /** The entry's record id. */
  entry: string;
  type: string;
  medium: FeedMedium;
  device: string;
  [figure: string]: unknown;
}

/** Where captures keep their pictures while they work: `FR_HOME/captures/.flow/<job>/`. */
const workRoot = (): string => join(capturesRoot(), '.flow');

/** The captures that work now, by job. */
const working = new Set<string>();
/**
 * Takes away what no capture works on: what a hub that was killed left behind, and the pictures of a camera at another
 * hub that came after their capture had been cancelled.
 */
export function sweepCaptures(): void {
  let left: string[] = [];
  try {
    left = readdirSync(workRoot());
  } catch {
    // no capture has filmed yet
  }
  for (const job of left) {
    if (!working.has(job)) {
      rmSync(join(workRoot(), job), { recursive: true, force: true });
    }
  }
}

// ---- the camera and the microphone ----

/** Why a job did not complete, as an error. */
function jobError(job: Job, what: string): FrError {
  const e = job.error as ToolError | undefined;
  return new FrError(e?.code ?? 'INTERNAL', e?.message ?? `${what} ${job.status}`);
}

/** What a job at another hub answers while the way there is broken: it goes on, and is asked for again. */
const AWAY = ['HUB_UNREACHABLE', 'DELIVERY_FAILED', 'TIMEOUT'];

/**
 * One op that is a job, to its end; when the capture is cancelled, so is the job, and when it is ended early the job is
 * too, which keeps what came. `came`: whether its files are here. The board may be at another hub: the way there may
 * break for a while, and the files come after the answer.
 */
async function runJob(t: Take, name: 'camera_snap' | 'camera_stream' | 'audio_record', input: Record<string, unknown>, came: () => boolean): Promise<Job> {
  const call = async (op: string, body: Record<string, unknown>, signal: AbortSignal): Promise<Job> => {
    const def = findOp(op)!;
    const r = await runOp(t.hub, def, def.input.parse(body) as Record<string, unknown>, { signal, cursor: '' });
    if (!r.ok) {
      throw new FrError(r.error!.code, r.error!.message, { ...(r.error!.hint ? { hint: r.error!.hint } : {}) });
    }
    return r.data as Job;
  };
  let job = await call(name, { ...input, wait_s: 0 }, t.ctx.signal);
  const cancel = () => void call('job_cancel', { job_id: job.job_id }, new AbortController().signal).catch(() => undefined);
  let ended = false;
  const end = () =>
    void call('job_finish', { job_id: job.job_id }, new AbortController().signal).then(
      () => (ended = true),
      (e: Error) => t.ctx.log(`ending ${name}: ${e.message}`, 'err'), // the way there is broken: asked again below
    );
  if (name !== 'camera_snap') {
    t.ctx.finish.addEventListener('abort', end, { once: true });
    if (t.ctx.finish.aborted) {
      end();
    }
  }
  const missing = () => job.status === 'completed' && job.at !== undefined && !came();
  try {
    let brokeMs: number | null = null;
    while (job.status === 'queued' || job.status === 'working' || missing()) {
      let why = new FrError('HUB_UNREACHABLE', `what it took is still at hub ${job.at}: it did not come`);
      try {
        job = await unless(call('job_wait', { job_id: job.job_id, timeout_s: MAX_WAIT_S }, t.ctx.signal), t.ctx.signal, cancel);
        if (!missing()) {
          brokeMs = null;
          continue;
        }
      } catch (e) {
        t.ctx.signal.throwIfAborted();
        if (!(e instanceof FrError && AWAY.includes(e.code))) {
          throw e;
        }
        why = e;
      }
      brokeMs ??= Date.now();
      if (Date.now() - brokeMs > LINK_BACK_MS) {
        throw why;
      }
      await unless(pause(1000, t.ctx.signal), t.ctx.signal, cancel);
      if (t.ctx.finish.aborted && !ended && name !== 'camera_snap') {
        end();
      }
    }
  } finally {
    t.ctx.finish.removeEventListener('abort', end);
  }
  if (job.status !== 'completed') {
    throw jobError(job, name);
  }
  return job;
}

/** Runs it, waiting a while for a camera in use, and once more after a failure that may pass. */
async function insist<T>(t: Take, what: string, tries: number, fn: () => Promise<T>): Promise<T> {
  const until = Date.now() + BUSY_MS;
  for (let n = 1; ; n++) {
    try {
      return await fn();
    } catch (e) {
      t.ctx.signal.throwIfAborted();
      const code = e instanceof FrError ? e.code : 'INTERNAL';
      const busy = code === 'DEVICE_BUSY' && Date.now() < until;
      if (!busy && (n >= tries || ['DEVICE_OFFLINE', 'NOT_FOUND', 'INVALID_ARGS', 'CAPABILITY_UNSUPPORTED'].includes(code))) {
        throw e;
      }
      t.ctx.log(`${what}: ${(e as Error).message}; trying again`, 'err');
      n -= busy ? 1 : 0;
      await pause(1000, AbortSignal.any([t.ctx.signal, t.ctx.finish]));
    }
  }
}

const camera = (t: Take) => cameraInstance(t.hub, t.dev, t.spec.from).name;
/** The camera or the microphone a capture waits its turn for: named or not, the same one. */
const lens = (hub: HubContext, dev: Device, spec: CaptureSpec): string => {
  try {
    return (spec.take === 'audio' ? audioInstance(hub, dev, 'fr.audio_in', spec.from) : cameraInstance(hub, dev, spec.from)).name;
  } catch {
    return spec.from ?? ''; // the job says what is wrong
  }
};
const settings = (t: Take, instance: string) => ({
  device: `id:${t.dev.device_id}`,
  instance,
  ...(t.spec.size !== undefined ? { frame_size: t.spec.size } : {}),
  ...(t.spec.quality !== undefined ? { quality: t.spec.quality } : {}),
});

const picture = (n: number): string => `${String(n).padStart(6, '0')}.jpg`;

async function snap(t: Take, instance: string, file: string, tries: number): Promise<Job> {
  return insist(t, 'photo', tries, () => runJob(t, 'camera_snap', { ...settings(t, instance), out: file, ...(t.spec.flash ? { flash: true } : {}) }, () => existsSync(file)));
}
const pictures = (t: Take): string[] => readdirSync(t.dir).filter((f) => /^\d{6}\.jpg$/.test(f)).sort();

function sizeOf(file: string): { width: number; height: number } {
  const size = jpegDimensions(readFileSync(file));
  if (!size) {
    throw new FrError('INTERNAL', 'the camera gave a picture that cannot be read');
  }
  return size;
}

/** A file into the record store's own; answers its reference for the entry. */
async function keepFile(t: Take, file: string, type: string, role: string, more: Record<string, unknown>): Promise<Record<string, unknown>> {
  const hash = await hashFile(file);
  const { size } = statSync(file);
  await t.hub.records!.blobs().adopt(hash, file);
  t.hub.records!.store().blobAdded(hash, type, size);
  return { hash, type, size, role, ...more };
}

async function photo(t: Take): Promise<Taken> {
  const instance = camera(t);
  const file = join(t.dir, picture(0));
  t.ctx.stage('photo');
  await snap(t, instance, file, 2);
  const size = sizeOf(file);
  const lit = t.spec.flash === true && flashInstance(t.hub, t.dev) !== undefined;
  return { time: t.clock.now() / 1e6, cap: 'fr.camera', instance, data: { ...size, ...(lit ? { flash: true } : {}) }, blobs: [await keepFile(t, file, 'image/jpeg', 'photo', size)] };
}

/** The pictures of the folder into a video, with its first as the still that stands for it. */
async function film(t: Take, instance: string, fps: number, startS: number, more: Record<string, unknown>): Promise<Taken> {
  t.ctx.stage('video');
  // Numbered without a hole, as ffmpeg reads them: a frame that was lost has left its number out.
  const frames = pictures(t);
  if (frames.length < 2) {
    throw new FrError('INTERNAL', `the camera gave ${frames.length === 1 ? 'one picture' : 'no pictures'}: too few for a video`);
  }
  frames.forEach((f, i) => f !== picture(i) && renameSync(join(t.dir, f), join(t.dir, picture(i))));
  const still = join(t.dir, picture(0));
  const size = sizeOf(still);
  const rate = Math.min(60, Math.max(0.5, fps));
  const out = join(t.dir, 'video.mp4');
  await makeVideo({ dir: t.dir, out, fps: rate, ...size, signal: t.ctx.signal });
  const poster = await keepFile(t, still, 'image/jpeg', 'poster', size);
  const shown = { width: size.width - (size.width % 2), height: size.height - (size.height % 2) };
  const duration = Math.round((frames.length / rate) * 1000) / 1000;
  const video = await keepFile(t, out, 'video/mp4', 'video', { ...shown, duration, poster: poster.hash });
  return {
    time: startS,
    end: t.clock.now() / 1e6,
    cap: 'fr.camera',
    instance,
    data: { ...shown, frames: frames.length, fps: Math.round(rate * 100) / 100, duration, ...more },
    blobs: [video, poster],
    own: { count: frames.length },
  };
}

/** The camera's stream into the folder. One that broke off in the middle is kept as far as it came. */
function stream(t: Take, instance: string, seconds: number, intervalMs: number): Promise<{ startS: number; fps: number }> {
  t.ctx.stage('filming');
  return insist(t, 'stream', 1, async () => {
    const startS = t.clock.now() / 1e6;
    const { result } = await runJob(t, 'camera_stream', { ...settings(t, instance), seconds, interval_ms: intervalMs, to: 'hub', out: t.dir }, () => pictures(t).length > 0);
    return { startS, fps: Number((result as { fps?: unknown } | undefined)?.fps) || 1 };
  });
}

async function video(t: Take): Promise<Taken> {
  needFfmpeg();
  const instance = camera(t);
  // Played as fast as it was filmed: at the rate the camera managed, whatever it was asked for.
  const { startS, fps } = await stream(t, instance, Math.ceil(t.spec.length_s!), t.spec.fps ? Math.round(1000 / t.spec.fps) : 0);
  return film(t, instance, fps, startS, {});
}

async function timelapse(t: Take): Promise<Taken> {
  needFfmpeg();
  const instance = camera(t);
  const every = t.spec.every_s!;
  const length = t.spec.length_s!;
  const more = { every_s: every };
  const fps = t.spec.fps ?? TIMELAPSE_FPS;
  if (every < TIMELAPSE_STREAM_BELOW_S) {
    const { startS } = await stream(t, instance, Math.ceil(length), Math.round(every * 1000));
    return film(t, instance, fps, startS, more);
  }
  // The first and the last picture both: a minute at one in ten seconds is seven.
  let count = Math.floor(length / every) + 1;
  const enough = AbortSignal.any([t.ctx.signal, t.ctx.finish]);
  const t0 = Date.now();
  let taken = 0;
  let last = '';
  t.ctx.stage('filming');
  for (let n = 0; n < count; n++) {
    const wait = t0 + n * every * 1000 - Date.now();
    if (wait < -every * 1000) {
      continue; // the Mac slept, or a picture took longer than the time between two: no hurry to catch up
    }
    if (wait > 0) {
      await pause(wait, enough).catch(() => undefined);
    }
    t.ctx.signal.throwIfAborted();
    if (t.ctx.finish.aborted) {
      count = n; // ended early: as many as there were to be until now
      break;
    }
    try {
      const { job_id } = await snap(t, instance, join(t.dir, picture(taken)), 1);
      t.hub.jobs.forget(job_id); // one of thousands: they would push every other job out of the history
      taken++;
    } catch (e) {
      t.ctx.signal.throwIfAborted();
      last = (e as Error).message;
      t.ctx.log(`picture ${n + 1} of ${count}: ${last}`, 'err');
    }
    t.ctx.progress(Math.round(((n + 1) / count) * 95), `${taken} pictures`);
  }
  if (taken < 2 && t.ctx.finish.aborted) {
    throw new FrError('INTERNAL', 'ended before there were two pictures');
  }
  if (taken < 2) {
    throw new FrError('INTERNAL', `${taken === 0 ? 'no picture' : 'one picture'} of ${count} came: ${last || 'the camera gave none'}`);
  }
  return film(t, instance, fps, t0 / 1000, { ...more, ...(taken < count ? { missed: count - taken } : {}) });
}

async function audio(t: Take): Promise<Taken> {
  const instance = audioInstance(t.hub, t.dev, 'fr.audio_in', t.spec.from).name;
  const wav = join(t.dir, 'sound.wav');
  t.ctx.stage('recording');
  const { startS, took } = await insist(t, 'recording', 1, async () => {
    const at = t.clock.now() / 1e6;
    const job = await runJob(t, 'audio_record', { device: `id:${t.dev.device_id}`, instance, seconds: Math.ceil(t.spec.length_s!), out: wav }, () => existsSync(wav));
    return { startS: at, took: job.result as AudioRecord };
  });
  t.ctx.stage('sound');
  const duration = took.seconds;
  const levels = levelsOf(wav, SOUND_PARTS);
  const m4a = join(t.dir, 'sound.m4a');
  let [file, type] = [wav, 'audio/wav'];
  if (ffmpegPath()) {
    await makeSound({ wav, out: m4a, signal: t.ctx.signal });
    [file, type] = [m4a, 'audio/mp4'];
  }
  return {
    time: startS,
    end: startS + duration,
    cap: 'fr.audio_in',
    instance,
    data: { duration, sample_hz: took.sample_hz, peak_dbfs: took.peak_dbfs, rms_dbfs: took.rms_dbfs, ...(took.dropped_samples ? { dropped_samples: took.dropped_samples } : {}), levels },
    blobs: [await keepFile(t, file, type, 'audio', { duration })],
  };
}

// ---- values ----

async function value(t: Take): Promise<Taken> {
  const ref = valueOn(t.hub, t.dev, t.spec.from!, true);
  const v = readValue(t.hub, t.dev.device_id, ref.instance, ref.member);
  if (typeof v !== 'number') {
    throw isOnline(t.hub, t.dev.device_id)
      ? new FrError('NOT_FOUND', `${t.dev.alias} has not said its ${t.spec.from} yet`)
      : new FrError('DEVICE_OFFLINE', `${t.dev.alias} is offline`);
  }
  return { time: t.clock.now() / 1e6, cap: ref.cap.name, instance: ref.instance, data: { ...memberOf(ref), value: v }, own: readingOf(ref, v) };
}

type Ref = ReturnType<typeof valueOn>;
/** What a number property is, beside the number itself. */
const memberOf = (ref: Ref) => {
  const measures = wordsOf(ref);
  return { member: ref.member, ...(ref.property.unit ? { unit: ref.property.unit } : {}), ...(measures ? { measures } : {}) };
};
async function curve(t: Take): Promise<Taken> {
  const ref = valueOn(t.hub, t.dev, t.spec.from!, true);
  const holder = t.hub.peers?.holder(t.dev.device_id);
  if (holder && t.hub.router.presence(t.dev.device_id) !== 'online') {
    throw new FrError('INVALID_ARGS', `${t.dev.alias} is on the hub ${holder.name}, which has kept its values: a curve of it is made there`);
  }
  const now = t.clock.now();
  const span = t.spec.over !== undefined ? t.clock.period(t.spec.over, now) : { startUs: now - t.spec.length_s! * 1e6, endUs: now };
  const endUs = Math.min(span.endUs, now);
  // A sensor's channel is one number of its `values`.
  const [member, read] = ref.channel
    ? ['values', (f: Record<string, unknown>) => channelValue(t.hub, t.dev.device_id, ref.instance, ref.member, f.values)]
    : [ref.member, (f: Record<string, unknown>) => f[ref.member]];
  const c = curveOf(reportsOf(t.hub, t.dev.device_id, `${ref.instance}.${member}`, read, span.startUs, endUs), span.startUs, endUs);
  if (!c) {
    throw new FrError('NOT_FOUND', `${t.dev.alias} said nothing of its ${t.spec.from} in that time`);
  }
  return {
    time: span.startUs / 1e6,
    end: endUs / 1e6,
    cap: ref.cap.name,
    instance: ref.instance,
    data: { ...memberOf(ref), ...c, ...(t.spec.over !== undefined ? { over: t.clock.periodName(t.spec.over) } : {}) },
    own: readingOf(ref, c.mean),
  };
}

const TAKERS: Readonly<Record<CaptureMedium, (t: Take) => Promise<Taken>>> = { photo, timelapse, video, audio, value, curve };

/** The figures of an entry a flow's later blocks can use: not a curve's points. */
const figures = (data: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(data).filter(([, v]) => typeof v !== 'object'));

/**
 * Starts a capture as a job. `done` is its answer, or fails as the job does; `values` are what a flow's earlier blocks
 * gave, for the entry's title and text; `by` is the client of the client port whose entry it is to be.
 */
export function startCapture(hub: HubContext, clock: FlowClock, spec: CaptureSpec, source: EntrySource, values: Values = {}, by?: string): { job: Job; done: Promise<CaptureResult> } {
  const dev = deviceOf(hub, spec.device);
  if (!hub.records) {
    throw new FrError('ENV_MISSING', 'this hub runs without a record store: there is no Feed to send an entry to');
  }
  let ok!: (r: CaptureResult) => void;
  let fail!: (e: unknown) => void;
  const done = new Promise<CaptureResult>((a, b) => {
    ok = a;
    fail = b;
  });
  done.catch(() => undefined);
  const films = spec.take !== 'value' && spec.take !== 'curve';
  const lasts = films && spec.take !== 'photo';
  const job = hub.jobs.start('capture', [dev.device_id], films ? [`capture:${dev.device_id}:${lens(hub, dev, spec)}`] : [], async (ctx) => {
    const dir = join(workRoot(), ctx.jobId);
    try {
      if (films) {
        working.add(ctx.jobId);
        mkdirSync(dir, { recursive: true });
      }
      const t = await TAKERS[spec.take]({ hub, clock, spec, dev, ctx, dir });
      const { type, emoji, title, text, tags } = spec;
      const written = await writeEntry(hub, clock, {
        id: `feed:${ctx.jobId}`,
        look: { type, emoji, title, text, tags },
        medium: spec.take,
        time: t.time,
        end: t.end ?? null,
        source,
        device: dev,
        cap: t.cap,
        instance: t.instance,
        data: t.data,
        blobs: t.blobs,
        own: t.own,
        values,
        keep: spec.keep,
        by,
      });
      return { ...written, medium: spec.take, device: dev.alias, ...figures(t.data), ...t.own };
    } finally {
      if (films) {
        working.delete(ctx.jobId);
        sweepCaptures();
      }
    }
  }, undefined, { finish: lasts });
  void hub.jobs.wait(job.job_id, WAIT_ALL_S).then((j) => (j.status === 'completed' ? ok(j.result as CaptureResult) : fail(jobError(j, 'capture'))));
  return { job, done };
}
