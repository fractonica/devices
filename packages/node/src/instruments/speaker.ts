// fr.audio_out on a node: a tone made here, or sound the hub keeps for it (raw samples, spec 13 §13.11). One at a time:
// a new one replaces what plays. The program gives the way out (a page its AudioContext, a script a pipe to `aplay`).

import { type Instrument, type InstrumentPort, Refused } from '../instrument.ts';

/** One sound on its way out. */
export interface Sound {
  /** Samples to play after those before; resolves when more are wanted. */
  write(pcm: Int16Array): Promise<void>;
  /** All of it was heard. */
  drain(): Promise<void>;
  /** Silence, now. write() and drain() resolve. */
  stop(): void;
  /** 0..1, from now on. */
  volume(v: number): void;
  /** Samples heard. */
  readonly played: number;
  /** Times it had nothing to play in the middle. */
  readonly gaps: number;
}

export interface SpeakerOptions {
  /** The way out for one sound of one channel at `sample_hz`. A Refused says why there is none now. */
  open(sample_hz: number): Sound | Promise<Sound>;
  max_sample_hz?: number;
  /** 0..100 */
  volume?: number;
  onVolume?(volume: number): void;
  onPlaying?(playing: boolean): void;
}

export interface Speaker extends Instrument {
  readonly playing: boolean;
  readonly volume: number;
  stop(): void;
}

const TONE_HZ = 48_000;
/** Samples given at once: a tenth of a second or less at every rate. */
const BLOCK = 2048;
/** A tone starts and ends over this many samples: cut off, it clicks. */
const EDGE = 240;

/** `n` samples of a sine of `freq` from sample `from` of a tone of `total` samples. */
export function wave(freq: number, rate: number, from: number, n: number, total: number): Int16Array {
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const at = from + i;
    const edge = Math.min(1, at / EDGE, (total - at) / EDGE);
    out[i] = Math.round(Math.sin((2 * Math.PI * freq * at) / rate) * edge * 0.8 * 32767);
  }
  return out;
}

type Reason = 'done' | 'stopped' | 'net_lost' | 'error';

export function speaker(o: SpeakerOptions): Speaker {
  let port: InstrumentPort | null = null;
  let volume = o.volume ?? 60;
  let current: { id: number; sound: Sound | null; stopped: boolean; abort: AbortController; own: number | null } | null = null;

  const loud = (v: number) => (v / 100) ** 2; // as people hear it: half way is half as loud, not nearly as loud

  function playing(on: boolean): void {
    port?.changed('playing', on);
    o.onPlaying?.(on);
  }

  function halt(): void {
    const c = current;
    if (c && !c.stopped) {
      c.stopped = true;
      c.abort.abort();
      c.sound?.stop();
    }
  }

  async function run(id: number, rate: number, own: number | null, feed: (s: Sound, signal: AbortSignal) => Promise<void>): Promise<void> {
    halt();
    const me = { id, sound: null as Sound | null, stopped: false, abort: new AbortController(), own };
    current = me;
    const sound = await o.open(rate); // a refusal is the command's answer
    me.sound = sound;
    if (me.stopped) {
      sound.stop();
    }
    sound.volume(loud(own ?? volume));
    playing(true);
    void (async () => {
      let reason: Reason = 'done';
      try {
        await feed(sound, me.abort.signal);
        await sound.drain();
      } catch (e) {
        reason = e instanceof NetLost ? 'net_lost' : 'error';
      }
      sound.stop();
      port?.event('play_done', { play_id: id, reason: me.stopped ? 'stopped' : reason, underruns: sound.gaps, samples: Math.round(sound.played) });
      if (current === me) {
        current = null;
        playing(false);
      }
    })();
  }

  return {
    cap: 'fr.audio_out',
    traits: { max_sample_hz: o.max_sample_hz ?? 48_000, bits: 16 },
    properties: () => ({ playing: current !== null, volume }),
    attach(p) {
      port = p;
    },
    get playing() {
      return current !== null;
    },
    get volume() {
      return volume;
    },
    stop: halt,
    async command(name, a) {
      switch (name) {
        case 'tone': {
          const freq = Number(a.freq_hz);
          const total = Math.round((Number(a.ms) * TONE_HZ) / 1000);
          await run(0, TONE_HZ, a.volume === undefined || a.volume === null ? null : Number(a.volume), async (s, signal) => {
            for (let at = 0; at < total && !signal.aborted; at += BLOCK) {
              await s.write(wave(freq, TONE_HZ, at, Math.min(BLOCK, total - at), total));
            }
          });
          return;
        }
        case 'play': {
          const id = Number(a.play_id);
          const rate = Number(a.sample_hz);
          if (!(rate >= 8000 && rate <= (o.max_sample_hz ?? 48_000))) {
            throw new Refused('invalid_args');
          }
          await run(id, rate, null, (s, signal) => pull(port!, id, s, signal));
          return;
        }
        case 'stop':
          halt();
          return;
        case 'set_volume':
          volume = Number(a.volume);
          if (current?.own === null) {
            current.sound?.volume(loud(volume));
          }
          port!.changed('volume', volume);
          o.onVolume?.(volume);
          return;
        default:
          throw new Refused('unsupported');
      }
    },
  };
}

class NetLost extends Error {}

/** The hub's samples, as they come. */
async function pull(port: InstrumentPort, id: number, s: Sound, signal: AbortSignal): Promise<void> {
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    const r = await port.play(id, signal);
    if (!r.body) {
      throw new NetLost();
    }
    reader = r.body.getReader();
  } catch {
    if (signal.aborted) {
      return;
    }
    throw new NetLost();
  }
  let rest = new Uint8Array(0);
  for (;;) {
    let next: Awaited<ReturnType<typeof reader.read>>;
    try {
      next = await reader.read();
    } catch {
      if (signal.aborted) {
        return;
      }
      throw new NetLost();
    }
    if (next.done || signal.aborted) {
      return;
    }
    const all = new Uint8Array(rest.length + next.value.length);
    all.set(rest);
    all.set(next.value, rest.length);
    const n = all.length >> 1;
    const pcm = new Int16Array(n);
    const v = new DataView(all.buffer);
    for (let i = 0; i < n; i++) {
      pcm[i] = v.getInt16(i * 2, true);
    }
    rest = all.slice(n * 2);
    for (let i = 0; i < n && !signal.aborted; i += BLOCK) {
      await s.write(pcm.subarray(i, Math.min(n, i + BLOCK)));
    }
  }
}
