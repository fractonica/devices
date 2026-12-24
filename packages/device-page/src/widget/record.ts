// Somebody's voice, for a widget that asks for it: recorded by the browser where the page may have the microphone (a secure
// one), by the app around the page where there is one.

export interface Recorded {
  blob: Blob;
  /** With the ending its kind has: `m4a`. */
  ending: string;
  ms: number;
}
export interface Recording {
  /** When it began (Date.now()); null while the microphone is not open yet after all. */
  since(): number | null;
  /** 0..1, how loud it is now; null when nobody can say. */
  level(): number | null;
  /** It ended by itself: its longest time was up, or something else took the microphone. `stop` gives what there is. */
  over: Promise<void>;
  stop(): Promise<Recorded>;
  /** Nothing is kept of it. */
  drop(): void;
}
/** Starts one, and answers when it runs; throws with the browser's error when there is no way. */
export type Recorder = () => Promise<Recording>;

const KINDS = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
export const endingOf = (type: string): string => (/mp4|m4a|aac/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : /wav/.test(type) ? 'wav' : 'webm');

/** The browser's own; null where a page has none. */
export function browserRecorder(audio: () => AudioContext | null): Recorder | null {
  if (!window.isSecureContext || typeof MediaRecorder !== 'function' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    return null;
  }
  return async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const type = KINDS.find((k) => MediaRecorder.isTypeSupported(k));
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : {});
    const had: Blob[] = [];
    rec.addEventListener('dataavailable', (e) => e.data.size && had.push(e.data));
    // It stops by itself when the microphone goes (unplugged, or no longer allowed).
    let ms = 0;
    const over = new Promise<void>((r) =>
      rec.addEventListener(
        'stop',
        () => {
          ms = Date.now() - since;
          r();
        },
        { once: true },
      ),
    );
    const since = Date.now();
    rec.start(1000);
    const ctx = audio();
    const ear = ctx?.createAnalyser() ?? null;
    const from = ctx && ear ? ctx.createMediaStreamSource(stream) : null;
    if (ear) {
      ear.fftSize = 1024;
      from!.connect(ear);
    }
    const now = ear ? new Uint8Array(ear.fftSize) : null;
    const off = () => {
      from?.disconnect();
      stream.getTracks().forEach((t) => t.stop());
    };
    return {
      level() {
        if (!ear || !now) {
          return null;
        }
        ear.getByteTimeDomainData(now);
        let most = 0;
        for (const x of now) {
          most = Math.max(most, Math.abs(x - 128) / 128);
        }
        return Math.min(1, most * 1.4);
      },
      since: () => since,
      over,
      async stop() {
        if (rec.state !== 'inactive') {
          rec.stop();
        }
        await over;
        off();
        const kind = (rec.mimeType || type || 'audio/webm').split(';')[0]!;
        const blob = new Blob(had, { type: kind });
        if (!blob.size) {
          throw new Error('Nothing was recorded');
        }
        return { blob, ending: endingOf(kind), ms };
      },
      drop() {
        if (rec.state !== 'inactive') {
          rec.stop();
        }
        off();
      },
    };
  };
}

/** What an app hands over: the recording, or null. */
export type Said = { type: string; base64: string; ms: number } | null;

/** An app that says nothing for this long is one from before `recording`: it records already. */
export const QUIET_MS = 300;
/** The app has a recording ready within this after it was stopped. */
const GIVE_MS = 20_000;

/**
 * The microphone of the app around the page (spec 13 §13.13). `ask` tells the app; what it says comes in by `tell`
 * (`recording`) and `give` (`voice`).
 */
export function appRecorder(ask: (id: number, what: 'start' | 'stop' | 'drop') => void): { recorder: Recorder; tell(id: number, state: string): void; give(id: number, said: Said): void } {
  const all = new Map<number, { tell(state: string): void; give(said: Said): void }>();
  let last = 0;
  const recorder: Recorder = () =>
    new Promise<Recording>((ready, refuse) => {
      const id = ++last;
      const pressed = Date.now();
      let since: number | null = null;
      let refused = false;
      let taken: ((said: Said) => void) | null = null;
      let end = (): void => undefined;
      const over = new Promise<void>((r) => (end = r));
      const it: Recording = {
        since: () => since,
        level: () => null,
        over,
        stop: () =>
          new Promise<Recorded>((done, no) => {
            if (refused) {
              no(new Error('The microphone did not open'));
              return;
            }
            const t = setTimeout(() => taken?.(null), GIVE_MS);
            taken = (said) => {
              clearTimeout(t);
              all.delete(id);
              if (!said) {
                no(new Error('Nothing was recorded'));
                return;
              }
              const bytes = Uint8Array.from(atob(said.base64), (c) => c.charCodeAt(0));
              done({ blob: new Blob([bytes], { type: said.type }), ending: endingOf(said.type), ms: said.ms || Date.now() - (since ?? pressed) });
            };
            ask(id, 'stop');
          }),
        drop() {
          all.delete(id);
          ask(id, 'drop');
        },
      };
      const runs = (from: number) => {
        since = from;
        ready(it);
      };
      const quiet = setTimeout(() => runs(pressed), QUIET_MS);
      all.set(id, {
        tell(state) {
          // A word that is not known yet says nothing, and changes nothing.
          if (state === 'wait') {
            clearTimeout(quiet);
            since = null;
          } else if (state === 'runs') {
            clearTimeout(quiet);
            runs(Date.now());
          } else if (state === 'over') {
            end();
          }
        },
        give(said) {
          if (taken) {
            taken(said);
            return;
          }
          // Not asked for: it cannot, or the person said no, perhaps after it was taken for one that runs.
          clearTimeout(quiet);
          refused = true;
          all.delete(id);
          refuse(new Error('The microphone did not open'));
          end();
        },
      });
      ask(id, 'start');
    });
  return { recorder, tell: (id, state) => all.get(id)?.tell(state), give: (id, said) => all.get(id)?.give(said) };
}
