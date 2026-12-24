// fr.camera on a node: pictures (JPEG) the program makes, sent to the hub while it asks for them. Everything a board's
// camera is good for works with it: a photo, a live view, a recording. The program says how pictures are made.

import { type Access, type Instrument, type InstrumentPort, type OutStream, Refused } from '../instrument.ts';

/** In the order of fr.camera FrameSize: a size names a number of pixels, which may be turned. */
const SIZES = { qvga: [320, 240], vga: [640, 480], svga: [800, 600], xga: [1024, 768], sxga: [1280, 1024], uxga: [1600, 1200], hd: [1280, 720], fhd: [1920, 1080] } as const;
type SizeName = keyof typeof SIZES;
const NAMES = Object.keys(SIZES) as SizeName[];

const HEAD = 24;
const FRAME_MAX = 512 * 1024;
/** While this much waits to leave, a picture is not even made. */
const BEHIND = 512 * 1024;

export interface CameraFrame {
  jpeg: Uint8Array;
  width: number;
  height: number;
}
/** What a stream was asked for. */
export interface CameraRun {
  width: number;
  height: number;
  /** 4..63, lower is better, as the boards' cameras count. */
  quality: number;
  signal: AbortSignal;
}
export interface CameraOptions {
  /** The camera is needed; what it returns gives one picture at a time, or null when there is none any more. */
  open(run: CameraRun): Promise<{ take(): Promise<CameraFrame | null>; close(): void }>;
  frame_size?: SizeName;
  max_frame_size?: SizeName;
  quality?: number;
  access?: Access;
  onStreaming?(on: boolean): void;
}
export interface Camera extends Instrument {
  readonly streaming: boolean;
  readonly access: Access;
  /** Whether it may be started now. `off` ends what runs as the person's STOP would, `taken` as interrupted. */
  allow(access: Access): void;
  /** STOP, pressed by the person who holds the device: no view brings it back by itself. */
  stop(): void;
}

type Reason = 'stopped' | 'done' | 'net_lost' | 'overflow' | 'error' | 'interrupted';

/** One mjpg1 block: a head of 24 bytes, then the picture. */
export function jpegBlock(h: { seq: number; index: number; tUs: number; width: number; height: number; quality: number; size: number }, jpeg: Uint8Array): Uint8Array {
  const out = new Uint8Array(HEAD + jpeg.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, h.seq >>> 0, true);
  v.setUint32(4, h.index >>> 0, true);
  v.setUint32(8, h.tUs >>> 0, true);
  v.setUint16(12, h.width, true);
  v.setUint16(14, h.height, true);
  out[16] = h.quality;
  out[17] = h.size;
  v.setUint32(20, jpeg.length, true);
  out.set(jpeg, HEAD);
  return out;
}

