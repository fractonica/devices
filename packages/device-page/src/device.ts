// The page: a browser that is a device of the hub it was loaded from (design web-device-w1). Paired with a code once, it
// is a screen (`screen`), a button (`button`: the whole screen), a touch panel (`touch`) and a speaker (`speaker`), and
// shows the Fractonica clock until something is sent to it. Over the hub's https it also has a camera and a microphone
// (media.ts), which the person here switches on. The device itself is @fractonica/node; here is what it is made of in a
// browser.

import { button, createNode, HubRefusal, type InstrumentPort, type NodeState, parsePairLink, screen, speaker, touch } from '@fractonica/node';

import { MODULES } from './apps/index.ts';
import { createApps } from './apps/runtime.ts';
import { createAwake } from './awake.ts';
import { theCore } from './core.ts';
import { caps, el, storage } from './dom.ts';
import { createDrawing } from './drawing.ts';
import { fingerprint, installSteps } from './install.ts';
import { canLend, createMedia, NAMES, type Which, whyNot as whyNoMedia } from './media.ts';
import { SoundOut } from './sound.ts';
import { createStage } from './stage.ts';
import { workerTimers } from './ticker.ts';
import { type Https, hubInfo, secureAddresses, trusted } from './way.ts';
import { secureHost, whatRuns } from './what-runs.ts';
import { createLayer } from './widget/layer.ts';
import { browserRecorder } from './widget/record.ts';

/** The hub is away for longer than this before the page says so: a restart is shorter. */
const AWAY_MS = 4000;
/** A new size is told when it has held for this long (a window being dragged). */
const SIZE_MS = 1000;
/** The name in the corner goes when something is shown, this long after the last touch. */
const CORNER_MS = 4000;
/** The line that says the camera is live stays at least this long: one photo is over in a moment. */
const LIVE_MS = 2000;

const store = storage();
const runs = whatRuns(navigator.userAgent, navigator.maxTouchPoints);
const timers = workerTimers();
const awake = createAwake();
interface Settings {
  volume: number;
  earth: boolean;
  /** The switches of the camera and the microphone. */
  on: Partial<Record<Which, boolean>>;
  /** This device went on at the hub's secure page, there; this address has it no more. */
  moved?: string;
  /** Somebody chose to stay at the plain address: the page does not leave it by itself. */
  plain?: boolean;
  /** What the hub said last of its secure side: where else it is, for when this address does not answer. */
  https?: Https;
}
const settings = ((): Settings => {
  const usual: Settings = { volume: 60, earth: false, on: {} };
  try {
    return { ...usual, ...(JSON.parse(store.getItem('fractonica.page') ?? '{}') as object) };
  } catch {
    return usual;
  }
})();
const save = () => store.setItem('fractonica.page', JSON.stringify(settings));
const secure = location.protocol === 'https:';

// ---- what the device is made of ----

const sound = new SoundOut(timers, () => {
  document.documentElement.toggleAttribute('data-sound', sound.on);
  stage.sound();
  media.settle();
});
const drawing = createDrawing((id, kind, value) => scr.ui(id, kind, value));
/** The way to the hub that the screen has (its port), once it is a device's. */
let ask: InstrumentPort['fetch'] = () => Promise.reject(new Error('no hub yet'));
const apps = createApps({
  modules: MODULES,
  core: theCore(),
  screen: () => scr,
  fetch: (path, init) => ask(path, init),
  store: store,
});
const stage = createStage({
  core: theCore(),
  drawing,
  apps,
  sound,
  loud: () => (settings.volume / 100) ** 2,
  onWhat: (what) => {
    document.documentElement.dataset.shows = what;
    corner();
  },
  onEnd: () => void scr.rest(),
});
const veil = el('div', { class: 'veil' });
/** What asks something lies over whatever is shown, and that is there again once it was answered. */
const layer = createLayer({
  core: theCore(),
  recorder: () => browserRecorder(() => sound.running),
  phone: runs.sleeps,
  camera: canLend() && !runs.sleeps,
  loud: () => (settings.volume / 100) ** 2,
  gone: (n) => scr.widgetGone(n),
});

