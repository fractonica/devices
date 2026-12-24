// The Fractonica clock: what is on the screen while nothing else is, and a part of a widget. Three faces (design screen-s1
// D4), all of them the iOS app's: `instrument`, its NOW (the drawing is the hub page's own: packages/dashboard
// state/hub-instrument.ts and hub-earth.ts); `reading`, the reading alone, as large as it fits; `earth-phase`, the
// mirrored Earth with the moment between, as at the top of a story. Every word and number is the core's. Drawn again when
// the core says something changes, never on a poll. No Earth time but in Earth mode.

import { paintEarths } from '@fractonica/dashboard/earth';
import { createFace, type FaceReading, type Mark, type Square } from '@fractonica/dashboard/instrument';
import { theme } from '@fractonica/dashboard/tokens';
import { type Core, readHelion, readNow } from '@fractonica/time/browser';

import { caps, el } from './dom.ts';

/** The first is the usual one. */
export const FACES = ['instrument', 'reading', 'earth-phase'] as const;
export type FaceName = (typeof FACES)[number];
export const isFace = (s: string): s is FaceName => (FACES as readonly string[]).includes(s);

const escape = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** Numerals bone, unit letters ash. */
const letters = (text: string): (HTMLElement | string)[] => (text.match(/[α-ω#]+|[^α-ω#]+/g) ?? []).map((r) => (/[α-ω#]/.test(r) ? el('span', { class: 'u' }, r) : r));

export interface Clock {
  readonly el: HTMLElement;
  /** Shown or not: a clock nobody sees draws nothing. */
  run(on: boolean): void;
  face(name: FaceName): void;
  earth(on: boolean): void;
  /** Its place has another size. */
  fit(): void;
}

/** The room a face needs, in em: across and down, held upright or lying. */
const ROOM: Readonly<Record<FaceName, { tall: [number, number]; wide: [number, number] }>> = {
  instrument: { tall: [28.5, 41], wide: [55, 34] },
  reading: { tall: [24, 26], wide: [38, 19] },
  'earth-phase': { tall: [22, 46], wide: [54, 17] },
};
/** With the two countdowns under it, where the place is tall enough for them. */
const NEXT = 7;

export function createClock(core: Core, first: FaceName = 'instrument'): Clock {
  const { frc } = core;
  const drawn = createFace(core);
  const ring = el('div', { class: 'clock-ring' });
  const svg = el('div', {});
  const square = (s: Square) => el('canvas', { width: 1, height: 1, style: `left:${s.left}%;top:${s.top}%;width:${s.width}%` });
  const whole = square(drawn.geometry.earth);
  const pair = drawn.geometry.pair.map(square);
  ring.append(svg, whole, ...pair);
  const discs = [0, 1].map(() => el('canvas', { class: 'clock-disc', width: 1, height: 1 }));
  const text = el('div', { class: 'clock-text' });
  const root = el('div', { class: 'clock', role: 'img' });
  const place = el('div', { class: 'clock-place' }, root);

  let face: FaceName = first;
  let on = false;
  let earth = false;
  let next = true;
  let inst: ReturnType<typeof setTimeout> | undefined;
  let words: ReturnType<typeof setTimeout> | undefined;

  function lay(): void {
    root.dataset.face = face;
    root.replaceChildren(...(face === 'instrument' ? [ring, text] : face === 'reading' ? [text] : [discs[0]!, text, discs[1]!]));
  }

  function fit(): void {
    const w = place.clientWidth;
    const h = place.clientHeight;
    if (!w || !h) {
      return;
    }
    const { tall, wide } = ROOM[face];
    const lying = w / h > 1.25;
    next = face === 'reading' || (face === 'instrument' && (lying || h / w > (tall[1] + NEXT) / tall[0] - 0.12));
    const [across, down] = lying ? wide : [tall[0], tall[1] + (next && face === 'instrument' ? NEXT : 0)];
    root.toggleAttribute('data-wide', lying);
    root.style.fontSize = `${Math.max(4, Math.min((w * 0.97) / across, (h * 0.97) / down))}px`;
  }

  // ---- the instrument, and the Earths of any face ----

  function draw(): void {
    clearTimeout(inst);
    if (!on || face === 'reading') {
      return;
    }
    const r = drawn.read(frc.now());
    if (face === 'instrument') {
      svg.innerHTML = picture(r);
      paintEarths(core, r.flavon, [whole]);
      paintEarths(core, r.flavon, pair);
    } else {
      paintEarths(core, r.flavon, discs);
    }
    root.setAttribute('aria-label', r.label);
    const wake = drawn.next(r);
    if (wake !== null) {
      inst = setTimeout(draw, Math.min(60_000, Math.max(16, Number(wake - frc.now()) / 1000 + 1)));
    }
  }

  function picture(r: FaceReading): string {
    const { glow } = theme();
    const mark = (m: Mark): string => {
      const more = `class="${m.cls}" stroke-width="${m.w}"${m.o === undefined ? '' : ` opacity="${m.o}"`}${m.glow ? ' filter="url(#glow)"' : ''}`;
      return m.d === undefined ? `<circle ${more} cx="${m.cx}" cy="${m.cy}" r="${m.r}"/>` : `<path ${more} d="${m.d}"/>`;
    };
    const title = drawn.title(r);
    const line = (cls: string, l: { text: string; y: number; size: number }) => `<text class="${cls}" y="${l.y}" font-size="${l.size}">${escape(l.text)}</text>`;
    return `<svg viewBox="${drawn.geometry.box.join(' ')}" aria-hidden="true"><defs><filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur in="SourceGraphic" stdDeviation="${glow.sigmaPhone}" result="b"/><feComponentTransfer in="b" result="s"><feFuncA type="linear" slope="${glow.arc}"/></feComponentTransfer><feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>${drawn.marks(r, theme()).map(mark).join('')}${title ? line('name', title.name) + line('meaning', title.meaning) : ''}</svg>`;
  }

  // ---- the words ----

  function read(): void {
    clearTimeout(words);
    if (!on) {
      return;
    }
    const r = readNow(core, { earth });
    const helion = readHelion(core, frc.now());
    const major = r.majors[r.majors.length - 1];
    const line = (terms: string[], fine: string[] = []) => el('p', { class: 'clock-reading' }, ...letters(terms.join(' ')), fine.length ? el('span', { class: 'clock-fine' }, ` ${fine.join(' ')}`) : null);
    const named = [el('p', { class: 'clock-name' }, helion?.name ?? ''), el('p', { class: 'clock-meaning' }, caps(helion?.meaning ?? ''))];
    const civil = el('p', { class: 'clock-earth' }, r.earth ? r.earth.line : '');
    const date = el('p', { class: 'clock-words' }, major ? caps(`${major.name} · ${major.quarter}`) : '');
    const parts =
      face === 'earth-phase'
        ? [...named, line(r.terms.slice(3, 5)), line(r.terms.slice(5)), civil]
        : [...(face === 'reading' ? named : []), date, line(r.terms.slice(4, 7), r.terms.slice(7)), civil, next ? countdowns(r) : null];
    text.replaceChildren(...parts.filter((x): x is HTMLElement => x !== null));
    if (face === 'reading') {
      root.setAttribute('aria-label', `The present: ${helion ? `${helion.name}, ` : ''}${r.terms.slice(4).join(' ')}`);
    }
    const ms = r.next_change_us === null ? 1000 : Number(BigInt(r.next_change_us) - frc.now()) / 1000;
    words = setTimeout(read, Math.min(60_000, Math.max(16, ms + 1)));
  }

  function countdowns(r: ReturnType<typeof readNow>): HTMLElement {
    const beads = (count: number, lit: number) => {
      const box = el('div', {});
      box.innerHTML = `<svg viewBox="0 -4 ${count * 7} 8" aria-hidden="true">${Array.from({ length: count }, (_, j) => `<circle class="bead${j <= lit ? ' on' : ''}" cx="${3.5 + j * 7}" r="1.8" stroke-width="0.8"/>`).join('')}</svg>`;
      return box.firstElementChild as unknown as HTMLElement;
    };
    return el(
      'div',
      { class: 'clock-next' },
      ...r.countdowns.map((c) =>
        c.next
          ? el(
              'div',
              {},
              beads(c.siblings, c.local),
              el('p', { class: 'clock-words' }, el('span', {}, c.symbol), caps(` ${c.next.quarter} in`)),
              el('p', { class: 'clock-span' }, ...letters(c.next.span)),
              c.next.earth ? el('p', { class: 'clock-earth' }, c.next.earth.when) : null,
            )
          : null,
      ),
    );
  }

  const all = () => {
    if (on) {
      fit();
      read();
      draw();
    }
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && all());
  lay();
  return {
    el: place,
    run(now) {
      if (now !== on) {
        on = now;
        clearTimeout(inst);
        clearTimeout(words);
        all();
      }
    },
    face(name) {
      if (name !== face) {
        face = name;
        lay();
        all();
      }
    },
    earth(now) {
      earth = now;
      all();
    },
    fit: all,
  };
}
