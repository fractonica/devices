// fr.touch on a node: one finger on a screen, in that screen's pixels, with the gestures a board's touch panel has
// (fr_core TouchService: a long press at 600 ms, a swipe from 24 pixels on, else a tap).

import { type Instrument, type InstrumentPort, Refused } from '../instrument.ts';

const LONG_MS = 600;
const SWIPE_PX = 24;

export interface TouchOptions {
  width: number | (() => number);
  height: number | (() => number);
  /** The port of the screen it lies on (instance order, from 1); 0: none. */
  display?: number;
}

export interface Touch extends Instrument {
  readonly pressed: boolean;
  down(x: number, y: number): void;
  move(x: number, y: number): void;
  up(): void;
}

export function touch(o: TouchOptions): Touch {
  const size = (v: number | (() => number)) => Math.max(1, Math.round(typeof v === 'function' ? v() : v));
  const clamp = (v: number, max: number) => Math.min(max - 1, Math.max(0, Math.round(v)));
  let port: InstrumentPort | null = null;
  let pressed = false;
  let from = { x: 0, y: 0 };
  let last = { x: 0, y: 0 };
  let long: (() => void) | null = null;
  let told = false;

  const self: Touch = {
    cap: 'fr.touch',
    get traits() {
      return { width: size(o.width), height: size(o.height), display: o.display ?? 0 };
    },
    properties: () => ({ pressed }),
    attach(p) {
      port = p;
    },
    get pressed() {
      return pressed;
    },
    down(x, y) {
      if (pressed || !port) {
        return;
      }
      pressed = true;
      told = false;
      from = last = { x: clamp(x, size(o.width)), y: clamp(y, size(o.height)) };
      port.event('down', from);
      port.changed('pressed', true);
      long = port.after(LONG_MS, () => {
        if (pressed && Math.max(Math.abs(last.x - from.x), Math.abs(last.y - from.y)) < SWIPE_PX) {
          told = true;
          port!.event('gesture', { kind: 'long_press' });
        }
      });
    },
    move(x, y) {
      if (pressed) {
        last = { x: clamp(x, size(o.width)), y: clamp(y, size(o.height)) };
      }
    },
    up() {
      if (!pressed || !port) {
        return;
      }
      pressed = false;
      long?.();
      port.event('up', last);
      port.changed('pressed', false);
      if (told) {
        return;
      }
      const dx = last.x - from.x;
      const dy = last.y - from.y;
      const kind = Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_PX ? 'tap' : Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'swipe_right' : 'swipe_left') : dy > 0 ? 'swipe_down' : 'swipe_up';
      port.event('gesture', { kind });
    },
    command(name, args) {
      if (name !== 'inject') {
        throw new Refused('unsupported');
      }
      if (pressed) {
        throw new Refused('busy');
      }
      const x = Number(args.x);
      const y = Number(args.y);
      if (x >= size(o.width) || y >= size(o.height)) {
        throw new Refused('invalid_args');
      }
      self.down(x, y);
      const by = { swipe_up: [0, -60], swipe_down: [0, 60], swipe_left: [-60, 0], swipe_right: [60, 0] }[String(args.gesture)];
      if (by) {
        self.move(x + by[0]!, y + by[1]!);
      }
      port!.after(args.gesture === 'long_press' ? LONG_MS + 50 : 50, () => self.up());
    },
  };
  return self;
}