const scr = screen({
  width: () => innerWidth,
  height: () => innerHeight,
  touch: true,
  remember: store,
  show: (s) => stage.show(s),
  left: (app) => apps.left(app),
  draw: async (command, args) => {
    await stage.show({ what: 'drawing' });
    return drawing.command(command, args);
  },
  brightness: (level) => (veil.style.opacity = String(1 - Math.max(8, level) / 255)),
  values: (v) => stage.values(v),
  widget: (n, port) => layer.show(n, port),
});
{
  // The apps go to the hub the way the screen does, with the device's token and to the address that answers.
  const attach = scr.attach!;
  scr.attach = (port) => {
    ask = port.fetch;
    attach(port);
  };
}
const btn = button();
const tch = touch({ width: () => innerWidth, height: () => innerHeight, display: 1 });
const spk = speaker({
  volume: settings.volume,
  open: (rate) => sound.open(rate),
  onVolume: (v) => {
    settings.volume = v;
    save();
    stage.sound();
  },
});

const media = createMedia({
  mobile: runs.sleeps,
  timers,
  audio: () => sound.running,
  on: settings.on,
  save,
  changed: () => lively(),
});

const node = createNode({
  // Each of them proved to be this hub: its certificate is for these names and no other.
  hub: () => [...new Set([location.origin, ...(secure && settings.https ? secureAddresses(location.hostname, settings.https, runs) : [])])],
  name: runs.name,
  platform: runs.platform,
  storage: store,
  timers,
  // The order is the ports' and stays: a flow or a binding made for one of them names it.
  instruments: { screen: scr, button: btn, touch: tch, speaker: spk, ...media.instruments },
  onState: (s) => said(s),
  onAlias: (alias) => named(alias),
  onIdentify: (ms) => identify(ms),
});

// ---- the page around it ----

const name = el('span', { class: 'corner-name' });
const word = el('span', { class: 'corner-word' });
const cornerButton = el('button', { type: 'button', class: 'corner', 'aria-label': 'This device', onclick: () => (panel.hidden ? openPanel() : closePanel()) }, el('span', { class: 'bead' }), name, word);
const start = el('button', { type: 'button', class: 'plate start', onclick: () => undefined }, caps('Start'), el('small', {}, 'sound, and a screen that stays on')); // any press starts it: `pressed` below
const panel = el('section', { class: 'sheet panel', hidden: true, 'aria-label': 'This device' });
const notice = el('section', { class: 'sheet notice', hidden: true, role: 'status' });
const who = el('div', { class: 'who', hidden: true });
const liveWords = el('span', {});
const liveStop = el('button', { type: 'button', class: 'plate', onclick: () => media.stop() }, caps('Stop'));
const live = el('section', { class: 'live', hidden: true, role: 'status' }, el('span', { class: 'live-mark' }), liveWords, liveStop);
document.getElementById('root')!.append(stage.el, cornerButton, start, layer.el, veil, panel, notice, live, who);
document.documentElement.dataset.shows = 'clock';

let cornerTimer: ReturnType<typeof setTimeout> | undefined;
function corner(): void {
  clearTimeout(cornerTimer);
  document.documentElement.removeAttribute('data-quiet');
  cornerTimer = setTimeout(() => document.documentElement.toggleAttribute('data-quiet', stage.what !== 'clock'), CORNER_MS);
}

function named(alias: string): void {
  name.textContent = alias;
  document.title = alias;
}

// ---- what is live ----

let liveSince = 0;
let liveTimer: ReturnType<typeof setTimeout> | undefined;
/** While the hub sees or hears through this device, the page says so, whatever it shows. */
function lively(): void {
  clearTimeout(liveTimer);
  const now = media.live();
  if (now.length) {
    if (live.hidden) {
      liveSince = Date.now();
    }
    const [one, ...more] = now.map((w) => NAMES[w]);
    liveWords.textContent = caps(`${[one, ...more.map((x) => x.toLowerCase())].join(' and ')} live`);
    live.hidden = false;
    document.documentElement.dataset.live = '';
  } else if (!live.hidden) {
    const left = liveSince + LIVE_MS - Date.now();
    if (left > 0) {
      liveTimer = setTimeout(lively, left);
    } else {
      live.hidden = true;
      delete document.documentElement.dataset.live;
    }
  }
  liveStop.hidden = now.length === 0;
}

