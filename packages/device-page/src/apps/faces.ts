// The clock faces of the Clock app (design device-apps-d2 C1): the six of the phones' screen saver (ios
// App/Screens/Standby/SaverRenderer.swift), in its order. Three are the page's own clock (clock.ts); the flower of the
// Nuclide, the Earth's path through the Moon's frame and the Octant's glyphs are drawn here. Every count, angle and
// figure is the core's, every colour the tokens'.

import { paintEarths } from '@fractonica/dashboard/earth';
import { canvasFont, theme } from '@fractonica/dashboard/tokens';
import { type Core, quinaryOutline, Unit } from '@fractonica/time/browser';

import { type Clock, createClock, type FaceName } from '../clock.ts';
import { caps, el } from '../dom.ts';
import { type Arc, bins, CELLS, FLOWER_RADIUS, petal, placeOf, rib, rim, STOPS, ways, whole } from './flower.ts';

export const FACE_ORDER = ['ring', 'reading', 'earths', 'flower', 'sky', 'glyphs'] as const;
/** FACE_ORDER and the Clock app's setting (protocol device-apps.ts CLOCK_APP_FACES) are the same names. */
export type Face = (typeof FACE_ORDER)[number];
const CLOCKS: Readonly<Partial<Record<Face, FaceName>>> = { ring: 'instrument', reading: 'reading', earths: 'earth-phase' };

export interface Faces {
  readonly el: HTMLElement;
  /** Puts up a face, as the time is. */
  show(face: Face): void;
  /** Nobody sees it: nothing is drawn. */
  hide(): void;
  resize(): void;
  earth(on: boolean): void;
}

const TAU = 2 * Math.PI;

