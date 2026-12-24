// CSI op handlers (packages/protocol/src/ops/csi.ts; design csi-c1 D11-D13, §12; stream H), spread into HANDLERS
// (packages/hub/src/ops.ts):
// - csi_stream (job): fr.csi stream_start {stream_id, seconds, source?, peer_mac?} (peer: a device selector or a MAC) on
//   the shared stream job (streams/job.ts); its csi1 blocks are counted, written to `out` (a .csi under FR_HOME) when
//   given, and published live to /app/stream subscribers unless live is false.
// - csi_status (query): the instance's properties from the router's mirror (the latest STATE), its config source,
//   and the running stream's counters.
// beginCsiStream is shared with /app/stream (apps/stream.ts), whose `start` begins a stream of seconds 0.

import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { paths } from '@fractonica/host';
import {
  CSI_SOURCES,
  type CsiEndReason,
  type CsiOpName,
  type CsiSourceName,
  type CsiStatus,
  type CsiStream,
  FrError,
  type JobOrigin,
  MAX_WAIT_S,
} from '@fractonica/protocol';
import { CSI_FORMAT } from '@fractonica/sdk/wire';

import { manifestCapsByFwPrefix } from '../artifacts.ts';
import { onlineDevice } from '../audio/common.ts';
import type { Device, Handler, HubContext, OpInput } from '../context.ts';
import { underHome } from '../display/ops.ts';
import { readLockPid } from '../lock.ts';
import { resolveOne } from '../registry/hub.ts';
import type { PortCap } from '../router/caps.ts';
import { routerInfo } from '../router/index.ts';
import { instancesOf } from '../router/ops.ts';
import { normalizeMac } from '../serial.ts';
import { CsiSink, sweepCsiTemps } from '../streams/csi-sink.ts';
import { beginBlockStream, type BegunStream, round3, routesOf } from '../streams/job.ts';
import { liveStreams } from '../streams/live.ts';

const CSI_CAP = 'fr.csi';
const MAC_RE = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$|^[0-9a-f]{12}$/i;

/** The device's `name` instance (checked to be fr.csi), else its only (first) fr.csi instance. */
export function csiInstance(hub: HubContext, dev: Device, name: string | undefined): PortCap {
  const instances = instancesOf(hub, dev);
  const names = instances ? instances.map((c) => `${c.name} (${c.cap})`).join(', ') || 'none' : 'unknown: no manifest or descriptor for its firmware';
  const inst = name === undefined ? instances?.find((c) => c.cap === CSI_CAP) : instances?.find((c) => c.name === name);
  if (!inst) {
    throw new FrError(name === undefined ? 'CAPABILITY_UNSUPPORTED' : 'NOT_FOUND', name === undefined ? `${dev.alias} has no ${CSI_CAP} instance (instances: ${names})` : `${dev.alias} has no instance ${name} (instances: ${names})`, {
      remediation: [{ tool: 'capability_list', args: { device: dev.alias }, cli: `fr caps ls --device ${dev.alias}` }],
    });
  }
  if (inst.cap !== CSI_CAP) {
    throw new FrError('INVALID_ARGS', `${dev.alias} ${inst.name} is ${inst.cap}, not ${CSI_CAP}`);
  }
  return inst;
}

/** The instance's config source (its running firmware's manifest), else the capability default (router). */
function configSource(hub: HubContext, dev: Device, inst: PortCap): CsiSourceName {
  const fw = routerInfo(hub.router, dev.device_id)?.fw_id_prefix ?? dev.fw_id;
  let src: unknown;
  try {
    src = fw ? manifestCapsByFwPrefix(hub.db, fw)?.find((c) => c.name === inst.name)?.config?.source : undefined;
  } catch {
    src = undefined; // no (readable) manifest for that firmware
  }
  return (CSI_SOURCES as readonly unknown[]).includes(src) ? (src as CsiSourceName) : 'router';
}

/** `peer` as a MAC (12 lowercase hex): a MAC as given, else the one device a selector matches (its id is its MAC). */
export function resolvePeer(hub: HubContext, peer: string): string {
  if (MAC_RE.test(peer.trim())) {
    return normalizeMac(peer.trim());
  }
  return resolveOne(hub, peer).device_id;
}

/** `out` checked: an absolute .csi path under FR_HOME, resolved. */
export function checkCsiOut(out: string): string {
  if (!isAbsolute(out)) {
    throw new FrError('INVALID_ARGS', `out must be an absolute path (got ${out}): the hub writes it, and its working directory is not yours`);
  }
  const o = resolve(out);
  if (!/\.csi$/i.test(o)) {
    throw new FrError('INVALID_ARGS', `out ${out} must name a .csi file`);
  }
  if (!underHome(o)) {
    const home = resolve(paths.home());
    throw new FrError('INVALID_ARGS', `out ${out} is outside FR_HOME (${home}): the hub writes streams only under FR_HOME`, {
      hint: `give a path under ${home} (e.g. ${resolve(home, 'csi', 'run.csi')}) and copy the file from there`,
    });
  }
  return o;
}

/** Where the start sweep looks for .csi temps: FR_HOME/csi, where checkCsiOut's hint sends captures (not all of FR_HOME). */
export function csiRoot(): string {
  return join(resolve(paths.home()), 'csi');
}

/**
 * Removes the .csi temps a hub killed mid-stream left under FR_HOME/csi (main.ts, once it holds hub.lock); elsewhere
 * nothing. A temp beside an `out` elsewhere in FR_HOME is left: the sweep walks no artifact or log trees.
 */
