// Sound out of the page. One AudioContext for as long as the page lives: a browser lets a context sound only once
// somebody pressed something (START), and iPhones and iPads want a press for each new one. It runs at the machine's own
// rate; what comes at another rate is brought to it here, over the seams of the blocks (a browser that does it block by
// block clicks at each one).

import { Refused, type Sound, type Timers } from '@fractonica/node';

/** So much is given to the browser ahead of what is heard: it hides an uneven network and a busy page. */
const LEAD_S = 0.15;
/** write() waits when more than this is ahead. */
const AHEAD_S = 0.4;
/** Live sound that piled up past this after a stall is left out until the lead is as it should be. */
const MOST_S = 0.5;

/** 16-bit samples of one rate to the context's, four points at a time, the ends of a block kept for the next. */
export class Resampler {
  readonly #step: number;
  #tail = new Float32Array(3);
  /** Where the next sample lies, in samples of the source from the tail's first. */
  #at = 1;
  constructor(from: number, to: number) {
    this.#step = from / to;
  }
  next(pcm: Int16Array): Float32Array<ArrayBuffer> {
    const t = this.#tail;
    const n = t.length + pcm.length;
    const x = new Float32Array(n);
    x.set(t);
    for (let i = 0; i < pcm.length; i++) {
      x[t.length + i] = pcm[i]! / 32768;
    }
    // How many fit is said once: a loop that asked again could differ by the last bit, and lose a sample at a seam.
    const count = Math.max(0, Math.ceil((n - 2 - this.#at) / this.#step));
    const out = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const at = this.#at + k * this.#step;
      const i = Math.min(Math.floor(at), n - 3);
      const f = at - i;
      const [a, b, c, d] = [x[i - 1]!, x[i]!, x[i + 1]!, x[i + 2]!];
      out[k] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
    }
    this.#tail = x.slice(n - 3);
    this.#at += count * this.#step - (n - 3);
    return out;
  }
}

/** One sound on its way out. */
class Voice implements Sound {
  readonly #ctx: AudioContext;
  readonly #timers: Timers;
  readonly #gain: GainNode;
  readonly #rate: number;
  readonly #re: Resampler | null;
  readonly #live = new Set<AudioBufferSourceNode>();
  readonly #waiting = new Set<() => void>();
  #end = 0;
  #written = 0;
  #over = false;
  #late = false;
  gaps = 0;
  constructor(ctx: AudioContext, rate: number, timers: Timers) {
    this.#ctx = ctx;
    this.#timers = timers;
    this.#rate = rate;
    this.#re = rate === ctx.sampleRate ? null : new Resampler(rate, ctx.sampleRate);
    this.#gain = ctx.createGain();
    this.#gain.connect(ctx.destination);
  }

  get ahead(): number {
    return Math.max(0, this.#end - this.#ctx.currentTime);
  }
  get played(): number {
    return Math.max(0, this.#written - Math.round(this.ahead * this.#rate));
  }
  volume(v: number): void {
    this.#gain.gain.setTargetAtTime(v, this.#ctx.currentTime, 0.01);
  }

  #put(pcm: Int16Array): void {
    this.#written += pcm.length;
    let data: Float32Array<ArrayBuffer>;
    if (this.#re) {
      data = this.#re.next(pcm);
    } else {
      data = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) {
        data[i] = pcm[i]! / 32768;
      }
    }
    if (!data.length) {
      return;
    }
    const now = this.#ctx.currentTime;
    if (this.#end < now) {
      this.gaps += this.#end ? 1 : 0;
      this.#end = now + LEAD_S;
    }
    const buffer = this.#ctx.createBuffer(1, data.length, this.#ctx.sampleRate);
    buffer.getChannelData(0).set(data);
    const src = this.#ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.#gain);
    src.onended = () => this.#live.delete(src);
    src.start(this.#end);
    this.#live.add(src);
    this.#end += data.length / this.#ctx.sampleRate;
  }

  #pause(ms: number): Promise<void> {
    return new Promise((done) => {
      const go = () => {
        this.#timers.clear(t);
        this.#waiting.delete(go);
        done();
      };
      const t = this.#timers.set(go, ms);
      this.#waiting.add(go);
    });
  }

  async write(pcm: Int16Array): Promise<void> {
    if (this.#over || !pcm.length) {
      return;
    }
    this.#put(pcm);
    while (!this.#over && this.ahead > AHEAD_S) {
      await this.#pause((this.ahead - AHEAD_S / 2) * 1000);
    }
  }

  /** Sound that comes by itself (a microphone somewhere): never waits, and never falls further and further behind. */
  push(pcm: Int16Array): void {
    if (this.#over || this.#ctx.state !== 'running') {
      return;
    }
    this.#late = this.#late ? this.ahead > LEAD_S : this.ahead > MOST_S;
    if (!this.#late) {
      this.#put(pcm);
    }
  }

  async drain(): Promise<void> {
    while (!this.#over && this.ahead > 0) {
      await this.#pause(this.ahead * 1000 + 5);
    }
  }

  stop(): void {
    if (this.#over) {
      return;
    }
    // Faded, not cut off: a cut clicks.
    const left = this.ahead;
    this.#written -= Math.round(left * this.#rate);
    this.#over = true;
    const t = this.#ctx.currentTime;
    this.#gain.gain.cancelScheduledValues(t);
    this.#gain.gain.setTargetAtTime(0, t, 0.008);
    this.#end = t;
    for (const s of this.#live) {
      s.stop(t + 0.05);
    }
    this.#timers.set(() => this.#gain.disconnect(), 200);
    for (const go of [...this.#waiting]) {
      go();
    }
  }
}
export type { Voice };

export class SoundOut {
  readonly #timers: Timers;
  readonly #changed: () => void;
  #ctx: AudioContext | null = null;
  constructor(timers: Timers, changed: () => void) {
    this.#timers = timers;
    this.#changed = changed;
  }

  /** Whether the page may sound now. */
  get on(): boolean {
    return this.#ctx?.state === 'running';
  }

  /** The context while it runs, for the microphone. */
  get running(): AudioContext | null {
    return this.on ? this.#ctx : null;
  }

  /** Called from a press: the only moment a browser allows it. */
  start(): void {
    if (!this.#ctx) {
      const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Context) {
        return;
      }
      this.#ctx = new Context({ latencyHint: 'interactive' });
      this.#ctx.onstatechange = () => this.#changed();
    }
    if (this.#ctx.state !== 'running') {
      void this.#ctx.resume().catch(() => undefined);
    }
  }

  open(rate: number): Voice {
    if (!this.#ctx || !this.on) {
      throw new Refused('busy', 'nobody has pressed START on the page yet');
    }
    return new Voice(this.#ctx, rate, this.#timers);
  }
}
