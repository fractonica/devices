// The samples sink of the generic stream route (design phone-p1 D2): each chunk is parsed as an smp1 block (whole
// samples of the instance's channels), counted (samples, blocks, and the samples the device dropped: a jump of
// first_index, counted and never filled), measured (each channel's range), written to an optional CSV, and handed to
// the live fan-out (streams/live.ts). The file is whole or not there (temp-file.ts); a revoked stream leaves none.
//
// The CSV: a header, then a row a sample: `time` (Unix seconds), `seconds` (since the first sample, by the device's own
// clock), a column a channel in the unit people read (packages/protocol/src/quantities.ts). A value the device could not
// say is an empty field. The device's clock knows no wall time, so the first sample's is worked out: when its block
// arrived, less what the block spans. It is late by the way here, some ms on a good network.

import { QUANTITIES, type SensorChannel, sensorValue } from '@fractonica/protocol';
import { blockSpanMs, parseSampleBlock, type SampleBlock, SampleClock, sampleCsvHead, sampleCsvRow, SampleParseError } from '@fractonica/sdk/samples';

import { FramingError } from '../audio/chunked.ts';
import type { StreamCounts } from './live.ts';
import type { StreamEndReason, StreamSink } from './route.ts';
import { sweepTemps, TempFile } from './temp-file.ts';

/** The largest block taken: a node closes one at 32 samples (2.2 KB at 16 channels). */
export const SAMPLE_BLOCK_MAX_BYTES = 64 * 1024;

/** A recording's temp name. */
export const SAMPLE_TEMP_RE = /\.csv\.\d+-[0-9a-f]{8}\.tmp$/i;
export const sweepSampleTemps = (root: string): string[] => sweepTemps(root, SAMPLE_TEMP_RE);

/** One channel over a recording, in the unit people read; null while it never had a value. */
export interface ChannelRange {
  min: number | null;
  mean: number | null;
  max: number | null;
}

export interface SampleSinkOptions {
  channels: readonly SensorChannel[];
  /** The .csv file to write (its directory exists), or none. */
  path?: string;
  /** Takes at most this much of the stream, by the device's clock, µs (a recording of a stream that goes on). */
  spanUs?: number;
  /** Each block's exact bytes, after it was counted (the live fan-out). */
  onBlock?: (bytes: Uint8Array) => void;
  onFirst?: () => void;
}

export class SampleSink implements StreamSink {
  readonly counts: StreamCounts = { records: 0, dropped: 0, blocks: 0, bytes: 0, firstAt: null, lastAt: null };
  /** The finished file's path (null: none asked for, not finished yet, or revoked). */
  path: string | null = null;
  /** It has the `spanUs` it was to take. */
  full = false;
  #o: SampleSinkOptions;
  #file: TempFile | null = null;
  #next: number | null = null;
  #ended = false;
  #sums: { min: number; max: number; sum: number; n: number }[];
  readonly #clock = new SampleClock();
  #firstAtMs = 0;

  constructor(o: SampleSinkOptions) {
    this.#o = o;
    this.#sums = o.channels.map(() => ({ min: Infinity, max: -Infinity, sum: 0, n: 0 }));
  }

  /** From the first sample to the last, by the device's clock, s. */
  get seconds(): number {
    return this.#clock.sinceUs / 1e6;
  }

  ranges(): ChannelRange[] {
    return this.#sums.map((s, i) => {
      const { places } = QUANTITIES[this.#o.channels[i].quantity];
      const say = (v: number) => (s.n ? Number(v.toFixed(places)) : null);
      return { min: say(s.min), mean: say(s.sum / s.n), max: say(s.max) };
    });
  }

  begin(): void {
    if (this.#o.path && !this.#file) {
      const f = new TempFile(this.#o.path);
      try {
        f.put(Buffer.from(sampleCsvHead(this.#o.channels.map((c) => ({ name: c.name, unit: QUANTITIES[c.quantity].unit })))));
      } catch (e) {
        f.abort();
        throw e;
      }
      this.#file = f;
    }
  }

  chunk(bytes: Uint8Array): void {
    if (this.#ended || this.full) {
      return;
    }
    if (bytes.length > SAMPLE_BLOCK_MAX_BYTES) {
      throw new FramingError(`a block of ${bytes.length} B (at most ${SAMPLE_BLOCK_MAX_BYTES})`);
    }
    let b: SampleBlock;
    try {
      b = parseSampleBlock(bytes);
    } catch (e) {
      throw e instanceof SampleParseError ? new FramingError(e.message) : e;
    }
    if (b.channels !== this.#o.channels.length) {
      throw new FramingError(`a block of ${b.channels} channels, where the instance named ${this.#o.channels.length}`);
    }
    const c = this.counts;
    const now = Date.now();
    const first = c.firstAt === null;
    if (first) {
      this.#firstAtMs = now - blockSpanMs(b);
    }
    // A recording that joined a running stream counts from its own first block.
    const expected = this.#next ?? (this.#o.spanUs === undefined ? 0 : b.firstIndex);
    if (b.firstIndex > expected) {
      c.dropped += b.firstIndex - expected;
    }
    this.#next = Math.max(expected, b.firstIndex + b.tUs.length);
    const n = this.#take(b);
    c.records += n;
    c.blocks++;
    c.bytes += bytes.length;
    c.firstAt ??= now;
    c.lastAt = now;
    if (first) {
      try {
        this.#o.onFirst?.();
      } catch {
        // an observer's failure is not the stream's
      }
    }
    try {
      this.#o.onBlock?.(bytes);
    } catch {
      // nor the fan-out's
    }
  }

  /** Measures and writes the block's samples; how many it took. */
  #take(b: SampleBlock): number {
    const { channels, spanUs } = this.#o;
    let rows = '';
    let n = 0;
    for (; n < b.tUs.length; n++) {
      if (spanUs !== undefined && this.#clock.peek(b.tUs[n]) >= spanUs) {
        this.full = true;
        break;
      }
      const since = this.#clock.at(b.tUs[n]);
      const values = channels.map((c, i) => sensorValue(b.raw[n * b.channels + i], c.quantity));
      for (const [i, v] of values.entries()) {
        if (v !== null) {
          const sum = this.#sums[i];
          sum.min = Math.min(sum.min, v);
          sum.max = Math.max(sum.max, v);
          sum.sum += v;
          sum.n++;
        }
      }
      rows += sampleCsvRow(this.#firstAtMs, since, values);
    }
    this.#file?.put(Buffer.from(rows));
    return n;
  }

  finish(reason: StreamEndReason): void {
    if (this.#ended) {
      return;
    }
    this.#ended = true;
    const f = this.#file;
    if (!f) {
      return;
    }
    this.#file = null;
    if (reason === 'revoked') {
      f.abort();
      return;
    }
    try {
      f.finish();
    } catch (e) {
      f.abort();
      throw e;
    }
    this.path = f.path;
  }

  answer(): Record<string, unknown> {
    return { records: this.counts.records };
  }
}
