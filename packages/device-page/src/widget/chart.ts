// Charts of a widget (design screen-s1 D5): lines, columns and dots in an SVG, bars and parts as rows of words. Up to four
// series, their colours in one fixed order (design/hub-tokens.ts SERIES), named in a legend as soon as there are two. The
// value under a finger is said exactly; whoever hears the page instead has the numbers as a table. One axis up, always.

import { caps, el } from '../dom.ts';
import { type Axis, axis, fmt } from './scale.ts';

export interface ChartPart {
  chart: 'lines' | 'columns' | 'bars' | 'dots' | 'parts';
  name?: string;
  across?: (string | number)[];
  series?: { name: string; values?: (number | null)[]; points?: [number, number][] }[];
  values?: (number | null)[];
  unit?: string;
  min?: number;
  max?: number;
  caption?: string;
}
export interface Drawn {
  el: HTMLElement;
  /** Its place has another width. */
  resize?(): void;
}
interface Series {
  name: string;
  values: (number | null)[];
  points: [number, number][];
}

const NS = 'http://www.w3.org/2000/svg';
function svg(tag: string, props: Record<string, string | number>, ...children: (SVGElement | string)[]): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(props)) {
    e.setAttribute(k, String(v));
  }
  e.append(...children);
  return e;
}
const word = (x: string | number | undefined): string => (typeof x === 'number' ? fmt(x) : (x ?? ''));
const mark = (i: number): HTMLElement => el('span', { class: `wg-mark s${i + 1}` });

export function chart(p: ChartPart): Drawn {
  const all: Series[] = (p.series ?? [{ name: p.name ?? '', values: p.values! }]).map((s) => ({ name: s.name, values: s.values ?? [], points: (s as { points?: [number, number][] }).points ?? [] }));
  const unit = p.unit ? ` ${p.unit}` : '';
  const name = p.name || p.unit ? el('p', { class: 'wg-chart-name' }, p.name ? el('b', {}, `${caps(p.name)}${p.unit ? ',' : ''}`) : null, p.unit ? el('span', {}, p.unit) : null) : null;
  const legend = all.length > 1 ? el('ul', { class: 'wg-legend' }, ...all.map((s, i) => el('li', {}, mark(i), s.name))) : null;
  const drawn = p.chart === 'bars' || p.chart === 'parts' ? rows(p, all) : plot(p, all, unit);
  return {
    el: el('figure', { class: 'wg-chart' }, name, legend, drawn.el, p.caption ? el('figcaption', {}, p.caption) : null),
    ...(drawn.resize ? { resize: drawn.resize } : {}),
  };
}

// ---- rows: a name, a length, its value ----

function rows(p: ChartPart, all: Series[]): Drawn {
  const values = all.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const whole = p.chart === 'parts' ? values.reduce((a, b) => a + b, 0) : 0;
  const lo = whole ? 0 : (p.min ?? Math.min(0, ...values));
  const hi = whole || (p.max ?? Math.max(0, ...values)) || 1;
  const at = (v: number) => (Math.min(Math.max(v, lo), hi) - lo) / (hi - lo || 1);
  const zero = at(Math.min(Math.max(0, lo), hi));
  const words = (v: number | null) => (v === null ? '–' : `${fmt(v)}${whole ? `  ·  ${share(v)}` : ''}`);
  const share = (v: number) => (whole ? `${fmt(Math.round((v / whole) * 1000) / 10)} %` : '');
  // One width for all of them, so that every length is measured on the same track.
  const room = Math.max(...all.flatMap((s) => s.values).map((v) => words(v).length));
  return {
    el: el(
      'div',
      { class: 'wg-rows', role: 'table', 'aria-label': p.name },
      ...all[0]!.values.map((_, i) =>
        el(
          'div',
          { role: 'row' },
          el('span', { class: 'wg-row-name', role: 'cell' }, word(p.across?.[i])),
          el(
            'span',
            { class: 'wg-row-bars', role: 'cell' },
            ...all.map((s, k) => {
              const v = s.values[i] ?? null;
              const from = v === null ? zero : Math.min(zero, at(v));
              const to = v === null ? zero : Math.max(zero, at(v));
              return el(
                'span',
                { class: 'wg-bar', 'aria-label': `${all.length > 1 ? `${s.name}: ` : ''}${words(v)}` },
                el('span', { class: `wg-track${whole ? ' whole' : ''}` }, el('span', { class: `wg-fill s${k + 1}${v !== null && v < 0 ? ' under' : ''}`, style: `left:${from * 100}%;width:${(to - from) * 100}%` })),
                el('span', { class: 'wg-bar-value', style: `width:${room}ch` }, words(v)),
              );
            }),
          ),
        ),
      ),
    ),
  };
}

