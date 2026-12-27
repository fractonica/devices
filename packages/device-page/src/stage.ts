// What is on the screen: one thing at a time, whatever was sent last (fr.display `show`, packages/node screen.ts). The
// clock is there when nothing else is. A thing that cannot be shown (a film this browser does not play, a picture that
// is none) refuses, and what was there stays.

import { Refused, type Show, type ViewValues } from '@fractonica/node';
import { parsePcmBlock } from '@fractonica/sdk/audio';
import { parseJpegBlock } from '@fractonica/sdk/camera';
import type { Core } from '@fractonica/time/browser';

import { type Clock, createClock, type FaceName, FACES, isFace } from './clock.ts';
import { caps, el, rgb } from './dom.ts';
import type { Apps } from './apps/runtime.ts';
import type { Drawing } from './drawing.ts';
import type { SoundOut, Voice } from './sound.ts';

/** A file that says nothing of itself for this long is not one this browser can show. */
const READY_MS = 10_000;
/** A page nobody looks at lets a live picture go after this long, and takes it up again when it is seen. */
const HIDDEN_MS = 60_000;

type FileShow = Extract<Show, { type: string }>;

/** One thing on the screen. */
interface Piece {
  el: HTMLElement;
  /** Taken off: whatever it holds is let go. */
  off?(): void;
  /** The page's size changed. */
  resize?(): void;
  values?(v: ViewValues): void;
  /** Somebody pressed START, so what waited to sound may; or the volume changed. */
  sound?(): void;
}

export interface Stage {
  readonly el: HTMLElement;
  /** What is there now. */
  readonly what: Show['what'];
  show(s: Show): Promise<void>;
  values(v: ViewValues): void;
  resize(): void;
  /** START was pressed, or the volume changed. */
  sound(): void;
  earth(on: boolean): void;
}

