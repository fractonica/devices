// Apps on devices (design device-apps-d1; spec 13 §13.15) against a real hub process, with @fractonica/node as the page:
// launched, closed, shut down, from the hub and from the page, kept over a restart; Slide Show's folder and its photos.
// The words and events of apps, which no app uses yet, are tested on the class with a manifest of its own.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { AppsNow, DeviceAppInfo, DeviceAppKind, DeviceAppRun } from '@fractonica/protocol';

import { createNode, type InstrumentPort, type Node, type NodeStorage, screen, type Show } from '../../node/src/index.ts';
import { grayJpeg } from '../../../tools/fake-camera.ts';
import { DeviceApps } from '../src/device-apps/index.ts';
import { numberPhotos } from '../src/device-apps/photos.ts';
import { type RealHub, startRealHub } from './real-hub.ts';

let hub: RealHub;
let dir: string;
const nodes: Node[] = [];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually<T>(what: string, get: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(get).catch(() => null);
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await pause(25);
  }
}
const base = () => `http://127.0.0.1:${Number(hub.lines.findLast((l) => l.event === 'listening')!.client_port)}`;
function box(): NodeStorage {
  const all = new Map<string, string>();
  return { getItem: (k) => all.get(k) ?? null, setItem: (k, v) => void all.set(k, v), removeItem: (k) => void all.delete(k) };
}

interface Page {
  node: Node;
  storage: NodeStorage;
  scr: ReturnType<typeof screen>;
  shows: Show[];
  left: string[];
  port: InstrumentPort;
  apps(query?: string): Promise<AppsNow>;
}
function page(storage = box()): Page {
  const p = { storage, shows: [], left: [] } as unknown as Page;
  p.scr = screen({ width: 390, height: 844, remember: storage, show: (s) => void p.shows.push(s), left: (a) => void p.left.push(a) });
  const attach = p.scr.attach!;
  p.scr.attach = (port) => {
    p.port = port;
    attach(port);
  };
  p.apps = async (query = '') => (await (await p.port.fetch(`/v1/node/apps${query}`)).json()) as AppsNow;
  p.node = createNode({ hub: base(), name: 'Kitchen', storage, heartbeatMs: 500, instruments: { screen: p.scr } });
  nodes.push(p.node);
  return p;
}
const online = (p: Page) =>
  eventually('it to be a device', async () => p.node.state.is === 'online' && (await hub.api.ok<{ presence: string }>('device_get', { device: p.node.deviceId! })).presence === 'online');
async function paired(): Promise<Page> {
  const p = page();
  await p.node.pair((await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] })).code);
  p.node.start();
  await online(p);
  return p;
}
const act = (what: 'launch' | 'close' | 'shutdown', p: Page, app = 'slide-show') => hub.api.ok<DeviceAppRun>(`device_app_${what}` as 'device_app_launch', { device: p.node.alias!, app });
const list = () => hub.api.ok<{ apps: DeviceAppInfo[]; running: DeviceAppRun[]; screens: { alias: string; online: boolean }[] }>('device_app_list', {});

beforeAll(async () => {
  hub = await startRealHub();
  dir = mkdtempSync(join(tmpdir(), 'apps-'));
  await hub.api.ok('network_set', { ssid: 'lab-wifi' });
}, 60_000);
afterEach(() => nodes.splice(0).forEach((n) => n.stop()));
afterAll(async () => {
  await hub?.stop();
  rmSync(dir, { recursive: true, force: true });
}, 30_000);

describe('the numbers in the names', () => {
  it('stand at the end or at the front, whichever most have, and count from 0 where the folder does', () => {
    const at = (names: string[]) => Object.fromEntries(numberPhotos(names, 308).photos);
    expect(at(['trip_2.jpg', 'trip_10.jpg', 'trip_1.JPG', 'notes.txt', '.hid_3.jpg'])).toEqual({ 1: 'trip_1.JPG', 2: 'trip_2.jpg', 10: 'trip_10.jpg' });
    expect(at(['_1.jpg', '_2.png'])).toEqual({ 1: '_1.jpg', 2: '_2.png' });
    expect(at(['1.jpg', '002.jpg'])).toEqual({ 1: '1.jpg', 2: '002.jpg' });
    expect(at(['1_sea.heic', '2_hill.jpg', '3_2024.jpg'])).toEqual({ 1: '1_sea.heic', 2: '2_hill.jpg', 3: '3_2024.jpg' });
    expect(at(['photo_0.jpg', 'photo_307.jpg'])).toEqual({ 1: 'photo_0.jpg', 308: 'photo_307.jpg' });
    const n = numberPhotos(['a_1.jpg', 'a_1.png', 'a_309.jpg', 'cover.jpg'], 308);
    expect([n.photos.size, n.missing.length, n.ignored.length]).toEqual([1, 307, 3]);
  });
});