export function createFaces(core: Core): Faces {
  const { frc, cat } = core;
  const canvas = el('canvas', { class: 'face-canvas', role: 'img' });
  const globe = el('canvas', { class: 'face-globe', width: 1, height: 1, hidden: true });
  const drawn = el('div', { class: 'piece' }, canvas, globe);
  const box = el('div', { class: 'piece piece-clock' });
  let clock: Clock | null = null;
  let face: Face | null = null;
  let earth = false;

  const level = (unit: number): number => frc.unitLevel(unit)!;
  const helion = level(Unit.HELION);

  // ---- on the canvas: `s` is the side of the square a face has, its middle at (0, 0) ----

  function stroke(ctx: CanvasRenderingContext2D, color: string, width: number, path: () => void, glow = 0): void {
    ctx.save();
    ctx.beginPath();
    path();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (glow) {
      ctx.shadowColor = color;
      ctx.shadowBlur = glow;
    }
    ctx.stroke();
    ctx.restore();
  }

  const words = (ctx: CanvasRenderingContext2D, text: string, x: number, y: number, font: string, color: string): void => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y);
  };

  /** A state of the balanced quinary glyph, its stem's middle at (x, y). */
  function glyph(ctx: CanvasRenderingContext2D, d: { stroke: string; dot: { x: number; y: number; r: number } | null; lineWidth: number }, color: string, glow = 0): void {
    ctx.save();
    if (glow) {
      ctx.shadowColor = color;
      ctx.shadowBlur = glow;
    }
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1, d.lineWidth);
    ctx.lineCap = 'round';
    ctx.stroke(new Path2D(d.stroke));
    if (d.dot) {
      ctx.beginPath();
      ctx.arc(d.dot.x, d.dot.y, d.dot.r, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  function flower(ctx: CanvasRenderingContext2D, s: number, t: bigint): void {
    const c = theme().color;
    const at = (l: number) => cat.cycleAt(t, l);
    const [preon, theta] = [at(level(Unit.PREON)), at(helion + 1)];
    const p = placeOf({ nuclide: at(level(Unit.NUCLIDE)).local, zeta: at(helion - 1).local, helion: at(helion).local, preon: theta.local * preon.siblings + preon.local, fraction: preon.fraction });
    const R = (s * 0.375) / FLOWER_RADIUS;
    const px = 1 / R;
    const trace = (arcs: readonly (Arc | null)[], joined: boolean) => {
      for (const a of arcs) {
        if (a) {
          if (!joined) {
            ctx.moveTo(a.x + a.r * Math.cos(a.start), a.y + a.r * Math.sin(a.start));
          }
          ctx.arc(a.x, a.y, a.r, a.start, a.start + a.sweep, a.sweep < 0);
        }
      }
    };
    const fill = (arcs: readonly Arc[], color: string, alpha = 1, glow = 0) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      if (glow) {
        ctx.shadowColor = color;
        ctx.shadowBlur = glow;
      }
      ctx.beginPath();
      trace(arcs, true);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };
    const cells = Array.from({ length: CELLS }, (_, k) => k + 1);

    ctx.save();
    ctx.rotate((TAU * p.anchor) / STOPS);
    ctx.scale(R, R);
    stroke(ctx, c.etch3, 1 * px, () => trace([rim(1, STOPS - 1), ...cells.map(petal), ...cells.map((k) => rib(k)), rib(STOPS - 1)], false));
    const { first, last } = p.lit;
    if (last >= first) {
      fill(whole(first, last), c.lumenDim);
    }
    if (p.bin > 0) {
      fill(bins(p.cell, 0, p.bin), c.lumenMid);
    }
    fill(bins(p.cell, p.bin, p.bin + 1), c.lumen, 0.35 + 0.65 * p.level, s * 0.02);
    // Dark seams over the light: between two whole cells, and the rim under a lit petal.
    const seams: (Arc | null)[] = [];
    for (let k = first; k <= last; k++) {
      seams.push(k > first ? rib(k) : null, rim(k, k + 1));
    }
    if (ways(p.cell)[p.bin]! > 1) {
      seams.push(rim(p.cell, p.cell + 1));
    }
    stroke(ctx, c.void, 1.2 * px, () => trace(seams, false));
    ctx.restore();

    // The stops round it: the Nuclides of the Delta, the running one long and lit; the anchor with a stem to its stop.
    const on = (k: number, r: number) => ({ x: r * s * Math.sin((TAU * k) / STOPS), y: -r * s * Math.cos((TAU * k) / STOPS) });
    const tick = (k: number, from: number, to: number) => () => {
      const [a, b] = [on(k, from), on(k, to)];
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    };
    for (let k = 0; k < STOPS; k++) {
      if (k !== p.stop) {
        stroke(ctx, k < p.stop ? c.lumenDim : c.etch2, Math.max(1, s * 0.0035), tick(k, 0.395, 0.412));
      }
    }
    stroke(ctx, c.lumen, s * 0.011, tick(p.stop, 0.392, 0.418), s * 0.015);
    const bead = on(p.anchor, 0.375 / FLOWER_RADIUS);
    stroke(ctx, c.lumen, s * 0.006, () => {
      const end = on(p.anchor, 0.39);
      ctx.moveTo(bead.x, bead.y);
      ctx.lineTo(end.x, end.y);
    }, s * 0.012);
    ctx.beginPath();
    ctx.arc(bead.x, bead.y, s * 0.011, 0, TAU);
    ctx.fillStyle = c.bone;
    ctx.fill();
    // Their numbers, 0 to 12, as two-stroke glyphs.
    const u = s * 0.0068;
    for (let k = 0; k < STOPS; k++) {
      const { x, y } = on(k, 0.46);
      const g = quinaryOutline(k, { u, x, y: y - 2.5 * u });
      glyph(ctx, g, k === p.anchor ? c.bone : k === p.stop ? c.ash : c.etch3);
    }
  }

  /** l and b along the running Nuclide, so many points a Helion. */
  const POINTS = 12;
  let path: { cycle: bigint; lb: Float32Array; helions: number } | null = null;

  function sky(ctx: CanvasRenderingContext2D, s: number, t: bigint): void {
    const { color: c, font } = theme();
    const { half, cells } = frc.frame;
    const digit = s * 0.055;
    const side = s - 2 * digit;
    const from = -side / 2;
    const step = side / cells;
    const scale = side / (2 * half);
    const point = (l: number, b: number) => ({ x: from + (half - l) * scale, y: from + (half - b) * scale });
    const nuclide = cat.cycleAt(t, level(Unit.NUCLIDE));
    const flavon = cat.cycleAt(t, level(Unit.FLAVON)).start ?? t;
    const view = frc.moonView(flavon);

    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = c.lumenDim;
    ctx.fillRect(from + view.col * step, from + view.row * step, step, step);
    ctx.restore();
    stroke(ctx, c.etch2, 1, () => {
      for (let k = 1; k < cells; k++) {
        ctx.moveTo(from + k * step, from);
        ctx.lineTo(from + k * step, from + side);
        ctx.moveTo(from, from + k * step);
        ctx.lineTo(from + side, from + k * step);
      }
    });
    stroke(ctx, c.etch3, 1, () => ctx.rect(from, from, side, side));
    stroke(ctx, c.lumenMid, 1, () => ctx.rect(from + view.col * step, from + view.row * step, step, step));
    const size = digit * 0.62;
    const f = canvasFont('reading', size, font.valueWeight);
    for (let k = 0; k < cells; k++) {
      words(ctx, frc.formatOctal(k, 1), from + side + digit * 0.55, from + (k + 0.5) * step + size * 0.35, f, k === view.row ? c.bone : c.etch3);
      words(ctx, frc.formatOctal(k, 1), from + (k + 0.5) * step, from + side + digit * 0.8, f, k === view.col ? c.bone : c.etch3);
    }

    if (path?.cycle !== nuclide.cycle && nuclide.start !== null && nuclide.end !== null) {
      const helions = frc.factor(level(Unit.NUCLIDE)) * frc.factor(helion - 1);
      path = { cycle: nuclide.cycle, helions, lb: frc.moonPath(nuclide.start, nuclide.end, helions * POINTS) };
    }
    const here = point(view.l, view.b);
    if (path && path.cycle === nuclide.cycle) {
      const { lb, helions } = path;
      const last = lb.length / 2 - 1;
      const pt = (k: number) => point(lb[2 * k]!, lb[2 * k + 1]!);
      const passed = Math.min(last, Math.max(0, Math.floor(nuclide.fraction * last)));
      const line = (a: number, b: number) => {
        for (let k = a; k <= b; k++) {
          const p = pt(k);
          ctx.lineTo(p.x, p.y);
        }
      };
      stroke(ctx, c.etch3, 1.1, () => {
        ctx.moveTo(here.x, here.y);
        line(passed + 1, last);
      });
      stroke(ctx, c.lumenMid, 1.8, () => {
        const p = pt(0);
        ctx.moveTo(p.x, p.y);
        line(1, passed);
        ctx.lineTo(here.x, here.y);
      }, s * 0.008);
      // A tick where each Helion begins, a longer one at each ζ.
      const zeta = frc.factor(helion - 1);
      for (const lit of [false, true]) {
        stroke(ctx, lit ? c.lumenMid : c.etch3, 1, () => {
          for (let k = 1; k < helions; k++) {
            const i = k * POINTS;
            if (i <= passed === lit) {
              const [a, b, p] = [pt(i - 1), pt(i + 1), pt(i)];
              const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
              const reach = side * (k % zeta === 0 ? 0.014 : 0.007);
              const [dx, dy] = [(-(b.y - a.y) / long) * reach, ((b.x - a.x) / long) * reach];
              ctx.moveTo(p.x + dx, p.y + dy);
              ctx.lineTo(p.x - dx, p.y - dy);
            }
          }
        });
      }
      const p = pt(0);
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(2, side * 0.006), 0, TAU);
      ctx.fillStyle = c.bone;
      ctx.fill();
    }
    // The Earth where it is, at its true size in the frame: the core's picture.
    const wide = view.radius * scale * 2.24;
    globe.style.width = `${wide}px`;
    globe.style.left = `${drawn.clientWidth / 2 + here.x - wide / 2}px`;
    globe.style.top = `${drawn.clientHeight / 2 + here.y - wide / 2}px`;
    globe.hidden = false;
    paintEarths(core, flavon, [globe]);
  }

  /** The running Octant: its first four digits as one-stroke glyphs, and its figures. */
  function glyphs(ctx: CanvasRenderingContext2D, s: number, t: bigint): void {
    const { color: c, font } = theme();
    const o = cat.octantAt(t);
    const u = s / 26;
    for (let k = 0; k < 4; k++) {
      glyph(ctx, oneStroke(frc.octantDigit(o.value, k + 1), u, (k - 1.5) * 6.4 * u, -4.4 * u), c.lumen, u * 0.8);
    }
    const figure = (v: bigint) => frc.formatOctal(v >> (3n * BigInt(frc.constants.OCTANT_DIGITS - 6)), 6, true);
    const rows: [string, string][] = [
      ['octant', String(o.index + 1)],
      ['phase', figure(o.value)],
      ['slip', figure(o.slip)],
    ];
    rows.forEach(([word, text], k) => {
      words(ctx, caps(word), (k - 1) * 8.4 * u, 3.6 * u, canvasFont('caps', Math.max(8, 0.56 * u)), c.ash);
      words(ctx, text, (k - 1) * 8.4 * u, 5.8 * u, canvasFont('reading', Math.max(13, 1.5 * u), font.valueWeight), c.bone);
    });
  }

  function draw(): void {
    if (!face || CLOCKS[face]) {
      return;
    }
    const w = drawn.clientWidth;
    const h = drawn.clientHeight;
    const ctx = canvas.getContext('2d');
    if (!w || !h || !ctx) {
      return;
    }
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, (w * ratio) / 2, (h * ratio) / 2);
    globe.hidden = true;
    const t = frc.now();
    try {
      // The glyphs are a row: they may be as wide as the screen where it is upright.
      ({ flower, sky, glyphs })[face as 'flower' | 'sky' | 'glyphs'](ctx, face === 'glyphs' ? Math.min(w * 0.94, h * 1.6, 780) : Math.min(w, h, 900) * 0.96, t);
    } catch (e) {
      console.error(`the face ${face}:`, e); // past the core's catalogue: an empty face, and the photos go on
    }
    canvas.setAttribute('aria-label', `A clock face: ${face}`);
  }

  const wrap = el('div', { class: 'piece' });
  return {
    el: wrap,
    show(next) {
      const name = CLOCKS[next];
      if (face !== next) {
        face = next;
        wrap.replaceChildren(name ? box : drawn);
      }
      if (name) {
        if (!clock) {
          clock = createClock(core, name);
          clock.earth(earth);
          box.append(clock.el);
        }
        clock.face(name);
        clock.run(true);
      } else {
        clock?.run(false);
        draw();
      }
    },
    hide() {
      clock?.run(false);
    },
    resize() {
      clock?.fit();
      draw();
    },
    earth(on) {
      earth = on;
      clock?.earth(on);
    },
  };
}

