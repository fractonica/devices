// The screen stays on while the page is in front. A browser has a word for it (wakeLock), but only for a page it calls
// secure: the hub's https one (design web-device-w1 §2). On the http one a film of nothing plays: no browser turns the
// screen off during a film. It needs a press first, as sound does.

import { el } from './dom.ts';

export interface Awake {
  /** Called from a press, and again whenever the page is seen again. */
  keep(): void;
}

export function createAwake(): Awake {
  let film: HTMLVideoElement | null = null;
  let lock: WakeLockSentinel | null = null;

  function play(): void {
    if (!film) {
      film = el('video', { class: 'still', playsinline: true, loop: true, src: `${import.meta.env.BASE_URL}still.mp4`, 'aria-hidden': 'true', tabindex: '-1', disableremoteplayback: true });
      document.body.append(film);
    }
    void film.play().catch(() => undefined);
  }

  return {
    keep() {
      if (!('wakeLock' in navigator)) {
        play();
      } else if (!lock || lock.released) {
        navigator.wakeLock.request('screen').then(
          (l) => (lock = l),
          () => play(), // a browser in power saving says no
        );
      }
    },
  };
}
