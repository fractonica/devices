// A board's camera or microphone, live, on a screen that shows it (`GET /v1/stream`, spec 13 §13.11): it is asked for with
// `keep`, so a board that is away or busy is waited for, and it is opened again when the network or the hub was gone.

import type { InstrumentPort } from './instrument.ts';

export interface Watcher {
  /** One block as the board made it: a picture (mjpg1) or sound (pcm1); `@fractonica/sdk` takes them apart. */
  block(bytes: Uint8Array): void;
  /** Why nothing comes now, in a few words; null: it comes. */
  note?(words: string | null): void;
}

const WHY: Readonly<Record<string, string>> = {
  offline: 'offline',
  sleep: 'asleep',
  off: 'switched off on the device',
  busy: 'in use by something else',
  again: 'starting',
  stopped: 'stopped',
  refused: 'the device does not do it',
};
/** The hub's no, for good: a wrong frame, a token that is gone, a view this screen does not show any more, a version. */
const FINAL = new Set([4400, 4401, 4403, 4409]);
const MIN_MS = 500;
const MAX_MS = 8000;

/** Opens it; the answer lets it go. */
export function watch(port: Pick<InstrumentPort, 'socket' | 'after'>, what: { device: string; instance: string }, on: Watcher): () => void {
  let over = false;
  let ws: WebSocket | null = null;
  let wait = MIN_MS;
  let cancel: (() => void) | null = null;
  let words: string | null | undefined;

  const note = (w: string | null) => {
    if (w !== words) {
      words = w;
      on.note?.(w);
    }
  };

  function open(): void {
    const s = port.socket('/v1/stream', { t: 'stream.hello', device: what.device, instance: what.instance, start: {}, keep: true });
    ws = s;
    s.addEventListener('message', (m: MessageEvent) => {
      if (over || ws !== s) {
        return;
      }
      if (typeof m.data !== 'string') {
        wait = MIN_MS;
        note(null);
        on.block(new Uint8Array(m.data as ArrayBuffer));
        return;
      }
      const f = JSON.parse(m.data) as { t?: string; id?: unknown; reason?: string; stream?: unknown };
      if (f.t === 'ping') {
        s.send(JSON.stringify({ t: 'pong', id: f.id }));
      } else if (f.t === 'stream.waiting') {
        note(WHY[f.reason ?? ''] ?? 'waiting');
      } else if (f.t === 'stream.welcome' && !f.stream) {
        note('starting');
      }
    });
    s.addEventListener('error', () => undefined);
    s.addEventListener('close', (e: CloseEvent) => {
      if (over || ws !== s) {
        return;
      }
      ws = null;
      if (FINAL.has(e.code)) {
        note(e.reason || 'not shown any more');
        return;
      }
      note('the hub does not answer');
      cancel = port.after(wait * (0.7 + Math.random() * 0.6), open);
      wait = Math.min(MAX_MS, wait * 2);
    });
  }
  note('starting');
  open();

  return () => {
    over = true;
    cancel?.();
    try {
      ws?.close(1000, 'left');
    } catch {
      // not open yet
    }
    ws = null;
  };
}
