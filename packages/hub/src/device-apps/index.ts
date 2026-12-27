// Apps that run on a device (designs device-apps-d1, d2; spec 13 §13.15): in the hub's page, on a browser or a phone. What an
// app is and does is elsewhere (protocol device-apps.ts, packages/device-page/src/apps/); here is what should be: which
// app is in front on which screen and which run behind it, how each is set, and what one says to itself on another
// device. Kept in FR_HOME/device-apps/state.json, so it outlives a restart of either side.
//
// Launching goes over the command every screen knows (`show`, a page under a number of the hub's), so a phone's app needs
// to know nothing new. All else the page asks for here, on the client port (routes.ts), and is answered when it changes.

import { createHash, randomInt } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { paths } from '@fractonica/host';
import { type AppMail, type AppNow, APPS_MAX, type AppsNow, checkSetting, DEVICE_APP_KINDS, type DeviceApp, type DeviceAppKind, type DeviceAppRun, FrError, type HubEvent, linesOf, matchType, nextWake, settingsOf, wakesOf, type Waking } from '@fractonica/protocol';

import type { Device, HubContext } from '../context.ts';
import type { CommandOutcome } from '../router/ops.ts';
import { screensOf } from '../screens/index.ts';
import { sendShow } from '../screens/send.ts';
import { isOnline, propertiesOf } from '../flow/refs.ts';
import { dropMade } from './photos.ts';
import { createResume } from './resume.ts';
import { type BlinkClock, blinkClock, createWakes } from './wake.ts';

/** The page fetches the app's own files first, or says after 10 s that it cannot. */
const LAUNCH_MS = 12_000;
/** A page asks again within this long; one that did not is not there. */
const THERE_MS = 40_000;
/** Words and events kept for a page that is away for a moment. */
const INBOX_MAX = 100;

export interface Run {
  device: string;
  alias: string;
  instance: string;
  app: string;
  show_id: number;
  /** `coming`: its screen was told, and has not said whether it shows it. */
  state: 'coming' | 'front' | 'background';
  since: number;
  /** The Blink it last went behind at: it wakes for moments after that. */
  slept?: number;
  /** It came to the front by itself (wake.ts); `back`: the app that was there. */
  woken?: Waking & { back?: string };
}
interface Kept {
  /** Those somebody made; the first of each kind is there without it, unless it has another title. */
  apps: DeviceApp[];
  settings: Record<string, Record<string, string>>;
  runs: Run[];
}
interface Report {
  have?: number;
  of?: number;
  note?: string;
}

const now = (): number => Math.floor(Date.now() / 1000);
const short = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);

export class DeviceApps {
  /** `change`: something is due for a page, or a page said something. `closed`: a run that had come by itself was. */
  readonly events = new EventEmitter().setMaxListeners(0);
  readonly #hub: HubContext;
  readonly #kinds: readonly DeviceAppKind[];
  #kept: Kept;
  #reports = new Map<string, Report>();
  #asked = new Map<string, number>();
  #inbox = new Map<string, AppMail[]>();
  #mails = 0;
  #off: (() => void) | null = null;
  #clock: BlinkClock | null = null;
  #wakes: { stop(): void } | null = null;
  #resume: { stop(): void } | null = null;

