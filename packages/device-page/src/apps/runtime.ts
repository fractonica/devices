// The apps of the page (design device-apps-d1; spec 13 §13.15). The hub says what should run on this device; the screen
// (@fractonica/node screen.ts) says which app is in front; this starts, shows, hides and ends them, asks the hub for as
// long as one runs, and tells it what the person here did: that comes first, so while it is on its way nothing the hub
// said before is believed.

import { Refused, type Screen } from '@fractonica/node';
import { type AppMail, type AppNow, type AppsNow, DEVICE_APP_KINDS } from '@fractonica/protocol/device-apps';
import type { Core } from '@fractonica/time/browser';

import { el } from '../dom.ts';
import type { App, AppHost, AppModule } from './app.ts';
import { dropAll, dropOthers, keepOf } from './keep.ts';

/** The hub holds a question this long. */
const HELD_S = 25;
/** The hub is away: asked again after this, then less and less often. */
const AGAIN_MS = [1000, 2000, 5000, 15_000];
/** What an app says of itself goes out at most this often. */
const REPORT_MS = 2000;

const PENDING = 'fractonica.apps.said';
/** What the hub said last of the apps here: a page that starts without it goes on with that. */
const KNOWN = 'fractonica.apps.known';

/** One app on the stage (stage.ts). */
export interface AppPiece {
  el: HTMLElement;
  off(): void;
  resize(): void;
}

export interface Apps {
  /** Brings an app to the front, starts it if need be; refuses one this page does not have. */
  piece(app: string, id: number): Promise<AppPiece>;
  /** It is not in front any more (the screen says so). */
  left(app: string): void;
  /** The device has a hub: from now on it is asked. */
  begin(): void;
  /** What happened here has reached the hub, or it is away: then it learns it later. */
  told(): Promise<void>;
  earth(on: boolean): void;
  /** The device is none of this hub's any more. */
  forget(): void;
}

interface Running {
  name: string;
  app: App;
  el: HTMLElement;
  settings: string;
  /** Its last word of itself, and when one may go out again. */
  report: { say: Record<string, unknown> | null; timer: ReturnType<typeof setTimeout> | undefined };
}

