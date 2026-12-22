// Live sound in the browser (design phone-p1 D4): 16-bit blocks as they come, played one after another without a seam.
// DOM-free (the AudioContext is injected), so it is tested in node (test/sound-player.test.ts).
// - The context runs at the sound's own rate: resampling each block by itself would click at every seam.
// - Blocks are scheduled LEAD_S ahead, which is the delay that hides an uneven network. When they ran out (a stall) the
//   next block leads again; when they pile up past MOST_S (a burst after a stall, or a device whose clock runs a little
//   fast) blocks are left out until the lead is as it should be. So the delay never grows.
// - A browser starts sound only after a press on the page: resume() is called from LISTEN's.

export const LEAD_S = 0.12;
export const MOST_S = 0.45;

/** The part of an AudioContext it uses. */
export interface SoundContext {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: unknown;
  createBuffer(channels: number, length: number, sampleRate: number): { getChannelData(c: number): Float32Array };
  createBufferSource(): { buffer: unknown; connect(to: unknown): void; start(at: number): void };
  resume(): Promise<void>;
  close(): Promise<void>;
}

export class SoundPlayer {
  readonly #make: (sampleHz: number) => SoundContext;
  #ctx: SoundContext | null = null;
  #hz = 0;
  /** When the last scheduled block ends, in the context's time; null before the first. */
  #end: number | null = null;
  #catchingUp = false;
  #closed = false;
  /** Times it ran out of sound; blocks left out to catch up. */
  readonly counts = { stalls: 0, skipped: 0 };

  constructor(make: (sampleHz: number) => SoundContext) {
    this.#make = make;
  }

  /** The browser still waits for a press on the page. */
  get waiting(): boolean {
    return this.#ctx?.state === 'suspended';
  }

  /** Called from a press: makes the context (at `sampleHz`) while the browser allows it to sound. */
  resume(sampleHz: number): void {
    this.#open(sampleHz);
    void this.#ctx?.resume().catch(() => {});
  }

  push(samples: Int16Array, sampleHz: number): void {
    if (this.#closed || !samples.length) {
      return;
    }
    const ctx = this.#open(sampleHz);
    if (!ctx || ctx.state === 'suspended') {
      return; // what is not heard now is not kept for later
    }
    const now = ctx.currentTime;
    if (this.#end === null || this.#end < now) {
      this.counts.stalls += this.#end === null ? 0 : 1;
      this.#end = now + LEAD_S;
      this.#catchingUp = false;
    }
    const ahead = this.#end - now;
    this.#catchingUp = this.#catchingUp ? ahead > LEAD_S : ahead > MOST_S;
    if (this.#catchingUp) {
      this.counts.skipped++;
      return;
    }
    const buffer = ctx.createBuffer(1, samples.length, sampleHz);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      ch[i] = samples[i]! / 32768;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(this.#end);
    this.#end += samples.length / sampleHz;
  }

  close(): void {
    this.#closed = true;
    void this.#ctx?.close().catch(() => {});
    this.#ctx = null;
  }

  #open(hz: number): SoundContext | null {
    if (this.#closed) {
      return null;
    }
    if (!this.#ctx || this.#hz !== hz) {
      void this.#ctx?.close().catch(() => {});
      this.#ctx = this.#make(hz);
      this.#hz = hz;
      this.#end = null;
    }
    return this.#ctx;
  }
}
