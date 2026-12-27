// Clock (design device-apps-d2 C1): the faces of the standby mode, those that are chosen, one after another.

import { blinksIn } from '@fractonica/protocol/device-apps';

import type { App, AppHost, Turn } from './app.ts';
import { createFaces, type Face, FACE_ORDER } from './faces.ts';
import { moments } from './moment.ts';

export function clockApp(host: AppHost): App {
  const { frc } = host.core;
  const time = moments(host.core);
  const faces = createFaces(host.core);
  host.el.append(faces.el);
  let on = false;
  let turn: Turn | null = null;
  let shown: Face | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fading: ReturnType<typeof setTimeout> | undefined;

  function due(): { face: Face; until: bigint | null } {
    const chosen = (host.set.faces ?? '').split(',').filter((f): f is Face => (FACE_ORDER as readonly string[]).includes(f));
    const all = chosen.length ? chosen : FACE_ORDER;
    if (turn) {
      return { face: all[turn.turn % all.length]!, until: null };
    }
    const m = time.at(frc.now());
    const long = Math.max(1, blinksIn(host.set.change ?? '') || time.blinks);
    // Counted in the whole Nuclide: a time longer than a phase goes over its end.
    const now = m.slot * time.blinks + m.blink;
    const n = Math.floor(now / long);
    return { face: all[(n + m.nuclide) % all.length]!, until: time.when({ ...m, helion: 0, phase: 0 }, Math.min((n + 1) * long, 308 * time.blinks)) };
  }
  function put(face: Face): void {
    clearTimeout(fading);
    shown = face;
    host.el.dataset.face = face;
    faces.show(face);
    faces.el.style.opacity = '1';
  }
  function draw(): void {
    clearTimeout(timer);
    if (!on) {
      return;
    }
    const { face, until } = due();
    if (!turn) {
      timer = setTimeout(draw, time.until(until));
    }
    const half = time.ms(host.set.fade ?? '') / 2;
    if (shown === null || shown === face || !half) {
      return put(face);
    }
    // One goes, then the other comes: they are drawn in one place.
    faces.el.style.transition = `opacity ${half}ms linear`;
    faces.el.style.opacity = '0';
    clearTimeout(fading);
    fading = setTimeout(() => put(due().face), half);
  }
  const seen = () => document.visibilityState === 'visible' && !turn && draw();
  document.addEventListener('visibilitychange', seen);

  const close = () => {
    on = false;
    shown = null;
    clearTimeout(timer);
    clearTimeout(fading);
    faces.hide();
  };
  return {
    launch() {
      on = true;
      draw();
    },
    turn(t) {
      turn = t;
      draw();
    },
    close,
    shutdown() {
      close();
      document.removeEventListener('visibilitychange', seen);
    },
    resize: () => on && faces.resize(),
    earth: (is) => faces.earth(is),
    changed: draw,
  };
}