describe('launch, close, shutdown', { timeout: 40_000 }, () => {
  it('from the hub: in front, behind, over', async () => {
    const p = await paired();
    expect(await p.apps()).toMatchObject({ apps: [], inbox: [] });
    expect((await list()).screens).toContainEqual(expect.objectContaining({ alias: p.node.alias, online: true }));
    expect(await act('launch', p)).toMatchObject({ alias: p.node.alias, app: 'slide-show', state: 'front' });
    expect(p.shows.at(-1)).toMatchObject({ what: 'app', app: 'slide-show', name: 'Slide Show' });
    const { rev, apps } = await p.apps();
    expect(apps).toMatchObject([{ app: 'slide-show', state: 'front', show_id: p.scr.front!.id }]);

    // What the page waits for comes when it is due.
    const held = p.apps(`?rev=${rev}&wait=20`);
    expect(await act('close', p)).toMatchObject({ state: 'background' });
    expect((await held).apps).toMatchObject([{ state: 'background' }]);
    expect(await act('close', p)).toMatchObject({ state: 'background' }); // twice is once
    expect(await act('launch', p)).toMatchObject({ state: 'front' });
    expect(await act('shutdown', p)).toMatchObject({ state: 'off' });
    expect((await p.apps()).apps).toEqual([]);
    expect((await list()).running).toEqual([]);
  });

  it('from the page: it says it closed it; of an earlier launch it says nothing', async () => {
    const p = await paired();
    await act('launch', p);
    const first = p.scr.front!.id;
    await act('launch', p);
    const say = (show_id: number, state = 'background') => p.port.fetch('/v1/node/apps/slide-show/state', { method: 'POST', body: JSON.stringify({ state, show_id }) });
    await say(first);
    expect((await p.apps()).apps).toMatchObject([{ state: 'front' }]);
    await p.scr.put({ what: 'clock' });
    expect(p.left).toEqual(['slide-show']);
    await say((await p.apps()).apps[0]!.show_id);
    expect((await p.apps()).apps).toMatchObject([{ state: 'background' }]);
    await p.port.fetch('/v1/node/apps/slide-show/report', { method: 'PUT', body: JSON.stringify({ have: 3, of: 9, note: 'hm' }) });
    expect((await list()).running).toMatchObject([{ state: 'background', have: 3, of: 9, note: 'hm', there: true }]);
    expect((await say((await p.apps()).apps[0]!.show_id, 'gone')).status).toBe(400);
    await act('shutdown', p);
  });

  it('something else for a time lies over it; something to stay puts it away; a restart of the page brings it back', async () => {
    const p = await paired();
    await act('launch', p);
    const id = p.scr.front!.id;
    await hub.api.ok('screen_show', { device: p.node.alias!, what: 'text', value: 'tea', for_s: 1 });
    expect(p.scr.front).toEqual({ app: 'slide-show', id });
    await eventually('it to be back', () => p.shows.at(-1)!.what === 'app');
    expect(p.left).toEqual([]);

    p.node.stop();
    const again = page(p.storage);
    again.node.start();
    await eventually('it to be there again', () => again.shows.at(-1)?.what === 'app');
    await online(again);
    await hub.api.ok('screen_show', { device: again.node.alias!, what: 'text', value: 'stay' });
    expect(again.left).toEqual(['slide-show']);
    await act('shutdown', again);
  });

  it('a browser that is no device any more has none; an app that does not run gives nothing out', async () => {
    const p = await paired();
    expect((await p.port.fetch('/v1/node/apps/slide-show/photos')).status).toBe(403);
    await act('launch', p);
    // Slide Show names no other devices in its manifest, so it may not reach any.
    for (const path of ['say', 'command']) {
      expect((await p.port.fetch(`/v1/node/apps/slide-show/${path}`, { method: 'POST', body: JSON.stringify({ value: 1, device: p.node.alias, command: 'show' }) })).status).toBe(403);
    }
    expect((await fetch(`${base()}/v1/node/apps`)).status).toBe(401);
    await p.node.leave();
    await eventually('it to be over', async () => (await list()).running.length === 0);
  });
});

