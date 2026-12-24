// smp1 blocks (design phone-p1 D2): what an fr.sensor stream carries on `/app/stream`, one binary message each: exactly
// what the device sent. All integers little-endian. Zero dependencies, browser and Node alike.
//
//   block  := seq u32 | first_index u32 | channels u8 | reserved u8[3] (0) | sample*
//   sample := t_us u32 | i32[channels]
//
// The values are whole numbers of a small unit: the stream's `channels` (welcome or started) say what each is and what to
// divide it by. -2147483648 is a value the device could not say.

import { SAMPLE_BLOCK_HEAD_BYTES, SAMPLE_CHANNELS_MAX, SAMPLE_NO_VALUE } from './wire.ts';

/** Bytes that are not an smp1 block (a short head, no channel, half a sample). */
export class SampleParseError extends RangeError {
  override name = 'SampleParseError';
}

export interface SampleBlock {
  /** The block's number in its stream, from 0. */
  seq: number;
  /** Its first sample since the stream began, the ones the device dropped counted (a drop is a jump past the previous block's end). */
  firstIndex: number;
  /** Channels of a sample. */
  channels: number;
  /** When each sample was taken, on the device's own clock in µs; it wraps after 71 minutes. */
  tUs: Uint32Array;
  /** Every sample's channels, one sample after another: `raw[i * channels + c]`. */
  raw: Int32Array;
  /** The block's length in bytes. */
  bytes: number;
}

/** One smp1 block (exactly one `/app/stream` message's bytes); throws SampleParseError. */
export function parseSampleBlock(bytes: Uint8Array | ArrayBuffer): SampleBlock {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < SAMPLE_BLOCK_HEAD_BYTES) {
    throw new SampleParseError(`a block of ${u8.length} bytes is shorter than its ${SAMPLE_BLOCK_HEAD_BYTES}-byte head`);
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const channels = dv.getUint8(8);
  if (channels < 1 || channels > SAMPLE_CHANNELS_MAX) {
    throw new SampleParseError(`a block of ${channels} channels (1..${SAMPLE_CHANNELS_MAX})`);
  }
  const each = 4 + 4 * channels;
  const body = u8.length - SAMPLE_BLOCK_HEAD_BYTES;
  if (body === 0 || body % each) {
    throw new SampleParseError(`${body} bytes are not whole samples of ${each}`);
  }
  const n = body / each;
  const tUs = new Uint32Array(n);
  const raw = new Int32Array(n * channels);
  let at = SAMPLE_BLOCK_HEAD_BYTES;
  for (let i = 0; i < n; i++) {
    tUs[i] = dv.getUint32(at, true);
    at += 4;
    for (let c = 0; c < channels; c++, at += 4) {
      raw[i * channels + c] = dv.getInt32(at, true);
    }
  }
  return { seq: dv.getUint32(0, true), firstIndex: dv.getUint32(4, true), channels, tUs, raw, bytes: u8.length };
}

/** One block's bytes: the inverse of parseSampleBlock (a device in software, a test). */
export function encodeSampleBlock(head: { seq: number; firstIndex: number }, samples: readonly { tUs: number; values: readonly number[] }[]): Uint8Array {
  const channels = samples[0]?.values.length ?? 0;
  if (channels < 1 || channels > SAMPLE_CHANNELS_MAX || samples.some((s) => s.values.length !== channels)) {
    throw new SampleParseError(`every sample of a block has the same 1..${SAMPLE_CHANNELS_MAX} channels`);
  }
  const out = new Uint8Array(SAMPLE_BLOCK_HEAD_BYTES + samples.length * (4 + 4 * channels));
  const dv = new DataView(out.buffer);
  dv.setUint32(0, head.seq >>> 0, true);
  dv.setUint32(4, head.firstIndex >>> 0, true);
  dv.setUint8(8, channels);
  let at = SAMPLE_BLOCK_HEAD_BYTES;
  for (const s of samples) {
    dv.setUint32(at, s.tUs >>> 0, true);
    at += 4;
    for (const v of s.values) {
      dv.setInt32(at, v, true);
      at += 4;
    }
  }
  return out;
}

/** Channel `c` of sample `i` in the unit its stream names, or null when the device could not say it. */
export function sampleValue(b: SampleBlock, i: number, c: number, per: number): number | null {
  const v = b.raw[i * b.channels + c];
  return v === undefined || v === SAMPLE_NO_VALUE ? null : v / per;
}

// ---- samples in time, and as a CSV: one form for the hub's recordings and a page's ----

/**
 * How long after the first sample each one was taken, µs, by the device's own clock over its wraps. A sample a little
 * older than the one before it (a sensor that hands over two at once) does not turn time back.
 */
export class SampleClock {
  #last: number | null = null;
  #since = 0;

  /** Of the newest sample. */
  get sinceUs(): number {
    return this.#since;
  }

  /** What `at()` would say, without taking the sample. */
  peek(tUs: number): number {
    const step = this.#last === null ? 0 : (tUs - this.#last) >>> 0;
    return this.#since + (step < 2 ** 31 ? step : 0);
  }

  at(tUs: number): number {
    this.#since = this.peek(tUs);
    this.#last = tUs >>> 0;
    return this.#since;
  }

  /** The next sample is the first of another stream, `sinceUs` after this recording began. */
  cut(sinceUs: number): void {
    this.#last = null;
    this.#since = Math.max(this.#since, sinceUs);
  }
}

/** From a block's first sample to its last, ms: the first was taken that long before the block was sent. */
export const blockSpanMs = (b: SampleBlock): number => ((b.tUs[b.tUs.length - 1]! - b.tUs[0]!) >>> 0) / 1000;

/** `time` (Unix seconds), `seconds` (since the first sample), then a column a channel, with its unit. */
export const sampleCsvHead = (channels: readonly { name: string; unit: string }[]): string => `${['time', 'seconds', ...channels.map((c) => (c.unit ? `${c.name} (${c.unit})` : c.name))].join(',')}\n`;

/** One sample's row; a value the device could not say is an empty field. */
export const sampleCsvRow = (beganMs: number, sinceUs: number, values: readonly (number | null)[]): string => `${(beganMs / 1000 + sinceUs / 1e6).toFixed(3)},${(sinceUs / 1e6).toFixed(6)},${values.map((v) => v ?? '').join(',')}\n`;
