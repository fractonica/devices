// SCREEN-1 (design screen-s1 D2, D5; spec 13 §13.13, §13.14): widgets on a screen that is a page, against a real hub
// process, with @fractonica/node as the page: asked, answered in parts, with files, judged, waited for, put off while the
// screen is away, kept over a restart, taken off, made an entry of the Feed. And an app's screen: the key its page has
// instead of the app's token, and a `show` that is over only once that page says so. How a widget looks is tested in
// Chrome (tools/device-page-check.ts); what a description may hold in protocol-widget.test.ts.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { WidgetPublic, WidgetView } from '@fractonica/protocol';

import { createNode, type Instrument, type InstrumentPort, type Node, type NodeStorage, Refused, screen, type Show } from '../../node/src/index.ts';
import { grayJpeg } from '../../../tools/fake-camera.ts';
import { oldWebKit, pageCsp } from '../src/records/page.ts';
import { type RealHub, startRealHub } from './real-hub.ts';

let hub: RealHub;
let files: string;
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

/** What the page does with a widget, without a page. */
interface Page {
  node: Node;
  storage: NodeStorage;
  scr: ReturnType<typeof screen>;
  /** The widget on it now, 0 for none, and every one it was sent. */
  n: number;
  sent: number[];
  shows: Show[];
  port: InstrumentPort;
  /** One route of the widget on the screen: `ask('GET')`, `ask('PUT', '/answers', {…})`. */
  ask<T = Record<string, unknown>>(method: string, path?: string, body?: unknown, n?: number): Promise<{ status: number; body: T }>;
  told(): Promise<WidgetPublic & { state: string }>;
}

function page(storage = box(), widgets = true): Page {
  const p = { storage, n: 0, sent: [], shows: [] } as unknown as Page;
  p.scr = screen({
    width: 390,
    height: 844,
    remember: storage,
    show: (s) => void p.shows.push(s),
    ...(widgets
      ? {
          widget: async (n: number, port: InstrumentPort) => {
            p.port = port;
            p.sent.push(n);
            if (n === 0) {
              p.n = 0;
              return '';
            }
            const r = await port.fetch(`/v1/node/widget/${n}`);
            if (!r.ok) {
              throw new Refused('not_found');
            }
            p.n = n;
            return ((await r.json()) as WidgetPublic).title ?? 'widget';
          },
        }
      : {}),
  });
  p.ask = async (method, path = '', body, n = p.n) => {
    const r = await p.port.fetch(`/v1/node/widget/${n}${path}`, { method, ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json()) as never };
  };
  p.told = async () => (await p.ask<WidgetPublic & { state: string }>('GET')).body;
  p.node = createNode({ hub: base(), name: 'Kitchen', storage, heartbeatMs: 500, instruments: { screen: p.scr } });
  nodes.push(p.node);
  return p;
}
const row = (device: string) => hub.api.ok<{ presence: string }>('device_get', { device });
const online = (n: Node) => eventually('it to be a device', async () => n.state.is === 'online' && (await row(n.deviceId!)).presence === 'online');
async function paired(widgets = true): Promise<Page> {
  const p = page(box(), widgets);
  await p.node.pair((await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] })).code);
  p.node.start();
  await online(p.node);
  return p;
}
const show = (p: Page, widget: Record<string, unknown>, more: Record<string, unknown> = {}) => hub.api.ok<WidgetView>('widget_show', { device: p.node.alias!, widget, ...more });
const wait = (id: string, more: Record<string, unknown> = {}) => hub.api.ok<WidgetView>('widget_wait', { widget_id: id, wait_s: 20, ...more });
const get = (id: string) => hub.api.ok<WidgetView & { spec?: unknown }>('widget_get', { widget_id: id });
const showing = async (p: Page) => {
  const { properties } = (await hub.api.ok<{ router: { properties: Record<string, unknown> } }>('device_get', { device: p.node.alias! })).router;
  return [properties['screen.showing'], properties['screen.shown']];
};
const COOK = { title: 'Dinner', from: 'Claude', parts: [{ choice: 'cook', ask: 'What shall we cook?', options: ['Soup', 'Tacos'] }] };

beforeAll(async () => {
  hub = await startRealHub();
  files = mkdtempSync(join(tmpdir(), 'widget-'));
  await hub.api.ok('network_set', { ssid: 'lab-wifi' }); // a hub without one takes no devices
}, 60_000);
afterEach(() => nodes.splice(0).forEach((n) => n.stop()));
afterAll(async () => {
  await hub?.stop();
  rmSync(files, { recursive: true, force: true });
}, 30_000);