let away: ReturnType<typeof setTimeout> | undefined;
/** It was a device at least once since the page was loaded. */
let met = false;
/** The hub is asked what apps should run here; anew once this is its device again. */
let asks = false;
/** Loaded from the plain page's way to the camera and the microphone: the person came for the switches. */
let arriving = false;
function said(s: NodeState): void {
  clearTimeout(away);
  const root = document.documentElement;
  root.dataset.node = s.is;
  word.textContent = '';
  if (s.is === 'refused' || s.is === 'unpaired') {
    asks = false;
  }
  if (s.is === 'waiting' || s.is === 'connecting') {
    away = setTimeout(() => {
      word.textContent = caps('the hub is away');
      root.dataset.node = 'away';
      // A page the browser kept is one it trusts: then the hub is only away.
      if (runs.ios && secure && !met && !navigator.serviceWorker?.controller) {
        distrusted();
      }
    }, AWAY_MS);
  }
  if (s.is === 'online') {
    if (!asks) {
      asks = true;
      apps.begin();
    }
    met = true;
    notice.hidden = true;
    if (secure) {
      void learn();
    }
    if (settings.moved) {
      delete settings.moved; // the code was never used there: it stays here
      save();
    }
    if (arriving) {
      arriving = false;
      openPanel();
    }
  } else if (s.is === 'elsewhere') {
    tell('Open somewhere else', 'This device is open in another window, and that one has the hub now.', el('button', { type: 'button', class: 'plate', onclick: () => node.start() }, caps('Use here')));
  } else if ((s.is === 'refused' || s.is === 'unpaired') && settings.moved) {
    movedAway(settings.moved);
  } else if (s.is === 'refused') {
    const why = s.why ? `${s.why[0]!.toUpperCase()}${s.why.slice(1)}.` : undefined;
    if (node.hub === location.origin) {
      pairForm(why);
    } else {
      // This page is the copy the browser kept, its own address is gone, and it may be too old for the hub by now.
      goOn(node.hub).catch(() => pairForm(why));
    }
  } else if (s.is === 'unpaired') {
    pairForm();
  }
}

function tell(title: string, words: string, ...more: (HTMLElement | null)[]): void {
  closePanel();
  notice.replaceChildren(el('h1', {}, caps(title)), el('p', {}, words), ...more.filter((x): x is HTMLElement => x !== null));
  notice.hidden = false;
}

// ---- pairing ----

const whyNot = (e: unknown): string =>
  e instanceof HubRefusal
    ? e.status === 429
      ? 'Too many wrong codes. Wait a minute, then try again.'
      : e.status === 400 || e.status === 401 || e.status === 403 || e.status === 404 || e.status === 410
        ? 'The hub does not know this code. It works once, and not for long: make a new one.'
        : `${e.message}.`
    : 'The hub did not answer. Is this device on the same Wi-Fi?';

