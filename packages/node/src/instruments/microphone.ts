// fr.audio_in on a node: sound the program hears, sent to the hub while it asks for it, and how loud it is meanwhile.
// The program says where the samples come from (a page its getUserMedia, a script a pipe from `arecord`).

import { type Access, type Instrument, type InstrumentPort, type OutStream, Refused } from '../instrument.ts';

/** The rates the capability knows. */
const RATES = [8000, 16_000, 22_050, 32_000, 44_100, 48_000];
/** A block is so long: short enough to be heard at once, long enough to be few. */
const BLOCK_S = 0.04;
/** More than this on its way to the hub, and blocks wait here; more than HOLD_S here, and the oldest are lost. */
const BEHIND_S = 1;
const HOLD_S = 3;
/** `level` is told so often, and level_get listens for so long. */
const LEVEL_S = 0.2;
const HEAD = 8;
const SILENCE = -900;

export interface MicrophoneRun {
  sample_hz: number;
  signal: AbortSignal;
  /** What was heard next, one channel at `sample_hz`, in pieces of any length. */
  heard(pcm: Int16Array): void;
  /** There is no more: the microphone was unplugged, or the system took it. */
  ended(): void;
}
export interface MicrophoneOptions {
  open(run: MicrophoneRun): Promise<{ close(): void }>;
  sample_hz?: number;
  max_sample_hz?: number;
  access?: Access;
  onStreaming?(on: boolean): void;
}
export interface Microphone extends Instrument {
  readonly streaming: boolean;
  readonly access: Access;
  /** Whether it may be started now. `off` ends what runs as the person's STOP would, `taken` as interrupted. */
  allow(access: Access): void;
  /** STOP, pressed by the person who holds the device: no view brings it back by itself. */
  stop(): void;
}

type Reason = 'stopped' | 'done' | 'net_lost' | 'overflow' | 'error' | 'interrupted';

/** One block of sound: where it is in the stream, then the samples. */
export function pcmBlock(seq: number, firstSample: number, pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(HEAD + pcm.length * 2);
  const v = new DataView(out.buffer);
  v.setUint32(0, seq >>> 0, true);
  v.setUint32(4, firstSample % 2 ** 32, true);
  for (let i = 0; i < pcm.length; i++) {
    v.setInt16(HEAD + i * 2, pcm[i]!, true);
  }
  return out;
}

const dbfs = (x: number): number => (x > 0 ? Math.max(SILENCE, Math.round(200 * Math.log10(x / 32768)) + 0) : SILENCE); // + 0: never the other zero