describe('a question', { timeout: 40_000 }, () => {
  it('is on the screen, over what is there; the answer is with who waits for it, and in nothing else', async () => {
    const p = await paired();
    await hub.api.ok('screen_show', { device: p.node.alias!, what: 'text', value: 'under it' });
    const from = (await hub.api.ok<{ cursor: string }>('events_read', { max_events: 1 })).cursor;
    const w = await show(p, COOK);
    expect(w).toMatchObject({ state: 'shown', title: 'Dinner', from: 'Claude', alias: p.node.alias, instance: 'screen' });
    expect(w).not.toHaveProperty('answers');
    await eventually('the hub to know', async () => (await showing(p)).join() === 'widget,Dinner');
    const told = await p.told();
    expect(told).toMatchObject({ widget: p.n, state: 'shown', asks: true, title: 'Dinner', answers: {}, verdicts: {}, pages: [{ parts: [{ choice: 'cook', options: ['Soup', 'Tacos'] }] }] });

    const waits = wait(w.widget_id);
    // What cannot be an answer is refused, and says why.
    expect(await p.ask('PUT', '/answers', { cook: 'Rice' })).toMatchObject({ status: 400 });
    expect(await p.ask('PUT', '/answers', { other: 1 })).toMatchObject({ status: 400 });
    expect(await p.ask('POST', '/end', { how: 'answered' })).toMatchObject({ status: 400 });
    expect(await p.ask('PUT', '/answers', { cook: 'Soup' })).toMatchObject({ status: 200 });
    expect(await get(w.widget_id)).toMatchObject({ state: 'shown', answers: { cook: 'Soup' } }); // so far
    expect(await p.ask('POST', '/end', { how: 'answered', answers: { cook: 'Tacos' } })).toEqual({ status: 200, body: { state: 'answered' } });
    p.scr.widgetGone(p.n);
    expect(await waits).toMatchObject({ state: 'answered', answers: { cook: 'Tacos' }, ended: expect.any(Number) });
    await eventually('what was under it', async () => (await showing(p)).join() === 'text,under it');
    expect(await p.ask('PUT', '/answers', { cook: 'Soup' })).toMatchObject({ status: 409 }); // it is over
    expect(await p.ask('POST', '/end', { how: 'declined' })).toEqual({ status: 200, body: { state: 'answered' } }); // said twice, once heard

    const { events } = await hub.api.ok<{ events: { type: string; fields?: Record<string, unknown> }[] }>('events_read', { since: from, max_events: 1000 });
    expect(events.filter((e) => e.type === 'widget.state').map((e) => e.fields)).toEqual(['shown', 'answered'].map((state) => ({ widget: w.widget_id, instance: 'screen', state })));
    expect(JSON.stringify(events)).not.toMatch(/Tacos|Soup/);
    expect(JSON.stringify(hub.lines)).not.toMatch(/Tacos|Soup/);
  });

  it('NOT NOW is an answer too: declined, with what there was', async () => {
    const p = await paired();
    const w = await show(p, { parts: [{ words: 'a' }, { number: 'b' }] });
    await p.ask('PUT', '/answers', { a: 'half' });
    await p.ask('POST', '/end', { how: 'declined' });
    expect(await wait(w.widget_id)).toMatchObject({ state: 'declined', unfinished: true, answers: { a: 'half' } });
  });

  it('a wrong description is refused with every mistake and its place, and shows nothing', async () => {
    const p = await paired();
    const r = await hub.api.call('widget_show', { device: p.node.alias!, widget: { parts: [{ choice: 'cook', options: ['Soup'] }, { chose: 'x' }] } });
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGS', message: expect.stringMatching(/parts\[0\]\.options: at least 2[^]*parts\[1\]: "chose" is no part/), details: { problems: [{ at: 'parts[0].options' }, { at: 'parts[1]' }] } } });
    expect(await hub.api.call('widget_show', { device: p.node.alias!, widget: { parts: [{ image: join(files, 'none.png') }] } })).toMatchObject({ ok: false });
    expect(p.sent).toEqual([]);
    expect((await hub.api.ok<{ widgets: WidgetView[] }>('widget_list', { device: p.node.alias! })).widgets).toEqual([]);
  });

  it('a page from before widgets says so in plain words, and it waits for a newer one', async () => {
    const p = await paired(false);
    expect(await show(p, COOK)).toMatchObject({ state: 'waiting', why: expect.stringMatching(/knows no widgets yet: its page or its app is older/) });
  });
});