export function camera(o: CameraOptions): Camera {
  const max = o.max_frame_size ?? 'hd';
  const pixels = (s: SizeName) => SIZES[s][0] * SIZES[s][1];
  let port: InstrumentPort | null = null;
  let size: SizeName = o.frame_size ?? 'svga';
  let quality = o.quality ?? 12;
  let frames = 0;
  let lastBytes = 0;
  let fps = 0;
  let access: Access = o.access ?? 'open';
  let run: { id: number; stop: AbortController; why: Reason } | null = null;

  /** Ends what runs, for `why`; the first reason counts. */
  function halt(why: Reason): void {
    if (run && !run.stop.signal.aborted) {
      run.why = why;
      run.stop.abort();
    }
  }

  async function stream(id: number, a: Record<string, unknown>, s: SizeName, q: number): Promise<void> {
    const me = { id, stop: new AbortController(), why: 'done' as Reason };
    run = me;
    port!.changed('streaming', true);
    o.onStreaming?.(true);
    const [width, height] = SIZES[s];
    const begun = port!.now();
    const seconds = Number(a.seconds ?? 0);
    const most = Number(a.max_frames ?? 0);
    const every = Number(a.interval_ms ?? 0);
    let index = 0;
    let seq = 0;
    let dropped = 0;
    let bytes = 0;
    let second = begun;
    let inSecond = 0;
    let out: OutStream | null = null;
    let source: Awaited<ReturnType<CameraOptions['open']>> | null = null;
    const end = (why: Reason) => {
      if (!me.stop.signal.aborted) {
        me.why = why;
        me.stop.abort();
      }
    };
    const pause = (ms: number) =>
      new Promise<void>((r) => {
        const cancel = port!.after(ms, r);
        me.stop.signal.addEventListener('abort', () => (cancel(), r()), { once: true });
      });
    const limit = seconds ? port!.after(seconds * 1000, () => end('done')) : null;
    try {
      out = port!.stream(id, { kind: 'jpeg', format: 'mjpg1' });
      void out.over.then(() => end('net_lost'));
      source = await o.open({ width, height, quality: q, signal: me.stop.signal });
      let due = port!.now();
      while (!me.stop.signal.aborted && !(most && index >= most)) {
        const wait = due - port!.now();
        if (wait > 0) {
          await pause(wait);
          continue;
        }
        if (out.behind > BEHIND) {
          await pause(5);
          continue;
        }
        due = Math.max(due + every, port!.now() - every);
        const f = await source.take();
        if (!f) {
          end('error');
          break;
        }
        if (me.stop.signal.aborted) {
          break;
        }
        const t = Math.round(port!.now() * 1000);
        frames++;
        inSecond++;
        lastBytes = f.jpeg.length;
        const block = f.jpeg.length <= FRAME_MAX ? jpegBlock({ seq, index, tUs: t, width: f.width, height: f.height, quality: q, size: NAMES.indexOf(s) }, f.jpeg) : null;
        if (block && out.send(block)) {
          seq++;
          index++;
          bytes += f.jpeg.length;
        } else if (block && seq === 0) {
          await pause(5); // the socket is still opening: the first picture waits for it
          due = port!.now();
        } else {
          index++;
          dropped++;
        }
        const now = port!.now();
        if (now - second >= 1000) {
          fps = Math.round((inSecond * 10_000) / (now - second));
          second = now;
          inSecond = 0;
          report();
        }
      }
    } catch (e) {
      end('error');
      console.error('the camera failed:', e);
    }
    end('done'); // it took all it was asked for, unless something ended it before
    limit?.();
    source?.close();
    if (me.why === 'net_lost') {
      out?.cut();
    } else if (out) {
      const cutAfter = port!.after(5000, () => out!.cut());
      await out.end();
      cutAfter();
    }
    run = null;
    fps = 0;
    report();
    port!.changed('streaming', false);
    o.onStreaming?.(false);
    port!.event('stream_ended', { stream_id: id, reason: me.why, frames: index, dropped, bytes });
  }

  function report(): void {
    port!.changed('frames', frames);
    port!.changed('fps_x10', fps);
    port!.changed('last_bytes', lastBytes);
  }

  return {
    cap: 'fr.camera',
    traits: { sensor: 0, max_frame_size: max, adapt: false },
    properties: () => ({ frames, fps_x10: fps, last_bytes: lastBytes, streaming: run !== null, sd: 'none', sd_free_mb: 0, access, less: 'none' }),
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
          halt(a === 'off' ? 'stopped' : 'interrupted');
        }
      }
    },
    stop: () => halt('stopped'),
    command(name, a) {
      const wanted = (a.frame_size as SizeName | undefined) ?? size;
      if (pixels(wanted) > pixels(max)) {
        throw new Refused('invalid_args');
      }
      switch (name) {
        case 'stream_start':
          if (access !== 'open') {
            throw new Refused(access === 'off' ? 'unsupported' : 'busy');
          }
          if (a.to !== undefined && a.to !== 'hub') {
            throw new Refused('unsupported'); // it has no card
          }
          if (run) {
            throw new Refused('busy');
          }
          void stream(Number(a.stream_id), a, wanted, Number(a.quality ?? quality));
          return;
        case 'stream_stop':
          if (run?.id !== Number(a.stream_id)) {
            throw new Refused('not_found');
          }
          halt('stopped');
          return;
        case 'set':
          size = wanted;
          quality = Number(a.quality ?? quality);
          return;
        default:
          throw new Refused('unsupported');
      }
    },
  };
}
