// The browser's microphone as samples for the hub (packages/node microphone.ts). It runs in the page's own
// AudioContext, at the machine's rate, and is brought to the rate that was asked for here.

import type { MicrophoneRun } from '@fractonica/node';

/** Zero crossings of the filter on each side: enough for what a microphone gives, at a price a phone does not feel. */
const REACH = 12;
/** Steps of the filter's table a sample; between two it is a line. */
const FINE = 64;

/**
 * Samples of one rate to a lower one (or the same): what the lower rate cannot carry is taken out first, else it comes
 * back as a tone that was never there. A windowed sinc, over the seams of the blocks.
 */
export class Down {
  readonly #step: number;
  readonly #half: number;
  /** The filter at 0, 1/FINE, 2/FINE … samples from its middle. */
  readonly #w: Float32Array;
  #x: Float32Array;
  /** Where the next sample lies in #x. */
  #at: number;
  constructor(from: number, to: number) {
    this.#step = from / to;
    const cut = Math.min(1, to / from) * 0.92; // the filter needs a little room to fall
    this.#half = Math.ceil(REACH / cut);
    this.#w = Float32Array.from({ length: (this.#half + 1) * FINE + 2 }, (_, i) => {
      const d = i / FINE;
      const t = Math.PI * d * cut;
      return (t ? Math.sin(t) / t : 1) * (0.5 + 0.5 * Math.cos((Math.PI * d) / (this.#half + 1)));
    });
    this.#x = new Float32Array(this.#half); // silence before the first sample
    this.#at = this.#half;
  }
  next(heard: Float32Array): Int16Array {
    const x = new Float32Array(this.#x.length + heard.length);
    x.set(this.#x);
    x.set(heard, this.#x.length);
    const count = Math.max(0, Math.ceil((x.length - this.#half - this.#at) / this.#step));
    const out = new Int16Array(count);
    for (let k = 0; k < count; k++) {
      const at = this.#at + k * this.#step;
      const mid = Math.floor(at);
      let sum = 0;
      let all = 0;
      for (let i = mid - this.#half + 1; i <= mid + this.#half; i++) {
        const d = Math.abs(at - i) * FINE;
        const n = Math.floor(d);
        const w = this.#w[n]! + (d - n) * (this.#w[n + 1]! - this.#w[n]!);
        sum += w * (x[i] ?? 0);
        all += w;
      }
      out[k] = Math.max(-32768, Math.min(32767, Math.round((sum / all) * 32767)));
    }
    const next = this.#at + count * this.#step;
    const from = Math.max(0, Math.min(x.length, Math.floor(next) - this.#half));
    this.#x = x.slice(from);
    this.#at = next - from;
    return out;
  }
}

const loaded = new WeakMap<AudioContext, Promise<void>>();

/** Starts listening; `stream` is the microphone, opened. */
export async function listen(ctx: AudioContext, stream: MediaStream, run: MicrophoneRun): Promise<{ close(): void }> {
  if (!loaded.has(ctx)) {
    loaded.set(ctx, ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}mic.js`));
  }
  await loaded.get(ctx);
  const from = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'fractonica-mic', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
  const down = new Down(ctx.sampleRate, run.sample_hz);
  node.port.onmessage = (e: MessageEvent<Float32Array>) => run.heard(down.next(e.data));
  // It says nothing, but Safari runs only what leads to the way out.
  const mute = ctx.createGain();
  mute.gain.value = 0;
  from.connect(node).connect(mute).connect(ctx.destination);
  const [track] = stream.getAudioTracks();
  const over = () => run.ended();
  track?.addEventListener('ended', over);
  return {
    close() {
      track?.removeEventListener('ended', over);
      node.port.onmessage = null;
      from.disconnect();
      node.disconnect();
      mute.disconnect();
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}
