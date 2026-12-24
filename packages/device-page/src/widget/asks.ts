// The parts of a widget that ask (protocol widget-spec.ts): each has a place on the page and a value. What an answer may
// be is said there and checked by the layer (layer.ts), which also says how a quiz went.

import { OTHER, optionName, PART_ASKS, partName, type WidgetFile, type WidgetPart, type WidgetPartName, type WidgetVerdict, WORDS_MAX } from '@fractonica/protocol/widget';

import { caps, el } from '../dom.ts';
import { point, sketch } from './pictures.ts';
import type { Recorder, Recording } from './record.ts';
import { fmt } from './scale.ts';

/** What a part may do with the widget it stands in. */
export interface AskPort {
  /** A path of the hub as an address. */
  url(path: string): string;
  /** A file of the hub, in the page's hands (to draw on it). */
  blob(path: string): Promise<Blob>;
  /** Gives the hub a file for this part. */
  upload(part: string, file: Blob, name: string): Promise<WidgetFile>;
  recorder(): Recorder | null;
  /** A file field opens the device's own camera. */
  phone: boolean;
  /** The page may open a camera itself. */
  camera: boolean;
  /** So much time in words. */
  span(ms: number): string;
  /** The value is another one now; `done`: nothing more is needed here, so the widget may go on. */
  changed(done?: boolean): void;
  /** Said under the part; empty: nothing. */
  note(words: string): void;
}

export interface Ask {
  el: HTMLElement;
  /** As it stands; undefined: not answered. */
  value(): unknown;
  /** Before the page goes on: what is still on its way arrives. */
  settle?(): Promise<void>;
  judged?(v: WidgetVerdict): void;
  resize?(): void;
  off?(): void;
}

type Make = (p: WidgetPart, was: unknown, o: AskPort) => Ask;
const button = (words: string, press: () => void, more: Record<string, unknown> = {}): HTMLButtonElement => el('button', { type: 'button', class: 'plate', onclick: press, ...more }, words);
const tidy = (n: number): number => Number(n.toPrecision(12));

const choice: Make = (p, was, o) => {
  const many = p.many === true;
  const options = p.options as (string | { name: string; image?: string; text?: string })[];
  const names = options.map(optionName);
  const had = was === undefined ? [] : ([was].flat() as string[]);
  const picked = new Set(had.filter((x) => names.includes(x)));
  const typed = p.other ? el('input', { class: 'wg-field', type: 'text', placeholder: `${OTHER}…`, maxlength: 300, value: had.find((x) => !names.includes(x)), 'aria-label': OTHER }) : null;
  const buttons = options.map((x) => {
    const more: { image?: string; text?: string } = typeof x === 'string' ? {} : x;
    const name = optionName(x);
    const b = el(
      'button',
      { type: 'button', class: 'wg-option', role: many ? 'checkbox' : 'radio' },
      more.image ? el('img', { src: o.url(more.image), alt: '', draggable: 'false' }) : null,
      el('span', { class: 'wg-option-line' }, el('span', { class: 'wg-dot-mark' }), el('span', { class: 'wg-option-name' }, name, more.text ? el('small', {}, more.text) : null), el('span', { class: 'wg-option-said' })),
    );
    b.addEventListener('click', () => {
      if (!many) {
        picked.clear();
        if (typed) {
          typed.value = '';
        }
        picked.add(name);
      } else if (!picked.delete(name)) {
        picked.add(name);
      }
      draw();
      o.changed();
    });
    return b;
  });
  const draw = () => buttons.forEach((b, i) => b.setAttribute('aria-checked', String(picked.has(names[i]!))));
  typed?.addEventListener('input', () => {
    if (!many && typed.value.trim()) {
      picked.clear();
      draw();
    }
    o.changed();
  });
  draw();
  const pictures = options.some((x) => typeof x !== 'string' && x.image);
  return {
    el: el('div', { class: 'wg-options', role: many ? 'group' : 'radiogroup', 'data-pictures': pictures, 'data-short': !pictures && names.length > 5 && names.every((n) => n.length <= 12) }, ...buttons, typed),
    value() {
      const all = [...names.filter((n) => picked.has(n)), ...(typed?.value.trim() ? [typed.value.trim()] : [])];
      return all.length === 0 ? undefined : many ? [...new Set(all)] : all[0];
    },
    judged(v) {
      const right = [v.right ? this.value() : v.answer].flat();
      buttons.forEach((b, i) => {
        const good = right.includes(names[i]);
        b.dataset.said = good ? 'right' : picked.has(names[i]!) ? 'wrong' : 'no';
        b.querySelector('.wg-option-said')!.textContent = good ? caps('Right') : picked.has(names[i]!) ? caps('Wrong') : '';
      });
    },
  };
};

