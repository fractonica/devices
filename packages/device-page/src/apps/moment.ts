// Where a moment stands in the Nuclide, for apps that show what belongs to it (design device-apps-d2). Reckoned from the
// moment alone, so every device shows the same at the same time and one that starts late is right at once.
//
// The Nuclide has 77 Helions, a Helion four phases that begin at its start, peak, node and valley, each a quarter of it:
// 308 phases. In a phase the Blinks are counted; it has 14 625 of them.

import { blinksIn, NUCLIDE_HELIONS, PHASE_BLINKS } from '@fractonica/protocol/device-apps';
import { type Core, Unit } from '@fractonica/time/browser';

import { el } from '../dom.ts';

export interface Moment {
  /** Which Nuclide, counted from the first. */
  nuclide: number;
  /** The Helion of the Nuclide, 0..76. */
  helion: number;
  /** 0 from the start, 1 from the peak, 2 from the node, 3 from the valley. */
  phase: number;
  /** The phase of the Nuclide, 0..307. */
  slot: number;
  /** The Blink of the phase. */
  blink: number;
}

const PHASES = 4;
const HELION_BLINKS = PHASES * PHASE_BLINKS;
/** Longer than a timer can be. */
const FAR_MS = 2 ** 30;

export function moments({ frc, cat }: Core) {
  const level = frc.unitLevel(Unit.BLINK)!;
  const long = cat.cycleAt(frc.now(), level);
  const blinkMs = long.start !== null && long.end !== null ? Number(long.end - long.start) / 1000 : 300;
  return {
    /** The Blinks of a phase. */
    blinks: PHASE_BLINKS,
    at(t: bigint): Moment {
      const now = Number(cat.cycleAt(t, level).cycle);
      const h = Math.floor(now / HELION_BLINKS);
      const inHelion = now - h * HELION_BLINKS;
      const phase = Math.floor(inHelion / PHASE_BLINKS);
      const helion = h % NUCLIDE_HELIONS;
      return { nuclide: Math.floor(h / NUCLIDE_HELIONS), helion, phase, slot: helion * PHASES + phase, blink: inHelion - phase * PHASE_BLINKS };
    },
    /** The Blinks from the first of all, as marks are reckoned (protocol device-apps-marks.ts). */
    now: (): number => Number(cat.cycleAt(frc.now(), level).cycle),
    /** When one of those begins; null past what the core knows. */
    begins(blink: number): bigint | null {
      try {
        return cat.cycleByIndex(level, BigInt(blink)).start;
      } catch {
        return null;
      }
    },
    /** When a Blink of a moment's phase begins; null past what the core knows. */
    when(m: Moment, blink: number): bigint | null {
      const first = ((m.nuclide * NUCLIDE_HELIONS + m.helion) * PHASES + m.phase) * PHASE_BLINKS;
      try {
        return cat.cycleByIndex(level, BigInt(first + blink)).start;
      } catch {
        return null;
      }
    },
    /** A time as it is set, in milliseconds. */
    ms: (span: string): number => Math.round(blinksIn(span) * blinkMs),
    /** Milliseconds until a moment, as a timer takes them: just after it. */
    until: (t: bigint | null): number => (t === null ? FAR_MS : Math.min(FAR_MS, Math.max(16, Number(t - frc.now()) / 1000 + 1))),
  };
}
export type Moments = ReturnType<typeof moments>;

/** Calls something at each Helion's end: files on the hub may be others by then. Answers how it is stopped. */
export function eachHelion(core: Core, f: () => void): () => void {
  const m = moments(core);
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    const now = m.at(core.frc.now());
    timer = setTimeout(
      () => {
        f();
        next();
      },
      m.until(m.when({ ...now, phase: 0 }, HELION_BLINKS)) + 1000,
    );
  };
  next();
  return () => clearTimeout(timer);
}

/** Puts one thing in the place of another, the one fading into the other. */
export function layers(host: HTMLElement) {
  let top: HTMLElement | null = null;
  const leaving = new Map<HTMLElement, () => void>();
  return {
    get top() {
      return top;
    },
    /** `next` null: nothing. `gone` is called once `next` has left the screen again. */
    put(next: HTMLElement | null, ms: number, gone?: () => void): void {
      const old = top;
      if (next === old) {
        return;
      }
      leaving.get(next!)?.(); // it was on its way out: that ends now
      top = next;
      if (next) {
        next.style.transition = 'none';
        next.style.opacity = old && ms ? '0' : '1';
        host.append(next);
        void next.offsetWidth; // so that it begins from there
        next.style.transition = `opacity ${ms}ms linear`;
        next.style.opacity = '1';
        ends.set(next, gone);
      }
      if (old) {
        old.style.transition = `opacity ${ms}ms linear`;
        old.style.opacity = '0';
        const out = () => {
          clearTimeout(t);
          leaving.delete(old);
          old.remove();
          ends.get(old)?.();
        };
        const t = setTimeout(out, ms);
        leaving.set(old, out);
      }
    },
  };
}
const ends = new WeakMap<HTMLElement, (() => void) | undefined>();

/** Why there is nothing to see. */
export const nothing = (why: string): HTMLElement => el('div', { class: 'piece app-nothing' }, el('p', { class: 'words' }, why));
