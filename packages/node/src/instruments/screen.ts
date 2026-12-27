// fr.display on a node whose screen can show anything (trait `page`, design web-device-w1 D4). The program draws; this
// keeps the rules: what a `show` means, where its file is, when the time is up, what the hub is told is on the screen,
// and that it is there again after the program was started anew. The other commands of fr.display (primitives, layouts)
// go to `draw`, when the program has one.

import { type Answer, type Instrument, type InstrumentPort, Refused } from '../instrument.ts';
import type { NodeStorage } from '../node.ts';
import { watch, type Watcher } from '../watch.ts';

export type ShowKind = 'clock' | 'text' | 'image' | 'video' | 'sound' | 'view' | 'page' | 'drawing' | 'widget';

/** What the program is to put on the screen. */
export type Show =
  /** `face`: one of the clock's faces by name; absent: the usual one. */
  | { what: 'clock'; face?: string }
  | { what: 'text'; text: string; color: number; emoji: string }
  /** `url` needs no token. */
  | { what: 'image' | 'video' | 'sound'; name: string; type: string; url: string }
  /** `own`: a page the owner sent, from the hub; else an address anywhere. Both belong in a closed frame. */
  | { what: 'page'; name: string; url: string; own: boolean }
  /** `live`: watch() opens the camera or the microphone, and answers how to let it go. `values`: they come to `values`. */
  | { what: 'view'; id: number; name: string; device: string; instance: string; cap: string; by: 'live' | 'values'; watch(on: Watcher): () => void }
  /** One of the program's own apps (spec 13 §13.15), under the hub's number for this launch. */
  | { what: 'app'; app: string; name: string; id: number }
  | { what: 'drawing' };

/** What a view of a board's values shows now (`node.values`). */
export interface ViewValues {
  online: boolean;
  values: { name: string; measures: string | null; value: string; unit: string }[];
}

export interface Shown {
  what: ShowKind;
  name: string;
}

export interface ScreenOptions {
  width: number | (() => number);
  height: number | (() => number);
  /** A touch instrument lies on it. */
  touch?: boolean;
  /** Puts it there, instead of what is there. A Refused says no; what was there stays. */
  show(s: Show): void | Promise<void>;
  /** A command that draws: clear, text, fill_rect, bitmap, ui_load, ui_set. Absent: the screen has none of them. */
  draw?(command: string, args: Record<string, unknown>): Answer | Promise<Answer>;
  /** 0..255 */
  brightness?(level: number): void;
  values?(v: ViewValues): void;
  /**
   * A widget over whatever is there (something to see and to answer, design screen-s1 D5), by the hub's number for it; 0
   * takes it away. Answers its name. Absent: this screen has none. One that is over by itself is told with widgetGone().
   */
  widget?(n: number, port: InstrumentPort): Promise<string>;
  /**
   * An app is not in front any more: something else was put there to stay, or the clock. Absent: this program runs no
   * apps. What is there for a time (`for_ms`, a sound) leaves it in front: it comes back after it.
   */
  left?(app: string): void;
  /** Where what is shown is kept, so it is there again after a restart. */
  remember?: NodeStorage;
}

export interface Screen extends Instrument {
  /** A widget over it included. */
  readonly shown: Shown;
  /** The widget is not on the screen any more: it was answered, or put away. */
  widgetGone(n: number): void;
  /** As if the hub had sent it: the clock, a text. */
  put(s: Show & { what: 'clock' | 'text' }): Promise<void>;
  /** The app in front, also while something lies over it for a time; null for none. */
  readonly front: { app: string; id: number } | null;
  /** An app of the program's, as if the hub had sent it. */
  open(app: { app: string; name: string; id: number }): Promise<void>;
  /** What is there for a time is over: the app that was in front, else the clock. */
  rest(): Promise<void>;
  /** No app is in front any more. */
  drop(): Promise<void>;
  /** An event of a layout's widget. */
  ui(id: string, kind: 'clicked' | 'pressed' | 'released' | 'value_changed', value?: number): void;
}

const NAME_BYTES = 96;
const DRAWS = new Set(['clear', 'text', 'fill_rect', 'bitmap', 'ui_load', 'ui_set']);

/** The beginning of `text` that fits a property of `max` bytes. */
function cut(text: string, max: number): string {
  const enc = new TextEncoder();
  let out = '';
  for (const c of text) {
    if (enc.encode(out + c).length > max) {
      break;
    }
    out += c;
  }
  return out;
}