const buttons: Make = (p, was, o) => {
  let value = was as string | undefined;
  const all = (p.options as unknown[]).map((x) => {
    const name = optionName(x);
    const { image, text } = (typeof x === 'object' ? x : {}) as { image?: string; text?: string };
    const b = button('', () => {
      value = name;
      draw();
      o.changed(true);
    });
    b.classList.add('wg-big');
    b.append(...[image ? el('img', { src: o.url(image), alt: '', draggable: 'false' }) : '', name, text ? el('small', {}, text) : ''].filter((c) => c !== ''));
    return [name, b] as const;
  });
  const draw = () => all.forEach(([name, b]) => b.setAttribute('aria-pressed', String(name === value)));
  draw();
  return {
    el: el('div', { class: 'wg-buttons', 'data-two': all.length === 2 && all.every(([n]) => n.length <= 14) }, ...all.map(([, b]) => b)),
    value: () => value,
    judged(v) {
      all.forEach(([name, b]) => (b.dataset.said = name === (v.right ? value : v.answer) ? 'right' : name === value ? 'wrong' : 'no'));
    },
  };
};

const words: Make = (p, was, o) => {
  const lines = (p.lines as number | undefined) ?? 1;
  const props = { class: 'wg-field', placeholder: p.hint, maxlength: WORDS_MAX, 'aria-label': p.ask ?? p.words };
  const f = lines > 1 ? el('textarea', { ...props, rows: lines }) : el('input', { ...props, type: 'text', autocomplete: 'off', enterkeyhint: 'done' });
  f.value = (was as string | undefined) ?? '';
  f.addEventListener('input', () => o.changed());
  return { el: f, value: () => (f.value.trim() ? f.value.trim() : undefined) };
};

const number: Make = (p, was, o) => {
  const { min, max, step = 1, start, unit } = p as { min?: number; max?: number; step?: number; start?: number; unit?: string };
  const first = (was as number | undefined) ?? start;
  const f = el('input', { class: 'wg-field wg-number', type: 'text', inputmode: min !== undefined && min >= 0 ? 'decimal' : 'text', autocomplete: 'off', value: first === undefined ? '' : fmt(first).replace(/,/g, ''), 'aria-label': p.ask ?? p.number });
  const read = (): number | undefined => {
    const t = f.value.trim().replace(',', '.').replace('−', '-');
    return t === '' ? undefined : Number(t);
  };
  const move = (by: number) => () => {
    const now = read();
    const next = now === undefined || Number.isNaN(now) ? (start ?? Math.min(Math.max(0, min ?? 0), max ?? 0)) : tidy(now + by);
    f.value = String(Math.min(Math.max(next, min ?? -Infinity), max ?? Infinity));
    o.changed();
  };
  f.addEventListener('input', () => o.changed());
  return {
    el: el('div', { class: 'wg-count' }, button('−', move(-step), { 'aria-label': 'Less' }), f, button('+', move(step), { 'aria-label': 'More' }), unit ? el('span', { class: 'wg-unit' }, unit) : null),
    value: read,
  };
};

/** Up to so many places are buttons; a longer scale is a slider. */
const PLACES = 11;
const scale: Make = (p, was, o) => {
  const { min, max, start, low, high } = p as { min: number; max: number; start?: number; low?: string; high?: string };
  const step = (p.step as number | undefined) ?? (max - min >= 4 ? 1 : (max - min) / 100);
  const count = Math.floor(tidy((max - min) / step)) + 1;
  const ends = low || high ? el('div', { class: 'wg-ends' }, el('span', {}, low ?? ''), el('span', {}, high ?? '')) : null;
  if (count <= PLACES) {
    let value = (was as number | undefined) ?? start;
    const all = Array.from({ length: count }, (_, i) => tidy(min + i * step)).map((n) => {
      const b = el('button', { type: 'button', class: 'wg-step', role: 'radio' }, fmt(n));
      b.addEventListener('click', () => {
        value = n;
        draw();
        o.changed();
      });
      return [n, b] as const;
    });
    const draw = () => all.forEach(([n, b]) => b.setAttribute('aria-checked', String(n === value)));
    draw();
    return { el: el('div', {}, el('div', { class: 'wg-steps-row', role: 'radiogroup' }, ...all.map(([, b]) => b)), ends), value: () => value };
  }
  const said = el('output', { class: 'wg-said-value' });
  const f = el('input', { type: 'range', class: 'wg-range', min, max, step, 'aria-label': p.ask ?? p.scale });
  f.value = String((was as number | undefined) ?? start ?? tidy(min + Math.round((max - min) / 2 / step) * step));
  const draw = () => {
    said.textContent = fmt(Number(f.value));
    f.style.setProperty('--at', `${((Number(f.value) - min) / (max - min)) * 100}%`);
  };
  f.addEventListener('input', () => {
    draw();
    o.changed();
  });
  draw();
  return { el: el('div', {}, said, f, ends), value: () => Number(f.value) };
};

