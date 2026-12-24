// The browser's camera as JPEG pictures for the hub (packages/node camera.ts): the camera plays in a film nobody sees,
// and each picture is drawn from it.

import type { CameraFrame, CameraRun, Timers } from '@fractonica/node';

import { el } from './dom.ts';
import Jpeg from './jpeg.worker.ts?worker';

/** The browser is looked at this often for a new picture. */
const LOOK_MS = 5;
/** Never more often than this, whatever the camera says of itself. */
const EVERY_MS = 1000 / 30;
/** No new picture for this long: the camera gives none any more. */
const DEAD_MS = 5000;

/** The size a picture of `w` × `h` is sent in: as large as asked for (which may be turned), never larger than it is. */
export function fit(w: number, h: number, want: { width: number; height: number }): { width: number; height: number } {
  const [long, short] = [Math.max(want.width, want.height), Math.min(want.width, want.height)];
  const by = Math.min(1, long / Math.max(w, h), short / Math.min(w, h));
  // Even numbers: whoever makes a film of the pictures needs them.
  return { width: Math.max(2, Math.round((w * by) / 2) * 2), height: Math.max(2, Math.round((h * by) / 2) * 2) };
}

/** A board counts quality 4 (best) to 63; a browser 1 to 0. */
export const jpegQuality = (q: number): number => Math.max(0.3, Math.min(0.95, 1 - q / 70));

interface Maker {
  make(film: HTMLVideoElement, width: number, height: number, quality: number): Promise<Uint8Array | null>;
  close(): void;
}

/** Who makes the JPEGs: a worker where the browser can draw in one, else the page. */
function maker(): Maker {
  let worker: Worker | null = null;
  if (typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function') {
    try {
      worker = new Jpeg();
    } catch {
      // the page does it
    }
  }
  let given: ((jpeg: Uint8Array | null) => void) | null = null;
  const give = (jpeg: Uint8Array | null) => {
    given?.(jpeg);
    given = null;
  };
  worker?.addEventListener('message', (e: MessageEvent<ArrayBuffer | null>) => give(e.data && new Uint8Array(e.data)));
  const canvas = document.createElement('canvas');
  const page = async (film: HTMLVideoElement, width: number, height: number, quality: number) => {
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d', { alpha: false })!.drawImage(film, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
    return blob && new Uint8Array(await blob.arrayBuffer());
  };
  return {
    async make(film, width, height, quality) {
      if (worker) {
        const image = await createImageBitmap(film);
        const made = new Promise<Uint8Array | null>((r) => (given = r));
        worker?.postMessage({ image, width, height, quality }, [image]);
        const jpeg = await made;
        if (jpeg || !worker) {
          return jpeg;
        }
        worker.terminate(); // it cannot draw there after all
        worker = null;
      }
      return page(film, width, height, quality);
    },
    close() {
      worker?.terminate();
      worker = null;
      give(null);
    },
  };
}

export async function look(stream: MediaStream, run: CameraRun, timers: Timers): Promise<{ take(): Promise<CameraFrame | null>; close(): void }> {
  const film = el('video', { class: 'heard', playsinline: true, muted: true, 'aria-hidden': 'true', tabindex: '-1', disableremoteplayback: true });
  film.muted = true;
  film.srcObject = stream;
  document.body.append(film); // Safari plays none that is on no page
  const jpeg = maker();
  const [track] = stream.getVideoTracks();
  const quality = jpegQuality(run.quality);
  /**
   * How many pictures the camera has given: the film's own count, which goes on in a page nobody sees; where a browser
   * has none, its word at each one it draws. Where it says neither, a picture is taken as often as the camera makes them.
   */
  let drawn = 0;
  const count = () => film.getVideoPlaybackQuality?.().totalVideoFrames || drawn;
  const told = () => {
    drawn++;
    film.requestVideoFrameCallback(told);
  };
  if (typeof film.requestVideoFrameCallback === 'function') {
    film.requestVideoFrameCallback(told);
  }
  let had = 0;
  let last = -EVERY_MS;
  const every = Math.max(EVERY_MS, 1000 / (track?.getSettings().frameRate || 30)) - LOOK_MS;
  const fresh = () => film.videoWidth > 0 && timers.now() - last >= every && (count() !== had || count() === 0 || (count() === drawn && document.hidden));
  const close = () => {
    film.srcObject = null;
    film.remove();
    jpeg.close();
    stream.getTracks().forEach((t) => t.stop());
  };
  try {
    await film.play();
  } catch (e) {
    close();
    throw e;
  }
  const pause = () =>
    new Promise<void>((r) => {
      timers.set(r, LOOK_MS);
    });
  return {
    async take() {
      const from = timers.now();
      while (!fresh()) {
        if (run.signal.aborted || track?.readyState !== 'live' || timers.now() - from > DEAD_MS) {
          return null;
        }
        await pause();
      }
      had = count();
      last = timers.now();
      const { width, height } = fit(film.videoWidth, film.videoHeight, run);
      const made = await jpeg.make(film, width, height, quality);
      return made && { jpeg: made, width, height };
    },
    close,
  };
}