/**
 * An octal digit as the balanced quinary glyph of one stroke, eight states (web app/model/shim-quinary-glyph.js with
 * strokes = 1; the core has no such function yet): 0 1 2 rise, 3 4 5 fall with the dot, 6 7 come up from the valley.
 */
export function oneStroke(digit: number, u: number, x: number, y: number): { stroke: string; dot: { x: number; y: number; r: number } | null; lineWidth: number } {
  const dotted = digit > 2 && digit < 6;
  const value = digit <= 2 ? digit : dotted ? 4 - digit : digit - 8;
  const top = y + (Math.abs(value) === 1 ? u : 0);
  const stem = `M ${x} ${top} L ${x} ${y + 5 * u}`;
  let end: string;
  if (value === 0) {
    end = `M ${x - u} ${y + 0.75 * u} L ${x + u} ${y + 0.75 * u}`;
  } else {
    const side = value > 0 ? -1 : 1;
    const up = Math.abs(value) === 1;
    end = `M ${x} ${top} A ${u} ${u} 0 0 ${side > 0 === up ? 1 : 0} ${x + side * 2 * u} ${top}`;
  }
  return { stroke: `${stem} ${end}`, dot: dotted ? { x, y: y - 1.75 * u, r: 0.3 * u } : null, lineWidth: 0.3 * u };
}