const onOff: Make = (p, was, o) => {
  let on = (was as boolean | undefined) ?? p.start === true;
  const b = el('button', { type: 'button', class: 'wg-switch', role: 'switch', 'aria-label': p.ask ?? p.switch }, el('span', { class: 'wg-knob' }));
  const draw = () => b.setAttribute('aria-checked', String(on));
  b.addEventListener('click', () => {
    on = !on;
    draw();
    o.changed();
  });
  draw();
  return { el: b, value: () => on };
};

const order: Make = (p, was, o) => {
  const items = [...((was ?? p.items) as string[])];
  const list = el('ol', { class: 'wg-order' });
  /** One place up or down. The neighbour is what moves: taken out of the page, the line under the finger would lose it. */
  const moved = (from: number, by: 1 | -1) => {
    const other = list.children[from + by];
    if (!other) {
      return;
    }
    items.splice(from + by, 0, ...items.splice(from, 1));
    list.insertBefore(other, by > 0 ? list.children[from]! : list.children[from]!.nextSibling);
    o.changed();
  };
  for (const words of items) {
    const grip = el('button', { type: 'button', class: 'wg-grip', 'aria-label': `Move ${words}: arrow keys` });
    const li = el('li', {}, el('span', {}, words), grip);
    const at = () => [...list.children].indexOf(li);
    grip.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        moved(at(), e.key === 'ArrowUp' ? -1 : 1);
      }
    });
    // Taken anywhere on its line: it changes places with a neighbour once the finger is past that one's middle.
    li.addEventListener('pointerdown', (e) => {
      if (grip.matches(':disabled') || (e.pointerType === 'mouse' && e.button !== 0)) {
        return;
      }
      li.setPointerCapture(e.pointerId);
      li.dataset.held = '';
      const move = (m: PointerEvent) => {
        const i = at();
        const above = list.children[i - 1]?.getBoundingClientRect();
        const below = list.children[i + 1]?.getBoundingClientRect();
        if (above && m.clientY < above.top + above.height / 2) {
          moved(i, -1);
        } else if (below && m.clientY > below.top + below.height / 2) {
          moved(i, 1);
        }
      };
      const up = () => {
        delete li.dataset.held;
        li.removeEventListener('pointermove', move);
        li.removeEventListener('pointerup', up);
        li.removeEventListener('pointercancel', up);
      };
      li.addEventListener('pointermove', move);
      li.addEventListener('pointerup', up);
      li.addEventListener('pointercancel', up);
    });
    list.append(li);
  }
  return { el: list, value: () => [...items] };
};

// ---- files ----

const KIND = { photo: 'image', film: 'video', file: '' } as const;