function pairForm(problem?: string, first: { code?: string; name?: string } = {}): void {
  const code = el('input', { name: 'code', required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX', maxlength: 64, value: first.code });
  const called = el('input', { name: 'name', required: true, autocomplete: 'off', maxlength: 60, value: first.name ?? runs.name });
  const go = el('button', { type: 'submit', class: 'plate' }, caps('Pair'));
  const bad = el('p', { class: 'bad', role: 'alert' }, problem ?? '');
  const form = el(
    'form',
    {
      onsubmit: (e: Event) => {
        e.preventDefault();
        go.disabled = true;
        pair(code.value, called.value.trim() || runs.name)
          .catch((x: unknown) => (bad.textContent = whyNot(x)))
          .finally(() => (go.disabled = false));
      },
    },
    el('label', {}, el('span', {}, caps('Code')), code),
    el('label', {}, el('span', {}, caps('Name')), called),
    bad,
    go,
  );
  tell('Pair this device', 'On the hub’s page: Devices, Pair, A browser. Type the code it shows.', form);
}

async function pair(code: string, as?: string): Promise<void> {
  await node.pair(code, as);
  notice.hidden = true;
  node.start();
}

// ---- the hub's secure page ----

/** What the hub says of its secure side, kept for the day this address does not answer. */
async function learn(): Promise<void> {
  const { https } = await hubInfo(node.hub).catch(() => ({ https: null }));
  if (https && JSON.stringify(https) !== JSON.stringify(settings.https)) {
    settings.https = https;
    save();
  }
}

/** The secure address this device trusts and should be at, if there is one. */
async function better(): Promise<string | null> {
  const { https, id } = await hubInfo().catch(() => ({ https: null, id: '' }));
  return https ? trusted(secureAddresses(location.hostname, https, runs, settings.moved && new URL(settings.moved).origin), id) : null;
}

/** On at another address of the hub, as the same device. `link`: a pairing link nobody used yet; `look`: its switches are what the person came for. */
async function goOn(to: string, { link, look, back = false }: { link?: { code: string; name?: string; id?: string } | null; look?: boolean; back?: boolean } = {}): Promise<void> {
  let code = link?.code;
  let id = link?.id;
  if (node.deviceId) {
    id = node.deviceId;
    try {
      ({ code } = await node.move());
    } catch (e) {
      if (!(e instanceof HubRefusal)) {
        throw e;
      }
      // it is a device there already, and not here
    }
  }
  settings.moved = `${to}/device`;
  save();
  const called = link?.name ?? node.alias;
  const hash = code ? `#${new URLSearchParams({ code, ...(id ? { id } : {}), ...(called ? { name: called } : {}), ...(look ? { look: '1' } : {}) }).toString()}` : '';
  if (back) {
    location.href = settings.moved + hash; // from the browser's warning a person may want to come back
  } else {
    location.replace(settings.moved + hash);
  }
}

/** The way to the camera and the microphone from the plain page: what a person has to do once, on this kind of device. */
async function openSecure(): Promise<void> {
  const title = el('h1', { class: 'words-title' }, caps('Camera and microphone'));
  const close = el('button', { type: 'button', class: 'plate quiet', onclick: closePanel }, caps('Close'));
  const bad = el('p', { class: 'bad', role: 'alert' });
  let https: Https | null = null;
  try {
    ({ https } = await hubInfo());
  } catch {
    panel.replaceChildren(title, el('p', {}, 'The hub does not answer now. Try again when it is back.'), close);
    return;
  }
  if (!https) {
    panel.replaceChildren(title, el('p', {}, 'A browser lends them only to a secure page, and this hub has none now. On its computer, “fr hub status” says why.'), close);
    return;
  }
  const { port, names } = https;
  const way = (words: string, quiet = false) => {
    const go = el('button', { type: 'button', class: quiet ? 'plate quiet' : 'plate' }, caps(words));
    go.addEventListener('click', () => {
      go.disabled = true;
      bad.textContent = '';
      delete settings.plain;
      better()
        .then((to) => goOn(to ?? `https://${secureHost(location.hostname, names, runs)}:${port}`, { look: true, back: true }))
        .catch(() => {
          go.disabled = false;
          bad.textContent = 'The hub did not answer. Try again.';
        });
    });
    return go;
  };
  panel.replaceChildren(
    title,
    el('p', {}, `A browser lends them only to a secure page. The hub has one, with a certificate it made itself: installed once, this ${runs.name} opens the page without a warning.`),
    installSteps(runs, way('Open the secure page')),
    ...(runs.ios ? [] : [el('p', {}, 'It works without the certificate too. The browser then warns you, and you go on past the warning’s details.'), way('Go on without it', true)]),
    ...fingerprint(runs, https.fingerprint),
    bad,
    close,
  );
}

const again = () => el('button', { type: 'button', class: 'plate', onclick: () => location.reload() }, caps('Load this page again'));

/** On the secure page of a browser that was let past its warning. */
function openTrust(): void {
  panel.replaceChildren(
    el('h1', { class: 'words-title' }, caps('No more warnings')),
    el('p', {}, `Install the hub’s certificate once. This ${runs.name} then opens this page without a warning, and also while the hub is away or has another address.`),
    installSteps(runs, again()),
    ...fingerprint(runs, settings.https?.fingerprint),
    el('button', { type: 'button', class: 'plate quiet', onclick: closePanel }, caps('Close')),
  );
}

/** An iPhone shows a page it was told to trust once, and still refuses its connections: only the certificate helps. */
function distrusted(): void {
  tell('Not trusted yet', `This ${runs.name} opened the page, but does not trust the hub’s certificate yet.`, installSteps(runs, again()));
}

/**
 * Whether the browser keeps this page (sw.ts), so that it opens when the hub's address leads nowhere. It does so only for
 * an address it trusts: one it was let past a warning for it refuses.
 */
let keeps: boolean | null = null;
if (secure && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: '/device', updateViaCache: 'none' }).then(
    () => (keeps = true),
    () => (keeps = false),
  );
}

function movedAway(to: string): void {
  tell(
    'On its secure page',
    'This device goes on at the hub’s secure address. Keep that one.',
    el('button', { type: 'button', class: 'plate', onclick: () => (location.href = to) }, caps('Open it')),
    el(
      'button',
      {
        type: 'button',
        class: 'plate quiet',
        onclick: () => {
          delete settings.moved;
          settings.plain = true;
          save();
          pairForm();
        },
      },
      caps('Pair here anew'),
    ),
  );
}

