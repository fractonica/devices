// The page as the screen of an app (spec 13 §13.13; the app: ../ios). The app is the device: it has the hub's link, and
// hands on what its screen is to show. The page has a key of its own, which opens what that screen shows and nothing else.
// What is said between the two is a contract: a field or a word may be added, none changed.

import { hostTimers, type InstrumentPort, Refused, screen, type Show } from '@fractonica/node';
import { APP_PROTOCOL_V } from '@fractonica/sdk/wire';

import { MODULES } from './apps/index.ts';
import { createApps } from './apps/runtime.ts';
import { theCore } from './core.ts';
import { el, storage } from './dom.ts';
import { createDrawing } from './drawing.ts';
import { canLend } from './media.ts';
import { SoundOut } from './sound.ts';
import { createStage } from './stage.ts';
import { whatRuns } from './what-runs.ts';
import { createLayer } from './widget/layer.ts';
import { appRecorder, browserRecorder, type Said } from './widget/record.ts';

/** The words of the page's side of the contract; `v` of `ready`. */
const VERSION = 1;
/** The values of a board are asked for this often while they are shown. */
const VALUES_MS = 1000;
/** The app waits a little for close(), and then lets the page go. */
const TOLD_MS = 3000;

type How = 'up' | 'unsupported' | 'busy' | 'failed' | 'not_found' | 'invalid_args';
const HOWS: readonly string[] = ['unsupported', 'busy', 'failed', 'not_found', 'invalid_args'];

export interface AppScreen {
  show(a: Record<string, unknown>): Promise<{ how: How }>;
  earth(on: boolean): void;
  /** Done once the hub knows of it, where an app of the page was closed; or could not be told. */
  close(): Promise<void>;
  bare(on: boolean): void;
  recording(id: number, state: string): void;
  voice(id: number, said: Said): void;
}

type Post = { postMessage(m: unknown): void };
const app = (window as unknown as { webkit?: { messageHandlers?: { fractonica?: Post } } }).webkit?.messageHandlers?.fractonica;
const post = (t: string, more: Record<string, unknown> = {}): void => app?.postMessage({ t, ...more });