const files: Make = (p, was, o) => {
  const n = partName(p) as 'photo' | 'film' | 'file';
  const id = p[n] as string;
  const many = p.many === true;
  const had: { f: WidgetFile; url: string | null }[] = ((was as WidgetFile[] | undefined) ?? []).map((f) => ({ f, url: null }));
  const list = el('div', { class: 'wg-given' });
  const tools = el('div', { class: 'wg-tools' });
  let coming: Promise<void> = Promise.resolve();
  let going = 0;
  let lens: (() => void) | null = null;

  const draw = () => {
    list.replaceChildren(
      ...had.map((x) => {
        const kind = x.f.type.split('/')[0];
        const see = x.url && kind === 'image' ? el('img', { src: x.url, alt: x.f.name }) : x.url && kind === 'video' ? el('video', { src: x.url, controls: true, playsinline: true }) : el('p', { class: 'wg-file' }, x.f.name);
        const away = el('button', { type: 'button', class: 'wg-away', 'aria-label': `Without ${x.f.name}` }, '×');
        away.addEventListener('click', () => {
          had.splice(had.indexOf(x), 1);
          if (x.url) {
            URL.revokeObjectURL(x.url);
          }
          draw();
          o.changed();
        });
        return el('div', {}, see, away);
      }),
    );
  };
  function give(f: Blob, name: string): void {
    going++;
    o.note('On its way to the hub');
    coming = coming.then(async () => {
      try {
        const kept = await o.upload(id, f, name);
        if (!many) {
          had.splice(0).forEach((x) => x.url && URL.revokeObjectURL(x.url));
        }
        had.push({ f: kept, url: URL.createObjectURL(f) });
        o.note('');
        draw();
        o.changed();
      } catch (e) {
        o.note(`${(e as Error).message} Pick it again.`);
      } finally {
        going--;
      }
    });
  }
  const pick = (words: string, props: Record<string, unknown>) => {
    const f = el('input', { type: 'file', class: 'wg-unseen', tabindex: '-1', 'aria-hidden': 'true', ...(KIND[n] ? { accept: `${KIND[n]}/*` } : {}), ...props });
    f.addEventListener('change', () => {
      [...(f.files ?? [])].forEach((x) => give(x, x.name || `${id}.${x.type.split('/')[1] ?? 'bin'}`));
      f.value = '';
    });
    return el('div', {}, button(caps(words), () => f.click()), f);
  };
  /** A computer's camera: a look through it first, then one picture. */
  async function look(): Promise<void> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch {
      o.note('The camera did not open. Pick a file instead.');
      return;
    }
    const v = el('video', { class: 'wg-lens', playsinline: true, muted: true });
    v.muted = true;
    v.srcObject = stream;
    void v.play().catch(() => undefined);
    lens = () => {
      stream.getTracks().forEach((t) => t.stop());
      lens = null;
      show();
    };
    tools.replaceChildren(
      v,
      button(caps('Take it'), () => {
        const c = el('canvas', { width: v.videoWidth, height: v.videoHeight });
        c.getContext('2d')!.drawImage(v, 0, 0);
        lens?.();
        c.toBlob((b) => b && give(b, `${id}.jpg`), 'image/jpeg', 0.92);
      }),
      button(caps('Close'), () => lens?.(), { class: 'plate quiet' }),
    );
  }
  function show(): void {
    const { phone } = o;
    tools.replaceChildren(
      ...(n === 'file'
        ? [pick(many ? 'Pick files' : 'Pick a file', { multiple: many })]
        : [
            phone ? pick(n === 'photo' ? 'Take a photo' : 'Take a film', { capture: 'environment' }) : n === 'photo' && o.camera ? button(caps('Take a photo'), () => void look()) : null,
            pick(phone || o.camera ? 'From files' : n === 'photo' ? 'Pick a photo' : 'Pick a film', { multiple: many }),
          ].filter((x): x is HTMLDivElement | HTMLButtonElement => x !== null)),
    );
  }
  show();
  draw();
  return {
    el: el('div', {}, list, tools),
    value: () => (had.length ? had.map((x) => x.f) : undefined),
    async settle() {
      lens?.();
      while (going) {
        await coming;
      }
    },
    off() {
      lens?.();
      had.forEach((x) => x.url && URL.revokeObjectURL(x.url));
    },
  };
};

// ---- a voice ----

const TICK_MS = 80;
const BARS = 64;

