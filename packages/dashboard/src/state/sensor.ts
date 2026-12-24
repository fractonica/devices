// An fr.sensor's view (design phone-p1 D8, device-app D9): its channels as rows, the last moments of each as a trace, the
// heading and the attitude a dial draws, and what a page records as a CSV. Pure and tested in node (test/sensor.test.ts);
// views/sensor.tsx draws it.
//
// Traces of one quantity share their scale (as much of it to a row's height), each around its own middle: a shake looks
// as large on `ax` as on `az`, and gravity on one axis does not flatten the others.

import { QUANTITIES, readingText, type SensorChannel, sensorChannels, sensorValue } from '@fractonica/protocol/client';
import { blockSpanMs, type SampleBlock, SampleClock, sampleCsvHead, sampleCsvRow } from '@fractonica/sdk/samples';
import type { StreamInfo } from '@fractonica/sdk/wire';

import { TraceBuffer, type TracePoint } from './trace.ts';

export { readingText, type SensorChannel };

/** The channels: as the stream that runs says them, else as the instance's properties do; [] before either did. */
export function channelsOf(stream: StreamInfo | null, mirror: Readonly<Record<string, unknown>>): SensorChannel[] {
  const c = stream?.channels;
  return (c?.length ? sensorChannels(c.map((x) => x.name).join(' '), c.map((x) => x.quantity)) : sensorChannels(mirror.names, mirror.quantities)) ?? [];
}

/** The values the instance reports by itself (`values`), by channel; null for none. */
export const mirrorValues = (channels: readonly SensorChannel[], mirror: Readonly<Record<string, unknown>>): (number | null)[] => {
  const raw = Array.isArray(mirror.values) ? mirror.values : [];
  return channels.map((c) => sensorValue(raw[c.index], c.quantity));
};

export const unitOfChannel = (c: Pick<SensorChannel, 'quantity'>): string => QUANTITIES[c.quantity].unit;

export interface ChannelGroup {
  quantity: SensorChannel['quantity'];
  /** `turn rate`: said over two rows or more. */
  words: string;
  unit: string;
  rows: SensorChannel[];
}

/** The rows, those of one quantity that follow one another together. */
export function groupsOf(channels: readonly SensorChannel[]): ChannelGroup[] {
  const out: ChannelGroup[] = [];
  for (const c of channels) {
    const g = out.at(-1);
    if (g?.quantity === c.quantity) {
      g.rows.push(c);
    } else {
      out.push({ quantity: c.quantity, words: c.quantity.replaceAll('_', ' '), unit: unitOfChannel(c), rows: [c] });
    }
  }
  return out;
}

/** What a dial draws, by the names a compass and a motion sensor give their angles; null for an instrument without. */
export interface Dials {
  heading: number | null;
  attitude: { roll: number; pitch: number } | null;
}
const angle = (channels: readonly SensorChannel[], name: string): number | null => channels.find((c) => c.quantity === 'angle' && c.name === name)?.index ?? null;
export function dialsOf(channels: readonly SensorChannel[]): Dials {
  const roll = angle(channels, 'roll');
  const pitch = angle(channels, 'pitch');
  return { heading: angle(channels, 'heading'), attitude: roll !== null && pitch !== null ? { roll, pitch } : null };
}

/** The one or two channels a row of the Overview has room for: a heading, an attitude, else the first two. */
export function headlineOf(channels: readonly SensorChannel[]): SensorChannel[] {
  const d = dialsOf(channels);
  return d.heading !== null ? [channels[d.heading]!] : d.attitude ? [channels[d.attitude.roll]!, channels[d.attitude.pitch]!] : channels.slice(0, 2);
}

/** An angle's points for its trace: one that goes over the end of its circle (359° to 1°) goes on, as the device did. */
export function unrolled(points: readonly TracePoint[]): TracePoint[] {
  let turns = 0;
  return points.map((p, i) => {
    const step = i ? p.v - points[i - 1]!.v : 0;
    turns += step > 180 ? -1 : step < -180 ? 1 : 0;
    return turns ? { t: p.t, v: p.v + 360 * turns } : p;
  });
}

/** The least a row's height stands for, in its unit: a sensor at rest is a flat line, not its noise. */
const LEAST: Readonly<Record<SensorChannel['quantity'], number>> = {
  number: 1,
  acceleration: 2,
  turn_rate: 20,
  angle: 10,
  magnetic_field: 10,
  pressure: 0.2,
  length: 1,
  position: 0.0002,
  speed: 1,
  illuminance: 20,
  near: 1,
  temperature: 1,
  humidity: 4,
};

/** Each row's bottom and top: one scale for the group, each around its own middle. */
export function groupRanges(quantity: SensorChannel['quantity'], rows: readonly (readonly TracePoint[])[]): { low: number; high: number }[] {
  if (quantity === 'near') {
    return rows.map(() => ({ low: -0.1, high: 1.1 })); // near or not: nothing to scale
  }
  const own = rows.map((points) => {
    let low = Infinity;
    let high = -Infinity;
    for (const p of points) {
      low = Math.min(low, p.v);
      high = Math.max(high, p.v);
    }
    return low > high ? { mid: 0, span: 0 } : { mid: (low + high) / 2, span: high - low };
  });
  const half = Math.max(LEAST[quantity], ...own.map((o) => o.span * 1.12)) / 2;
  return own.map((o) => ({ low: o.mid - half, high: o.mid + half }));
}

