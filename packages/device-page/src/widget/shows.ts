// The parts of a widget that show something and ask nothing (protocol widget-spec.ts). Words are always written as words:
// nothing of a description becomes HTML of this page. A drawing (an SVG somebody wrote) is shown as a picture, where it can
// run nothing and load nothing.

import { hubColors } from '@fractonica/dashboard/tokens';
import { partName, type WidgetPart } from '@fractonica/protocol/widget';
import type { Core } from '@fractonica/time/browser';

import { createClock, type FaceName } from '../clock.ts';
import { caps, el } from '../dom.ts';
import { chart, type ChartPart } from './chart.ts';
import { fmt } from './scale.ts';
import { blocks } from './text.ts';

export interface ShowPort {
  url(path: string): string;
  core: Promise<Core>;
  earth(): boolean;
  /** 0..1 */
  loud(): number;
}
export interface Shows {
  el: HTMLElement;
  resize?(): void;
  earth?(on: boolean): void;
  off?(): void;
}

const caption = (p: WidgetPart): HTMLElement | null => (p.caption ? el('figcaption', {}, String(p.caption)) : null);
const cell = (x: unknown): string => (typeof x === 'number' ? fmt(x) : x === null ? '–' : String(x));

function clock(p: WidgetPart, o: ShowPort): Shows {
  const box = el('div', { class: 'wg-clock', 'data-face': p.clock });
  let off = false;
  let c: ReturnType<typeof createClock> | null = null;
  void o.core.then((core) => {
    if (!off) {
      c = createClock(core, p.clock as FaceName);
      c.earth(o.earth());
      box.append(c.el);
      c.run(true);
    }
  });
  return {
    el: box,
    resize: () => c?.fit(),
    earth: (on) => c?.earth(on),
    off() {
      off = true;
      c?.run(false);
    },
  };
}

/** The SVG as a picture of its own: with the page's ink where it says `currentColor`, and a size where it has none. */
function drawing(p: WidgetPart): Shows {
  const text = p.drawing as string;
  const read = (type: DOMParserSupportedType): SVGSVGElement | null => {
    const e = new DOMParser().parseFromString(text, type).querySelector('svg');
    return e instanceof SVGSVGElement ? e : null;
  };
  const strict = read('image/svg+xml');
  // As people write it: without the namespace, or with a <br> in it.
  const s = strict && !strict.ownerDocument.querySelector('parsererror') ? strict : read('text/html');
  const img = el('img', { class: 'wg-drawing', alt: s?.querySelector('title')?.textContent ?? String(p.caption ?? 'A drawing') });
  if (!s) {
    return { el: el('p', { class: 'wg-quiet' }, 'The drawing is no SVG.') };
  }
  const box = (s.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite) && (!s.getAttribute('width') || /%$/.test(s.getAttribute('width')!))) {
    s.setAttribute('width', String(box[2]));
    s.setAttribute('height', String(box[3]));
  }
  s.style.color ||= hubColors().bone;
  s.style.fontFamily ||= 'system-ui, sans-serif';
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(s)], { type: 'image/svg+xml' }));
  img.src = url;
  return { el: el('figure', {}, img, caption(p)), off: () => URL.revokeObjectURL(url) };
}

function sound(p: WidgetPart, o: ShowPort): Shows {
  const a = new Audio(o.url(p.sound as string));
  a.preload = 'metadata';
  const words = el('span', {});
  const line = el('span', { class: 'wg-heard' });
  const b = el('button', { type: 'button', class: 'plate' }, words);
  const draw = () => {
    words.textContent = caps(a.paused || a.ended ? 'Listen' : 'Stop');
    line.style.width = `${a.duration ? (a.currentTime / a.duration) * 100 : 0}%`;
  };
  b.addEventListener('click', () => {
    if (a.paused || a.ended) {
      a.currentTime = 0;
      a.volume = o.loud();
      void a.play().catch(() => (words.textContent = caps('It does not play')));
    } else {
      a.pause();
    }
  });
  for (const e of ['play', 'pause', 'ended', 'timeupdate']) {
    a.addEventListener(e, draw);
  }
  draw();
  return {
    el: el('figure', { class: 'wg-sound' }, b, el('div', { class: 'wg-heard-all' }, line), caption(p)),
    off() {
      a.pause();
      a.removeAttribute('src');
    },
  };
}

export function show(p: WidgetPart, o: ShowPort): Shows {
  switch (partName(p)) {
    case 'chart':
      return chart(p as unknown as ChartPart);
    case 'table': {
      const rows = p.table as unknown[][];
      const head = p.head as string[] | undefined;
      const numeric = (rows[0] ?? []).map((_, i) => rows.every((r) => r[i] === null || typeof r[i] === 'number' || r[i] === undefined));
      const line = (tag: 'td' | 'th', r: unknown[]) => el('tr', {}, ...r.map((x, i) => el(tag, { class: numeric[i] ? 'num' : undefined }, cell(x))));
      return { el: el('figure', { class: 'wg-table' }, el('div', {}, el('table', {}, head ? el('thead', {}, line('th', head.map((h) => caps(h)))) : null, el('tbody', {}, ...rows.map((r) => line('td', r))))), caption(p)) };
    }
    case 'steps':
      return { el: el('ol', { class: 'wg-list' }, ...(p.steps as string[]).map((s) => el('li', {}, s))) };
    case 'value':
      return { el: el('div', { class: 'wg-value' }, el('p', {}, cell(p.value), p.unit ? el('span', {}, ` ${String(p.unit)}`) : null), p.means ? el('p', { class: 'wg-quiet' }, String(p.means)) : null) };
    case 'drawing':
      return drawing(p);
    case 'clock':
      return clock(p, o);
    case 'title':
      return { el: el('h2', {}, String(p.title)) };
    case 'video': {
      const v = el('video', { src: o.url(p.video as string), controls: true, playsinline: true, preload: 'metadata' });
      v.volume = o.loud();
      return {
        el: el('figure', {}, v, caption(p)),
        off() {
          v.pause();
          v.removeAttribute('src');
          v.load();
        },
      };
    }
    case 'sound':
      return sound(p, o);
    case 'image':
      return { el: el('figure', {}, el('img', { src: o.url(p.image as string), alt: String(p.caption ?? '') }), caption(p)) };
    default:
      return { el: el('div', { class: 'wg-text' }, ...blocks(String(p.text))) };
  }
}