const audio: Make = (p, was, o) => {
  const id = p.audio as string;
  let had = (was as WidgetFile[] | undefined)?.[0];
  let sound: { url: string; ms: number; player: HTMLAudioElement } | null = null;
  let now: Recording | null = null;
  let starting = false;
  let gone = false;
  let tick: ReturnType<typeof setInterval> | undefined;
  let ending: Promise<void> | null = null;
  let coming: Promise<void> | null = null;
  let levels: number[] = [];
  const wave = el('div', { class: 'wg-wave', 'aria-hidden': 'true' }, ...Array.from({ length: BARS }, () => el('i')));
  const words = el('p', { class: 'wg-quiet', role: 'status' });
  const tools = el('div', { class: 'wg-tools' });

  const lit = (all: number[], done = all.length) =>
    [...wave.children].forEach((b, i) => {
      const x = all[i];
      (b as HTMLElement).style.height = `${x === undefined ? 4 : Math.max(4, x * 100)}%`;
      b.classList.toggle('on', x !== undefined && i < done);
    });
  /** All of it on as many bars as there are, each the loudest of its part. */
  const whole = (): number[] => Array.from({ length: BARS }, (_, i) => Math.max(0.04, ...levels.slice(Math.floor((i * levels.length) / BARS), Math.floor(((i + 1) * levels.length) / BARS) || 1)));

  function show(): void {
    clearInterval(tick);
    if (now) {
      const r = now;
      const step = () => {
        const l = r.level();
        if (l !== null) {
          levels.push(l);
          lit(levels.slice(-BARS));
        }
        const since = r.since();
        words.textContent = since === null ? 'Waiting for the microphone' : `Listening  ${o.span(Math.max(0, Date.now() - since))}`;
      };
      tick = setInterval(step, TICK_MS);
      step();
      tools.replaceChildren(button(caps('Stop'), () => void stop()));
      return;
    }
    if (sound) {
      const { player, ms } = sound;
      const all = levels.length ? whole() : [];
      const playing = !player.paused && !player.ended;
      lit(all, playing ? 0 : BARS);
      words.textContent = o.span(ms);
      if (playing) {
        tick = setInterval(() => lit(all, Math.ceil(((player.currentTime * 1000) / ms) * BARS)), TICK_MS);
      }
      tools.replaceChildren(button(caps(playing ? 'Stop' : 'Listen'), () => (playing ? player.pause() : void player.play().catch(() => undefined))), button(caps('Again'), () => void start(), { class: 'plate quiet' }));
      return;
    }
    lit([]);
    words.textContent = had ? had.name : '';
    if (o.recorder()) {
      tools.replaceChildren(button(caps(had ? 'Again' : 'Record'), () => void start()));
      return;
    }
    // A page that may not have the microphone: the phone's own recorder, or a file.
    const f = el('input', { type: 'file', accept: 'audio/*', capture: 'user', class: 'wg-unseen', tabindex: '-1', 'aria-hidden': 'true' });
    f.addEventListener('change', () => {
      const x = f.files?.[0];
      if (x) {
        keep(x, x.name, 0);
      }
    });
    tools.replaceChildren(button(caps('Pick a recording'), () => f.click()), f);
    if (!had) {
      words.textContent = 'This page is not a secure one, so the browser lends it no microphone.';
    }
  }

  async function start(): Promise<void> {
    if (starting || now) {
      return;
    }
    starting = true;
    sound?.player.pause();
    o.note('');
    try {
      levels = [];
      const r = await o.recorder()!();
      if (gone) {
        r.drop(); // the question went while the person was asked for the microphone
        return;
      }
      now = r;
      show();
      void r.over.then(() => (now === r ? stop() : undefined));
    } catch {
      o.note('The microphone did not open. Allow it for this page, then press again.');
    } finally {
      starting = false;
    }
  }
  /** Ends it and sends it; what is under way already is waited for. */
  function stop(): Promise<void> {
    const r = now;
    now = null;
    return r ? (ending = take(r).finally(() => (ending = null))) : (ending ?? Promise.resolve());
  }
  async function take(r: Recording): Promise<void> {
    clearInterval(tick);
    try {
      const { blob, ending, ms } = await r.stop();
      await keep(blob, `${id}.${ending}`, ms);
    } catch (e) {
      o.note(`${(e as Error).message}.`);
      show();
    }
  }
  function keep(blob: Blob, name: string, ms: number): Promise<void> {
    if (sound) {
      URL.revokeObjectURL(sound.url);
    }
    const url = URL.createObjectURL(blob);
    const player = new Audio(url);
    for (const e of ['play', 'pause', 'ended']) {
      player.addEventListener(e, show);
    }
    sound = { url, ms, player };
    show();
    o.note('On its way to the hub');
    coming = o
      .upload(id, blob, name)
      .then((f) => {
        had = f;
        o.note('');
        o.changed();
      })
      .catch((e: unknown) => {
        had = undefined;
        o.note(`${(e as Error).message} Record it again.`);
      })
      .finally(() => (coming = null));
    return coming;
  }
  show();
  return {
    el: el('div', {}, wave, words, tools),
    value: () => (had ? [had] : undefined),
    async settle() {
      await stop();
      await coming;
    },
    off() {
      gone = true;
      clearInterval(tick);
      now?.drop();
      now = null;
      if (sound) {
        sound.player.pause();
        URL.revokeObjectURL(sound.url);
      }
    },
  };
};

const ASKS: Partial<Record<WidgetPartName, Make>> = { choice, buttons, words, number, scale, switch: onOff, order, photo: files, film: files, file: files, audio, point, sketch };

/** The part's place on the page; null for one that asks nothing. */
export function ask(p: WidgetPart, was: unknown, o: AskPort): Ask | null {
  const n = partName(p)!;
  return PART_ASKS[n] ? ASKS[n]!(p, was, o) : null;
}