// ---- its own few settings ----

/** A switch for each camera and the microphone; or, on the http page, the way to have them. */
function lend(): (HTMLElement | null)[] {
  if (!media.all.length) {
    return [
      secure
        ? el('p', {}, 'This browser lends a page no camera and no microphone.')
        : el('button', { type: 'button', class: 'plate quiet', onclick: () => void openSecure() }, caps('Camera and microphone')),
    ];
  }
  const bad = el('p', { class: 'bad', role: 'alert' });
  return [
    ...media.all.map((w) => {
      const state = el('span', {});
      const b = el('button', { type: 'button', class: 'plate quiet switch' }, el('span', {}, caps(NAMES[w])), state);
      const draw = () => {
        b.setAttribute('aria-pressed', String(media.isOn(w)));
        state.textContent = caps(media.isOn(w) ? 'On' : 'Off');
      };
      b.addEventListener('click', () => {
        b.disabled = true;
        bad.textContent = '';
        media
          .set(w, !media.isOn(w))
          .catch((e: unknown) => (bad.textContent = whyNoMedia(w, e)))
          .finally(() => {
            b.disabled = false;
            draw();
          });
      });
      draw();
      return b;
    }),
    bad,
    el('p', { class: 'small' }, 'What is on, the hub may start whenever it likes. This page says so while it runs.'),
  ];
}

function openPanel(): void {
  const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  const doc = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
  const full = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  const can = root.requestFullscreen !== undefined || root.webkitRequestFullscreen !== undefined;
  let sure = false;
  const forget = el('button', { type: 'button', class: 'plate quiet' }, caps('Forget this hub'));
  forget.addEventListener('click', () => {
    if (!sure) {
      sure = true;
      forget.textContent = caps('Forget it: press again');
      return;
    }
    closePanel();
    layer.off();
    void scr.put({ what: 'clock' });
    apps.forget();
    node.leave().catch(() => undefined); // the hub was away: forgotten here all the same
  });
  const earth = el('button', { type: 'button', class: 'plate quiet', 'aria-pressed': String(settings.earth) }, caps('Earth time'));
  earth.addEventListener('click', () => {
    settings.earth = !settings.earth;
    save();
    earth.setAttribute('aria-pressed', String(settings.earth));
    stage.earth(settings.earth);
    layer.earth(settings.earth);
  });
  const parts: (HTMLElement | null)[] = [
    el('h1', {}, node.alias ?? ''),
    el('p', {}, node.state.is === 'online' ? `A device of the hub at ${new URL(node.hub).host}.` : `The hub at ${location.host} is away. This page tries again by itself.`),
    can
      ? el(
          'button',
          {
            type: 'button',
            class: 'plate quiet',
            onclick: () => {
              if (full) {
                (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc);
              } else {
                (root.requestFullscreen ?? root.webkitRequestFullscreen)?.call(root);
              }
              closePanel();
            },
          },
          caps(full ? 'Leave full screen' : 'Full screen'),
        )
      : null,
    ...lend(),
    keeps === false ? el('button', { type: 'button', class: 'plate quiet', onclick: openTrust }, caps('No more warnings')) : null,
    earth,
    forget,
    el('button', { type: 'button', class: 'plate', onclick: closePanel }, caps('Close')),
  ];
  panel.replaceChildren(...parts.filter((x): x is HTMLElement => x !== null));
  panel.hidden = false;
}
function closePanel(): void {
  panel.hidden = true;
}

let whoTimer: ReturnType<typeof setTimeout> | undefined;
function identify(ms: number): void {
  who.textContent = node.alias;
  who.hidden = false;
  clearTimeout(whoTimer);
  whoTimer = setTimeout(() => (who.hidden = true), Math.max(1000, ms));
}

// ---- fingers and keys ----

/** The screen is the button for everything but what has buttons of its own. */
const isButton = () => stage.what !== 'page' && stage.what !== 'drawing';
let finger: number | null = null;
const lit = (on: boolean) => stage.el.toggleAttribute('data-pressed', on);