/** How much of the past the traces show, by the rate: enough to see a movement, or a slow thing change. */
export function spanMsAt(rateHz: number): number {
  return rateHz >= 20 ? 10_000 : rateHz >= 2 ? 30_000 : 120_000;
}

/** Two samples further apart than this are not joined. */
export const gapMsAt = (rateHz: number): number => Math.max(250, 2500 / rateHz);

/** The rate a view asks for: smooth to look at, and no more than the sensor has. */
export function viewRate(traits: Readonly<Record<string, unknown>> | null): number {
  const max = traits?.max_hz;
  return Math.min(50, typeof max === 'number' && max > 0 ? max : 50);
}

/** More than any span above holds at 100 samples a second. */
const POINTS = 2048;
/** The device's clock and this page's drift; past this much the samples are put at now again. */
const DRIFT_MS = 2000;

/** The last moments of every channel, on this page's clock (ms). */
export class SensorTraces {
  #channels: readonly SensorChannel[] = [];
  #buffers: TraceBuffer[] = [];
  #clock: SampleClock | null = null;
  /** This page's time of the clock's nought. */
  #at = 0;
  /** The newest sample's time, or null before the first. */
  last: number | null = null;
  /** Each channel's newest value. */
  now: (number | null)[] = [];

  /** Another set of channels begins empty. */
  use(channels: readonly SensorChannel[]): void {
    const same = channels.length === this.#channels.length && channels.every((c, i) => c.name === this.#channels[i]!.name && c.quantity === this.#channels[i]!.quantity);
    if (!same) {
      this.#channels = channels;
      this.#buffers = channels.map(() => new TraceBuffer(POINTS));
      this.now = channels.map(() => null);
      this.last = null;
      this.cut();
    }
  }

  /** A stream began: its samples are put at the time they come. */
  cut(): void {
    this.#clock = null;
  }

  /** One block that came at `now`; false when it has not these channels. */
  block(b: SampleBlock, now: number): boolean {
    if (!this.#channels.length || b.channels !== this.#channels.length) {
      return false;
    }
    const newest = b.tUs[b.tUs.length - 1]!;
    if (!this.#clock || Math.abs(this.#at + this.#clock.peek(newest) / 1000 - now) > DRIFT_MS) {
      this.#clock = new SampleClock();
      this.#at = Math.max(now - blockSpanMs(b), this.last ?? 0);
    }
    for (let i = 0; i < b.tUs.length; i++) {
      const t = this.#at + this.#clock.at(b.tUs[i]!) / 1000;
      for (const c of this.#channels) {
        const v = sensorValue(b.raw[i * b.channels + c.index], c.quantity);
        this.now[c.index] = v;
        if (v !== null) {
          this.#buffers[c.index]!.push(t, v);
        }
      }
      this.last = t;
    }
    return true;
  }

  /** Every channel's points of the last `spanMs`. */
  points(spanMs: number): TracePoint[][] {
    return this.#buffers.map((b) => b.since((this.last ?? 0) - spanMs));
  }
}

/** Each row's value at `t`: the last one before it, unless that is longer ago than two samples may be apart. */
export function valuesAt(rows: readonly (readonly TracePoint[])[], t: number, gapMs: number): (number | null)[] {
  return rows.map((points) => {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      points[mid]!.t <= t ? (lo = mid + 1) : (hi = mid);
    }
    const p = points[lo - 1];
    return p && t - p.t <= gapMs ? p.v : null;
  });
}

/** The longest recording a page keeps: an hour at 100 samples a second. */
export const RECORD_MAX = 360_000;

/** What a page saw since RECORD, as the hub's own recordings are written (sdk samples.ts). */
export class SensorTake {
  readonly #channels: readonly SensorChannel[];
  readonly #clock = new SampleClock();
  #rows: string[] = [];
  #began: number | null = null;
  #cut = false;
  #next: number | null = null;
  /** Samples of its streams that never came. */
  lost = 0;

  constructor(channels: readonly SensorChannel[]) {
    this.#channels = channels;
  }

  get samples(): number {
    return this.#rows.length;
  }

  /** From the first sample to the last. */
  get seconds(): number {
    return this.#clock.sinceUs / 1e6;
  }

  /** A block that came at `atMs` (Date.now()); false when it is not taken: the take is full, or it has other channels. */
  add(b: SampleBlock, atMs: number): boolean {
    if (this.#rows.length >= RECORD_MAX || b.channels !== this.#channels.length) {
      return false;
    }
    const first = atMs - blockSpanMs(b);
    this.#began ??= first;
    if (this.#cut) {
      this.#clock.cut((first - this.#began) * 1000);
      this.#cut = false;
    } else if (this.#next !== null) {
      const gap = (b.firstIndex - this.#next) >>> 0;
      this.lost += gap < 2 ** 31 ? gap : 0;
    }
    this.#next = (b.firstIndex + b.tUs.length) >>> 0;
    for (let i = 0; i < b.tUs.length; i++) {
      const since = this.#clock.at(b.tUs[i]!);
      this.#rows.push(
        sampleCsvRow(
          this.#began,
          since,
          this.#channels.map((c) => sensorValue(b.raw[i * b.channels + c.index], c.quantity)),
        ),
      );
    }
    return true;
  }

  /** The stream ended: the next block begins another. */
  cut(): void {
    this.#cut = this.#began !== null;
  }

  csv(): string {
    return sampleCsvHead(this.#channels.map((c) => ({ name: c.name, unit: unitOfChannel(c) }))) + this.#rows.join('');
  }
}
