// The two parts of a widget that a finger answers on a picture: a place on it, and something drawn.

import type { WidgetFile, WidgetPart } from '@fractonica/protocol/widget';

import { hubColors } from '@fractonica/dashboard/tokens';

import { caps, el } from '../dom.ts';
import type { Ask, AskPort } from './asks.ts';

export function point(p: WidgetPart, was: unknown, o: AskPort): Ask {
  let at = was as { x: number; y: number } | undefined;
  const mark = el('span', { class: 'wg-place', hidden: true });
  const img = el('img', { src: o.url(p.image as string), alt: String(p.ask ?? 'A picture'), draggable: 'false' });
  const box = el('div', { class: 'wg-picture', tabindex: '0', role: 'application', 'aria-label': 'A place on the picture: tap it, or use the arrow keys' }, img, mark);
  const put = (x: number, y: number) => {
    const in01 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 10_000) / 10_000;
    at = { x: in01(x), y: in01(y) };
    draw();
    o.changed();
  };
  const draw = () => {
    mark.hidden = !at;
    mark.style.left = `${(at?.x ?? 0) * 100}%`;
    mark.style.top = `${(at?.y ?? 0) * 100}%`;
  };
  img.addEventListener('click', (e) => {
    if (!box.closest(':disabled')) {
      const r = img.getBoundingClientRect();
      put((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    }
  });
  box.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key];
    if (by) {
      e.preventDefault();
      put((at?.x ?? 0.5) + by[0]!, (at?.y ?? 0.5) + by[1]!);
    }
  });
  draw();
  return { el: box, value: () => at };
}

/** What is given to the hub is at most this many points across or down. */
const LARGEST = 2048;
type Line = { x: number; y: number }[];

export function sketch(p: WidgetPart, was: unknown, o: AskPort): Ask {
  const id = p.sketch as string;
  let given = (was as WidgetFile[] | undefined) ?? undefined;
  const lines: Line[] = [];
  /** Drawn since it was given. */
  let fresh = false;
  let under: HTMLImageElement | null = null;
  let broken = false;
  const c = el('canvas', { class: 'wg-sheet', 'aria-label': 'A sheet to draw on' });
  const undo = el('button', { type: 'button', class: 'plate quiet', disabled: true }, caps('Undo'));
  const clear = el('button', { type: 'button', class: 'plate quiet', disabled: true }, caps('Clear'));

  // Everything is kept in parts of the sheet's width, so it is drawn at any size.
  const ratio = () => (under ? under.naturalHeight / under.naturalWidth : 0.75);
  function paint(to: HTMLCanvasElement, w: number): void {
    const h = Math.round(w * ratio());
    if (to.width !== w || to.height !== h) {
      to.width = w;
      to.height = h;
    }
    const g = to.getContext('2d')!;
    const ink = hubColors();
    g.fillStyle = ink.void;
    g.fillRect(0, 0, w, h);
    if (under) {
      g.drawImage(under, 0, 0, w, h);
    }
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // Over a picture each line has a dark edge, so it is seen on a light one too.
    for (const [color, width] of under ? ([[ink.void, 0.014], [ink.lumen, 0.007]] as const) : ([[ink.bone, 0.007]] as const)) {
      g.strokeStyle = color;
      g.lineWidth = width * w;
      for (const l of lines) {
        g.beginPath();
        g.moveTo(l[0]!.x * w, l[0]!.y * w);
        l.slice(1).forEach((q, i) => {
          const before = l[i]!;
          g.quadraticCurveTo(before.x * w, before.y * w, ((before.x + q.x) / 2) * w, ((before.y + q.y) / 2) * w);
        });
        const last = l[l.length - 1]!;
        g.lineTo(last.x * w, last.y * w + 0.01);
        g.stroke();
      }
    }
  }
  const draw = () => {
    if (c.clientWidth) {
      paint(c, Math.round(c.clientWidth * Math.min(2, devicePixelRatio || 1)));
    }
    undo.disabled = clear.disabled = lines.length === 0;
  };
  const drew = () => {
    fresh = true;
    given = undefined;
    draw();
    o.changed();
  };
  c.addEventListener('pointerdown', (e) => {
    if (c.closest(':disabled') || (e.pointerType === 'mouse' && e.button !== 0) || broken) {
      return;
    }
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    const r = c.getBoundingClientRect();
    const spot = (m: PointerEvent) => ({ x: (m.clientX - r.left) / r.width, y: (m.clientY - r.top) / r.width });
    const l: Line = [spot(e)];
    lines.push(l);
    const move = (m: PointerEvent) => {
      if (m.pointerId === e.pointerId) {
        l.push(spot(m));
        draw();
      }
    };
    const up = (m: PointerEvent) => {
      if (m.pointerId === e.pointerId) {
        c.removeEventListener('pointermove', move);
        c.removeEventListener('pointerup', up);
        c.removeEventListener('pointercancel', up);
        drew();
      }
    };
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    draw();
  });
  undo.addEventListener('click', () => {
    lines.pop();
    drew();
  });
  clear.addEventListener('click', () => {
    lines.length = 0;
    drew();
  });
  if (p.image) {
    broken = true; // until it is there
    o.blob(p.image as string)
      .then(async (b) => {
        const url = URL.createObjectURL(b);
        const img = new Image();
        img.src = url;
        await img.decode();
        URL.revokeObjectURL(url);
        under = img;
        broken = false;
        draw();
      })
      .catch(() => o.note('The picture did not come.'));
  }
  return {
    el: el('div', {}, c, el('div', { class: 'wg-tools' }, undo, clear)),
    // Before it was given it stands as an empty list: something is there, and settle() makes a file of it.
    value: () => given ?? (lines.length ? [] : undefined),
    async settle() {
      if (!lines.length || (given && !fresh)) {
        return;
      }
      const to = el('canvas', {});
      const w = Math.min(LARGEST, under ? under.naturalWidth : 1600);
      paint(to, Math.round(w * Math.min(1, LARGEST / (w * ratio()))));
      const kind = under ? 'image/jpeg' : 'image/png';
      const b = await new Promise<Blob | null>((done) => to.toBlob(done, kind, 0.9));
      if (!b) {
        throw new Error('The drawing could not be made a picture.');
      }
      given = [await o.upload(id, b, `${id}.${under ? 'jpg' : 'png'}`)];
      fresh = false;
      o.changed();
    },
    resize: draw,
  };
}
