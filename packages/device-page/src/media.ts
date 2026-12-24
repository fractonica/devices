// The browser's cameras and microphone as instruments of the device (design web-device-w1 §3). They start switched off:
// a person switches each on here, on the device, and the browser asks them too. Switched on, the hub may start it
// whenever it wants; while it does, the page says so and has a STOP (main.ts). A browser has none of this on a page it
// does not call secure: then there are no such instruments at all.

import { type Access, type Camera, camera, type CameraRun, type Instrument, type Microphone, microphone, type Timers } from '@fractonica/node';

import { look } from './eye.ts';
import { listen } from './mic.ts';

export type Which = 'cam' | 'back' | 'front' | 'mic';

/** What a person calls it. */
export const NAMES: Readonly<Record<Which, string>> = { cam: 'Camera', back: 'Back camera', front: 'Front camera', mic: 'Microphone' };

export interface MediaOptions {
  /** A phone or a tablet: two cameras, of which its system runs one at a time, and none of them in a page nobody sees. */
  mobile: boolean;
  timers: Timers;
  /** The page's AudioContext once it runs (START): a microphone needs it. */
  audio(): AudioContext | null;
  /** The switches, as they were left. */
  on: Partial<Record<Which, boolean>>;
  save(): void;
  /** Something started, stopped or was switched. */
  changed(): void;
}

export interface Media {
  /** In port order. */
  readonly instruments: Partial<Record<Which, Instrument>>;
  readonly all: readonly Which[];
  isOn(w: Which): boolean;
  /** What runs now. */
  live(): Which[];
  /** The switch, pressed. On asks the browser; throws with the words for a person when there is no way. */
  set(w: Which, on: boolean): Promise<void>;
  /** STOP: everything that runs. */
  stop(): void;
  /** START was pressed, or the sound came or went. `press`: the browser may be asked now. */
  settle(press?: boolean): void;
  /** The page is seen, or not. */
  seen(on: boolean): void;
}

/** What a browser calls an unopened device, in words. */
export function whyNot(w: Which, e: unknown): string {
  const what = NAMES[w].toLowerCase();
  switch ((e as { name?: string } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return `The browser does not lend the ${what}. Allow it in the browser’s settings for this page, then press again.`;
    case 'NotFoundError':
    case 'OverconstrainedError':
      return `This device has no ${what}.`;
    case 'NotReadableError':
    case 'AbortError':
      return `The ${what} is in use by another program, or switched off.`;
    default:
      return `The ${what} did not open: ${(e as Error | null)?.message ?? 'no reason given'}.`;
  }
}

export const canLend = (): boolean => window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function';

export function createMedia(o: MediaOptions): Media {
  const eyes: Which[] = o.mobile ? ['back', 'front'] : ['cam'];
  const all: Which[] = canLend() ? [...eyes, ...(typeof AudioWorkletNode === 'function' ? (['mic'] as const) : [])] : [];
  /** The browser said yes in this visit, or does so by itself. */
  const granted = new Set<Which>();
  /** Asked once a visit by a press that was for something else; from then on only by its own switch. */
  const asked = new Set<Which>();
  let shown = true;

  const video = (w: Which, run?: CameraRun): MediaTrackConstraints => ({
    ...(w === 'cam' ? {} : { facingMode: { exact: w === 'back' ? 'environment' : 'user' } }),
    ...(run ? { width: { ideal: run.width }, height: { ideal: run.height } } : {}),
    frameRate: { ideal: 30 },
  });
  // As it is heard: what a browser takes out for a call would be missing. Only its strength is evened, as a recorder does.
  const sound: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
  const open = async (w: Which, run?: CameraRun): Promise<MediaStream> => {
    try {
      return await navigator.mediaDevices.getUserMedia(w === 'mic' ? { audio: sound } : { video: video(w, run) });
    } catch (e) {
      if ((e as Error).name === 'NotAllowedError') {
        granted.delete(w); // taken back in the browser's settings
        settle();
      }
      throw e;
    }
  };

  const made = new Map<Which, Camera | Microphone>();
  const onStreaming = () => {
    settle();
    o.changed();
  };
  for (const w of all) {
    made.set(
      w,
      w === 'mic'
        ? microphone({
            access: 'off',
            onStreaming,
            open: async (run) => {
              const stream = await open(w);
              const ctx = o.audio();
              if (!ctx || run.signal.aborted) {
                stream.getTracks().forEach((t) => t.stop());
                throw new Error('the page has no sound now');
              }
              return listen(ctx, stream, run);
            },
          })
        : camera({ access: 'off', max_frame_size: 'fhd', onStreaming, open: async (run) => look(await open(w, run), run, o.timers) }),
    );
  }

  const access = (w: Which): Access => {
    if (!o.on[w] || !granted.has(w) || (w === 'mic' && !o.audio())) {
      return 'off';
    }
    if (w !== 'mic' && o.mobile) {
      return !shown || eyes.some((x) => x !== w && made.get(x)!.streaming) ? 'taken' : 'open';
    }
    return 'open';
  };

  function settle(press = false): void {
    for (const [w, i] of made) {
      i.allow(access(w));
      if (press && o.on[w] && !granted.has(w) && !asked.has(w)) {
        asked.add(w);
        void ask(w).catch(() => undefined); // it stays off, and the switch says why when it is pressed
      }
    }
  }

  const asking = new Map<Which, Promise<void>>();
  /** Opens it for a moment: the browser asks the person then, while they are here. */
  function ask(w: Which): Promise<void> {
    const now =
      asking.get(w) ??
      open(w)
        .then((s) => {
          s.getTracks().forEach((t) => t.stop());
          granted.add(w);
          settle();
          o.changed();
        })
        .finally(() => asking.delete(w));
    asking.set(w, now);
    return now;
  }

  // Where the browser remembers its yes, a page that comes back needs no press for its camera.
  for (const w of all.filter((x) => o.on[x])) {
    void navigator.permissions
      ?.query({ name: (w === 'mic' ? 'microphone' : 'camera') as PermissionName })
      .then((p) => {
        if (p.state === 'granted') {
          granted.add(w);
          settle();
          o.changed();
        }
      })
      .catch(() => undefined); // this browser does not say: START asks
  }

  return {
    instruments: Object.fromEntries(made),
    all,
    isOn: (w) => o.on[w] === true && granted.has(w),
    live: () => all.filter((w) => made.get(w)!.streaming),
    async set(w, on) {
      if (on) {
        await ask(w);
      }
      o.on[w] = on;
      o.save();
      settle();
      o.changed();
    },
    stop: () => made.forEach((i) => i.stop()),
    settle,
    seen(on) {
      shown = on;
      settle();
    },
  };
}