describe('the photos', { timeout: 60_000 }, () => {
  it('come from the folder that is set, by number and key; no path goes to the page', async () => {
    const photos = join(dir, 'photos');
    mkdirSync(photos);
    const jpeg = grayJpeg(64, 48, (x, y) => (x * y) & 255);
    for (const n of [1, 2, 308]) {
      writeFileSync(join(photos, `pic_${n}.jpg`), jpeg);
    }
    writeFileSync(join(photos, 'cover.jpg'), jpeg);
    const set = (value?: string) => hub.api.ok<DeviceAppInfo>('device_app_set', { app: 'slide-show', name: 'folder', ...(value === undefined ? {} : { value }) });
    await expect(set(join(dir, 'nowhere'))).rejects.toThrow();
    await expect(set('photos')).rejects.toThrow();
    const p = await paired();
    await act('launch', p);
    const { rev, apps } = await p.apps();
    expect(await set(photos)).toMatchObject({ settings: { folder: photos }, content: { found: 3, of: 308, ignored: 1 } });
    const after = await p.apps(`?rev=${rev}&wait=10`);
    expect(after.apps[0]!.settings).not.toBe(apps[0]!.settings);
    expect(after.apps[0]!.set).toEqual({ folder: 'set', period: 'helion ascent peak descent valley', fit: 'whole', fade: '2ν', wake: '' });

    const text = await (await p.port.fetch('/v1/node/apps/slide-show/photos')).text();
    expect(text).not.toContain(dir);
    const got = JSON.parse(text) as { photos: { n: number; key: string }[] };
    expect(got.photos.map((x) => x.n)).toEqual([1, 2, 308]);
    const r = await p.port.fetch(`/v1/node/apps/slide-show/photos/${got.photos[0]!.key}`);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await r.arrayBuffer()).equals(Buffer.from(jpeg))).toBe(true);
    for (const key of ['0'.repeat(32), '..%2f..%2fcover.jpg']) {
      expect((await p.port.fetch(`/v1/node/apps/slide-show/photos/${key}`)).status).toBe(404);
    }

    expect(await hub.api.ok('folder_list', { path: dir })).toMatchObject({ path: dir, folders: ['photos'], pictures: 0 });
    expect(await hub.api.ok('folder_list', { path: photos })).toMatchObject({ parent: dir, folders: [], pictures: 4 });
    // Another period needs others.
    const period = (value?: string) => hub.api.ok<DeviceAppInfo>('device_app_set', { app: 'slide-show', name: 'period', ...(value === undefined ? {} : { value }) });
    expect(await period('Helion peaks')).toMatchObject({ settings: { period: 'helion peak' }, content: { found: 2, of: 77, ignored: 2 } });
    expect(((await (await p.port.fetch('/v1/node/apps/slide-show/photos')).json()) as { photos: { n: number }[] }).photos.map((x) => x.n)).toEqual([1, 2]);
    await expect(period('preon peak')).rejects.toThrow('too short');
    expect((await period()).content!.of).toBe(308);
    // A folder that went away is said, and stops nothing.
    rmSync(photos, { recursive: true });
    const [app] = (await list()).apps;
    expect(app!.content).toMatchObject({ found: 0, why: expect.stringContaining('no folder') });
    expect((await p.port.fetch('/v1/node/apps/slide-show/photos')).status).toBe(404);
    expect((await set()).settings.folder).toBe('');
    await act('shutdown', p);
  });
});