/** Loudness over LEVEL_S, told each time one is complete. */
class Meter {
  readonly #n: number;
  readonly #tell: (level: number) => void;
  #sum = 0;
  #at = 0;
  #most = 0;
  level = SILENCE;
  peak = SILENCE;
  clipping = 0;
  /** It has heard for LEVEL_S at least once. */
  whole = false;
  constructor(hz: number, tell: (level: number) => void) {
    this.#n = Math.round(hz * LEVEL_S);
    this.#tell = tell;
  }
  add(pcm: Int16Array): void {
    for (const s of pcm) {
      const a = Math.abs(s);
      this.#sum += s * s;
      this.#most = Math.max(this.#most, a);
      this.clipping += a >= 32767 ? 1 : 0;
      if (++this.#at === this.#n) {
        this.level = dbfs(Math.sqrt(this.#sum / this.#n));
        this.peak = dbfs(this.#most);
        this.#sum = this.#at = this.#most = 0;
        this.whole = true;
        this.#tell(this.level);
      }
    }
  }
}

export function microphone(o: MicrophoneOptions): Microphone {
  const max = o.max_sample_hz ?? 48_000;
  const usual = o.sample_hz ?? 16_000;
  let port: InstrumentPort | null = null;
  let access: Access = o.access ?? 'open';
  let level = SILENCE;
  let run: { id: number; meter: Meter; end(why: Reason): void } | null = null;

  const say = (l: number) => {
    level = l;
    port!.changed('level', l);
  };
  const busyWith = (on: boolean) => {
    port!.changed('streaming', on);
    o.onStreaming?.(on);
  };

  async function stream(id: number, hz: number, seconds: number): Promise<void> {
    const stop = new AbortController();
    let why: Reason = 'done';
    const end = (reason: Reason) => {
      if (!stop.signal.aborted) {
        why = reason;
        stop.abort();
      }
    };
    const meter = new Meter(hz, say);
    run = { id, meter, end };
    busyWith(true);
    const over = new Promise<void>((r) => stop.signal.addEventListener('abort', () => r(), { once: true }));
    const total = seconds * hz;
    const block = new Int16Array(Math.round(hz * BLOCK_S));
    const held: { first: number; pcm: Int16Array }[] = [];
    let fill = 0;
    let first = 0; // of the block being filled
    let seq = 0;
    let dropped = 0;
    let out: OutStream | null = null;
    let source: { close(): void } | null = null;
    const flush = () => {
      while (held.length && out!.behind < hz * 2 * BEHIND_S && out!.send(pcmBlock(seq, held[0]!.first, held[0]!.pcm))) {
        seq++;
        held.shift();
      }
    };
    const put = () => {
      if (!fill) {
        return;
      }
      held.push({ first, pcm: block.slice(0, fill) });
      first += fill;
      fill = 0;
      flush();
      while (held.length * BLOCK_S > HOLD_S) {
        dropped += held.shift()!.pcm.length; // a later block says where it is: the hub writes silence for these
      }
    };
    try {
      out = port!.stream(id, { kind: 'audio', format: `s16le;rate=${hz};ch=1` });
      void out.over.then(() => end('net_lost'));
      source = await o.open({
        sample_hz: hz,
        signal: stop.signal,
        heard(pcm) {
          if (stop.signal.aborted) {
            return;
          }
          const left = total ? Math.min(pcm.length, total - first - fill) : pcm.length;
          meter.add(pcm.subarray(0, left));
          for (let i = 0; i < left; ) {
            const n = Math.min(left - i, block.length - fill);
            block.set(pcm.subarray(i, i + n), fill);
            fill += n;
            i += n;
            if (fill === block.length) {
              put();
            }
          }
          if (total && first + fill >= total) {
            end('done');
          }
        },
        ended: () => end('error'),
      });
      await over;
    } catch (e) {
      end('error');
      console.error('the microphone failed:', e);
    }
    source?.close();
    put();
    if ((why as Reason) === 'net_lost') {
      out?.cut();
    } else if (out) {
      const last = out;
      const cutAfter = port!.after(5000, () => last.cut());
      // A short one may be over before its socket is open: its blocks wait for that.
      while (held.length && !(await gone(last))) {
        flush();
      }
      await last.end();
      cutAfter();
    }
    run = null;
    dropped += held.reduce((n, b) => n + b.pcm.length, 0);
    busyWith(false);
    say(SILENCE);
    port!.event('stream_ended', { stream_id: id, reason: why, samples: first % 2 ** 32, dropped_samples: dropped });
  }

  /** A moment later: whether the stream is over. */
  const gone = (s: OutStream): Promise<boolean> => Promise.race([s.over.then(() => true), new Promise<boolean>((r) => port!.after(10, () => r(false)))]);

  /** Listens for a moment, for level_get. */
  async function glance(): Promise<Meter> {
    const stop = new AbortController();
    let enough!: () => void;
    const heard = new Promise<void>((r) => (enough = r));
    const meter = new Meter(usual, () => enough());
    const source = o.open({ sample_hz: usual, signal: stop.signal, heard: (pcm) => meter.add(pcm), ended: enough });
    const limit = port!.after(3000, enough);
    try {
      await source;
      await heard;
    } finally {
      limit();
      stop.abort();
      void source.then(
        (s) => s.close(),
        () => undefined,
      );
    }
    if (!meter.whole) {
      throw new Refused('failed', 'the microphone gave nothing');
    }
    return meter;
  }

  function may(): void {
    if (access !== 'open') {
      throw new Refused(access === 'off' ? 'unsupported' : 'busy');
    }
  }

  return {
    cap: 'fr.audio_in',
    traits: { max_sample_hz: max, bits: 16 },
    properties: () => ({ level, streaming: run !== null, monitoring: false, access }),
    attach(p) {
      port = p;
    },
    get streaming() {
      return run !== null;
    },
    get access() {
      return access;
    },
    allow(a) {
      if (a !== access) {
        access = a;
        port?.changed('access', a); // first, so that whoever hears of the end knows why
        if (a !== 'open') {
          run?.end(a === 'off' ? 'stopped' : 'interrupted');
        }
      }
    },
    stop: () => run?.end('stopped'),
    async command(name, a) {
      switch (name) {
        case 'stream_start': {
          may();
          const hz = Number(a.sample_hz ?? usual);
          if (!RATES.includes(hz) || hz > max) {
            throw new Refused('invalid_args');
          }
          if (run) {
            throw new Refused('busy');
          }
          void stream(Number(a.stream_id), hz, Number(a.seconds ?? 0));
          return { sample_hz: hz };
        }
        case 'stream_stop':
          if (run?.id !== Number(a.stream_id)) {
            throw new Refused('not_found');
          }
          run.end('stopped');
          return;
        case 'level_get': {
          may();
          const m = run?.meter ?? (await glance());
          return { dbfs_x10: m.level, peak_dbfs_x10: m.peak, clipping: m.clipping };
        }
        case 'monitor_stop':
          return; // none runs
        default:
          throw new Refused('unsupported');
      }
    },
  };
}
