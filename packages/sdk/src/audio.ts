// pcm1 blocks (design phone-p1 D4): what a live fr.audio_in stream carries on `/app/stream`, one binary message each. All
// integers little-endian. Zero dependencies, browser and Node alike; the hub writes them with the same code.
//
//   block := seq u32 | first_sample u32 | sample_hz u32 | reserved u32 (0) | s16le[]

import { PCM_BLOCK_HEAD_BYTES } from './wire.ts';

/** Bytes that are not a pcm1 block (a short head, no rate, half a sample). */
export class PcmParseError extends RangeError {
  override name = 'PcmParseError';
}

export interface PcmBlock {
  /** The block's number in its stream, from 0. */
  seq: number;
  /** Its first sample since the stream began, the ones the device dropped counted (a drop is a jump past the previous block's end). */
  firstSample: number;
  sampleHz: number;
  /** 16-bit mono samples (a copy: a message's bytes need not be aligned). */
  samples: Int16Array;
  /** The block's length in bytes. */
  bytes: number;
}

/** Whether this machine keeps 16-bit numbers as the wire does. */
const LITTLE = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

/** One pcm1 block (exactly one `/app/stream` message's bytes); throws PcmParseError. */
export function parsePcmBlock(bytes: Uint8Array | ArrayBuffer): PcmBlock {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < PCM_BLOCK_HEAD_BYTES) {
    throw new PcmParseError(`a block of ${u8.length} bytes is shorter than its ${PCM_BLOCK_HEAD_BYTES}-byte head`);
  }
  const pcm = u8.length - PCM_BLOCK_HEAD_BYTES;
  if (pcm & 1) {
    throw new PcmParseError(`${pcm} bytes are not whole 16-bit samples`);
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const sampleHz = dv.getUint32(8, true);
  if (sampleHz === 0) {
    throw new PcmParseError('a block without a rate');
  }
  const samples = new Int16Array(pcm / 2);
  if (LITTLE) {
    new Uint8Array(samples.buffer).set(u8.subarray(PCM_BLOCK_HEAD_BYTES));
  } else {
    for (let i = 0; i < samples.length; i++) {
      samples[i] = dv.getInt16(PCM_BLOCK_HEAD_BYTES + 2 * i, true);
    }
  }
  return { seq: dv.getUint32(0, true), firstSample: dv.getUint32(4, true), sampleHz, samples, bytes: u8.length };
}

/** One block's bytes; `pcm` is s16le as the device sent it. The inverse of parsePcmBlock. */
export function encodePcmBlock(head: { seq: number; firstSample: number; sampleHz: number }, pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(PCM_BLOCK_HEAD_BYTES + pcm.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, head.seq >>> 0, true);
  dv.setUint32(4, head.firstSample >>> 0, true);
  dv.setUint32(8, head.sampleHz >>> 0, true);
  out.set(pcm, PCM_BLOCK_HEAD_BYTES);
  return out;
}