describe('several of a kind, their settings, and a Mixer', { timeout: 60_000 }, () => {
  const set = (app: string, name: string, value?: string) => hub.api.ok<DeviceAppInfo>('device_app_set', { app, name, ...(value === undefined ? {} : { value }) });
  const make = (kind: string, title: string) => hub.api.ok<DeviceAppInfo>('device_app_make', { kind, title });

  it('are made, set and removed', async () => {
    const a = await make('reader', 'Night Poems!');
    expect(a).toMatchObject({ app: 'night-poems', kind: 'reader', title: 'Night Poems!', own: [], content: { found: 0 } });
    expect((await make('reader', 'night poems')).app).toBe('night-poems-2');
    expect((await make('clock', 'Часы')).app).toBe('clock-2'); // a name that is no address
    expect(await set(a.app, 'color', 'FC0')).toMatchObject({ settings: { color: '#ffcc00', font: 'reading' }, own: ['color'] });
    expect((await set('reader', 'title', 'Books')).title).toBe('Books');
    expect((await set('reader', 'title')).title).toBe('Reader');
    await expect(set(a.app, 'color', 'red')).rejects.toThrow('#rrggbb');
    await expect(set(a.app, 'colour', '#fff')).rejects.toThrow('background');
    await expect(set(a.app, 'source', join(dir, 'a.exe'))).rejects.toThrow();
    expect((await set(a.app, 'color')).own).toEqual([]);
    for (const app of ['night-poems', 'night-poems-2', 'clock-2']) {
      expect(await hub.api.ok('device_app_remove', { app })).toEqual({ app, removed: true });
    }
    await expect(hub.api.ok('device_app_remove', { app: 'reader' })).rejects.toThrow('first of its kind');
    expect((await list()).apps.map((x) => x.app)).toEqual(['slide-show', 'reader', 'clock', 'mixer']);
  });

  it('a Mixer brings its apps along: their settings and files are open to its screen, and to no other', async () => {
    const file = join(dir, 'quotes.csv');
    writeFileSync(file, 'quote;author\n"One; two";A\nThree;B\n');
    await make('reader', 'Quotes');
    expect(await set('quotes', 'source', file)).toMatchObject({ content: { found: 2, fields: ['quote', 'author'], sample: [{ text: 'One; two', by: 'A' }, { text: 'Three', by: 'B' }] } });
    await expect(set('mixer', 'program', 'nobody 1λ')).rejects.toThrow('nobody');
    await expect(set('mixer', 'program', 'mixer 1λ')).rejects.toThrow('itself');
    const [p, other] = [await paired(), await paired()];
    await act('launch', p, 'mixer');
    const { rev, parts } = await p.apps();
    expect(parts.map((x) => x.app).sort()).toEqual(['clock', 'slide-show']);
    expect((await set('mixer', 'program', 'clock 1 mu; quotes 2ι once peak')).settings.program).toBe('clock 1μ; quotes 2ι once peak');
    const now = await p.apps(`?rev=${rev}&wait=10`);
    expect(now.apps).toMatchObject([{ app: 'mixer', kind: 'mixer', state: 'front' }]);
    expect(now.parts).toMatchObject([{ app: 'clock' }, { app: 'quotes', kind: 'reader', title: 'Quotes', set: { source: 'set', font: 'reading' } }]);
    expect(JSON.stringify(now)).not.toContain(dir);
    expect(await (await p.port.fetch('/v1/node/apps/quotes/texts')).json()).toEqual({ texts: [{ text: 'One; two', by: 'A' }, { text: 'Three', by: 'B' }] });
    expect((await other.port.fetch('/v1/node/apps/quotes/texts')).status).toBe(403);
    expect((await p.port.fetch('/v1/node/apps/slide-show/photos')).status).toBe(403); // not in the program any more
    await p.port.fetch('/v1/node/apps/quotes/report', { method: 'PUT', body: JSON.stringify({ have: 2, of: 2 }) });
    expect((await list()).running).toMatchObject([{ app: 'mixer', parts: [{ app: 'clock' }, { app: 'quotes', have: 2, of: 2 }] }]);
    // The same app by itself comes and goes: what the Mixer's said stays.
    await act('launch', p, 'quotes');
    await act('shutdown', p, 'quotes');
    expect((await list()).running).toMatchObject([{ app: 'mixer', parts: [{ app: 'clock' }, { app: 'quotes', have: 2, of: 2 }] }]);
    await expect(hub.api.ok('device_app_remove', { app: 'quotes' })).rejects.toThrow('mixer shows quotes');
    await set('mixer', 'program');
    await hub.api.ok('device_app_remove', { app: 'quotes' });
    await act('shutdown', p, 'mixer');
    expect((await p.port.fetch('/v1/node/apps/clock/report', { method: 'PUT', body: '{}' })).status).toBe(403);
  });
});

describe('a device whose program was closed and opened again', { timeout: 60_000 }, () => {
  /** Opened anew: the same device, with nothing on its screen. */
  async function reopened(p: Page): Promise<Page> {
    p.node.stop();
    await eventually('it to be away', async () => (await hub.api.ok<{ presence: string }>('device_get', { device: p.node.deviceId! })).presence !== 'online', 30_000);
    p.storage.removeItem('fractonica.screen.screen');
    const q = page(p.storage);
    q.node.start();
    await online(q);
    return q;
  }
  it('has the app that is in front again, and none that was closed', async () => {
    const p = await paired();
    await act('launch', p, 'mixer');
    const before = (await list()).running.find((r) => r.app === 'mixer')!;
    const q = await reopened(p);
    expect(q.scr.front).toBeNull();
    await eventually('it to be there', () => q.scr.front?.app === 'mixer');
    expect((await list()).running.find((r) => r.app === 'mixer')).toMatchObject({ state: 'front', since: before.since });
    expect(q.shows).toHaveLength(1);
    await act('close', q, 'mixer');
    const r = await reopened(q);
    await pause(3000);
    expect(r.scr.front).toBeNull();
    expect(r.shows).toHaveLength(0);
    await act('shutdown', r, 'mixer');
  });
  it('is left alone while it still shows it: it was only out of reach', async () => {
    const p = await paired();
    await act('launch', p, 'mixer');
    const { length } = p.shows;
    p.node.stop();
    await eventually('it to be away', async () => (await hub.api.ok<{ presence: string }>('device_get', { device: p.node.deviceId! })).presence !== 'online', 30_000);
    p.node.start();
    await online(p);
    await pause(3000);
    expect(p.shows).toHaveLength(length);
    await act('shutdown', p, 'mixer');
  });
});

