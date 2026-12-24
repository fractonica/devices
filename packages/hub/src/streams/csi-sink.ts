// The csi sink of the generic stream route (design csi-c1 D11, §12; stream H): each chunk is parsed as a csi1 block
// (whole records, at least one), counted (records, blocks, and the records the board dropped: a jump of first_index
// past the previous block's first_index + its record count, counted and never filled), written to an optional .csi
// file (§12: the head `FRCSI1\0\0` + version u32 LE, then each block as its length u32 LE and its exact bytes), and handed to the live fan-out (streams/live.ts). The file is whole
// or not there (temp-file.ts); a revoked stream (its op failed) leaves none.

import { type CsiBlock, csiFileHead, CsiParseError, parseCsiBlock } from '@fractonica/sdk/csi';

import { FramingError } from '../audio/chunked.ts';
import type { StreamCounts } from './live.ts';
import type { StreamEndReason, StreamSink } from './route.ts';
import { sweepTemps, TempFile } from './temp-file.ts';

/** The largest block taken: §12 closes a block before 8,192 B; this leaves room and still bounds a bad node. */
export const CSI_BLOCK_MAX_BYTES = 64 * 1024;

/** A CsiFile's temp name. */
export const CSI_TEMP_RE = /\.csi\.\d+-[0-9a-f]{8}\.tmp$/i;

/** A csi stream's counts (streams/live.ts StreamCounts): `records` csi records, `dropped` first_index jumps, `bytes` block bytes. */
export type CsiCounts = StreamCounts;

/** A .csi file (head, then length-prefixed blocks): whole or not there (temp-file.ts). */
export class CsiFile extends TempFile {
  constructor(path: string) {
    super(path);
    try {
      this.put(csiFileHead());
    } catch (e) {
      this.abort();
      throw e;
    }
  }

  /** One block: its length u32 LE, then its exact bytes. */
  write(b: Uint8Array): void {
    const len = Buffer.alloc(4);
    len.writeUInt32LE(b.length, 0);
    this.put(len);
    this.put(b);
  }
}

export interface CsiSinkOptions {
  /** The .csi file to write (its directory exists), or none. */
  path?: string;
  /** Each block, its exact bytes and as parsed, after it was counted (the live fan-out). */
  onBlock?: (bytes: Uint8Array, block: CsiBlock) => void;
  /** The first block arrived. */
  onFirst?: () => void;
}

export class CsiSink implements StreamSink {
  readonly counts: CsiCounts = { records: 0, dropped: 0, blocks: 0, bytes: 0, firstAt: null, lastAt: null };
  /** The finished file's path (null: none asked for, not finished yet, or revoked). */
  path: string | null = null;
  #o: CsiSinkOptions;
  #file: CsiFile | null = null;
  #next: number | null = null;
  #ended = false;

  constructor(o: CsiSinkOptions = {}) {
    this.#o = o;
  }

  begin(): void {
    if (this.#o.path && !this.#file) {
      this.#file = new CsiFile(this.#o.path);
    }
  }

  chunk(bytes: Uint8Array): void {
    if (this.#ended) {
      return;
    }
    if (bytes.length > CSI_BLOCK_MAX_BYTES) {
      throw new FramingError(`a block of ${bytes.length} B (at most ${CSI_BLOCK_MAX_BYTES})`);
    }
    let b: CsiBlock;
    try {
      b = parseCsiBlock(bytes);
    } catch (e) {
      throw e instanceof CsiParseError ? new FramingError(e.message) : e;
    }
    const c = this.counts;
    const expected = this.#next ?? 0;
    if (b.firstIndex > expected) {
      c.dropped += b.firstIndex - expected; // records the board dropped (its ring overflowed during a stall)
    }
    this.#next = Math.max(expected, b.firstIndex + b.records.length);
    c.records += b.records.length;
    c.blocks++;
    c.bytes += bytes.length;
    const now = Date.now();
    const first = c.firstAt === null;
    c.firstAt ??= now;
    c.lastAt = now;
    this.#file?.write(bytes);
    if (first) {
      try {
        this.#o.onFirst?.();
      } catch {
        // an observer's failure is not the stream's
      }
    }
    try {
      this.#o.onBlock?.(bytes, b);
    } catch {
      // nor the fan-out's
    }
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
    if (reason === 'revoked') {
      f.abort();
      return;
    }
    try {
      f.finish();
      this.path = f.path;
    } catch (e) {
      f.abort();
      throw new Error(`finishing ${f.path}: ${(e as Error).message}`);
    }
  }

  answer(): Record<string, unknown> {
    return { records: this.counts.records };
  }
}

/** Removes CsiFile temps under `root`: what a hub killed mid-stream left. */
export const sweepCsiTemps = (root: string): string[] => sweepTemps(root, CSI_TEMP_RE);