export function begin(key: string): void {
  const root = document.documentElement;
  root.dataset.app = '';
  const runs = whatRuns(navigator.userAgent, navigator.maxTouchPoints);

  // ---- the hub, with the page's key ----

  let refused = false;
  async function talk(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${key}`);
    const r = await fetch(path, { ...init, headers });
    if (r.status === 401 && !refused) {
      refused = true;
      post('key'); // the app has a new one for us, and loads the page anew
    }
    return r;
  }

  // ---- what is shown ----

  const sound = new SoundOut(hostTimers, () => {
    root.toggleAttribute('data-sound', sound.on);
    stage.sound();
  });
  // Commands that draw are the app's own business (a phone has none); the stage wants the place for them all the same.
  const drawing = createDrawing(() => undefined);
  const apps = createApps({
    modules: MODULES,
    core: theCore(),
    screen: () => scr,
    fetch: (path, init) => talk(path, init),
    store: storage(),
  });
  const stage = createStage({
    core: theCore(),
    drawing,
    apps,
    sound,
    loud: () => 1, // the phone's own keys set how loud it is
    onWhat: (what) => (root.dataset.shows = what),
    onEnd: () => void scr.rest(),
  });
  root.dataset.shows = 'clock';

  // ---- a recording with the app's microphone ----

  const voices = appRecorder((id, what) => post('voice', { id, do: what }));

  const layer = createLayer({
    core: theCore(),
    recorder: () => (app ? voices.recorder : browserRecorder(() => sound.running)),
    phone: runs.sleeps,
    camera: canLend() && !runs.sleeps && !app,
    loud: () => 1,
    gone: (n) => scr.widgetGone(n),
  });

  let polling: ReturnType<typeof setInterval> | undefined;
  /** A board's values: the app's link does not tell the page, so it asks. */
  function values(s: Show): void {
    clearInterval(polling);
    if (s.what !== 'view' || s.by !== 'values') {
      return;
    }
    const ask = () =>
      void talk(`/v1/node/shown/${s.id}`)
        .then(async (r) => {
          const now = r.ok ? ((await r.json()) as { now?: Parameters<typeof stage.values>[0] }).now : undefined;
          if (now && stage.what === 'view') {
            stage.values(now);
          }
        })
        .catch(() => undefined);
    polling = setInterval(ask, VALUES_MS);
    ask();
  }

  const scr = screen({
    width: () => innerWidth,
    height: () => innerHeight,
    remember: storage(),
    async show(s) {
      await stage.show(s);
      values(s);
    },
    left: (app) => apps.left(app),
    widget: (n, port) => layer.show(n, port),
  });
  let told = '';
  const tell = (): void => {
    const { what, name } = scr.shown;
    const now = JSON.stringify({ what, words: name });
    if (now !== told) {
      told = now;
      post('showing', { what, words: name });
    }
  };
  const port: InstrumentPort = {
    name: 'screen',
    port: 1,
    event: () => undefined,
    changed: tell,
    stream: () => {
      throw new Refused('unsupported');
    },
    play: () => Promise.reject(new Refused('unsupported')),
    fetch: talk,
    socket(path, hello) {
      const s = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${path}`);
      s.binaryType = 'arraybuffer';
      s.addEventListener('open', () => s.send(JSON.stringify({ v: APP_PROTOCOL_V, ...hello, token: key })));
      return s;
    },
    url: (path) => new URL(path, location.origin).href,
    now: () => performance.now(),
    after(ms, fn) {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  };

  // ---- the page ----

  const place = document.getElementById('root')!;
  place.append(stage.el, layer.el);
  scr.attach!(port);
  sound.start(); // a web view lets a page sound without a press, when its app says so
  const free = () => stage.what === 'clock' || stage.what === 'text';
  let finger: number | null = null;
  const press = (down: boolean) => {
    stage.el.toggleAttribute('data-pressed', down);
    post('press', { down });
  };
  stage.el.addEventListener('pointerdown', (e) => {
    if (finger === null && free() && layer.n === 0) {
      finger = e.pointerId;
      stage.el.setPointerCapture(e.pointerId);
      press(true);
    }
  });
  const lifted = (e: PointerEvent) => {
    if (e.pointerId === finger) {
      finger = null;
      press(false);
    }
  };
  stage.el.addEventListener('pointerup', lifted);
  stage.el.addEventListener('pointercancel', lifted);
  stage.el.addEventListener('contextmenu', (e) => e.preventDefault());
  addEventListener('pointerup', () => sound.start(), true);
  addEventListener('resize', () => {
    stage.resize();
    layer.resize();
  });

  const door: AppScreen = {
    async show(a) {
      // Numbers may come as text from an app, and what it does not know of is left out.
      const n = (v: unknown) => Number(v ?? 0) || 0;
      try {
        await scr.command!('show', { what: a.what, text: String(a.text ?? ''), emoji: String(a.emoji ?? ''), show_id: n(a.show_id), for_ms: n(a.for_ms), ...(a.color === undefined || a.color === null ? {} : { color: n(a.color) }) });
        return { how: 'up' };
      } catch (e) {
        const how = e instanceof Refused ? e.status : 'failed';
        return { how: (HOWS.includes(how) ? how : 'failed') as How };
      }
    },
    earth(on) {
      stage.earth(on);
      layer.earth(on);
    },
    async close() {
      layer.close();
      await scr.put({ what: 'clock' });
      await Promise.race([apps.told(), new Promise((r) => setTimeout(r, TOLD_MS))]);
    },
    bare: (on) => root.toggleAttribute('data-bare', on),
    recording: (id, state) => voices.tell(Number(id), String(state)),
    voice: (id, said) => voices.give(Number(id), said),
  };
  Object.assign(window, { fractonicaScreen: door });
  post('ready', { v: VERSION });
  tell();
  apps.begin();
  scr.link!(true); // what it showed before it was loaded anew
}
