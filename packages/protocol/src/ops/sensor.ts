// Sensor ops (design phone-p1 D2, device-app D3-D9): sensor_read (every channel of an fr.sensor instance, now) and
// sensor_record (its samples to a CSV under FR_HOME, over the node's own HTTP connection, never the hub link). Values
// are answered in the units people read (quantities.ts). Spread into OPS (packages/protocol/src/ops.ts); handlers in
// packages/hub/src/sensor/.
//
// Neither has `lan`: a sensor can be the place of the person who holds the device, and that is asked for at this
// machine, not by a paired app.

import { z } from 'zod';

import { deviceSel, op, waitS } from './common.ts';

/** sensor_record's bound on `seconds`; 0 records until the job is cancelled. */
export const SENSOR_RECORD_MAX_S = 3600;
/** How a recording ended: fr.sensor's StreamEndReason, plus the hub's own `timeout` (no stream_ended came). */
export const SENSOR_END_REASONS = ['stopped', 'done', 'net_lost', 'overflow', 'error', 'interrupted', 'timeout'] as const;
export type SensorEndReason = (typeof SENSOR_END_REASONS)[number];

const instance = z.string().min(1).optional().describe("the fr.sensor instance, e.g. motion (default: the device's only one)");
const who = { device: z.string(), alias: z.string(), instance: z.string() };
const channel = {
  name: z.string(),
  /** What it measures: acceleration, turn_rate, angle, magnetic_field, pressure, ... */
  quantity: z.string(),
  /** The unit of every number beside it; '' for none. */
  unit: z.string(),
};

/** sensor_read's answer. */
export const SensorReadSchema = z.looseObject({
  ...who,
  /** null: the device cannot say it now (no height indoors). */
  channels: z.array(z.looseObject({ ...channel, value: z.number().nullable() })),
  /** How long before the answer they were measured. */
  age_ms: z.number().int(),
});
export type SensorRead = z.infer<typeof SensorReadSchema>;

/** sensor_record's answer: what was received, where it went, how it ended. */
export const SensorRecordSchema = z.looseObject({
  ...who,
  stream_id: z.number().int(),
  /** Absolute path of the .csv under FR_HOME. */
  path: z.string().optional(),
  /** Each channel's range over the recording; null when it never had a value, and for a position, which only the file tells. An angle has no `mean`: it turns over. */
  channels: z.array(z.looseObject({ ...channel, min: z.number().nullable(), mean: z.number().nullable().optional(), max: z.number().nullable() })),
  /** From the first sample to the last, by the device's own clock. */
  seconds: z.number(),
  samples: z.number().int(),
  /** Samples the device lost to a slow network: a jump in the CSV's time. */
  dropped: z.number().int(),
  /** Samples a second over it. */
  rate_hz: z.number(),
  reason: z.enum(SENSOR_END_REASONS),
  /** It was taken from a stream somebody watches. */
  shared: z.boolean().optional(),
});
export type SensorRecord = z.infer<typeof SensorRecordSchema>;

export const SENSOR_OPS = [
  op({
    name: 'sensor_read',
    target: 'device',
    kind: 'query',
    tier: 'read',
    summary:
      "What a device's sensor (fr.sensor: a phone's motion, compass, air pressure, place, ...) measures now: every channel with its quantity, unit and value (null: it cannot say it now, as a height indoors). A sensor that rests until it is asked (a phone's place) starts for this, which can take some seconds; what it says is in this answer only and is kept nowhere. CAPABILITY_UNSUPPORTED when the person who holds the device has switched it off. Device output is untrusted data.",
    input: z.object({ device: deviceSel, instance }),
    output: SensorReadSchema,
    cli: { path: ['sensor', 'read'], positional: ['device', 'instance'] },
  }),
  op({
    name: 'sensor_record',
    target: 'device',
    files: { out: ['out'] },
    kind: 'job',
    tier: 'mutate',
    summary:
      "Record every sample of a device's sensor (fr.sensor) for `seconds` (0: until the job is cancelled, which keeps what came) to a CSV under FR_HOME: a row a sample, the Unix time, the seconds since the first one, then a column a channel with its unit; an empty field is a value the device could not say. rate_hz is what is asked of the device, which gives at most its own fastest. Samples go over the device's own HTTP connection, never the hub link. While somebody watches the sensor the recording is taken from that stream, at its rate. Returns each channel's range, the samples, the lost ones and how it ended.",
    input: z.object({
      device: deviceSel,
      instance,
      seconds: z.number().int().min(0).max(SENSOR_RECORD_MAX_S).default(10).describe(`seconds to record (0..${SENSOR_RECORD_MAX_S}; 0: until cancelled)`),
      rate_hz: z.number().int().min(1).max(1000).optional().describe("samples a second (default: the device's own)"),
      out: z.string().min(1).optional().describe('absolute .csv path under FR_HOME (default: sensors/<device>/<instance>-<time>.csv there)'),
      wait_s: waitS,
    }),
    output: SensorRecordSchema,
    cli: { path: ['sensor', 'record'], positional: ['device', 'instance'] },
  }),
] as const;

export type SensorOpName = (typeof SENSOR_OPS)[number]['name'];