/** The core loads by itself; until it has, the clock's place is empty. */
export function createStage(o: {
  core: Promise<Core>;
  drawing: Drawing;
  /** The page's own apps (spec 13 §13.15). */
  apps: Pick<Apps, 'piece' | 'earth'>;
  sound: SoundOut;
  /** 0..1, as the speaker is set. */
  loud(): number;
  onWhat(what: Show['what']): void;
  /** A sound is over: nothing is left to show. */
  onEnd(): void;
}): Stage {
  const root = el('main', { class: 'stage' });
  const home = el('div', { class: 'piece piece-clock' });
  root.append(home);
  let clock: Clock | null = null;
  let face: FaceName = FACES[0];
  let core: Core | null = null;
  let earth = false;
  let what: Show['what'] = 'clock';
  let piece: Piece = { el: home, resize: () => clock?.fit() };

  void o.core.then(
    (c) => {
      core = c;
      clock = createClock(c, face);
      clock.earth(earth);
      home.append(clock.el);
      clock.run(what === 'clock');
      document.documentElement.dataset.ready = '1'; // for tools/chrome.mjs, as the dashboard says it
    },
    () => home.append(el('p', { class: 'words' }, 'The clock did not load. Load this page again.')),
  );

  function put(next: Piece, is: Show['what']): void {
    const old = piece;
    piece = next;
    what = is;
    if (next.el !== old.el) {
      root.replaceChildren(next.el);
    }
    if (old.el !== next.el) {
      old.off?.();
    }
    clock?.run(is === 'clock');
    next.resize?.();
    o.onWhat(is);
  }

  // ---- the things ----

  /** As large as it fits: the largest size at which every word stays whole and all of it is on the screen. */
  function text(s: Show & { what: 'text' }): Piece {
    const words = el('p', { class: 'say' }, s.text);
    words.style.color = rgb(s.color);
    const mark = s.emoji ? el('p', { class: 'say-emoji' }, s.emoji) : null;
    const all = el('div', { class: 'say-all' }, mark, s.text ? words : null);
    const box = el('div', { class: 'piece piece-text' }, all);
    const resize = () => {
      let low = 12;
      let high = Math.min(innerHeight * 0.8, innerWidth * 0.6);
      for (let i = 0; i < 12; i++) {
        const mid = (low + high) / 2;
        box.style.fontSize = `${mid}px`;
        if (all.offsetHeight <= innerHeight * 0.88 && words.scrollWidth <= words.clientWidth) {
          low = mid;
        } else {
          high = mid;
        }
      }
      box.style.fontSize = `${Math.floor(low)}px`;
    };
    return { el: box, resize };
  }

  /** Waits for `good`; `bad`, or nothing for READY_MS, is a refusal. */
  function ready(e: HTMLElement, good: string, why: string): Promise<void> {
    return new Promise((done, no) => {
      const t = setTimeout(() => no(new Refused('failed', why)), READY_MS);
      const over = (f: () => void) => () => {
        clearTimeout(t);
        f();
      };
      e.addEventListener(good, over(done), { once: true });
      e.addEventListener('error', over(() => no(new Refused('unsupported', why))), { once: true });
    });
  }

  async function image(s: FileShow): Promise<Piece> {
    const img = el('img', { alt: s.name, class: 'full', draggable: 'false' });
    const loaded = ready(img, 'load', 'this browser cannot show the picture');
    img.src = s.url;
    await loaded;
    return { el: el('div', { class: 'piece' }, img) };
  }

  /** A film, or a sound with its name: it plays by itself, silent until START was pressed. */
  async function film(s: FileShow): Promise<Piece> {
    const v = el('video', { class: s.what === 'video' ? 'full' : 'heard', playsinline: true, preload: 'auto' });
    v.loop = s.what === 'video';
    v.muted = s.what === 'video' && !o.sound.on;
    const can = ready(v, 'loadeddata', `this browser cannot play the ${s.what === 'video' ? 'film' : 'sound'}`);
    v.src = s.url;
    try {
      await can;
    } catch (e) {
      v.removeAttribute('src');
      v.load();
      throw e;
    }
    const play = () => {
      v.volume = o.loud();
      void v.play().catch(() => undefined);
    };
    if (s.what === 'sound') {
      v.addEventListener('ended', () => o.onEnd(), { once: true });
    }
    if (s.what === 'sound' && !o.sound.on) {
      v.removeAttribute('src');
      v.load();
      throw new Refused('busy', 'nobody has pressed START on the page yet');
    }
    const box =
      s.what === 'video'
        ? el('div', { class: 'piece' }, v)
        : el('div', { class: 'piece piece-text' }, el('p', { class: 'say-emoji' }, '♪'), el('p', { class: 'words' }, s.name), v);
    return {
      el: box,
      resize: play, // called once it is on the screen
      sound: () => {
        v.volume = o.loud();
        if (v.muted && o.sound.on) {
          v.muted = false;
          play();
        }
      },
      off: () => {
        v.pause();
        v.removeAttribute('src');
        v.load();
      },
    };
  }

  /**
   * A page in a closed frame: an origin of its own that is nobody's, so it reads nothing of this page, keeps nothing and
   * reaches the hub as a stranger does. It may run its scripts and send its forms; it may not lead this page away.
   */
  function frame(s: Show & { what: 'page' }): Piece {
    if (location.protocol === 'https:' && /^http:/i.test(s.url)) {
      throw new Refused('unsupported', 'a secure page shows no plain http one'); // the browser would leave it empty
    }
    const f = el('iframe', { class: 'full', sandbox: 'allow-scripts allow-forms', referrerpolicy: 'no-referrer', allow: 'autoplay; fullscreen', title: s.name });
    f.src = s.url;
    return { el: el('div', { class: 'piece piece-page' }, f) };
  }

  const line = () => el('p', { class: 'view-line' });

  function picture(s: Show & { what: 'view' }): Piece {
    const canvas = el('canvas', { class: 'full', 'aria-label': s.name });
    const words = line();
    const ctx = canvas.getContext('2d')!;
    let next: Uint8Array | null = null;
    let busy = false;
    let leave: (() => void) | null = null;
    let hidden: ReturnType<typeof setTimeout> | undefined;
    // One picture is taken apart at a time, and the newest is the one after it: a slow tablet skips, and is never behind.
    const draw = async () => {
      if (busy || !next || document.hidden) {
        return;
      }
      busy = true;
      const { jpeg } = next ? parseJpegBlock(next) : { jpeg: new Uint8Array(0) };
      next = null;
      try {
        const image = await decode(jpeg);
        if (leave) {
          if (canvas.width !== image.width || canvas.height !== image.height) {
            canvas.width = image.width;
            canvas.height = image.height;
          }
          ctx.drawImage(image, 0, 0);
          canvas.dataset.had = '';
        }
        if ('close' in image) {
          image.close();
        }
      } catch {
        // a broken picture: the next one comes
      }
      busy = false;
      void draw();
    };
    const open = () => {
      leave ??= s.watch({
        block: (b) => {
          next = b;
          void draw();
        },
        note: (w) => (words.textContent = w === null ? '' : caps(`${s.name}: ${w}`)),
      });
    };
    const close = () => {
      leave?.();
      leave = null;
      next = null;
    };
    const seen = () => {
      clearTimeout(hidden);
      if (document.hidden) {
        hidden = setTimeout(close, HIDDEN_MS);
      } else {
        open();
        void draw();
      }
    };
    document.addEventListener('visibilitychange', seen);
    open();
    return {
      el: el('div', { class: 'piece' }, canvas, words),
      off: () => {
        document.removeEventListener('visibilitychange', seen);
        clearTimeout(hidden);
        close();
      },
    };
  }

  /** A microphone: how loud it is, and the sound itself once START was pressed. */
  function heard(s: Show & { what: 'view' }): Piece {
    const words = line();
    const bar = el('div', { class: 'level-now' });
    let voice: Voice | null = null;
    let rate = 0;
    const leave = s.watch({
      block: (b) => {
        const { samples, sampleHz } = parsePcmBlock(b);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          sum += samples[i]! * samples[i]!;
        }
        const db = 10 * Math.log10(sum / Math.max(1, samples.length) / 32768 ** 2 + 1e-9);
        bar.style.transform = `scaleX(${Math.min(1, Math.max(0, (db + 72) / 72))})`;
        if (o.sound.on) {
          if (!voice || rate !== sampleHz) {
            voice?.stop();
            voice = o.sound.open(sampleHz);
            rate = sampleHz;
            voice.volume(o.loud());
          }
          voice.push(samples);
        }
      },
      note: (w) => (words.textContent = w === null ? '' : caps(`${s.name}: ${w}`)),
    });
    return {
      el: el('div', { class: 'piece piece-text' }, el('p', { class: 'words' }, s.name), el('div', { class: 'level' }, bar), words),
      sound: () => voice?.volume(o.loud()),
      off: () => {
        leave();
        voice?.stop();
      },
    };
  }

  /** Whatever else a board tells: its values, one under another, the first the largest. */
  function numbers(s: Show & { what: 'view' }): Piece {
    const list = el('dl', { class: 'values' });
    const words = line();
    words.textContent = caps(`${s.name}: waiting for its values`);
    return {
      el: el('div', { class: 'piece piece-text' }, el('p', { class: 'words' }, s.name), list, words),
      values: (v) => {
        words.textContent = v.online ? (v.values.length ? '' : caps(`${s.name}: no value yet`)) : caps(`${s.name}: offline`);
        list.dataset.old = String(!v.online);
        list.replaceChildren(...v.values.map((x) => el('div', {}, el('dt', {}, caps(x.measures ?? x.name)), el('dd', {}, ...value(x)))));
      },
    };
  }

  /**
   * A length of time is written by the core. Every other unit is the Earth's: with it in Earth mode, the bare number
   * without (as on the hub's pages, packages/dashboard state/device-units.ts).
   */
  const US: Readonly<Record<string, number>> = { µs: 1, us: 1, ms: 1e3, s: 1e6, min: 6e7, h: 3.6e9 };
  function value(x: ViewValues['values'][number]): (HTMLElement | string)[] {
    if (earth) {
      return x.unit ? [x.value, el('span', { class: 'u' }, ` ${x.unit}`)] : [x.value];
    }
    const us = Number(x.value) * (US[x.unit] ?? Number.NaN);
    if (!core || !Number.isFinite(us)) {
      return [x.value];
    }
    const t = core.frc.now();
    return [core.frc.formatSpan(core.cat.spanBetween(t - BigInt(Math.round(us)), t), 2)];
  }

  return {
    el: root,
    get what() {
      return what;
    },
    async show(s) {
      switch (s.what) {
        case 'clock':
          if (s.face !== undefined && !isFace(s.face)) {
            throw new Refused('invalid_args', `the clock has no face ${s.face}`);
          }
          face = s.face ?? FACES[0];
          clock?.face(face);
          put({ el: home, resize: () => clock?.fit() }, 'clock');
          return;
        case 'text':
          put(text(s), 'text');
          return;
        case 'image':
          put(await image(s), 'image');
          return;
        case 'video':
        case 'sound':
          put(await film(s), s.what);
          return;
        case 'page':
          put(frame(s), 'page');
          return;
        case 'view':
          put(s.by === 'values' ? numbers(s) : s.cap === 'fr.camera' ? picture(s) : heard(s), 'view');
          return;
        case 'app':
          put(await o.apps.piece(s.app, s.id), 'app');
          return;
        case 'drawing':
          if (what !== 'drawing') {
            o.drawing.wipe();
            put({ el: o.drawing.el, resize: () => o.drawing.resize() }, 'drawing');
          }
      }
    },
    values: (v) => piece.values?.(v),
    resize: () => piece.resize?.(),
    sound: () => piece.sound?.(),
    earth(on) {
      earth = on;
      clock?.earth(on);
      o.apps.earth(on);
    },
  };
}

/** A JPEG as something to draw. createImageBitmap is not in the oldest browsers this page starts on. */
async function decode(jpeg: Uint8Array): Promise<ImageBitmap | HTMLImageElement> {
  const blob = new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
  if ('createImageBitmap' in window) {
    return createImageBitmap(blob);
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}