export function createApps(o: {
  modules: Readonly<Record<string, AppModule>>;
  core: Promise<Core>;
  screen(): Pick<Screen, 'shown' | 'front' | 'open' | 'drop'>;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  store: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
}): Apps {
  /** By name; an app inside a Mixer by `<mixer>/<name>`, so it is another one than the same started by itself. */
  const running = new Map<string, Running>();
  const known = new Map<string, AppNow>();
  const ids = new Map<string, number>();
  /** What was done here and the hub does not know yet, by app. */
  const pending = new Map<string, number>();
  /** Closed because the hub said so: nothing to tell it. */
  const quiet = new Set<string>();
  let earth = false;
  let begun = false;
  let looping = false;
  let asked = false;
  let rev = '';
  let seen = 0;
  let held: AbortController | null = null;
  /** Counts what changed here: an answer from before it is not believed. */
  let stamp = 0;
  const changed = () => {
    stamp++;
    rev = '';
    held?.abort();
  };
  let wake: (() => void) | null = null;

  try {
    for (const [app, id] of Object.entries(JSON.parse(o.store.getItem(PENDING) ?? '{}') as Record<string, number>)) {
      pending.set(app, id);
    }
  } catch {
    // it was not ours
  }
  try {
    (JSON.parse(o.store.getItem(KNOWN) ?? '[]') as AppNow[]).forEach((a) => known.set(a.app, a));
  } catch {
    // nor this
  }
  const keepPending = () => (pending.size ? o.store.setItem(PENDING, JSON.stringify(Object.fromEntries(pending))) : o.store.removeItem(PENDING));

  // ---- the apps themselves ----

  const manifest = (name: string) => DEVICE_APP_KINDS.find((k) => k.kind === known.get(name)?.kind);

  function learn(now: AppsNow): void {
    known.clear();
    [...now.apps, ...now.parts].forEach((a) => known.set(a.app, a));
    o.store.setItem(KNOWN, JSON.stringify([...known.values()]));
    void dropOthers(now.known);
  }
  /** What the hub has of an app this page has not heard of yet: it comes with the command that launches it. */
  async function ask(name: string): Promise<void> {
    if (!known.has(name)) {
      const r = await o.fetch(`/v1/node/apps?rev=&seen=${seen}&wait=0`).catch(() => null);
      const now = r?.ok ? ((await r.json()) as AppsNow) : null;
      if (now) {
        learn(now);
      }
    }
  }

  function hostOf(name: string, key: string, core: Core, root: HTMLElement, news: () => void): AppHost {
    const own = (path: string, init?: RequestInit) => o.fetch(`/v1/node/apps/${name}${path}`, init);
    const post = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
      const r = await own(path, { method: 'POST', body: JSON.stringify(body) });
      const a = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) {
        throw new Error((a.error as { message?: string } | undefined)?.message ?? `the hub answered ${r.status}`);
      }
      return a;
    };
    return {
      el: root,
      core,
      keep: keepOf(name),
      get set() {
        return known.get(name)?.set ?? {};
      },
      news,
      async part(app, heard) {
        const own = `${key}/${app}`;
        const r = await start(app, own, heard).catch(() => null);
        return r && { app: r.app, el: r.el, end: () => end(own) };
      },
      hub: own,
      report(say) {
        const r = running.get(key)?.report;
        if (r) {
          r.say = say;
          r.timer ??= setTimeout(() => {
            r.timer = undefined;
            const last = r.say;
            if (last && running.has(key)) {
              void own('/report', { method: 'PUT', body: JSON.stringify(last) }).catch(() => undefined);
            }
          }, REPORT_MS);
        }
      },
      async command(to) {
        const a = (await post('/command', to)) as { ok?: boolean; data?: unknown; error?: { message?: string } };
        if (a.ok === false) {
          throw new Error(a.error?.message ?? 'the command failed');
        }
        return a.data;
      },
      say: async (value, to) => Number((await post('/say', { value, ...(to === undefined ? {} : { to }) })).heard ?? 0),
    };
  }

  /** One of each: asked for twice while the core loads, it is started once. */
  const starting = new Map<string, Promise<Running>>();
  function start(name: string, key = name, news: () => void = () => undefined): Promise<Running> {
    const there = running.get(key);
    if (there) {
      return Promise.resolve(there);
    }
    let s = starting.get(key);
    if (!s) {
      s = (async () => {
        await ask(name);
        const info = known.get(name);
        const module = info && o.modules[info.kind];
        if (!module) {
          throw new Refused('unsupported', `this page has no app ${name}`);
        }
        const core = await o.core.catch(() => {
          throw new Refused('failed', 'the clock did not load');
        });
        const root = el('div', { class: 'piece piece-app' });
        root.dataset.name = name;
        root.dataset.kind = info.kind;
        const r: Running = { name, app: undefined as unknown as App, el: root, settings: info.settings, report: { say: null, timer: undefined } };
        running.set(key, r);
        try {
          r.app = module(hostOf(name, key, core, root, news));
        } catch (e) {
          running.delete(key);
          throw e;
        }
        r.app.earth?.(earth);
        void loop();
        return r;
      })().finally(() => starting.delete(key));
      starting.set(key, s);
    }
    return s;
  }

  function end(key: string): void {
    const r = running.get(key);
    if (r) {
      running.delete(key);
      clearTimeout(r.report.timer);
      r.app.shutdown();
      r.el.remove();
    }
  }

  // ---- the hub ----

  function changedHere(): void {
    changed();
    wake?.();
    void loop();
  }

  async function tell(): Promise<void> {
    for (const [app, show_id] of [...pending]) {
      const r = await o.fetch(`/v1/node/apps/${app}/state`, { method: 'POST', body: JSON.stringify({ state: 'background', show_id }), keepalive: true });
      if (r.status >= 500) {
        throw new Error('later');
      }
      if (pending.get(app) === show_id) {
        pending.delete(app);
        keepPending();
      }
    }
  }

  /** What should be, as the hub has it now. */
  async function settle(apps: AppsNow['apps'], mark: number): Promise<void> {
    const scr = o.screen();
    // One is on its way here as a command, and it takes the place of whatever is there. Anything done to the screen now
    // would count as newer than it and win; once it is there the hub says so, and what is left is done then.
    const coming = apps.some((a) => a.state === 'coming');
    const byHub = async (name: string) => {
      quiet.add(name);
      await scr.drop().finally(() => quiet.delete(name));
    };
    for (const name of [...running.keys()].filter((k) => !k.includes('/'))) {
      if (!apps.some((a) => a.app === name)) {
        if (scr.front?.app === name) {
          if (coming) {
            continue;
          }
          await byHub(name);
        }
        end(name);
      }
    }
    for (const a of apps) {
      if (a.state === 'coming') {
        continue;
      }
      if (a.state === 'background') {
        if (scr.front?.app === a.app && !coming) {
          await byHub(a.app);
        }
        await start(a.app).catch(() => undefined); // an older page has not every app
      } else if (!coming && scr.front?.app !== a.app && scr.shown.what === 'clock') {
        await scr.open({ app: a.app, name: a.title, id: a.show_id }).catch(() => undefined);
      }
      if (mark !== stamp) {
        return;
      }
    }
    for (const r of [...running.values()]) {
      const is = known.get(r.name)?.settings;
      if (is !== undefined && is !== r.settings) {
        r.settings = is;
        r.app.changed?.();
      }
    }
  }

  const deliver = (m: AppMail): void => {
    for (const { app } of [...running.values()].filter((r) => r.name === m.app)) {
      if (m.event) {
        app.event?.(m.event);
      } else {
        app.message?.(m.from ?? '', m.said);
      }
    }
  };

  async function loop(): Promise<void> {
    if (looping || !begun) {
      return;
    }
    looping = true;
    let missed = 0;
    while (begun && (!asked || running.size || pending.size)) {
      const mark = stamp;
      held = new AbortController();
      try {
        await tell();
        const wait = running.size && asked ? HELD_S : 0;
        const r = await o.fetch(`/v1/node/apps?rev=${wait ? rev : ''}&seen=${seen}&wait=${wait}`, { signal: held.signal });
        if (r.status === 401 || r.status === 403) {
          break; // no device of this hub now: asked again when it is one
        }
        if (r.status === 404 && !running.size) {
          asked = true; // a hub from before the apps
          continue;
        }
        if (!r.ok) {
          throw new Error(`the hub answered ${r.status}`);
        }
        const now = (await r.json()) as AppsNow;
        missed = 0;
        if (mark !== stamp) {
          continue;
        }
        asked = true;
        rev = now.rev;
        learn(now);
        await settle(now.apps, mark); // what changes here meanwhile takes `rev` back: then it is asked anew
        for (const m of now.inbox) {
          seen = Math.max(seen, m.n);
          deliver(m);
        }
      } catch {
        if (mark !== stamp) {
          continue;
        }
        const ms = AGAIN_MS[Math.min(missed++, AGAIN_MS.length - 1)]!;
        await new Promise<void>((go) => {
          const t = setTimeout(go, ms);
          wake = () => {
            clearTimeout(t);
            go();
          };
        });
        wake = null;
      }
    }
    looping = false;
  }

  return {
    async piece(name, id) {
      const r = await start(name);
      if (ids.get(name) !== id) {
        ids.set(name, id);
        pending.delete(name); // launched again: what was said of the launch before is over
        keepPending();
        changed();
      }
      await r.app.launch();
      return { el: r.el, off: () => r.app.close(), resize: () => r.app.resize?.() };
    },
    left(name) {
      const id = ids.get(name);
      if (!quiet.has(name) && id !== undefined) {
        pending.set(name, id);
        keepPending();
      }
      if (!manifest(name)?.background) {
        end(name);
      }
      changedHere();
    },
    begin() {
      begun = true;
      asked = false;
      changedHere();
    },
    async told() {
      await tell().catch(() => undefined);
    },
    earth(on) {
      earth = on;
      running.forEach((r) => r.app.earth?.(on));
    },
    forget() {
      begun = false;
      changed();
      wake?.();
      [...running.keys()].forEach(end);
      known.clear();
      o.store.removeItem(KNOWN);
      pending.clear();
      keepPending();
      void dropAll();
    },
  };
}