stage.el.addEventListener('pointerdown', (e) => {
  corner();
  if (finger !== null || (e.pointerType === 'mouse' && e.button !== 0)) {
    return;
  }
  finger = e.pointerId;
  tch.down(e.clientX, e.clientY);
  if (isButton()) {
    stage.el.setPointerCapture(e.pointerId); // so its end is told here too, wherever it is let go
    lit(true);
    btn.press();
  }
});
stage.el.addEventListener('pointermove', (e) => {
  if (e.pointerId === finger) {
    tch.move(e.clientX, e.clientY);
  }
});
const lifted = (well: boolean) => (e: PointerEvent) => {
  if (e.pointerId !== finger) {
    return;
  }
  finger = null;
  lit(false);
  tch.up();
  if (well) {
    btn.release();
  } else {
    btn.cancel();
  }
};
stage.el.addEventListener('pointerup', lifted(true));
stage.el.addEventListener('pointercancel', lifted(false));
stage.el.addEventListener('contextmenu', (e) => e.preventDefault());

const typing = () => layer.n !== 0 || document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLButtonElement || !panel.hidden || !notice.hidden;
addEventListener('keydown', (e) => {
  if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !typing()) {
    e.preventDefault();
    lit(true);
    btn.press();
  } else if (e.key === 'Escape') {
    closePanel();
  }
});
addEventListener('keyup', (e) => {
  if (e.key === ' ' || e.key === 'Enter') {
    lit(false);
    btn.release();
  }
});

/** Any press on the page is what a browser asks for before it lets a page sound and keep the screen on. */
function pressed(): void {
  sound.start();
  awake.keep();
  media.settle(true);
}
addEventListener('pointerup', pressed, true);
addEventListener('keydown', pressed, true);

// ---- the world around the page ----

let size = '';
let sizeTimer: ReturnType<typeof setTimeout> | undefined;
addEventListener('resize', () => {
  stage.resize();
  layer.resize();
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => {
    const now = `${innerWidth}x${innerHeight}`;
    // The hub knows a screen by the size it had when it came: a tablet that was turned comes anew.
    if (now !== size && node.state.is === 'online' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')) {
      node.start();
    }
    size = now;
  }, SIZE_MS);
});
size = `${innerWidth}x${innerHeight}`;

document.addEventListener('visibilitychange', () => {
  media.seen(document.visibilityState === 'visible'); // before the node goes: what runs ends in good order
  if (document.visibilityState === 'visible') {
    if (node.state.is === 'stopped') {
      node.start();
    }
    node.wake();
    if (sound.on) {
      awake.keep();
    }
  } else if (runs.sleeps && node.state.is === 'online' && !spk.playing) {
    node.stop('sleep'); // its system is about to stop the page: said while it still can be
  }
});
addEventListener('pagehide', () => {
  if (node.state.is !== 'unpaired' && node.state.is !== 'elsewhere' && node.state.is !== 'refused') {
    node.stop(runs.sleeps ? 'sleep' : 'shutdown');
  }
});
addEventListener('pageshow', (e) => {
  if (e.persisted && node.state.is === 'stopped') {
    node.start();
  }
});
addEventListener('online', () => node.wake());

stage.earth(settings.earth);
layer.earth(settings.earth);
if (node.alias) {
  named(node.alias);
}

async function begin(): Promise<void> {
  const here = location.href;
  const read = location.hash.length > 1 ? parsePairLink(here) : null;
  const link = read && read.code !== here ? read : null;
  if (location.hash === '#plain' && !secure) {
    // Asked for in the address: a device that is to show plain http pages stays at the plain one.
    history.replaceState(null, '', location.pathname);
    settings.plain = true;
    delete settings.moved;
    save();
  }
  if (link) {
    // The code is used once: it does not stay in the address, where the next reload would try it again.
    arriving = new URLSearchParams(location.hash.slice(1)).has('look');
    history.replaceState(null, '', location.pathname);
    tell('Pairing', 'One moment.');
  }
  // Where this device trusts the hub's secure page, that is the page: with a camera, and without a warning.
  const to = isSecureContext || settings.plain ? null : await better();
  if (to && (await goOn(to, { link }).then(() => true, () => false))) {
    return;
  }
  if (link) {
    pair(here, link.name).catch((e: unknown) => {
      arriving = false;
      if (node.deviceId) {
        node.start(); // it has a hub already: a stale link changes nothing
      } else {
        pairForm(whyNot(e), link.name ? { name: link.name } : {});
      }
    });
  } else if (node.state.is === 'unpaired') {
    pairForm();
  } else {
    node.start();
  }
}
void begin();

// For whoever builds on it, in the browser's console.
Object.assign(window, { fractonica: { node } });
