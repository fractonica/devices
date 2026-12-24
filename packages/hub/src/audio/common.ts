// What the audio jobs share: the listener's streams, a device's audio instance and its rate, a command's failure as an
// error, the wait for a capability event. ops.ts gives on what the other stream ops use (camera/ops.ts, csi/ops.ts).

import { AUDIO_IN_CONFIG_DEFAULTS, AUDIO_OUT_CONFIG_DEFAULTS } from '@fractonica/protocol/gen';
import { FrError, type ManifestCap } from '@fractonica/protocol';

import { manifestCapsByFwPrefix } from '../artifacts.ts';
import type { Device, HubContext, HubEvent } from '../context.ts';
import { guarded } from '../crash.ts';
import type { JobCtx } from '../jobs.ts';
import { resolveOne } from '../registry/hub.ts';
import { nowUs } from '../ring.ts';
import type { PortCap } from '../router/caps.ts';
import { routerInfo } from '../router/index.ts';
import { type CommandOutcome, instancesOf } from '../router/ops.ts';
import type { AudioStreams } from './streams.ts';

/** A command's RESULT (stream_start, play, tone, set_volume, stop). */
export const AUDIO_CMD_TIMEOUT_MS = 5000;
/** Past a stream's own length, how long the hub waits for its end (D8: seconds + 10 s). */
export const AUDIO_DEADLINE_SLACK_MS = 10_000;
/** After the zero chunk, how long stream_ended may take; after stream_ended, how long the POST's end may take. */
export const EVENT_GRACE_MS = 2000;
export const POST_GRACE_MS = 5000;

export type AudioCap = 'fr.audio_in' | 'fr.audio_out';

/** Resolves after `ms`, or once `signal` aborts (at once when it already has). */
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res) => {
    if (signal?.aborted) {
      return res();
    }
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), res()), { once: true });
  });

/** The audio streams of the node HTTP listener; CAPABILITY_UNSUPPORTED when it is not running. */
export function streamsOf(hub: HubContext): AudioStreams {
  const streams = hub.ota?.audio?.();
  if (!streams || hub.ota.httpPort() === null) {
    const why = hub.ota?.listenError();
    throw new FrError('CAPABILITY_UNSUPPORTED', `the hub's node HTTP listener is not running${why ? ` (${why})` : ''}: audio streams ride it, never the hub link (design audio-a1 D3)`, {
      remediation: [{ tool: 'hub_status', cli: 'fr hub status' }],
    });
  }
  return streams;
}

/** The device's `name` instance (checked to be `cap`), else its first `cap` instance. */
export function audioInstance(hub: HubContext, dev: Device, cap: AudioCap, name: string | undefined): PortCap {
  const instances = instancesOf(hub, dev);
  const names = instances ? instances.map((c) => `${c.name} (${c.cap})`).join(', ') || 'none' : 'unknown: no manifest or descriptor for its firmware';
  const inst = name === undefined ? instances?.find((c) => c.cap === cap) : instances?.find((c) => c.name === name);
  if (!inst) {
    throw new FrError(name === undefined ? 'CAPABILITY_UNSUPPORTED' : 'NOT_FOUND', name === undefined ? `${dev.alias} has no ${cap} instance (instances: ${names})` : `${dev.alias} has no instance ${name} (instances: ${names})`, {
      remediation: [{ tool: 'capability_list', args: { device: dev.alias }, cli: `fr caps ls --device ${dev.alias}` }],
    });
  }
  if (inst.cap !== cap) {
    throw new FrError('INVALID_ARGS', `${dev.alias} ${inst.name} is ${inst.cap}, not ${cap}`);
  }
  return inst;
}

/** The instance in its running firmware's manifest (its driver and config), or undefined without one. */
export function manifestCap(hub: HubContext, dev: Device, inst: PortCap): ManifestCap | undefined {
  const fw = routerInfo(hub.router, dev.device_id)?.fw_id_prefix ?? dev.fw_id;
  try {
    return fw ? manifestCapsByFwPrefix(hub.db, fw)?.find((c) => c.name === inst.name) : undefined;
  } catch {
    return undefined; // no (readable) manifest for that firmware
  }
}

/** The instance's configured sample_hz: its running firmware's manifest config, else the capability default. */
export function configRate(hub: HubContext, dev: Device, inst: PortCap): number {
  const hz = manifestCap(hub, dev, inst)?.config?.sample_hz;
  return typeof hz === 'number' ? hz : inst.cap === 'fr.audio_in' ? AUDIO_IN_CONFIG_DEFAULTS.sample_hz : AUDIO_OUT_CONFIG_DEFAULTS.sample_hz;
}