describe('one at a time', { timeout: 40_000 }, () => {
  it('the next waits its turn and says for what; taken off, the next is up; its time over, it is gone', async () => {
    const p = await paired();
    const a = await show(p, COOK);
    const b = await show(p, { title: 'Second', parts: [{ words: 'x' }] });
    expect(b).toMatchObject({ state: 'waiting', why: 'after "Dinner", which is on that screen' });
    const first = p.n;
    expect(await hub.api.ok('widget_end', { widget_id: a.widget_id })).toMatchObject({ state: 'ended' });
    await eventually('the second', async () => (await get(b.widget_id)).state === 'shown');
    expect(p.sent).toEqual([first, p.n]); // the first was not taken off for a moment in between
    const c = await show(p, { title: 'Soon over', parts: [{ words: 'x' }] }, { for_s: 1 });
    expect(await wait(c.widget_id)).toMatchObject({ state: 'expired' }); // it never came up
    expect((await hub.api.ok<{ widgets: WidgetView[] }>('widget_list', { device: p.node.alias!, state: 'open' })).widgets.map((w) => w.title)).toEqual(['Second']);
    expect(await hub.api.ok('widget_remove', { widget_id: b.widget_id })).toEqual({ widget_id: b.widget_id, removed: true });
    await eventually('the screen to be free', () => p.n === 0);
    expect(existsSync(join(hub.home, 'widgets', b.widget_id))).toBe(false);
    expect(await hub.api.call('widget_get', { widget_id: b.widget_id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('for a screen that is away it waits, and is there when it is back; answers outlive a new page and a new hub', async () => {
    const p = await paired();
    p.node.stop('sleep');
    await eventually('it to be away', async () => (await row(p.node.deviceId!)).presence !== 'online');
    const w = await show(p, { title: 'Form', parts: [{ words: 'a' }, { words: 'b' }] });
    expect(w).toMatchObject({ state: 'waiting', why: 'the device is away' });
    const again = page(p.storage);
    again.node.start();
    await eventually('it to be shown', async () => (await get(w.widget_id)).state === 'shown');
    await again.ask('PUT', '/answers', { a: 'typed' });
    again.node.stop();
    const third = page(p.storage); // the tab was closed and opened: the same question, what was typed is in it
    third.node.start();
    await eventually('it to be there again', () => third.n);
    expect(await third.told()).toMatchObject({ answers: { a: 'typed' } });
    const was = third.sent.length;
    await hub.restart();
    await eventually('the hub to send it again', () => third.sent.length > was, 20_000);
    expect(third.n).toBe(third.sent[0]);
    await third.ask('POST', '/end', { how: 'answered', answers: { b: 'too' } });
    expect(await wait(w.widget_id)).toMatchObject({ state: 'answered', answers: { a: 'typed', b: 'too' } });
  });

  it('is another device\'s business to nobody; a device that leaves takes its questions along', async () => {
    const [p, q] = [await paired(), await paired()];
    const w = await show(p, COOK);
    await show(q, { parts: [{ words: 'x' }] });
    expect((await q.ask('GET', '', undefined, p.n)).status).toBe(404);
    expect((await q.ask('POST', '/end', { how: 'declined' }, p.n)).status).toBe(404);
    expect((await fetch(`${base()}/v1/node/widget/${p.n}`)).status).toBe(401);
    const { clients } = await hub.api.ok<{ clients: { id: string; node?: { device_id: string } | null }[] }>('client_list');
    await hub.api.ok('client_revoke', { id: clients.find((c) => c.node?.device_id === p.node.deviceId)!.id });
    expect(await wait(w.widget_id)).toMatchObject({ state: 'ended' });
  });
});

describe('files, both ways', { timeout: 40_000 }, () => {
  it('what it shows is copied, told by a path only this page has; what is given is a file of the hub\'s machine', async () => {
    const p = await paired();
    const pic = join(files, 'router.jpg');
    const jpeg = grayJpeg(320, 240, (x, y) => ((x ^ y) & 7) * 32);
    writeFileSync(pic, jpeg);
    const w = await show(p, { parts: [{ point: 'leak', image: pic }, { choice: 'c', options: [{ name: 'A', image: pic }, 'B'] }, { photo: 'photo', many: true }, { row: [{ image: pic }, { text: 'x' }] }] });
    rmSync(pic);
    const parts = (await p.told()).pages![0]!.parts as Record<string, any>[];
    const url = parts[0]!.image as string;
    expect(url).toMatch(new RegExp(`^/v1/node/widget/${p.n}/shown/show-1\\.jpg/[0-9a-f]{32}$`));
    expect([parts[1]!.options[0].image, parts[3]!.row[0].image]).toEqual([url, url]); // one copy
    const r = await fetch(base() + url);
    expect([r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength]).toEqual([200, 'image/jpeg', jpeg.length]);
    expect((await fetch(base() + url.replace(/.$/, (c) => (c === '0' ? '1' : '0')))).status).toBe(404); // a guess

    const give = (part: string, name: string, body = Uint8Array.from(jpeg)) =>
      p.port.fetch(`/v1/node/widget/${p.n}/files?for=${part}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body }).then(async (x) => ({ status: x.status, body: (await x.json()) as Record<string, unknown> }));
    const a = await give('photo', '../../IMG 1.JPG');
    expect(a).toEqual({ status: 201, body: { file: 'photo-1.jpg', name: 'IMG 1.JPG', type: 'image/jpeg', size: jpeg.length } });
    expect((await give('leak', 'x.jpg')).status).toBe(400); // that part asks for no file
    expect((await give('photo', 'x.jpg', new Uint8Array(0))).status).toBe(400);
    await p.ask('PUT', '/answers', { photo: [{ file: 'photo-1.jpg' }] });
    expect(await p.ask('PUT', '/answers', { photo: [{ file: 'widget.json' }] })).toMatchObject({ status: 400 });
    // What was given is there for the page that was opened anew.
    expect((await fetch(`${base()}${url.replace('show-1.jpg', 'photo-1.jpg')}`)).status).toBe(200);
    await p.ask('POST', '/end', { how: 'answered', answers: { leak: { x: 0.25, y: 0.5 }, c: 'B' } });
    const done = await wait(w.widget_id);
    const file = (done.answers!.photo as { file: string; name: string; size: number }[])[0]!;
    expect(file).toMatchObject({ file: join(hub.home, 'widgets', w.widget_id, 'photo-1.jpg'), name: 'IMG 1.JPG', size: jpeg.length });
    expect(readFileSync(file.file).equals(Buffer.from(jpeg))).toBe(true);
    expect(done.answers).toMatchObject({ leak: { x: 0.25, y: 0.5 }, c: 'B' });
  });

  it('with `feed` it becomes one entry: what was asked, what was said, and the photo', async () => {
    const p = await paired();
    const w = await show(p, { title: 'The fridge', parts: [{ words: 'milk', ask: 'Is there milk?' }, { switch: 'eggs', ask: 'And eggs?' }, { photo: 'pic' }] }, { feed: true });
    const jpeg = Uint8Array.from(grayJpeg(64, 48, (x, y) => (x * y) & 255));
    await p.port.fetch(`/v1/node/widget/${p.n}/files?for=pic&name=a.jpg`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: jpeg });
    await p.ask('POST', '/end', { how: 'answered', answers: { milk: '{half} a bottle', eggs: false, pic: [{ file: 'pic-1.jpg' }] } });
    const { entry } = await wait(w.widget_id);
    const r = await hub.api.ok<{ data: Record<string, unknown>; text: string; blobs: { hash: string; type: string }[] }>('record_get', { id: entry! });
    expect(r.data).toMatchObject({ title: 'The fridge', medium: 'photo', widget: w.widget_id });
    expect(r.text).toBe('Is there milk?\n{half} a bottle\n\nAnd eggs?\nno');
    expect(r.blobs).toHaveLength(1);
    expect(r.blobs[0]).toMatchObject({ type: 'image/jpeg' });
    p.scr.widgetGone(p.n);
    // One without a picture is its words.
    const b = await show(p, { title: 'Soup?', parts: [{ words: 'which', ask: 'Which?' }] }, { feed: true });
    await p.ask('POST', '/end', { how: 'answered', answers: { which: 'Leek' } });
    await hub.api.ok('screen_show', { device: p.node.alias!, what: 'entry', value: (await wait(b.widget_id)).entry! });
    expect(p.shows.at(-1)).toMatchObject({ what: 'text', text: 'Soup?\nWhich?\nLeek' });
  });
});

describe('a quiz', { timeout: 40_000 }, () => {
  const QUIZ = {
    title: 'Planets',
    parts: [
      { choice: 'q1', options: ['Mars', 'Jupiter'], right: 'Jupiter', because: 'It turns in ten hours.' },
      { words: 'q2', right: ['Ganymede', 'Jupiter III'] },
      { words: 'say', optional: true },
    ],
  };

  it('says after each how it went, once, and the page never has the right answer before', async () => {
    const p = await paired();
    const w = await show(p, { ...QUIZ, quiz: 'each' });
    const told = JSON.stringify(await p.told());
    expect(told).not.toMatch(/Ganymede|ten hours|"right"/);
    expect(told).toContain('"judged":true');
    expect((await p.ask('POST', '/check', { part: 'q1' })).status).toBe(400); // not answered yet
    await p.ask('PUT', '/answers', { q1: 'Mars' });
    expect(await p.ask('POST', '/check', { part: 'q1' })).toEqual({ status: 200, body: { right: false, answer: 'Jupiter', because: 'It turns in ten hours.' } });
    await p.ask('PUT', '/answers', { q1: 'Jupiter' }); // too late
    expect((await p.told()).answers).toEqual({ q1: 'Mars' });
    expect(await get(w.widget_id)).toMatchObject({ quiz: { right: 0, of: 2 } });
    expect(await p.ask('POST', '/end', { how: 'answered', answers: { q2: ' ganymede' } })).toMatchObject({ body: { state: 'answered', quiz: { right: 1, of: 2, verdicts: { q1: { right: false }, q2: { right: true, answer: 'Ganymede' } } } } });
    expect(await wait(w.widget_id)).toMatchObject({ quiz: { right: 1, of: 2, answers: { q1: false, q2: true } } });
  });

  it('at the end, or never: then the page is not told, and who asked is', async () => {
    const p = await paired();
    const a = await show(p, { ...QUIZ, quiz: 'end' });
    await p.ask('PUT', '/answers', { q1: 'Jupiter', q2: 'Io' });
    expect((await p.ask('POST', '/check', { part: 'q1' })).status).toBe(400);
    expect((await p.ask('POST', '/end', { how: 'answered' })).body).toMatchObject({ quiz: { right: 1, of: 2 } });
    p.scr.widgetGone(p.n);
    expect(await wait(a.widget_id)).toMatchObject({ quiz: { right: 1, of: 2 } });
    const b = await show(p, { ...QUIZ, quiz: 'never' });
    expect((await p.ask('POST', '/end', { how: 'answered', answers: { q1: 'Jupiter', q2: 'Io' } })).body).toEqual({ state: 'answered' });
    expect(await wait(b.widget_id)).toMatchObject({ quiz: { right: 1, of: 2 } });
  });
});

describe('a page of one\'s own', { timeout: 40_000 }, () => {
  it('runs as nobody, with `fractonica` in it; what it says comes one by one, and its answer ends it', async () => {
    const p = await paired();
    const w = await show(p, { title: 'Map', html: '<!doctype html><html><head><title>Map</title></head><body>x</body></html>' });
    const told = await p.told();
    const r = await fetch(base() + told.html!);
    expect(r.headers.get('content-security-policy')).toMatch(/^sandbox(?!.*allow-same-origin)/);
    expect(await r.text()).toMatch(/^<!doctype html><html><head><style>:root\{color-scheme:dark[^]*<\/style><script>[^]*window\.fractonica[^]*<\/script><title>Map/);
    const first = wait(w.widget_id, { said: 0 });
    await p.ask('POST', '/say', { value: { at: 1 } });
    expect(await first).toMatchObject({ state: 'shown', said: [{ at: 1 }] });
    const next = wait(w.widget_id, { said: 1 });
    await pause(200);
    await p.ask('POST', '/say', { value: 'two' });
    expect(await next).toMatchObject({ said: [{ at: 1 }, 'two'] });
    expect((await p.ask('POST', '/say', { value: 'x'.repeat(70_000) })).status).toBe(413);
    await p.ask('POST', '/say', { value: { lat: 1.5 }, last: true });
    expect(await wait(w.widget_id)).toMatchObject({ state: 'answered', answers: { lat: 1.5 } });
  });
});

describe('an app\'s screen (trait lent)', { timeout: 40_000 }, () => {
  /** An app as a device: its screen says `ok` at once, and how it went later, as the page inside it says. */
  async function app() {
    const p = { how: 'up' as string | null, shown: [] as Record<string, unknown>[], access: 'open' };
    let port!: InstrumentPort;
    const scr: Instrument = {
      cap: 'fr.display',
      traits: { width: 375, height: 667, color: 'rgb565', page: true, touch: true, lent: true },
      properties: () => ({ showing: 'clock', shown: '', access: p.access }),
      attach: (x) => void (port = x),
      command: (name, a) => {
        if (name !== 'show') {
          throw new Refused('unsupported');
        }
        if (p.access !== 'open') {
          throw new Refused('unsupported');
        }
        p.shown.push(a);
        setTimeout(() => p.how && port.event('showed', { ref: a.ref, how: p.how }), 30);
      },
    };
    const storage = box();
    const node = createNode({ hub: base(), name: 'iPhone', storage, heartbeatMs: 500, instruments: { screen: scr } });
    nodes.push(node);
    await node.pair((await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] })).code);
    node.start();
    await online(node);
    const token = (JSON.parse(storage.getItem('fractonica.node')!) as { token: string }).token;
    return Object.assign(p, {
      node,
      token,
      allow: (a: string) => {
        p.access = a;
        port.changed('access', a);
      },
    });
  }

  it('its page has a key of its own, which opens what the screen shows and nothing else', async () => {
    const a = await app();
    const info = (await (await fetch(`${base()}/v1`)).json()) as { screens?: boolean };
    const made = await fetch(`${base()}/v1/me/screen`, { method: 'POST', headers: { authorization: `Bearer ${a.token}` } });
    // A hub without its page built has no screens to lend; the test hub has none unless one was built.
    expect(made.status).toBe(info.screens ? 201 : 404);
    if (!info.screens) {
      return;
    }
    const { key, page: at } = (await made.json()) as { key: string; page: string };
    expect([key.slice(0, 3), at]).toEqual(['fs_', '/device']);
    const by = (path: string, method = 'GET') => fetch(base() + path, { method, headers: { authorization: `Bearer ${key}` } }).then((r) => r.status);
    await hub.api.ok('widget_show', { device: a.node.alias!, widget: COOK });
    const n = Number(a.shown.at(-1)!.show_id);
    expect(await by(`/v1/node/widget/${n}`)).toBe(200);
    for (const [path, method] of [['/v1/me', 'GET'], ['/v1/me', 'DELETE'], ['/v1/me/screen', 'POST'], ['/v1/me/move', 'POST'], ['/v1/records', 'GET'], ['/v1/node/audio/1', 'GET']] as const) {
      expect(await by(path, method), `${method} ${path}`).toBe(403);
    }
    expect(await fetch(`${base()}/v1/node/widget/${n}`, { headers: { authorization: `Bearer ${key.slice(0, -2)}xx` } }).then((r) => r.status)).toBe(401);
    expect(JSON.stringify(hub.lines)).not.toContain(key);
  });

  it('a show is done when the page inside says so: up, not to be shown, or silence', async () => {
    const a = await app();
    const text = () => hub.api.call('screen_show', { device: a.node.alias!, what: 'text', value: 'hi' });
    expect(await text()).toMatchObject({ ok: true });
    expect(a.shown.at(-1)).toMatchObject({ what: 'text', text: 'hi', ref: expect.any(Number) });
    a.how = 'unsupported';
    expect(await text()).toMatchObject({ ok: false, error: { code: 'CAPABILITY_UNSUPPORTED' } });
    a.how = 'failed';
    expect(await hub.api.ok('widget_show', { device: a.node.alias!, widget: COOK })).toMatchObject({ state: 'waiting', why: 'it could not show it' });
  });

  it('switched off on the phone, a question waits, and comes up when it is switched on', async () => {
    const a = await app();
    a.allow('off');
    await pause(300);
    const w = await hub.api.ok<WidgetView>('widget_show', { device: a.node.alias!, widget: COOK });
    expect(w).toMatchObject({ state: 'waiting', why: expect.stringMatching(/switched off on the device/) });
    a.allow('open');
    await eventually('it to be up', async () => (await get(w.widget_id)).state === 'shown');
  });
});

describe('the page\'s rules', () => {
  it('an old Safari gets the one word its wasm needs, and nobody else does', () => {
    const iphone = (v: string) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${v} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v.replace('_', '.')} Mobile/15E148 Safari/604.1`;
    // An app's own web view says no Version/ and no Safari/.
    const inApp = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
    expect([iphone('15_8'), inApp, iphone('17_4'), chrome, ''].map(oldWebKit)).toEqual([true, true, false, false, false]);
    expect(pageCsp('desk.local:7424', [], iphone('15_8'))).toContain("'unsafe-eval'");
    expect(pageCsp('desk.local:7424', [], chrome)).not.toContain("'unsafe-eval'");
  });
});
