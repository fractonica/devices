// What the commands a board's display has draw on a page (fr.display clear, text, fill_rect, bitmap, ui_load, ui_set): a
// layout's widgets as elements, and the primitives on a canvas over them, in the page's own pixels.

import { type Answer, Refused } from '@fractonica/node';

import { el, rgb } from './dom.ts';

/** Montserrat 14, 20 and 28 px on a board; 28 is the largest there is. */
const FONT = [14, 20, 28, 28];
/** What a board draws when the size says 0 (fr_ui engine.cpp: its theme's); a label and a button take their text's. */
const SIZE: Readonly<Record<string, readonly [number, number]>> = { bar: [200, 10], slider: [200, 24], arc: [130, 130], switch: [50, 28], rect: [100, 50] };
/** The colour that says nothing: a bar, a slider, an arc and a switch take the page's own for it. */
const PLAIN = 0xffffff;

type UiKind = 'clicked' | 'pressed' | 'released' | 'value_changed';
interface Widget {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  value: number;
  min: number;
  max: number;
  color: number;
  /** 0: none given, as on a board. */
  bg: number;
  font: number;
  align: string;
}
interface Made {
  w: Widget;
  root: HTMLElement;
  set(): void;
}

export interface Drawing {
  readonly el: HTMLElement;
  command(name: string, args: Record<string, unknown>): Answer;
  /** Nothing on it: what is drawn next starts on black. */
  wipe(): void;
  resize(): void;
}