describe('an app that wakes', { timeout: 90_000 }, () => {
  it('comes to the front at its moment, over the one that is there, and goes again', async () => {
    const p = await paired();
    await act('launch', p, 'reader');
    await act('launch', p, 'mixer');
    const set = (value?: string) => hub.api.ok('device_app_set', { app: 'reader', name: 'wake', ...(value === undefined ? {} : { value }) });
    const run = async (app: string) => (await list()).running.find((r) => r.app === app);
    await set('flavon for 1 mu');
    const { wakes } = (await run('reader'))!;
    expect(wakes! * 1000 - Date.now()).toBeLessThan(21_000);
    await eventually('it to wake', () => p.scr.front?.app === 'reader', 25_000);
    expect(Math.abs(Date.now() - wakes! * 1000)).toBeLessThan(2500);
    expect(await eventually('the hub to know', async () => ((await run('reader'))?.state === 'front' ? run('reader') : null))).toMatchObject({ woken: true, until: expect.any(Number) });
    expect(await run('mixer')).toMatchObject({ state: 'background' });
    await eventually('the Mixer to be back', () => p.scr.front?.app === 'mixer', 10_000);
    expect(await eventually('it to rest', async () => ((await run('reader'))?.state === 'background' ? run('reader') : null))).toMatchObject({ wakes: expect.any(Number) });
    await set();
    expect((await run('reader'))!.wakes).toBeUndefined();
    await act('shutdown', p, 'reader');
    await act('shutdown', p, 'mixer');
  });
});

describe('an app that uses other devices', () => {
  const PING: DeviceAppKind = { kind: 'ping', title: 'Ping', about: 'A test.', background: false, uses: { devices: true, events: ['button.*'] }, settings: [] };

  it('speaks with itself elsewhere and hears the events it names', () => {
    const before = process.env.FR_HOME;
    process.env.FR_HOME = mkdtempSync(join(dir, 'home-'));
    try {
      let hear: ((e: unknown) => void) | null = null;
      const fake = { registry: { get: (id: string) => ({ alias: id.toUpperCase() }) }, events: { subscribe: (f: (e: unknown) => void) => ((hear = f), () => (hear = null)) } };
      const run = (device: string) => ({ device, alias: device, instance: 'screen', app: 'ping', show_id: 7, state: 'front', since: 1 });
      mkdirSync(join(process.env.FR_HOME, 'device-apps'), { recursive: true });
      const file = join(process.env.FR_HOME, 'device-apps', 'state.json');
      writeFileSync(file, JSON.stringify({ settings: {}, runs: [run('a'), run('b'), run('c')] }));
      const apps = new DeviceApps(fake as never, [PING]);
      apps.now('a', 0);
      apps.now('b', 0);
      expect(apps.say('a', 'ping', { hi: 1 })).toBe(2);
      expect(apps.say('a', 'ping', 'only you', 'B')).toBe(1);
      hear!({ type: 'button.click', device: 'x', alias: 'pad', fields: { count: 1 } });
      hear!({ type: 'sensor.reading', device: 'x' });
      const { inbox } = apps.now('b', 0);
      expect(inbox.map(({ n: _, ...m }) => m)).toEqual([
        { app: 'ping', from: 'A', said: { hi: 1 } },
        { app: 'ping', from: 'A', said: 'only you' },
        { app: 'ping', event: { type: 'button.click', device: 'x', alias: 'pad', fields: { count: 1 } } },
      ]);
      expect(apps.now('b', inbox[1]!.n).inbox).toHaveLength(1);
      expect(apps.now('a', 0).inbox).toHaveLength(1); // the event; not its own words
      // Not for the background: closed, it is over, and with the last one the hub's events are let go.
      expect(apps.close('a', 'ping')).toBeNull();
      apps.shutdown('b', 'ping');
      apps.said('c', 'ping', 7, 'off');
      expect(apps.runs()).toEqual([]);
      expect(hear).toBeNull();
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ runs: [] });
    } finally {
      if (before === undefined) {
        delete process.env.FR_HOME;
      } else {
        process.env.FR_HOME = before;
      }
    }
  });
});