/** The one device, online (a stream needs its link). */
export function onlineDevice(hub: HubContext, selector: string): Device {
  const dev = resolveOne(hub, selector);
  const p = hub.router.presence(dev.device_id);
  if (p !== 'online' && p !== 'suspect') {
    throw new FrError('DEVICE_OFFLINE', `${dev.alias} is ${p}`, { remediation: [{ tool: 'wait_for_device', args: { selector: dev.alias, state: 'online' } }] });
  }
  return dev;
}

/** A command that did not answer OK, as the op's error. */
export function commandFailed(dev: Device, what: string, o: CommandOutcome): FrError {
  const code =
    o.status === 'busy'
      ? 'DEVICE_BUSY'
      : o.status === 'offline'
        ? 'DEVICE_OFFLINE'
        : o.status === 'timeout'
          ? 'TIMEOUT'
          : o.status === 'invalid_args'
            ? 'INVALID_ARGS'
            : o.status === 'not_found'
              ? 'NOT_FOUND'
              : o.status === 'unsupported'
                ? 'CAPABILITY_UNSUPPORTED'
                : o.status === 'injection_disabled'
                  ? 'INJECTION_DISABLED'
                  : 'DELIVERY_FAILED';
  const busy = o.status === 'busy' ? ': another stream runs on it (one at a time)' : '';
  return new FrError(code, `${dev.alias} ${what}: ${o.error ?? o.status}${busy}`, { details: { status: o.status, ...(o.details ? o.details : {}) } });
}

/**
 * As commandFailed, for what a camera or a microphone refuses because of its `access` (design phone-p1 D13, D16): the
 * device answers only UNSUPPORTED or BUSY, which would read as a board that cannot, or as another stream.
 */
export function startFailed(dev: Device, inst: string, what: string, o: CommandOutcome): FrError {
  return heldBackError(dev, inst, o) ?? commandFailed(dev, what, o);
}

/** The error for a command the device's `access` refused (CommandOutcome.details.access), or null for any other outcome. */
export function heldBackError(dev: Device, inst: string, o: CommandOutcome): FrError | null {
  const access = o.details?.access;
  const details = { status: o.status, instance: inst, access };
  if (access === 'off') {
    return new FrError('CAPABILITY_UNSUPPORTED', `${dev.alias} ${inst} is switched off on the device`, { details, hint: 'only the person who holds the device can switch it on, there' });
  }
  if (access === 'taken') {
    return new FrError('DEVICE_BUSY', `${dev.alias} ${inst} is in use on the device itself`, { details, hint: 'the device gives it back when it is done; ask again then' });
  }
  return null;
}

/** The first `<instance>.<member>` event of `dev` matching `pred`, from now on; off() stops listening. */
export function nextCapEvent(hub: HubContext, dev: Device, type: string, pred: (f: Record<string, unknown>, e: HubEvent) => boolean): { event: Promise<HubEvent>; off: () => void } {
  let resolveFn!: (e: HubEvent) => void;
  const event = new Promise<HubEvent>((r) => (resolveFn = r));
  const off = hub.events.subscribe((e) => {
    if (e.device === dev.device_id && e.type === type && e.part === 'event' && pred(e.fields ?? {}, e)) {
      off();
      resolveFn(e);
    }
  });
  return { event, off };
}

/** `p`'s value, or undefined after `ms` (or once `signal` aborts: at once when it already has). */
export async function within<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T | undefined> {
  if (signal?.aborted) {
    return undefined;
  }
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([p, sleep(ms, ac.signal).then(() => undefined)]);
  } finally {
    ac.abort();
    signal?.removeEventListener('abort', stop);
  }
}

export function publish(hub: HubContext, dev: Device, type: 'audio.stream_started' | 'audio.stream_ended', fields: Record<string, unknown>): void {
  hub.events.publish({ type, device: dev.device_id, alias: dev.alias, t_hub_us: nowUs(), fields });
}

/** Ticks the job's progress once a second over `ms`; returns the stop. */
export function ticker(ctx: JobCtx, ms: number, what: string): () => void {
  const t0 = Date.now();
  const t = setInterval(guarded('audio.progress', () => ctx.progress(Math.min(99, Math.round(((Date.now() - t0) / ms) * 100)), what)), 1000);
  return () => clearInterval(t);
}

export const round3 = (x: number) => Math.round(x * 1000) / 1000;
