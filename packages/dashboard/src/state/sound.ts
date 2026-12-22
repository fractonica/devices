// Sound as a view shows and keeps it (design phone-p1 D8): the level of a block, and a take, which is what a window
// heard between RECORD and STOP, as a WAV file. Pure and tested in node (test/sound.test.ts); views/mic.tsx uses it.

/** Silence, as the hub's ops say it (audio_level). */
export const SILENCE_DBFS = -90;
const FULL = 32768;

/** RMS of 16-bit samples in dBFS (0 is full scale), SILENCE_DBFS at the least. */
export function dbfsOf(samples: Int16Array): number {
  if (!samples.length) {
    return SILENCE_DBFS;
  }
  let sum = 0;
  for (const s of samples) {
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples.length) / FULL;
  return rms > 0 ? Math.max(SILENCE_DBFS, 20 * Math.log10(rms)) : SILENCE_DBFS;
}

/** The levels of a block, one for each `stepMs` of it (a long block would else draw as one step). */
export function levelsOf(samples: Int16Array, sampleHz: number, stepMs = 40): { atMs: number; dbfs: number }[] {
  const step = Math.max(1, Math.round((sampleHz * stepMs) / 1000));
  const out: { atMs: number; dbfs: number }[] = [];
  for (let i = 0; i < samples.length; i += step) {
    const part = samples.subarray(i, i + step);
    // a short rest at the end joins the step before it
    if (part.length < step / 2 && out.length) {
      break;
    }
    out.push({ atMs: ((i + part.length) * 1000) / sampleHz, dbfs: dbfsOf(part) });
  }
  return out;
}

/** The longest take a page keeps (its memory: about 90 KB a second at 48 kHz). */
export const TAKE_MAX_S = 1800;

/** What a window heard since RECORD. What never came is silence, so a take is as long as it lasted. */
export class Take {
  #parts: Int16Array[] = [];
  #hz = 0;
  #samples = 0;
  #lost = 0;
  /** The next block's first sample, in the stream it came from. */
  #next: number | null = null;

  get sampleHz(): number {
    return this.#hz;
  }

  get samples(): number {
    return this.#samples;
  }

  /** Samples written as silence. */
  get lost(): number {
    return this.#lost;
  }

  get seconds(): number {
    return this.#hz ? this.#samples / this.#hz : 0;
  }

  get full(): boolean {
    return this.seconds >= TAKE_MAX_S;
  }

  /** A block of the stream; false when it is not taken: the take is full, or the rate is another one (a WAV has one). */
  add(b: { firstSample: number; sampleHz: number; samples: Int16Array }): boolean {
    if (this.full || (this.#hz && this.#hz !== b.sampleHz)) {
      return false;
    }
    this.#hz = b.sampleHz;
    if (this.#next !== null) {
      const gap = (b.firstSample - this.#next) >>> 0;
      if (gap && gap < 2 ** 31) {
        this.silence(gap / b.sampleHz);
      }
    }
    this.#parts.push(b.samples);
    this.#samples += b.samples.length;
    this.#next = (b.firstSample + b.samples.length) >>> 0;
    return true;
  }

  /** Nothing came for this long: a pause, or a stream that began again (its samples count from 0 then). */
  silence(seconds: number): void {
    const n = Math.min(Math.round(seconds * this.#hz), Math.max(0, TAKE_MAX_S * this.#hz - this.#samples));
    if (n > 0) {
      this.#parts.push(new Int16Array(n));
      this.#samples += n;
      this.#lost += n;
    }
  }

  /** The stream ended: the next block begins another. */
  cut(): void {
    this.#next = null;
  }

  /** The take as a WAV file, 16-bit mono. */
  wav(): Uint8Array<ArrayBuffer> {
    const bytes = this.#samples * 2;
    const out = new Uint8Array(44 + bytes);
    const dv = new DataView(out.buffer);
    const text = (at: number, s: string) => [...s].forEach((c, i) => dv.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    dv.setUint32(4, 36 + bytes, true);
    text(8, 'WAVEfmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true); // PCM
    dv.setUint16(22, 1, true); // mono
    dv.setUint32(24, this.#hz, true);
    dv.setUint32(28, this.#hz * 2, true);
    dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true);
    text(36, 'data');
    dv.setUint32(40, bytes, true);
    let at = 44;
    for (const p of this.#parts) {
      for (let i = 0; i < p.length; i++, at += 2) {
        dv.setInt16(at, p[i]!, true);
      }
    }
    return out;
  }
}