export function sweepCsiTempsAtStart(): string[] {
  return readLockPid(paths.lock()) === process.pid ? sweepCsiTemps(csiRoot()) : [];
}

export interface CsiStreamRequest {
  dev: Device;
  inst: PortCap;
  seconds: number;
  out?: string;
  live: boolean;
  /** Given by the caller (sent in stream_start); absent: the instance's config. */
  source?: CsiSourceName;
  /** 12 hex. */
  peerMac?: string;
  /** Began by an /app/stream `start` (stopped when its last starter leaves). */
  appOwned?: boolean;
  /** The hub whose client asked for it through the hubs' link (design multi-hub-m2 §8). */
  via?: string;
  origin?: JobOrigin;
}

/** Starts a csi_stream job (streams/job.ts): DEVICE_BUSY while a stream runs on the instance. */
export function beginCsiStream(hub: HubContext, req: CsiStreamRequest): BegunStream {
  const { dev, inst } = req;
  const source = req.source ?? (req.peerMac ? 'peer' : configSource(hub, dev, inst));
  return beginBlockStream<CsiSink, CsiStream>(hub, {
    dev,
    inst,
    seconds: req.seconds,
    live: req.live,
    job: 'csi',
    counts: 'records',
    routes: routesOf(hub, 'CSI streams'),
    info: { kind: 'csi', format: CSI_FORMAT, source, ...(req.peerMac ? { peer_mac: req.peerMac } : {}) },
    args: { ...(req.source !== undefined || req.peerMac ? { source } : {}), ...(req.peerMac ? { peer_mac: req.peerMac } : {}) },
    told: { source },
    says: `source ${source}${req.peerMac ? ` (peer ${req.peerMac})` : ''}`,
    sink(hooks) {
      if (req.out) {
        mkdirSync(dirname(req.out), { recursive: true });
      }
      return new CsiSink({ ...(req.out ? { path: req.out } : {}), ...hooks });
    },
    answer: ({ streamId, sink, reason, dropped, seconds, device, http }) => ({
      device: dev.device_id,
      alias: dev.alias,
      instance: inst.name,
      stream_id: streamId,
      source,
      ...(req.peerMac ? { peer_mac: req.peerMac } : {}),
      ...(sink.path ? { path: sink.path } : {}),
      live: req.live,
      seconds,
      records: sink.counts.records,
      dropped,
      rate_hz: seconds > 0 ? round3(sink.counts.records / seconds) : 0,
      blocks: sink.counts.blocks,
      reason: reason as CsiEndReason, // a csi stream is never `interrupted` (StreamEndedReason is every kind's)
      // What the board counted (stream_ended), beside the hub's own figures.
      ...(device ? { device_records: device.records, device_dropped: device.dropped } : {}),
      ...http,
    }),
    ...(req.out ? { out: req.out } : {}),
    ...(req.appOwned ? { appOwned: true } : {}),
    ...(req.via ? { via: req.via } : {}),
    ...(req.origin ? { origin: req.origin } : {}),
  });
}

/** A mirrored property as an integer, or null before its first report. */
function prop(props: Record<string, unknown> | undefined, key: string): number | null {
  const v = props?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
}

export const CSI_HANDLERS: Record<CsiOpName, Handler> = {
  csi_stream: (input: OpInput<'csi_stream'>, hub) => {
    const out = input.out !== undefined ? checkCsiOut(input.out) : undefined;
    routesOf(hub, 'CSI streams');
    const dev = onlineDevice(hub, input.device);
    const inst = csiInstance(hub, dev, input.instance);
    if (input.source === 'peer' || input.peer !== undefined) {
      if (input.source !== undefined && input.source !== 'peer') {
        throw new FrError('INVALID_ARGS', `peer is for source peer (got source ${input.source})`);
      }
    }
    const peerMac = input.peer !== undefined ? resolvePeer(hub, input.peer) : undefined;
    const { jobId } = beginCsiStream(hub, {
      dev,
      inst,
      seconds: input.seconds,
      ...(out ? { out } : {}),
      live: input.live,
      ...(input.source !== undefined ? { source: input.source } : {}),
      ...(peerMac ? { peerMac } : {}),
    });
    return hub.jobs.wait(jobId, Math.min(input.wait_s ?? 0, MAX_WAIT_S));
  },

  csi_status: (input: OpInput<'csi_status'>, hub): CsiStatus => {
    const dev = resolveOne(hub, input.device);
    const inst = csiInstance(hub, dev, input.instance);
    const props = routerInfo(hub.router, dev.device_id)?.properties;
    const live = liveStreams(hub);
    const s = live.get(dev.device_id, inst.name);
    return {
      device: dev.device_id,
      alias: dev.alias,
      instance: inst.name,
      motion: prop(props, `${inst.name}.motion`),
      rssi: prop(props, `${inst.name}.rssi`),
      rate: prop(props, `${inst.name}.rate`),
      source: configSource(hub, dev, inst),
      stream: s
        ? {
            stream_id: s.info.stream_id,
            source: s.info.source as CsiSourceName,
            started_at: s.counts.firstAt === null ? null : new Date(s.counts.firstAt).toISOString(),
            seconds: s.info.seconds,
            records: s.counts.records,
            dropped: s.counts.dropped,
            blocks: s.counts.blocks,
            subscribers: s.live ? live.subscribers(dev.device_id, inst.name) : 0,
            ...(s.via ? { via: s.via } : {}),
            gaps: live.gaps(dev.device_id, inst.name),
            ...(s.path ? { path: s.path } : {}),
            ...(s.jobId ? { job_id: s.jobId } : {}),
          }
        : null,
    };
  },
};
