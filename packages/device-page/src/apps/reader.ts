// Reader (designs device-apps-d2 §3, d3): a text for each moment of its period, from the start each phase of the Nuclide.
// The hub finds them in a file or a folder; they are kept on the device. Text k belongs to the k-th moment; with more
// texts than moments one has several.

import { blinksIn, markAt, markCount, marksOf, PHASE_BLINKS, type ReaderText } from '@fractonica/protocol/device-apps';

import { el } from '../dom.ts';
import type { App, AppHost, Turn } from './app.ts';
import { eachHelion, layers, moments, nothing } from './moment.ts';

const AGAIN_MS = 30_000;
const LIST = 'list';

const FONTS: Readonly<Record<string, string>> = {
  reading: 'var(--font-reading)',
  caps: 'var(--font-caps)',
  serif: "Georgia, 'Noto Serif', 'Times New Roman', serif",
  mono: "ui-monospace, Menlo, 'Noto Sans Mono', monospace",
  hand: "'Bradley Hand', 'Segoe Script', 'Dancing Script', cursive",
};
const WEIGHTS: Readonly<Record<string, string>> = { light: '300', regular: '400', bold: '700' };
/** Of the screen's shorter side; "fit" has no limit but the room. */
const SIZES: Readonly<Record<string, number>> = { large: 0.1, medium: 0.065, small: 0.042 };
const LEAST_PX = 9;

/** Which of `count` texts is due at the n-th of a round's `of` moments, and among that one's by the turn. */
export function textAt(count: number, of: number, m: { n: number; round: number }, nth: number): number {
  if (count <= of) {
    return m.n % count;
  }
  const here = Math.ceil((count - m.n) / of); // m.n, m.n + of, …
  return m.n + of * ((m.round + nth) % here);
}

export function reader(host: AppHost): App {
  const { core, keep } = host;
  const time = moments(core);
  const stage = layers(host.el);
  let texts: ReaderText[] = [];
  let on = false;
  let over = false;
  let turn: Turn | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What stands there, in which dress: the same twice is not put up anew. */
  let shown = '';

  function page(t: ReaderText): HTMLElement {
    const { set } = host;
    const words = el('p', { class: 'reader-text' }, t.text);
    const all = el('div', { class: 'reader-all' }, words, t.by ? el('p', { class: 'reader-by' }, t.by) : null);
    const box = el('div', { class: 'piece reader' }, all);
    box.dataset.font = set.font ?? '';
    const own = set.typeface ? `${JSON.stringify(set.typeface)}, ` : '';
    box.style.fontFamily = own + (FONTS[set.font ?? ''] ?? FONTS.reading!);
    box.style.fontWeight = WEIGHTS[set.weight ?? ''] ?? '300';
    box.style.fontStyle = set.style === 'italic' ? 'italic' : 'normal';
    box.style.textAlign = set.align === 'left' ? 'left' : 'center';
    box.style.color = set.color ?? '';
    host.el.style.background = set.background ?? '';
    return box;
  }
  /** As large as is set, and as it fits with every word whole. */
  function fit(box: HTMLElement | null): void {
    const all = box?.querySelector<HTMLElement>('.reader-all');
    const [w, h] = [host.el.clientWidth, host.el.clientHeight];
    if (!box || !all || !w || !h) {
      return; // not on the screen yet: it is told when it is
    }
    const share = SIZES[host.set.size ?? ''];
    const fits = (px: number): boolean => {
      box.style.fontSize = `${px}px`;
      return all.offsetHeight <= h * 0.86 && all.scrollWidth <= all.clientWidth;
    };
    let high = share ? Math.max(LEAST_PX, Math.min(w, h) * share) : Math.min(h * 0.4, w * 0.3);
    if (fits(high)) {
      return;
    }
    let low = LEAST_PX;
    for (let i = 0; i < 11; i++) {
      const mid = (low + high) / 2;
      if (fits(mid)) {
        low = mid;
      } else {
        high = mid;
      }
    }
    fits(low);
  }

  function draw(): void {
    clearTimeout(timer);
    if (!on || over) {
      return;
    }
    const period = marksOf(host.set.period);
    const now = time.now();
    const m = markAt(period, now);
    let nth: number;
    if (!turn) {
      const long = blinksIn(host.set.change ?? '') || time.blinks;
      nth = Math.floor((now - m.from) / long);
      timer = setTimeout(draw, time.until(time.begins(Math.min(m.to, m.from + (nth + 1) * long))));
    } else {
      // A Mixer counts its turns in each phase, and begins anew with one: a text that goes on for longer counts them too.
      nth = turn.nth + Math.floor(now / PHASE_BLINKS) - Math.floor(m.from / PHASE_BLINKS);
      if (m.to % PHASE_BLINKS) {
        timer = setTimeout(draw, time.until(time.begins(m.to)));
      }
    }
    const k = texts.length ? textAt(texts.length, markCount(period), m, nth) : -1;
    const next = JSON.stringify([texts[k] ?? null, host.set]);
    if (next === shown) {
      return;
    }
    shown = next;
    host.el.dataset.text = String(k + 1);
    const box = k < 0 ? nothing('No texts yet') : page(texts[k]!);
    stage.put(box, time.ms(host.set.fade ?? ''));
    fit(box);
  }
  const seen = () => document.visibilityState === 'visible' && !turn && draw();
  document.addEventListener('visibilitychange', seen);
  void document.fonts?.ready.then(() => fit(stage.top)); // another font is another width

  // ---- on the device ----

  let again: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  function read(list: string): void {
    texts = (JSON.parse(list) as { texts?: ReaderText[] }).texts ?? [];
    host.news();
    draw();
  }
  async function sync(): Promise<void> {
    clearTimeout(again);
    const mine = ++asked;
    try {
      const r = await host.hub('/texts');
      if (!r.ok) {
        throw new Error(`the hub answered ${r.status}`);
      }
      const list = await r.text();
      if (over || mine !== asked) {
        return;
      }
      read(list);
      const kept = await keep.put(LIST, { type: 'application/json', bytes: new TextEncoder().encode(list).buffer });
      const note = !texts.length ? 'no texts on the hub' : kept ? '' : 'no more room on this device';
      host.report({ have: kept ? texts.length : 0, of: texts.length, ...(note ? { note } : {}) });
    } catch {
      if (!over && mine === asked) {
        again = setTimeout(() => void sync(), AGAIN_MS);
      }
    }
  }
  let stop: (() => void) | undefined;
  void (async () => {
    const list = await keep.get(LIST).catch(() => null);
    if (over) {
      return;
    }
    if (list && !texts.length) {
      read(new TextDecoder().decode(list.bytes));
    }
    void sync();
    stop = eachHelion(core, () => void sync());
  })();

  return {
    launch() {
      on = true;
      draw();
    },
    turn(t) {
      turn = t;
      draw();
    },
    has: () => texts.length > 0,
    close() {
      on = false;
      clearTimeout(timer);
    },
    shutdown() {
      over = true;
      on = false;
      clearTimeout(timer);
      clearTimeout(again);
      stop?.();
      document.removeEventListener('visibilitychange', seen);
    },
    resize: () => fit(stage.top),
    changed() {
      draw();
      void sync();
    },
  };
}
