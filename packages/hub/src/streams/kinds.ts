// The kinds of stream /app/stream carries (design csi-c1 D12, camera-c1 D12, phone-p1 D4), one row each: the capability
// whose instances stream, the fields of a hello's `start` it takes, and how a live stream of it begins. apps/stream.ts
// knows no kind by name; a new kind is a row here, its block format in @fractonica/sdk (wire.ts and a parser), and
// whatever reads its blocks from the device.

import { AUDIO_RATES, CAMERA_FRAME_SIZES, CSI_SOURCES } from '@fractonica/protocol';
import type { StreamHelloFrame } from '@fractonica/sdk/wire';

import { audioInstance } from '../audio/common.ts';
import { beginSoundStream } from '../audio/record.ts';
import { beginCameraStream, CAMERA_CAP, cameraInstance } from '../camera/ops.ts';
import type { Device, HubContext } from '../context.ts';
import { beginCsiStream, csiInstance, resolvePeer } from '../csi/ops.ts';
import type { PortCap } from '../router/caps.ts';
import { beginSensorStream, SENSOR_CAP, sensorInstance } from '../sensor/ops.ts';

export type StreamStart = NonNullable<StreamHelloFrame['start']>;
type Field = keyof StreamStart;

export interface StreamKindRow {
  cap: string;
  /** The fields of `start` it takes. */
  takes: readonly Field[];
  /** The device's instance (`name`, else its first of the capability); its errors name what there is. */
  instance(hub: HubContext, dev: Device, name: string | undefined): PortCap;
  /** Begins a live stream an app owns (it ends when its last starter leaves); throws an FrError when none starts. `via`: the hub whose client asked. */
  begin(hub: HubContext, dev: Device, instance: PortCap, start: StreamStart, via: string | undefined): void;
}

const isInt = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const oneOf = (list: readonly unknown[]) => (v: unknown) => (list.includes(v) ? null : `one of ${list.join(', ')}`);

/** Each field of `start`: null when `v` may be it, else what it must be. */
const FIELDS: Record<Field, (v: unknown) => string | null> = {
  source: oneOf(CSI_SOURCES),
  peer: (v) => (typeof v === 'string' && v ? null : 'a device or a MAC'),
  interval_ms: (v) => (isInt(v, 0, 3_600_000) ? null : 'an integer 0..3600000'),
  frame_size: oneOf(CAMERA_FRAME_SIZES),
  quality: (v) => (isInt(v, 4, 63) ? null : 'an integer 4..63'),
  adapt: (v) => (typeof v === 'boolean' ? null : 'true or false'),
  sample_hz: oneOf(AUDIO_RATES),
  rate_hz: (v) => (isInt(v, 1, 1000) ? null : 'an integer 1..1000'),
};

const app = (via: string | undefined) => ({ live: true, seconds: 0, appOwned: true, origin: 'app' as const, ...(via !== undefined ? { via } : {}) });

export const STREAM_KIND_ROWS: readonly StreamKindRow[] = [
  {
    cap: 'fr.csi',
    takes: ['source', 'peer'],
    instance: csiInstance,
    begin(hub, dev, inst, start, via) {
      const peerMac = start.peer !== undefined ? resolvePeer(hub, start.peer) : undefined;
      beginCsiStream(hub, { dev, inst, ...(start.source !== undefined ? { source: start.source } : {}), ...(peerMac ? { peerMac } : {}), ...app(via) });
    },
  },
  {
    cap: CAMERA_CAP,
    takes: ['interval_ms', 'frame_size', 'quality', 'adapt'],
    instance: cameraInstance,
    begin(hub, dev, inst, start, via) {
      beginCameraStream(hub, {
        dev,
        inst,
        intervalMs: start.interval_ms ?? 0,
        maxFrames: 0,
        to: 'hub',
        ...(start.frame_size !== undefined ? { frameSize: start.frame_size } : {}),
        ...(start.quality !== undefined ? { quality: start.quality } : {}),
        ...(start.adapt !== undefined ? { adapt: start.adapt } : {}),
        ...app(via),
      });
    },
  },
  {
    cap: 'fr.audio_in',
    takes: ['sample_hz'],
    instance: (hub, dev, name) => audioInstance(hub, dev, 'fr.audio_in', name),
    begin(hub, dev, inst, start, via) {
      beginSoundStream(hub, { dev, inst, ...(start.sample_hz !== undefined ? { sampleHz: start.sample_hz } : {}), ...app(via) });
    },
  },
  {
    cap: SENSOR_CAP,
    takes: ['rate_hz'],
    instance: sensorInstance,
    begin(hub, dev, inst, start, via) {
      beginSensorStream(hub, { dev, inst, ...(start.rate_hz !== undefined ? { rateHz: start.rate_hz } : {}), ...app(via) });
    },
  },
];

/** The capabilities whose instances stream. */
export const STREAMING_CAPS: readonly string[] = STREAM_KIND_ROWS.map((r) => r.cap);

export function streamKindOf(cap: string): StreamKindRow | undefined {
  return STREAM_KIND_ROWS.find((r) => r.cap === cap);
}

const and = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** `stream.hello.start`'s shape, whatever the instance, or why it is not one. */
export function startShapeProblem(start: unknown): string | null {
  if (typeof start !== 'object' || start === null || Array.isArray(start)) {
    return `stream.hello.start must be ${STREAM_KIND_ROWS.map((r) => `{${r.takes.map((f) => `${f}?`).join(', ')}} (${r.cap})`).join(' or ')}`;
  }
  for (const [name, what] of Object.entries(FIELDS)) {
    const v = (start as Record<string, unknown>)[name];
    const must = v === undefined ? null : what(v);
    if (must) {
      return `stream.hello.start.${name} must be ${must}`;
    }
  }
  return null;
}

/** `start`'s fields against the instance's capability: only the ones its row takes. */
export function startProblem(inst: PortCap, start: StreamStart): string | null {
  const row = streamKindOf(inst.cap);
  const other = Object.keys(FIELDS).filter((f) => (start as Record<string, unknown>)[f] !== undefined && !row?.takes.includes(f as Field));
  return row && other.length ? `${inst.name} is ${inst.cap}: start takes ${and(row.takes)}, not ${other.join(', ')}` : null;
}