// ---- a plot: an axis up, something across ----

function plot(p: ChartPart, all: Series[], unit: string): Drawn {
  const dots = p.chart === 'dots';
  const count = all[0]!.values.length;
  const ups = all.flatMap((s) => (dots ? s.points.map(([, y]) => y) : s.values.filter((v): v is number => v !== null)));
  const up = axis(ups, { zero: p.chart === 'columns', ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}) });
  const over: Axis | null = dots ? axis(all.flatMap((s) => s.points.map(([x]) => x)), { want: 5 }) : null;
  const tip = el('div', { class: 'wg-tip', hidden: true });
  const place = el('div', { class: 'wg-plot', tabindex: '0', role: 'group', 'aria-label': `${p.name ?? 'A chart'}: ${all.map((s) => s.name).filter(Boolean).join(', ')}` }, tip);
  const table = unseen(p, all);

  /** Where the last drawing put things: the middle of each place across, or each dot. */
  let spots: { x: number; y: number; k: number; i: number }[] = [];
  let bottom = 0;
  let top = 0;
  let chosen = -1;
  let aim: SVGElement | null = null;

  function draw(): void {
    const w = place.clientWidth;
    if (!w) {
      return;
    }
    const size = Number.parseFloat(getComputedStyle(place).fontSize) || 13;
    const h = Math.round(Math.min(Math.max(w * 0.5, 150), innerHeight * 0.45, 420));
    const left = Math.ceil(Math.max(...up.ticks.map((t) => fmt(t).length)) * size * 0.58) + 10;
    const right = w - 8;
    top = Math.round(size * (p.chart === 'columns' ? 1.6 : 0.8));
    bottom = h - Math.round(size * 1.9);
    const y = (v: number) => bottom - ((Math.min(Math.max(v, up.lo), up.hi) - up.lo) / (up.hi - up.lo)) * (bottom - top);
    const parts: SVGElement[] = [];
    for (const t of up.ticks) {
      parts.push(svg('line', { class: t === 0 ? 'wg-zero' : 'wg-grid', x1: left, x2: right, y1: y(t), y2: y(t) }));
      parts.push(svg('text', { class: 'wg-tick', x: left - 8, y: y(t), dy: '0.35em', 'text-anchor': 'end' }, fmt(t)));
    }
    aim = svg('line', { class: 'wg-aim', y1: top, y2: bottom, visibility: 'hidden' });
    if (!dots) {
      parts.push(aim); // it lies under the marks
    }
    spots = [];
    const under = (x: number, words: string, anchor = 'middle') => parts.push(svg('text', { class: 'wg-tick', x, y: bottom + size * 1.45, 'text-anchor': anchor }, words));

    if (over) {
      const x = (v: number) => left + ((v - over.lo) / (over.hi - over.lo)) * (right - left);
      over.ticks.forEach((t, i) => under(x(t), fmt(t), i === 0 ? 'start' : i === over.ticks.length - 1 ? 'end' : 'middle'));
      all.forEach((s, k) =>
        s.points.forEach(([a, b], i) => {
          parts.push(svg('circle', { class: `wg-dot s${k + 1}`, cx: x(a), cy: y(b), r: 5 }));
          spots.push({ x: x(a), y: y(b), k, i });
        }),
      );
    } else {
      const band = (right - left) / count;
      // Lines go from edge to edge, columns stand in the middle of their places.
      const x = (i: number) => (p.chart === 'lines' && count > 1 ? left + 5 + ((right - left - 10) * i) / (count - 1) : left + band * (i + 0.5));
      for (let i = 0; i < count; i++) {
        spots.push({ x: x(i), y: 0, k: 0, i });
      }
      if (p.across) {
        const widest = Math.max(...p.across.map((a) => word(a).length)) * size * 0.58 + size;
        const every = Math.max(1, Math.ceil(widest / (p.chart === 'lines' && count > 1 ? (right - left - 10) / (count - 1) : band)));
        for (let i = 0; i < count; i += every) {
          const edge = p.chart === 'lines' && count > 1 ? (i === 0 ? 'start' : i === count - 1 ? 'end' : 'middle') : 'middle';
          under(edge === 'start' ? left : edge === 'end' ? right : x(i), word(p.across[i]), edge);
        }
      }
      if (p.chart === 'lines') {
        all.forEach((s, k) => {
          let d = '';
          s.values.forEach((v, i) => {
            if (v !== null) {
              d += `${i > 0 && s.values[i - 1] !== null ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
            }
          });
          parts.push(svg('path', { class: `wg-line s${k + 1}`, d }));
          s.values.forEach((v, i) => {
            const alone = (s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null;
            if (v !== null && (count <= 12 || alone || i === count - 1)) {
              parts.push(svg('circle', { class: `wg-dot s${k + 1}`, cx: x(i), cy: y(v), r: 4 }));
            }
          });
        });
      } else {
        const group = Math.min(band * 0.74, all.length * 34);
        const wide = Math.max(1, (group - 2 * (all.length - 1)) / all.length);
        const base = y(Math.min(Math.max(0, up.lo), up.hi));
        all.forEach((s, k) =>
          s.values.forEach((v, i) => {
            if (v === null) {
              return;
            }
            const from = x(i) - group / 2 + k * (wide + 2);
            parts.push(svg('path', { class: `wg-column s${k + 1}`, d: column(from, wide, base, y(v)) }));
            if (all.length === 1 && band > fmt(v).length * size * 0.6 + 4 && count <= 12) {
              parts.push(svg('text', { class: 'wg-tick said', x: x(i), y: v < 0 ? y(v) + size * 1.1 : y(v) - size * 0.45, 'text-anchor': 'middle' }, fmt(v)));
            }
          }),
        );
      }
    }
    const pic = svg('svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' }, ...parts);
    place.querySelector('svg')?.remove();
    place.prepend(pic);
    choose(-1);
  }

  /** Says the values at one place across, or of one dot. */
  function choose(i: number): void {
    chosen = i;
    const s = spots[i];
    tip.hidden = !s;
    aim?.setAttribute('visibility', s && !dots ? 'visible' : 'hidden');
    if (!s) {
      return;
    }
    aim?.setAttribute('x1', String(s.x));
    aim?.setAttribute('x2', String(s.x));
    if (dots) {
      const [a, b] = all[s.k]!.points[s.i]!;
      tip.replaceChildren(el('p', {}, all.length > 1 ? mark(s.k) : null, all.length > 1 ? `${all[s.k]!.name} ` : '', el('b', {}, `${fmt(a)}, ${fmt(b)}${unit}`)));
    } else {
      const head = word(p.across?.[s.i]);
      tip.replaceChildren(
        ...(head ? [el('p', { class: 'wg-tip-head' }, head)] : []),
        ...all.map((x, k) => {
          const v = x.values[s.i] ?? null;
          return el('p', {}, all.length > 1 ? mark(k) : null, all.length > 1 ? `${x.name} ` : '', el('b', {}, v === null ? '–' : `${fmt(v)}${unit}`));
        }),
      );
    }
    const w = tip.offsetWidth;
    const beside = s.x + 12 + w > place.clientWidth ? s.x - 12 - w : s.x + 12;
    tip.style.left = `${Math.max(0, beside)}px`;
    tip.style.top = `${dots ? Math.max(0, s.y - tip.offsetHeight - 10) : top}px`;
  }
  const near = (e: PointerEvent) => {
    const box = place.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    let best = -1;
    let least = dots ? 40 : Infinity;
    spots.forEach((s, i) => {
      const d = dots ? Math.hypot(s.x - x, s.y - y) : Math.abs(s.x - x);
      if (d < least) {
        least = d;
        best = i;
      }
    });
    if (best !== chosen) {
      choose(best);
    }
  };
  place.addEventListener('pointerdown', near);
  place.addEventListener('pointermove', near);
  place.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && choose(-1));
  place.addEventListener('blur', () => choose(-1));
  place.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      choose(Math.min(spots.length - 1, Math.max(0, chosen + (e.key === 'ArrowRight' ? 1 : -1))));
    }
  });
  return { el: el('div', {}, place, table), resize: draw };
}

/** From the base line to its value, the far end rounded. */
function column(x: number, w: number, base: number, end: number): string {
  const r = Math.min(4, w / 2, Math.abs(base - end));
  const s = end < base ? 1 : -1;
  return `M${x} ${base}V${end + s * r}Q${x} ${end} ${x + r} ${end}H${x + w - r}Q${x + w} ${end} ${x + w} ${end + s * r}V${base}Z`;
}

/** The numbers as a table, for who hears the page. */
function unseen(p: ChartPart, all: Series[]): HTMLElement {
  const cell = (tag: 'td' | 'th', x: string) => el(tag, {}, x);
  const body =
    p.chart === 'dots'
      ? all.flatMap((s) => s.points.map(([a, b]) => el('tr', {}, cell('th', s.name), cell('td', fmt(a)), cell('td', fmt(b)))))
      : [el('tr', {}, cell('th', ''), ...all.map((s) => cell('th', s.name))), ...all[0]!.values.map((_, i) => el('tr', {}, cell('th', word(p.across?.[i] ?? i + 1)), ...all.map((s) => cell('td', s.values[i] === null ? '–' : fmt(s.values[i]!)))))];
  return el('div', { class: 'wg-unseen' }, el('table', {}, el('tbody', {}, ...body)));
}
