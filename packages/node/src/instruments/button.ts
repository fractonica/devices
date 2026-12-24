// fr.button on a node: something that is pressed and let go. What a press means is worked out as a board does
// (fr_core ButtonService): `down` and `up` at once, `click` when no other press followed in time, `long_press` while it
// is still held, which then is no click.

import { type Instrument, type InstrumentPort, Refused } from '../instrument.ts';

export interface ButtonOptions {
  /** After this much holding it is a long press; 0: there is none. */
  longPressMs?: number;
  /** How many presses make one click event (`count`), at most; 1: a click is told at once. */
  multiPressMax?: number;
  multiPressGapMs?: number;
}

export interface Button extends Instrument {
  readonly pressed: boolean;
  press(): void;
  release(): void;
  /** Pressed and let go. */
  click(): void;
  /** Lets go without a click: the finger slid away, the system took the touch. */
  cancel(): void;
}

export function button(o: ButtonOptions = {}): Button {
  const longMs = o.longPressMs ?? 600;
  const max = Math.min(5, Math.max(1, o.multiPressMax ?? 2));
  const gapMs = o.multiPressGapMs ?? 250;
  let port: InstrumentPort | null = null;
  let pressed = false;
  let at = 0;
  let count = 0;
  /** This press is no click: it was long, or it was cancelled, or a test holds it. */
  let mute = false;
  let long: (() => void) | null = null;
  let gap: (() => void) | null = null;

  const held = () => Math.max(0, Math.round(port!.now() - at));
  const flush = () => {
    gap?.();
    gap = null;
    if (count) {
      port!.event('click', { count });
      count = 0;
    }
  };

  const self: Button = {
    cap: 'fr.button',
    traits: { long_press: longMs > 0, multi_press_max: max },
    properties: () => ({ pressed }),
    attach(p) {
      port = p;
    },
    get pressed() {
      return pressed;
    },
    press() {
      if (pressed || !port) {
        return;
      }
      pressed = true;
      mute = false;
      at = port.now();
      gap?.(); // a press in time goes on with the clicks before it
      gap = null;
      port.event('down');
      port.changed('pressed', true);
      if (longMs > 0) {
        long = port.after(longMs, () => {
          if (pressed && !mute) {
            mute = true;
            flush();
            port!.event('long_press', { held_ms: held() });
          }
        });
      }
    },
    release() {
      if (!pressed || !port) {
        return;
      }
      pressed = false;
      long?.();
      port.event('up', { held_ms: held() });
      port.changed('pressed', false);
      if (mute) {
        count = 0;
        return;
      }
      count++;
      if (count >= max) {
        flush();
      } else {
        gap = port.after(gapMs, flush);
      }
    },
    click() {
      self.press();
      self.release();
    },
    cancel() {
      mute = true;
      self.release();
    },
    command(name, args) {
      if (name !== 'inject') {
        throw new Refused('unsupported');
      }
      switch (args.gesture) {
        case 'press':
          self.press();
          mute = true;
          return;
        case 'release':
          self.release();
          return;
        case 'long_press':
          self.press();
          port!.after(Math.max(longMs, 1) + 20, () => self.release());
          return;
        case 'double_click':
          self.click();
          self.click();
          return;
        default:
          self.click();
      }
    },
  };
  return self;
}
