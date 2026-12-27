// Slide Show (designs device-apps-d1 §5, d2, d3): a photo for each moment of its period, from the start each phase of the
// Nuclide, 308 in all. They lie on the hub's machine; all of them are fetched and kept on the device, the running one first and then those that come next, and shown
// from there alone, so the hub may be away.

import { markAt, markCount, marksOf, PHASE_BLINKS, type SlidePhoto } from '@fractonica/protocol/device-apps';

import { el } from '../dom.ts';
import type { App, AppHost } from './app.ts';
import { eachHelion, layers, moments, nothing } from './moment.ts';

/** Photos fetched at a time. */
const AT_ONCE = 2;
/** The hub was away, or had no such photo: asked again after this. */
const AGAIN_MS = 30_000;
const LIST = 'list';

export function slideShow(host: AppHost): App {
  const { core, keep } = host;
  const time = moments(core);
  const stage = layers(host.el);
  let on = false;
  let over = false;
  /** In a Mixer: it says when. */
  let told = false;
  const period = () => marksOf(host.set.period);
  /** The photo that is due, from 0. */
  const due = () => markAt(period(), time.now()).n;

  // ---- on the screen ----

  /** The photos taken out of the store: the one that is due, and the next. */
  const ready = new Map<string, Promise<HTMLImageElement | null>>();
  /** Those that cannot be shown: broken, or of a kind this browser does not know. */
  const broken = new Set<string>();
  let photos = new Map<number, string>();
  let have = new Set<string>();
  let shown: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function take(key: string): Promise<HTMLImageElement | null> {
    if (broken.has(key)) {
      return Promise.resolve(null);
    }
    let p = ready.get(key);
    if (!p) {
      p = (async () => {
        const file = await keep.get(key);
        if (!file) {
          return null;
        }
        const url = URL.createObjectURL(new Blob([file.bytes], { type: file.type }));
        const img = el('img', { class: 'full', alt: '', draggable: 'false' });
        try {
          await new Promise<void>((ok, no) => {
            img.onload = () => ok();
            img.onerror = () => no(new Error('no picture'));
            img.src = url;
          });
          await img.decode?.().catch(() => undefined);
          return img;
        } catch {
          broken.add(key);
          URL.revokeObjectURL(url);
          host.news();
          return null;
        }
      })();
      ready.set(key, p);
      void p.then((img) => {
        if (!img && ready.get(key) === p) {
          ready.delete(key); // not here yet: looked for again when it is
        }
      });
    }
    return p;
  }
  /** Those and the one on the screen are held, no more: a phone has little room for pictures. */
  function hold(keys: readonly (string | undefined)[]): void {
    for (const [key, p] of ready) {
      if (!keys.includes(key) && key !== shown) {
        ready.delete(key);
        void p.then((img) => img && URL.revokeObjectURL(img.src));
      }
    }
  }

  let turn = 0;
  async function draw(): Promise<void> {
    clearTimeout(timer);
    if (!on || over) {
      return;
    }
    const mine = ++turn;
    const { n, to } = markAt(period(), time.now());
    // A Mixer begins anew with each phase and says so itself: before that nothing changes under its hands.
    if (!told || to % PHASE_BLINKS) {
      timer = setTimeout(() => (told ? news() : void draw()), time.until(time.begins(to)));
    }
    const [key, next] = [photos.get(n + 1), photos.get(((n + 1) % markCount(period())) + 1)];
    if (next) {
      void take(next); // ready before it is due
    }
    const img = key ? await take(key) : null;
    if (mine !== turn || !on) {
      return;
    }
    host.el.dataset.photo = img ? String(n + 1) : '';
    if (!img) {
      shown = null;
      stage.put(nothing(!photos.size ? 'No photos yet' : key && !broken.has(key) ? 'The photo is on its way' : `There is no photo ${n + 1}`), 0);
    } else {
      shown = key!;
      img.style.objectFit = host.set.fit === 'fill' ? 'cover' : 'contain';
      const box = img.parentElement ?? el('div', { class: 'piece slide' }, img);
      stage.put(box, time.ms(host.set.fade ?? ''));
    }
    hold([key, next]);
  }
  const seen = () => document.visibilityState === 'visible' && !told && void draw();
  document.addEventListener('visibilitychange', seen);

  // ---- on the device ----

  let again: ReturnType<typeof setTimeout> | undefined;
  let syncing: AbortController | null = null;
  let full = false;

  function said(): void {
    const n = [...photos.values()].filter((k) => have.has(k)).length;
    const note = !photos.size ? 'no photos on the hub' : full ? 'no more room on this device' : broken.size ? `${broken.size} cannot be shown here` : '';
    host.report({ have: n, of: photos.size, ...(note ? { note } : {}) });
  }
  function read(list: unknown): void {
    photos = new Map(((list as { photos?: SlidePhoto[] })?.photos ?? []).map((p) => [p.n, p.key]));
  }
  const news = () => {
    host.news();
    void draw();
  };

  /** The photos there are, those missing here fetched, those there are no more dropped. */
  async function sync(): Promise<void> {
    syncing?.abort();
    clearTimeout(again);
    const run = (syncing = new AbortController());
    const live = () => !over && syncing === run;
    try {
      const r = await host.hub('/photos', { signal: run.signal });
      if (!r.ok) {
        throw new Error(`the hub answered ${r.status}`);
      }
      const list = await r.text();
      if (!live()) {
        return;
      }
      read(JSON.parse(list));
      await keep.put(LIST, { type: 'application/json', bytes: new TextEncoder().encode(list).buffer });
      const wanted = new Set(photos.values());
      for (const key of await keep.keys()) {
        if (key === LIST) {
          continue;
        }
        if (wanted.has(key)) {
          have.add(key);
        } else {
          have.delete(key);
          await keep.drop(key);
        }
      }
      full = false;
      news();
      said();
      let failed = 0;
      /** The next one to fetch: the one that is due, then as they come. */
      const tried = new Set<string>();
      const missing = (): string | null => {
        const [n, of] = [due(), markCount(period())];
        for (let k = 0; k < of; k++) {
          const key = photos.get(((n + k) % of) + 1);
          if (key && !have.has(key) && !tried.has(key)) {
            tried.add(key);
            return key;
          }
        }
        return null;
      };
      const worker = async (): Promise<void> => {
        for (let key = missing(); key && live() && !full; key = missing()) {
          const p = await host.hub(`/photos/${key}`, { signal: run.signal });
          if (!p.ok) {
            failed++; // this one the hub cannot give; the others it may
            await p.arrayBuffer().catch(() => undefined);
            continue;
          }
          const file = { type: p.headers.get('Content-Type') ?? 'image/jpeg', bytes: await p.arrayBuffer() };
          if (!live()) {
            return;
          }
          if (!(await keep.put(key, file))) {
            full = true;
            break;
          }
          have.add(key);
          said();
          if (key === photos.get(due() + 1)) {
            news();
          }
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      if (live()) {
        said();
        if (failed) {
          again = setTimeout(() => void sync(), AGAIN_MS * 10);
        }
      }
    } catch {
      if (live()) {
        run.abort(); // the other worker too
        again = setTimeout(() => void sync(), AGAIN_MS);
      }
    }
  }

  let stop: (() => void) | undefined;
  void (async () => {
    const list = await keep.get(LIST).catch(() => null);
    if (list && !photos.size && !over) {
      read(JSON.parse(new TextDecoder().decode(list.bytes)));
      have = new Set((await keep.keys()).filter((k) => k !== LIST));
      news();
    }
    if (!over) {
      void sync();
      stop = eachHelion(core, () => void sync());
    }
  })();

  return {
    launch() {
      on = true;
      return draw();
    },
    turn() {
      told = true;
      void draw();
    },
    has() {
      const key = photos.get(due() + 1);
      return key !== undefined && have.has(key) && !broken.has(key);
    },
    close() {
      on = false;
      turn++;
      clearTimeout(timer);
    },
    shutdown() {
      over = true;
      on = false;
      turn++;
      clearTimeout(timer);
      clearTimeout(again);
      stop?.();
      syncing?.abort();
      document.removeEventListener('visibilitychange', seen);
      shown = null;
      hold([]);
    },
    resize() {
      void draw();
    },
    changed() {
      void draw();
      void sync();
    },
  };
}