export function createDrawing(ui: (id: string, kind: UiKind, value?: number) => void): Drawing {
  const layer = el('div', { class: 'widgets' });
  const canvas = el('canvas', { class: 'ink' });
  const root = el('div', { class: 'drawing' }, layer, canvas);
  const ctx = canvas.getContext('2d')!;
  let made = new Map<string, Made>();

  /** Empty again, as large as the page, in the screen's finest dots. */
  function fit(): void {
    const k = window.devicePixelRatio || 1;
    canvas.width = Math.round(innerWidth * k);
    canvas.height = Math.round(innerHeight * k);
    ctx.setTransform(k, 0, 0, k, 0, 0);
  }

  function clear(color: number): void {
    fit();
    layer.replaceChildren();
    made = new Map();
    root.style.backgroundColor = rgb(color);
  }

  function widget(w: Widget): Made {
    const box = el('div', { class: `w w-${w.kind}` });
    const s = box.style;
    s.left = `${w.x}px`;
    s.top = `${w.y}px`;
    const [wide, high] = [w.w || SIZE[w.kind]?.[0], w.h || SIZE[w.kind]?.[1]];
    if (wide) {
      s.width = `${wide}px`;
    }
    if (high) {
      s.height = `${high}px`;
    }
    s.fontSize = `${FONT[w.font] ?? 14}px`;
    s.textAlign = w.align;
    if (w.bg && w.kind !== 'arc') {
      s.backgroundColor = rgb(w.bg);
    }
    const lit = () => (w.color === PLAIN ? '' : rgb(w.color));
    const part = () => (w.max > w.min ? Math.min(1, Math.max(0, (w.value - w.min) / (w.max - w.min))) : 0);
    let set: () => void;
    switch (w.kind) {
      case 'bar': {
        const fill = el('div', { class: 'w-fill' });
        box.append(fill);
        set = () => {
          fill.style.backgroundColor = lit();
          fill.style.width = `${part() * 100}%`;
        };
        break;
      }
      case 'arc': {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '-50 -50 100 100');
        box.append(svg);
        // Three quarters of a circle, open below, as LVGL draws one.
        const r = 43;
        const at = (f: number) => {
          const a = ((135 + 270 * f) * Math.PI) / 180;
          return `${r * Math.cos(a)} ${r * Math.sin(a)}`;
        };
        const arc = (f: number) => (f > 0 ? `M${at(0)}A${r} ${r} 0 ${270 * f > 180 ? 1 : 0} 1 ${at(f)}` : '');
        set = () => {
          svg.innerHTML = `<path class="w-rest" d="${arc(1)}"${w.bg ? ` stroke="${rgb(w.bg)}"` : ''}/><path class="w-lit" d="${arc(part())}"${lit() ? ` stroke="${lit()}"` : ''}/>`;
        };
        break;
      }
      case 'slider': {
        const input = el('input', { type: 'range', min: w.min, max: w.max, step: 1, 'aria-label': w.text || w.id });
        input.addEventListener('input', () => {
          w.value = Number(input.value);
          ui(w.id, 'value_changed', w.value);
        });
        box.append(input);
        set = () => {
          input.value = String(w.value);
          input.style.color = lit();
        };
        break;
      }
      case 'switch': {
        box.setAttribute('role', 'switch');
        const knob = el('div', { class: 'w-knob' });
        box.append(knob);
        box.addEventListener('click', () => {
          w.value = w.value ? 0 : 1;
          set();
          ui(w.id, 'value_changed', w.value);
        });
        set = () => {
          box.setAttribute('aria-checked', String(w.value !== 0));
          box.style.backgroundColor = w.value ? lit() : w.bg ? rgb(w.bg) : '';
        };
        break;
      }
      case 'button': {
        box.setAttribute('role', 'button');
        const words = el('span');
        box.append(words);
        let down = false;
        box.addEventListener('pointerdown', () => {
          down = true;
          ui(w.id, 'pressed');
        });
        const up = (click: boolean) => () => {
          if (down) {
            down = false;
            ui(w.id, 'released');
            if (click) {
              ui(w.id, 'clicked');
            }
          }
        };
        box.addEventListener('pointerup', up(true));
        box.addEventListener('pointerleave', up(false));
        box.addEventListener('pointercancel', up(false));
        set = () => {
          words.textContent = w.text;
          box.style.color = rgb(w.color);
        };
        break;
      }
      case 'rect':
        set = () => (box.style.backgroundColor = rgb(w.color));
        break;
      default:
        set = () => {
          box.textContent = w.text;
          box.style.color = rgb(w.color);
        };
    }
    set();
    return { w, root: box, set };
  }

  const n = (v: unknown, or = 0): number => (v === undefined || v === null ? or : Number(v));

  return {
    el: root,
    wipe: () => clear(0),
    resize: fit,
    command(name, a) {
      switch (name) {
        case 'clear':
          clear(n(a.color));
          return;
        case 'fill_rect':
          ctx.fillStyle = rgb(n(a.color));
          ctx.fillRect(n(a.x), n(a.y), n(a.w), n(a.h));
          return;
        case 'text': {
          const px = FONT[n(a.size, 1) - 1] ?? 14;
          ctx.font = `400 ${px}px ${getComputedStyle(root).fontFamily}`;
          ctx.textBaseline = 'top';
          const lines = String(a.text ?? '').split('\n');
          const high = Math.round(px * 1.2);
          ctx.fillStyle = rgb(n(a.bg)); // its box is always filled, black when nothing is said, as on a board
          ctx.fillRect(n(a.x), n(a.y), Math.max(...lines.map((l) => ctx.measureText(l).width)), high * lines.length);
          ctx.fillStyle = rgb(n(a.color, 0xffffff));
          lines.forEach((l, i) => ctx.fillText(l, n(a.x), n(a.y) + i * high));
          return;
        }
        case 'bitmap': {
          const [w, h] = [n(a.w), n(a.h)];
          const bits = Uint8Array.from(String(a.data ?? '').match(/../g) ?? [], (x) => Number.parseInt(x, 16)); // the JSON form of bytes: hex
          const row = Math.ceil(w / 8);
          if (!w || !h || bits.length !== row * h) {
            throw new Refused('invalid_args');
          }
          const px = new ImageData(w, h);
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const c = bits[y * row + (x >> 3)]! & (0x80 >> (x & 7)) ? n(a.color, 0xffffff) : n(a.bg);
              px.data.set([c >> 16, (c >> 8) & 255, c & 255, 255], (y * w + x) * 4);
            }
          }
          const part = el('canvas');
          part.width = w;
          part.height = h;
          part.getContext('2d')!.putImageData(px, 0, 0);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(part, n(a.x), n(a.y));
          return;
        }
        case 'ui_load': {
          const layout = (a.layout ?? {}) as { bg?: number; widgets?: Partial<Widget>[] };
          clear(n(layout.bg));
          for (const w of layout.widgets ?? []) {
            const one = widget({ id: '', kind: 'label', x: 0, y: 0, w: 0, h: 0, text: '', value: 0, min: 0, max: 100, color: PLAIN, bg: 0, font: 0, align: 'left', ...w });
            made.set(one.w.id, one);
            layer.append(one.root);
          }
          return { widgets: layout.widgets?.length ?? 0 };
        }
        case 'ui_set': {
          const one = made.get(String(a.id));
          if (!one) {
            throw new Refused('not_found');
          }
          const which = n(a.fields);
          if (which & 1) {
            one.w.text = String(a.text ?? '');
          }
          if (which & 2) {
            one.w.value = n(a.value);
          }
          if (which & 4) {
            one.w.color = n(a.color);
          }
          if (which & 8) {
            one.root.hidden = a.visible !== true;
          }
          one.set();
          return;
        }
        default:
          throw new Refused('unsupported');
      }
    },
  };
}