  constructor(hub: HubContext, kinds: readonly DeviceAppKind[] = DEVICE_APP_KINDS) {
    this.#hub = hub;
    this.#kinds = kinds;
    const first = kinds.map((k) => ({ app: k.kind, kind: k.kind, title: k.title }));
    this.#kept = { apps: first, settings: {}, runs: [] };
    try {
      const k = JSON.parse(readFileSync(this.#file(), 'utf8')) as Partial<Kept>;
      const made = (k.apps ?? []).filter((a) => kinds.some((x) => x.kind === a.kind));
      const apps = [...first.map((f) => made.find((a) => a.app === f.app) ?? f), ...made.filter((a) => !first.some((f) => f.app === a.app))];
      this.#kept = {
        apps,
        settings: k.settings ?? {},
        // One that was on its way when the hub ended: its page knows, and says so if it is not there.
        runs: (k.runs ?? []).filter((r) => apps.some((a) => a.app === r.app)).map((r) => (r.state === 'coming' ? { ...r, state: 'front' } : r)),
      };
    } catch {
      // none yet
    }
    this.#listen();
  }

  /** From now on apps wake by themselves, and are there again on a device that was started anew. */
  async start(clock?: BlinkClock): Promise<void> {
    clock ??= await blinkClock();
    this.#clock = clock;
    const device = (id: string) => (isOnline(this.#hub, id) ? this.#hub.registry.get(id) ?? null : null);
    const showing = (r: Run) => propertiesOf(this.#hub, r.device)?.[`${r.instance}.showing`] as string | undefined;
    this.#wakes = createWakes({ apps: this, clock, device, covered: (r) => !['clock', 'page', 'widget', undefined].includes(showing(r)) });
    this.#resume = createResume({ apps: this, events: this.#hub.events, device, showing });
  }

  stop(): void {
    this.#wakes?.stop();
    this.#wakes = null;
    this.#resume?.stop();
    this.#resume = null;
  }

  #file(): string {
    return join(paths.deviceApps(), 'state.json');
  }

  #save(): void {
    mkdirSync(paths.deviceApps(), { recursive: true });
    const file = this.#file();
    writeFileSync(`${file}.tmp`, JSON.stringify(this.#kept, null, 1));
    renameSync(`${file}.tmp`, file);
    this.#listen();
    this.events.emit('change');
  }

  // ---- what there is ----

  apps(): readonly DeviceApp[] {
    return this.#kept.apps;
  }

  app(app: string): DeviceApp {
    const a = this.#kept.apps.find((x) => x.app === app);
    if (!a) {
      throw new FrError('NOT_FOUND', `no app ${JSON.stringify(app)}: there is ${this.#kept.apps.map((x) => x.app).join(', ')}`);
    }
    return a;
  }

  /** What an app of its kind may do. */
  manifest(app: string): DeviceAppKind {
    const { kind } = this.app(app);
    return this.#kinds.find((k) => k.kind === kind)!;
  }

  make(kind: string, title: string): DeviceApp {
    if (this.#kept.apps.length >= APPS_MAX) {
      throw new FrError('INVALID_ARGS', `there are ${APPS_MAX} apps already: remove one first`);
    }
    const name = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || kind;
    let app = name;
    for (let n = 2; this.#kept.apps.some((a) => a.app === app); n++) {
      app = `${name}-${n}`;
    }
    const a = { app, kind, title: title.trim() || app };
    this.#kept.apps = [...this.#kept.apps, a];
    this.#save();
    return a;
  }

  /** False: there was none. */
  remove(app: string): boolean {
    if (!this.#kept.apps.some((a) => a.app === app)) {
      return false;
    }
    if (this.#kinds.some((k) => k.kind === app)) {
      throw new FrError('INVALID_ARGS', `${app} is the first of its kind and stays`);
    }
    const mixer = this.#kept.apps.find((a) => this.partsOf(a.app).includes(app));
    if (mixer) {
      throw new FrError('INVALID_ARGS', `${mixer.app} shows ${app}: take it out of its program first`);
    }
    this.#kept.runs.filter((r) => r.app === app).forEach((r) => this.#end(r));
    this.#kept.apps = this.#kept.apps.filter((a) => a.app !== app);
    delete this.#kept.settings[app];
    dropMade(app);
    this.#save();
    return true;
  }

  /** The apps a Mixer shows. */
  partsOf(app: string): string[] {
    const out = this.manifest(app).settings.flatMap((s) => (s.kind === 'program' ? linesOf(this.values(app)[s.name]!).map((l) => l.app) : []));
    return [...new Set(out)].filter((a) => this.#kept.apps.some((x) => x.app === a));
  }

  /** The apps that are at work on a device: those that run, and those a Mixer among them shows. */
  on(device: string): string[] {
    const own = this.#kept.runs.filter((r) => r.device === device).map((r) => r.app);
    return [...new Set([...own, ...own.flatMap((a) => this.partsOf(a))])];
  }

  runs(): readonly Run[] {
    return this.#kept.runs;
  }

  run(device: string, app: string, instance?: string): Run | null {
    return this.#kept.runs.find((r) => r.device === device && r.app === app && (instance === undefined || r.instance === instance)) ?? null;
  }

  /** What somebody set. */
  settings(app: string): Record<string, string> {
    return this.#kept.settings[app] ?? {};
  }

  /** What stands for every setting. */
  values(app: string): Record<string, string> {
    return settingsOf(this.manifest(app), this.settings(app));
  }

  set(app: string, name: string, value: string | undefined): void {
    const s = this.manifest(app).settings.find((x) => x.name === name);
    const title = this.app(app).title;
    if (name === 'title') {
      const to = value?.trim() || this.manifest(app).title;
      this.#kept.apps = this.#kept.apps.map((a) => (a.app === app ? { ...a, title: to.slice(0, 40) } : a));
      this.#save();
      return;
    }
    if (!s) {
      throw new FrError('INVALID_ARGS', `${title} has no setting ${JSON.stringify(name)}: ${['title', ...this.manifest(app).settings.map((x) => x.name)].join(', ')}`);
    }
    const { [name]: _, ...rest } = this.settings(app);
    if (value !== undefined) {
      const c = checkSetting(s, value);
      if ('problem' in c) {
        throw new FrError('INVALID_ARGS', `${name}: ${c.problem}`);
      }
      if (s.kind === 'program') {
        for (const l of linesOf(c.value)) {
          if (this.app(l.app).kind === this.app(app).kind) {
            throw new FrError('INVALID_ARGS', `${name}: ${l.app} is a ${this.manifest(app).title} itself`);
          }
        }
      }
      rest[name] = c.value;
    }
    if (s.kind === 'wake') {
      // A schedule begins with its next moment, not with one that has just been.
      this.#kept.runs.filter((r) => r.app === app).forEach((r) => this.#sleeps(r));
    }
    this.#kept.settings[app] = rest;
    this.#save();
  }

  /** Whether the page of a device asked for its apps a moment ago. */
  there(device: string): boolean {
    return Date.now() - (this.#asked.get(device) ?? 0) < THERE_MS;
  }

  view(r: Omit<Run, 'state' | 'show_id' | 'since'> & Partial<Pick<Run, 'state' | 'since'>>): DeviceAppRun {
    const { device, instance, app } = r;
    const alias = this.#hub.registry.get(device)?.alias ?? r.alias;
    if (!r.state) {
      return { device, alias, instance, app, state: 'off' };
    }
    const parts = this.partsOf(app);
    return { device, alias, instance, app, state: r.state === 'background' ? 'background' : 'front', ...(r.since ? { since: r.since } : {}), ...this.#waking(r), there: this.there(device), ...this.#reports.get(`${device}/${app}`), ...(parts.length ? { parts: parts.map((p) => ({ app: p, ...this.#reports.get(`${device}/${p}`) })) } : {}) };
  }

  /** When it comes by itself, or, if it did, until when it stays. */
  #waking(r: Omit<Run, 'state' | 'show_id' | 'since'> & Partial<Pick<Run, 'state'>>): Pick<DeviceAppRun, 'woken' | 'until' | 'wakes'> {
    const c = this.#clock;
    const s = (blink: number) => Math.round(c!.ms(blink) / 1000);
    if (r.state !== 'background') {
      return r.woken ? { woken: true, ...(c && r.woken.until !== null ? { until: s(r.woken.until) } : {}) } : {};
    }
    const next = c && nextWake(wakesOf(this.values(r.app).wake), c.now());
    return next ? { wakes: s(next) } : {};
  }

  // ---- the three things ----

  /** To the front, started if it was not running; what the screen answered is the caller's to say. `woken`: by itself. */
  async launch(dev: Device, instance: string, app: string, woken?: Run['woken']): Promise<{ o: CommandOutcome; run: Run | null }> {
    const a = this.app(app);
    const at = { device: dev.device_id, alias: dev.alias, instance };
    const before = this.run(dev.device_id, app, instance);
    const next: Run = { ...at, app, show_id: randomInt(1, 0xffffffff), state: 'coming', since: before?.since ?? now(), ...(woken ? { woken } : {}) };
    this.#put(before, next);
    let o: CommandOutcome;
    try {
      o = await sendShow(this.#hub, dev, instance, { what: 'page', text: a.title, show_id: next.show_id }, LAUNCH_MS);
    } catch (e) {
      this.#put(next, before);
      throw e;
    }
    // After a timeout nobody knows: the page may show it, and says so if it does not.
    if (o.status !== 'ok' && o.status !== 'timeout') {
      this.#put(next, before);
      return { o, run: null };
    }
    if (!this.#kept.runs.includes(next)) {
      return { o, run: null }; // closed, shut down or launched anew while it came up
    }
    for (const r of this.#kept.runs.filter((x) => x !== next && x.device === at.device && x.instance === instance && x.state !== 'background')) {
      const was = r.woken;
      this.#leave(r);
      if (woken && was && r.app === woken.back) {
        r.woken = was; // it comes back for what is left of its time
      }
    }
    next.state = 'front';
    this.#save();
    screensOf(this.#hub).clear(at.device, instance);
    return { o, run: next };
  }

  /** Off the screen: on in the background if it can, else over. */
  close(device: string, app: string, instance?: string): Run | null {
    const r = this.run(device, app, instance);
    if (r && r.state !== 'background') {
      this.#closes(r, () => this.#leave(r));
    }
    return this.run(device, app, instance);
  }

  shutdown(device: string, app: string, instance?: string): void {
    const r = this.run(device, app, instance);
    if (r) {
      this.#closes(r, () => this.#end(r));
    }
  }

  /** Somebody did it: what a woken app had taken the place of comes back. */
  #closes(r: Run, f: () => void): void {
    const was = r.state !== 'background' && r.woken ? { ...r } : null;
    f();
    this.#save();
    if (was) {
      this.events.emit('closed', was);
    }
  }

  // ---- for wake.ts ----

  /** Behind again without a word to its screen, which learns it from its next question; `back` is in front instead. */
  away(r: Run, back?: Run): void {
    this.#leave(r);
    if (back) {
      back.state = 'front';
    }
    this.#save();
  }

  /** Moments up to this one are nothing to it. */
  slept(r: Run, blink: number): void {
    r.slept = blink;
    this.#save();
  }

  /** In front already, it stays for this one. */
  stays(r: Run, w: Waking): void {
    r.woken = { ...r.woken, mark: w.mark, until: w.until === null || r.woken?.until === null ? null : Math.max(w.until, r.woken?.until ?? 0) };
    this.#save();
  }

  #sleeps(r: Run): void {
    if (this.#clock) {
      r.slept = this.#clock.now();
    } else {
      delete r.slept;
    }
  }

  /** The device is none any more. */
  forget(device: string): void {
    this.#asked.delete(device);
    const its = this.#kept.runs.filter((r) => r.device === device);
    if (its.length) {
      its.forEach((r) => this.#end(r));
      this.#save();
    }
  }

  #put(before: Run | null, after: Run | null): void {
    this.#kept.runs = [...this.#kept.runs.filter((r) => r !== before), ...(after ? [after] : [])];
    this.#save();
  }

  #leave(r: Run): void {
    if (this.manifest(r.app).background) {
      r.state = 'background';
      delete r.woken;
      this.#sleeps(r);
    } else {
      this.#end(r);
    }
  }

  #end(r: Run): void {
    this.#kept.runs = this.#kept.runs.filter((x) => x !== r);
    // What it was for: this app and those it showed, but none that is still at work there in a Mixer or by itself.
    const on = this.on(r.device);
    for (const key of [...this.#reports.keys()].filter((k) => k.startsWith(`${r.device}/`) && !on.includes(k.slice(r.device.length + 1)))) {
      this.#reports.delete(key);
    }
    this.#inbox.set(r.device, (this.#inbox.get(r.device) ?? []).filter((m) => on.includes(m.app)));
  }

  // ---- the page of a device ----

  /** What a page is told of the number its screen was sent, or null when it is no app's (any more). */
  shown(device: string, showId: number): Record<string, unknown> | null {
    const r = this.#kept.runs.find((x) => x.device === device && x.show_id === showId && x.state !== 'background');
    return r ? { show_id: showId, what: 'app', app: r.app, name: this.app(r.app).title } : null;
  }

  /** An app as a page is told of it: where a folder lies on this machine is nobody's business there. */
  #told(app: string): AppNow {
    const set = this.values(app);
    for (const s of this.manifest(app).settings) {
      if (s.kind === 'path') {
        set[s.name] = set[s.name] ? 'set' : '';
      }
    }
    return { ...this.app(app), set, settings: short(this.settings(app)) };
  }

  /** What should run on a device; `seen`: the last word or event its page has. */
  now(device: string, seen: number): AppsNow {
    this.#asked.set(device, Date.now());
    const apps = this.#kept.runs.filter((r) => r.device === device).map(({ app, state, show_id }) => ({ ...this.#told(app), state, show_id }));
    const own = new Set(apps.map((a) => a.app));
    const parts = this.on(device).filter((a) => !own.has(a)).map((a) => this.#told(a));
    const left = (this.#inbox.get(device) ?? []).filter((m) => m.n > seen);
    this.#inbox.set(device, left);
    const known = this.#kept.apps.map((a) => a.app);
    return { rev: short([apps, parts, known]), apps, parts, known, inbox: left };
  }

  /** The person at the device did it: off the screen, or over. Said of a launch that is not the last one, it changes nothing. */
  said(device: string, app: string, showId: number, state: 'background' | 'off'): void {
    const r = this.run(device, app);
    if (!r || r.show_id !== showId) {
      return;
    }
    if (state === 'off') {
      this.#closes(r, () => this.#end(r));
    } else if (r.state !== 'background') {
      this.#closes(r, () => this.#leave(r));
    }
  }

  report(device: string, app: string, r: Report): void {
    if (this.on(device).includes(app)) {
      this.#reports.set(`${device}/${app}`, r);
      this.events.emit('change');
    }
  }

  /** Words from an app to itself on other devices: `to` one (its alias or id), else all it runs on. Answers how many. */
  say(device: string, app: string, value: unknown, to?: string): number {
    const from = this.#hub.registry.get(device)?.alias ?? device;
    const others = this.#devices().filter((d) => d !== device && this.on(d).includes(app) && (to === undefined || d === to || this.#hub.registry.get(d)?.alias === to));
    others.forEach((d) => this.#mail(d, { app, from, said: value }));
    return others.length;
  }

  #devices(): string[] {
    return [...new Set(this.#kept.runs.map((r) => r.device))];
  }

  #mail(device: string, m: Omit<AppMail, 'n'>): void {
    const box = this.#inbox.get(device) ?? [];
    this.#mails = Math.max(this.#mails + 1, Date.now()); // after a restart of the hub a page's last one is still older
    box.push({ n: this.#mails, ...m });
    this.#inbox.set(device, box.slice(-INBOX_MAX));
    this.events.emit('change');
  }

  /** The hub's events, for as long as an app that hears some runs. */
  #listen(): void {
    const hears = this.#devices().some((d) => this.on(d).some((a) => this.manifest(a).uses.events.length > 0));
    if (hears && !this.#off) {
      this.#off = this.#hub.events.subscribe((e: HubEvent) => {
        for (const [d, app] of this.#devices().flatMap((x) => this.on(x).map((a) => [x, a] as const))) {
          if (this.manifest(app).uses.events.some((g) => matchType(g, e.type)) && this.there(d)) {
            this.#mail(d, { app, event: { type: e.type, ...(e.device ? { device: e.device } : {}), ...(e.alias ? { alias: e.alias } : {}), ...(e.fields ? { fields: e.fields } : {}) } });
          }
        }
      });
    } else if (!hears) {
      this.#off?.();
      this.#off = null;
    }
  }
}

const all = new WeakMap<object, DeviceApps>();

/** The hub's apps on devices. */
export function deviceAppsOf(hub: HubContext): DeviceApps {
  let a = all.get(hub.db);
  if (!a) {
    all.set(hub.db, (a = new DeviceApps(hub)));
  }
  return a;
}