interface Remembered {
  /** `app`: an app of the program's, which needs no hub to be there again. */
  a: Record<string, unknown>;
  until?: number;
  /** The app under a thing that is there for a time. */
  under?: Record<string, unknown>;
}
function recall(text: string | null | undefined): Remembered | null {
  try {
    const k = JSON.parse(text ?? 'null') as Remembered | null;
    return k?.a ? k : null;
  } catch {
    return null; // it was not ours
  }
}

export function screen(o: ScreenOptions): Screen {
  const size = (v: number | (() => number)) => Math.max(1, Math.round(typeof v === 'function' ? v() : v));
  let port: InstrumentPort | null = null;
  let now: Shown = { what: 'clock', name: '' };
  let showId = 0;
  /** The widget over it. */
  let over: { n: number; name: string } | null = null;
  /** The app in front, as run() takes it. */
  let front: Record<string, unknown> | null = null;
  let widgets = 0;
  /** The clock's face, once one was asked for: it is how this clock looks from then on, also after a text went. */
  let face: string | undefined;
  let level = 255;
  let restored = false;
  let timeUp: (() => void) | null = null;
  /** Counts what was asked: an answer that comes late, after another `show`, puts nothing up. */
  let turn = 0;

  const key = () => `fractonica.screen.${port?.name ?? ''}`;
  const faceKey = () => `fractonica.face.${port?.name ?? ''}`;

  const seen = (): Shown => (over ? { what: 'widget', name: over.name } : now);
  function tell(): void {
    const s = seen();
    port?.changed('showing', s.what);
    port?.changed('shown', cut(s.name, NAME_BYTES));
  }
  function is(next: Shown, id = 0): void {
    now = next;
    showId = id;
    if (!over) {
      tell();
    }
  }

  async function widget(n: number): Promise<void> {
    if (!o.widget) {
      throw new Refused('unsupported');
    }
    const mine = ++widgets;
    const name = await o.widget(n, port!);
    if (mine === widgets) {
      over = n ? { n, name } : null;
      tell();
    }
  }

  function until(ms: number): void {
    timeUp?.();
    timeUp = ms > 0 ? (port?.after(ms, () => void rest()) ?? null) : null;
  }

  /** The command's arguments as something to put up; what the hub keeps is asked for. */
  async function resolve(a: Record<string, unknown>): Promise<{ s: Show; name: string }> {
    const id = Number(a.show_id ?? 0);
    const text = String(a.text ?? '');
    if (typeof a.app === 'string') {
      return { s: { what: 'app', app: a.app, name: text, id }, name: text };
    }
    if (a.what === 'clock') {
      const f = text || face;
      return { s: { what: 'clock', ...(f ? { face: f } : {}) }, name: '' };
    }
    if (a.what === 'text') {
      return { s: { what: 'text', text, color: Number(a.color ?? 0xffffff), emoji: String(a.emoji ?? '') }, name: text || String(a.emoji ?? '') };
    }
    if (a.what === 'page' && !id) {
      if (!/^https?:\/\//i.test(text)) {
        throw new Refused('invalid_args');
      }
      return { s: { what: 'page', name: text, url: text, own: false }, name: text };
    }
    if (!id || a.what === 'drawing') {
      throw new Refused('invalid_args');
    }
    const r = await port!.fetch(`/v1/node/shown/${id}`);
    if (!r.ok) {
      throw new Refused(r.status === 404 ? 'not_found' : 'failed');
    }
    const k = (await r.json()) as { what: ShowKind | 'app'; name: string; app?: string; type?: string; url?: string; view?: { device: string; instance: string; cap: string; by: 'live' | 'values' } };
    if (k.what === 'view' && k.view) {
      const { device, instance, cap, by } = k.view;
      return { s: { what: 'view', id, name: k.name, device, instance, cap, by, watch: (on) => watch(port!, { device, instance }, on) }, name: k.name };
    }
    if (k.what === 'app' && k.app && o.left) {
      return { s: { what: 'app', app: k.app, name: k.name, id }, name: k.name };
    }
    if (!k.url) {
      throw new Refused('failed');
    }
    const url = port!.url(k.url);
    if (k.what === 'page') {
      return { s: { what: 'page', name: k.name, url, own: true }, name: k.name };
    }
    return { s: { what: k.what as 'image' | 'video' | 'sound', name: k.name, type: k.type ?? '', url }, name: k.name };
  }

  async function run(a: Record<string, unknown>, forMs: number): Promise<void> {
    const mine = ++turn;
    const { s, name } = await resolve(a);
    if (mine !== turn) {
      return; // something else was sent meanwhile, and that is what is wanted
    }
    await o.show(s);
    if (mine !== turn) {
      return;
    }
    // For the hub an app is a page: it knows by its number which.
    is({ what: s.what === 'app' ? 'page' : s.what, name }, Number(a.show_id ?? 0));
    until(forMs);
    if (s.what === 'app') {
      infront({ what: 'page', text: name, show_id: s.id, app: s.app });
    } else if (!forMs && s.what !== 'sound') {
      infront(null);
    }
    if (s.what === 'clock') {
      if (s.face && s.face !== face) {
        face = s.face;
        o.remember?.setItem(faceKey(), face);
      }
    }
    if (s.what === 'app' || (s.what === 'clock' && front)) {
      o.remember?.setItem(key(), JSON.stringify({ a: front }));
    } else if (s.what === 'clock') {
      o.remember?.removeItem(key());
    } else {
      o.remember?.setItem(key(), JSON.stringify({ a, ...(forMs ? { until: Date.now() + forMs } : {}), ...(front ? { under: front } : {}) }));
    }
  }

  function infront(next: Record<string, unknown> | null): void {
    const before = front;
    front = next;
    if (before && before.app !== next?.app) {
      o.left?.(String(before.app));
    }
  }

  async function rest(): Promise<void> {
    if (front) {
      try {
        await run(front, 0);
        return;
      } catch {
        infront(null); // it does not start again
      }
    }
    await run({ what: 'clock' }, 0);
  }

  async function restore(): Promise<void> {
    const k = recall(o.remember?.getItem(key()));
    if (!k || turn) {
      return;
    }
    const left = k.until === undefined ? 0 : k.until - Date.now();
    const under = o.left && typeof k.under?.app === 'string' ? k.under : null;
    if (k.until !== undefined && left <= 0 && !under) {
      o.remember?.removeItem(key());
      return;
    }
    front = under;
    try {
      await run(under && k.until !== undefined && left <= 0 ? under : k.a, left > 0 ? left : 0);
    } catch {
      if (under) {
        await rest().catch(() => undefined);
      } else {
        o.remember?.removeItem(key()); // the hub does not have it any more: the clock stays
      }
    }
  }

  return {
    cap: 'fr.display',
    get traits() {
      return { width: size(o.width), height: size(o.height), color: 'rgb565', ui: o.draw !== undefined, touch: o.touch ?? false, page: true };
    },
    properties: () => ({ brightness: level, showing: seen().what, shown: cut(seen().name, NAME_BYTES) }),
    attach(p) {
      port = p;
      face = o.remember?.getItem(faceKey()) ?? undefined;
      if (face) {
        // The clock is there before the hub is; a face this program does not know (any more) is none.
        void Promise.resolve({ what: 'clock' as const, face })
          .then(o.show)
          .catch(() => (face = undefined));
      }
      if (o.left && typeof recall(o.remember?.getItem(key()))?.a.app === 'string') {
        restored = true; // an app has what it needs with it: it is there before the hub is, or without it
        void Promise.resolve().then(restore);
      }
    },
    link(up) {
      if (up && !restored) {
        restored = true;
        void restore();
      }
    },
    told(f) {
      if (f.t === 'node.values' && now.what === 'view' && f.show_id === showId) {
        o.values?.({ online: f.online === true, values: Array.isArray(f.values) ? (f.values as ViewValues['values']) : [] });
      }
    },
    get shown() {
      return seen();
    },
    widgetGone(n) {
      if (over?.n === n) {
        over = null;
        tell();
      }
    },
    put: (s) => run(s, 0),
    get front() {
      return front && { app: String(front.app), id: Number(front.show_id ?? 0) };
    },
    open: (a) => run({ what: 'page', text: a.name, show_id: a.id, app: a.app }, 0),
    rest,
    async drop() {
      if (!front) {
        return;
      }
      if (now.what === 'page' && showId === Number(front.show_id ?? 0)) {
        await run({ what: 'clock' }, 0);
      } else {
        infront(null); // something lies over it for a time: the clock comes after that
        o.remember?.removeItem(key());
      }
    },
    ui: (id, kind, value = 0) => port?.event('ui', { id, kind, value }),
    async command(name, args) {
      if (name === 'show' && args.what === 'widget') {
        await widget(Number(args.show_id ?? 0));
        return;
      }
      if (name === 'show') {
        await run(args, Number(args.for_ms ?? 0));
        return;
      }
      if (name === 'set_brightness') {
        level = Number(args.level);
        o.brightness?.(level);
        port!.changed('brightness', level);
        return;
      }
      if (!DRAWS.has(name) || !o.draw) {
        throw new Refused('unsupported');
      }
      turn++;
      const r = await o.draw(name, args);
      if (now.what !== 'drawing') {
        is({ what: 'drawing', name: '' });
        until(0);
        infront(null);
        o.remember?.removeItem(key());
      }
      return r;
    },
  };
}
