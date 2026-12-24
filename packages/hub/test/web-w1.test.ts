// WEB-1 stage A (design web-device-w1): a browser that is a device. A real hub process, and @fractonica/node (what the
// page is built on) as the device: paired by a code, shown things, pressed, played to, asked for pictures, taken over by
// a second window, revoked, and the hub restarted under it. What the page draws is tested in Chrome, not here.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { Job } from '@fractonica/protocol';
import { encodePresenceHello } from '@fractonica/protocol/gen';
import { parseJpegBlock } from '@fractonica/sdk/camera';

import { button, camera, createNode, type Instrument, microphone, type Node, type NodeState, type NodeStorage, screen, type Show, type Sound, speaker, touch, type ViewValues } from '../../node/src/index.ts';
import { grayJpeg } from '../../../tools/fake-camera.ts';
import { FakeNode } from './fake-node.ts';
import { type RealHub, startRealHub } from './real-hub.ts';
import { api } from './records-util.ts';

const PAD = 'aabbcc2b0001';
let hub: RealHub;
let pad: FakeNode;
let files: string;

async function eventually<T>(what: string, get: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(get).catch(() => null);
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const port = () => `http://127.0.0.1:${Number(hub.lines.findLast((l) => l.event === 'listening')!.client_port)}`;

function box(): NodeStorage & { all: Map<string, string> } {
  const all = new Map<string, string>();
  return { all, getItem: (k) => all.get(k) ?? null, setItem: (k, v) => void all.set(k, v), removeItem: (k) => void all.delete(k) };
}

/** A sound that is heard at once, and what was in it. */
class Ear implements Sound {
  static all: Ear[] = [];
  heard: number[] = [];
  rate: number;
  loud = 0;
  over = false;
  slow: number;
  gaps = 0;
  constructor(rate: number, slow = 0) {
    this.rate = rate;
    this.slow = slow;
    Ear.all.push(this);
  }
  get played() {
    return this.heard.length;
  }
  async write(pcm: Int16Array) {
    if (!this.over) {
      this.heard.push(...pcm);
      await pause(this.slow);
    }
  }
  drain = async () => undefined;
  stop() {
    this.over = true;
  }
  volume(v: number) {
    this.loud = v;
  }
}

interface Page {
  node: Node;
  states: NodeState[];
  shows: Show[];
  drawn: [string, Record<string, unknown>][];
  values: ViewValues[];
  btn: ReturnType<typeof button>;
  scr: ReturnType<typeof screen>;
  spk: ReturnType<typeof speaker>;
  tch: ReturnType<typeof touch>;
  identified: number[];
  size: { w: number; h: number };
  refuse?: Error;
}
const pages: Page[] = [];
/** What the page is, without a page. */
function page(storage: NodeStorage, o: { hub?: string | (() => readonly string[]); slow?: number; more?: Record<string, Instrument> } = {}): Page {
  const p = { states: [], shows: [], drawn: [], values: [], identified: [], size: { w: 800, h: 480 } } as unknown as Page;
  p.btn = button();
  p.scr = screen({
    width: () => p.size.w,
    height: () => p.size.h,
    touch: true,
    remember: storage,
    show: (s) => {
      if (p.refuse) {
        throw p.refuse;
      }
      p.shows.push(s);
    },
    draw: (c, a) => {
      p.drawn.push([c, a]);
      return c === 'ui_load' ? { widgets: (a.layout as { widgets: unknown[] }).widgets.length } : undefined;
    },
    values: (v) => p.values.push(v),
  });
  p.tch = touch({ width: () => p.size.w, height: () => p.size.h, display: 1 });
  p.spk = speaker({ open: (rate) => new Ear(rate, o.slow) });
  p.node = createNode({
    ...(o.hub === undefined ? { hub: port() } : o.hub ? { hub: o.hub } : {}),
    name: 'Kitchen Tablet',
    storage,
    heartbeatMs: 500,
    instruments: { screen: p.scr, button: p.btn, touch: p.tch, speaker: p.spk, ...o.more },
    onState: (s) => p.states.push(s),
    onIdentify: (ms) => p.identified.push(ms),
  });
  pages.push(p);
  return p;
}
const code = async (more: Record<string, unknown> = {}) => (await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'], ...more })).code;
async function paired(o: Parameters<typeof page>[1] = {}, storage = box()): Promise<Page> {
  const p = page(storage, o);
  await p.node.pair(await code());
  p.node.start();
  await online(p);
  return p;
}
const online = (p: Page, ms?: number) => eventually('the page to be a device', async () => p.node.state.is === 'online' && (await row(p.node.deviceId!)).presence === 'online', ms);

interface Row { device_id: string; addr: number; net: number; alias: string; alias_rev: number; presence: string; tags: string[]; board: string }
const row = (device: string) => hub.api.ok<Row>('device_get', { device });
const send = (p: Page, command: string, args: Record<string, unknown> = {}) =>
  hub.api.ok<{ results: { status: string; fields?: any; error?: string }[] }>('command_send', { selector: p.node.alias!, command, args }).then((r) => r.results[0]!);
const show = (p: Page, input: Record<string, unknown>) => hub.api.ok<{ shown: string; what: string; show_id?: number }>('screen_show', { device: p.node.alias!, ...input });
/** What the hub holds of its properties: `screen.showing`. */
const state = async (p: Page) => (await hub.api.ok<{ router: { properties: Record<string, any> } }>('device_get', { device: p.node.alias! })).router.properties;
type Ev = { type: string; device?: string; fields?: any };
/** What this device said, from now on. */
async function hears(p: Page) {
  const from = (await hub.api.ok<{ cursor: string }>('events_read', { max_events: 1 })).cursor;
  return async (type: string) => (await hub.api.ok<{ events: Ev[] }>('events_read', { since: from, selector: p.node.alias!, max_events: 1000 })).events.filter((e) => e.type === type).map((e) => e.fields ?? {});
}
const get = (path: string, token?: string, headers: Record<string, string> = {}) => fetch(path.startsWith('http') ? path : port() + path, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const tokenOf = (s: NodeStorage) => (JSON.parse(s.getItem('fractonica.node')!) as { token: string }).token;

beforeAll(async () => {
  hub = await startRealHub();
  files = mkdtempSync(join(tmpdir(), 'web-w1-'));
  await hub.api.ok('network_set', { ssid: 'lab-wifi' });
  await hub.api.ok('device_enroll', { device_id: PAD, chip: 'esp32c6', profile: 'pad', alias: 'pad' });
  const r = await row('pad');
  pad = new FakeNode({ mac: PAD, addr: r.addr, net: r.net, alias: 'pad', aliasRev: r.alias_rev, epoch: 21, fwPrefix: '0a0b0c0d0e0f0a0c', hub: { tcp: hub.node.tcp, udp: hub.node.udp } });
  pad.describeAs([{ port: 1, cap_id: 1, name: 'button' }]);
  await pad.connect();
}, 60_000);
afterEach(() => {
  pages.splice(0).forEach((p) => p.node.stop());
  Ear.all = [];
});
afterAll(async () => {
  pad?.close();
  await hub?.stop();
  rmSync(files, { recursive: true, force: true });
}, 30_000);

describe('a page becomes a device', { timeout: 40_000 }, () => {
  it('with one code: named, online, described, and nothing but a device', async () => {
    const s = box();
    const p = await paired({}, s);
    expect(p.node.alias).toBe('kitchen-tablet');
    expect(await row('kitchen-tablet')).toMatchObject({ device_id: p.node.deviceId, board: 'browser', presence: 'online', tags: expect.arrayContaining(['app']) });
    expect(parseInt(p.node.deviceId!.slice(0, 2), 16) & 3).toBe(2); // its own making, never a board's
    expect(p.states.map((x) => x.is)).toEqual(['connecting', 'online']);
    const caps = (await hub.api.ok<{ device: { instances: { name: string; cap: string; port: number; traits: any }[] } }>('capability_list', { device: p.node.alias! })).device;
    expect(caps.instances.filter((c) => c.port > 0 && c.port < 240).map((c) => [c.name, c.cap])).toEqual([['screen', 'fr.display'], ['button', 'fr.button'], ['touch', 'fr.touch'], ['speaker', 'fr.audio_out']]);
    expect(caps.instances.find((c) => c.name === 'screen')!.traits).toMatchObject({ width: 800, height: 480, page: true, ui: true, touch: true });
    await eventually('its state', async () => (await state(p))['screen.showing'] === 'clock' && (await state(p))['speaker.volume'] === 60);
    // It may not look at the journal, nor at the fleet.
    for (const path of ['/v1/records', '/v1/op/device_list']) {
      expect((await get(path, tokenOf(s))).status, path).toBeGreaterThanOrEqual(400);
    }
    const list = await hub.api.ok<{ clients: { name: string; kind: string; scopes: string[] }[] }>('client_list');
    expect(list.clients.find((c) => c.name === 'Kitchen Tablet')).toMatchObject({ kind: 'browser', scopes: ['node'] });
  });

  it('a wrong code is a plain refusal; the whole link works as well as the code', async () => {
    const p = page(box(), { hub: '' });
    await expect(p.node.pair(`fractonica://pair?hub=${encodeURIComponent(port())}&code=AAAA-AAAA`)).rejects.toMatchObject({ name: 'HubRefusal' });
    expect(p.node.state.is).toBe('unpaired');
    await p.node.pair(`${port()}/device#code=${await code()}`);
    p.node.start();
    await online(p);
  });

  it('PAIR for a browser gives the address that opens and pairs it, and a device\'s rights alone', async () => {
    const made = await hub.api.ok<{ code: string; page: string; page_addr?: string; link: string; url: string }>('pairing_make', { kind: 'browser', name: 'Hall & co #1' });
    expect(made.page).toBe(`${made.url}/device#code=${made.code}&name=Hall%20%26%20co%20%231`); // a test hub has no name: the lab hub's is http://<hub>.local
    const s = box();
    const p = page(s, { hub: '' });
    await p.node.pair(made.page);
    p.node.start();
    await online(p);
    expect((await get('/v1/records', tokenOf(s))).status).toBe(403);
    const client = (await hub.api.ok<{ clients: { name: string; kind: string; scopes: string[] }[] }>('client_list')).clients.find((c) => c.name === 'Hall & co #1');
    expect(client).toMatchObject({ kind: 'browser', scopes: ['node'] });
    // The app's own answer is as it was; another base, given by hand, is the only one there is.
    expect(await hub.api.ok('pairing_make', {})).not.toHaveProperty('page');
    const by = await hub.api.ok<{ page: string }>('pairing_make', { kind: 'browser', hub_url: 'http://hall.example:7424' });
    expect(by.page).toMatch(/^http:\/\/hall\.example:7424\/device#code=[A-Z0-9-]+$/);
    expect(by).not.toHaveProperty('page_addr');
  });

  it('it is renamed, found again after it was closed, and says goodbye', async () => {
    const s = box();
    const p = await paired({}, s);
    await hub.api.ok('device_update', { device: p.node.alias!, alias: 'hall' });
    await eventually('its new name', () => p.node.alias === 'hall');
    await send(p, 'node.identify', { ms: 1500 }).catch(() => null);
    p.node.stop('sleep');
    await eventually('it to be gone', async () => (await row('hall')).presence !== 'online', 3000);
    const again = page(s); // the page is loaded anew: the same device
    again.node.start();
    await online(again);
    expect(again.node.alias).toBe('hall');
    expect((await hub.api.ok<{ devices: Row[] }>('device_list')).devices.filter((d) => d.device_id === p.node.deviceId)).toHaveLength(1);
  });

  it('opened a second time it moves there, and comes back when it is asked to', async () => {
    const s = box();
    const one = await paired({}, s);
    const two = page(s);
    two.node.start();
    await online(two);
    await eventually('the first to know', () => one.node.state.is === 'elsewhere');
    await pause(1500);
    expect(one.node.state.is).toBe('elsewhere'); // it does not fight for it
    expect(two.node.state.is).toBe('online');
    one.node.start(); // USE HERE
    await online(one);
    await eventually('the second to know', () => two.node.state.is === 'elsewhere');
    expect(await send(one, 'speaker.set_volume', { volume: 20 })).toMatchObject({ status: 'ok' });
    expect(one.spk.volume).toBe(20);
  });

  it('goes on from another address of its hub: the same device, and the old page is out of it', async () => {
    const p = await paired();
    const [id, alias] = [p.node.deviceId!, p.node.alias!];
    const { code: c } = await p.node.move();
    const q = page(box(), { hub: '' }); // it knows only what the link says, as a page at a new address
    await q.node.pair(`${port()}/device#code=${c}&id=${id}&name=Another`);
    q.node.start();
    await online(q);
    expect([q.node.deviceId, q.node.alias]).toEqual([id, alias]);
    await eventually('the old one to stop', () => p.node.state.is !== 'online' && p.node.state.is !== 'connecting');
    await pause(700);
    expect((await row(id)).presence).toBe('online');
    expect(q.node.state.is).toBe('online');
    const { devices } = await hub.api.ok<{ devices: { device_id: string; alias: string }[] }>('device_list');
    expect(devices.filter((d) => d.alias.startsWith(alias))).toHaveLength(1);
  });

  it('with several addresses it takes the next where one does not answer, and stays with the one that did', async () => {
    const dead = await new Promise<string>((r) => {
      const s = createServer().listen(0, '127.0.0.1', () => {
        const a = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
        s.close(() => r(a)); // nobody is there: refused at once
      });
    });
    // Takes the connection and says nothing, as an address does that is another machine's now.
    const taken: Socket[] = [];
    const mute = createServer((s) => void taken.push(s.on('error', () => undefined)));
    await new Promise<void>((r) => mute.listen(0, '127.0.0.1', r));
    const silent = `http://127.0.0.1:${(mute.address() as AddressInfo).port}`;
    const s = box();
    const before = await paired({}, s);
    const id = before.node.deviceId;
    before.node.stop();
    const p = page(s, { hub: () => [dead, silent, `${port()}/`] }); // the page loaded again, its address gone
    try {
      const t0 = performance.now();
      p.node.start();
      await online(p, 9000);
      expect(performance.now() - t0).toBeGreaterThan(3500); // the silent one was waited for, once
      expect([p.node.hub, p.node.deviceId]).toEqual([port(), id]);
      // What it says beside its socket goes there too.
      expect((await p.node.move()).code).toMatch(/\w/);
      p.node.stop();
      const t1 = performance.now();
      p.node.start();
      await online(p);
      expect(performance.now() - t1).toBeLessThan(3000);
    } finally {
      p.node.stop();
      taken.forEach((s) => s.destroy());
      mute.close();
    }
  });

  it('removed by its owner it stops; the hub restarted, it is back within five seconds', async () => {
    const gone = await paired();
    const stays = await paired();
    const list = await hub.api.ok<{ clients: { id: string; node?: { device_id: string } | null }[] }>('client_list');
    await hub.api.ok('client_revoke', { id: list.clients.find((c) => c.node?.device_id === gone.node.deviceId)!.id });
    await eventually('it to be told', () => gone.node.state.is === 'refused');
    expect(gone.node.state.why).toMatch(/pair it again/);
    await show(stays, { what: 'text', value: 'still here' });
    const at = port();
    await hub.restart();
    expect(port()).toBe(at);
    void pad.boot(); // the board comes back too
    await online(stays, 5000);
    await eventually('what it shows', async () => (await state(stays))['screen.shown'] === 'still here');
  });

  it('the socket is for its own device: a hello for another is not heard, and no token opens nothing', async () => {
    const s = box();
    const p = await paired({}, s);
    p.node.stop();
    const closed = (first: unknown) =>
      new Promise<{ code: number; reason: string }>((r) => {
        const ws = new WebSocket(`${port().replace('http', 'ws')}/v1/node`);
        ws.onopen = () => ws.send(typeof first === 'string' ? first : JSON.stringify(first));
        ws.onclose = (e) => r({ code: e.code, reason: e.reason });
      });
    expect(await closed({ t: 'node.hello', v: 1, token: 'nonsense' })).toMatchObject({ code: 4401 });
    expect(await closed({ t: 'node.hello', v: 9, token: tokenOf(s) })).toMatchObject({ code: 4409 });
    expect(await closed('what?')).toMatchObject({ code: 4400 });
    const app = await hub.api.ok<{ code: string }>('pairing_make', {});
    const t = await api(port()).post('/v1/pair', { code: app.code, name: 'App' });
    expect(await closed({ t: 'node.hello', v: 1, token: t.body.token })).toMatchObject({ code: 4403 });
    // The pad's own id, said on this page's socket.
    const { packEnvelope } = await import('@fractonica/protocol/wire');
    const ws = new WebSocket(`${port().replace('http', 'ws')}/v1/node`);
    const heard: unknown[] = [];
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(JSON.stringify({ t: 'node.hello', v: 1, token: tokenOf(s) }));
    ws.onmessage = (m) => {
      heard.push(m.data);
      if (typeof m.data === 'string') {
        const r = pad.opts;
        const body = encodePresenceHello({ mac: Buffer.from(PAD, 'hex'), chip: 255, fw_id_prefix: new Uint8Array(8), descriptor_hash: 1, board_hash: 1, role: 'node', caps: 2, hb_interval_ms: 1000, alias: 'pad', alias_rev: 99 });
        ws.send(packEnvelope({ header: { flags: 1, cls: 1, kind: 1, seq: 1, net: r.net, src: r.addr, dst: 0, epoch: 900, ttl: 0x22, port: 0 }, prefix: { type: 'none' }, body } as never) as Uint8Array<ArrayBuffer>);
      }
    };
    await pause(1200);
    expect(heard.filter((x) => typeof x !== 'string')).toEqual([]);
    expect(await row('pad')).toMatchObject({ presence: 'online' });
    ws.close();
  });
});

describe('its screen', { timeout: 40_000 }, () => {
  it('shows words, for a time, then the clock again', async () => {
    const p = await paired();
    expect(await show(p, { what: 'text', value: 'Dinner', color: '#ffd000', emoji: '🍲', for_s: 1 })).toMatchObject({ what: 'text', shown: 'Dinner' });
    expect(p.shows).toEqual([{ what: 'text', text: 'Dinner', color: 0xffd000, emoji: '🍲' }]);
    await eventually('the hub to know', async () => (await state(p))['screen.shown'] === 'Dinner');
    await eventually('the clock again', () => p.shows.at(-1)!.what === 'clock', 3000);
    await eventually('the hub to know', async () => (await state(p))['screen.showing'] === 'clock');
    // Without the hub's op, as one command, like a binding or a script would.
    expect(await send(p, 'screen.show', { what: 'text', text: 'hi' })).toMatchObject({ status: 'ok' });
    expect(p.shows.at(-1)).toMatchObject({ what: 'text', text: 'hi', color: 0xffffff });
    expect(await send(p, 'screen.show', { what: 'image' })).toMatchObject({ status: 'invalid_args' });
  });

  it('shows a file: the hub keeps it, only this page is told where, and it comes in pieces', async () => {
    const s = box();
    const p = await paired({}, s);
    const film = join(files, 'porch.mp4');
    writeFileSync(film, Buffer.from(Array.from({ length: 5000 }, (_, i) => i & 255)));
    const r = await show(p, { what: 'video', file: film });
    rmSync(film);
    const last = p.shows.at(-1) as Show & { what: 'video' };
    expect(last).toMatchObject({ what: 'video', name: 'porch.mp4', type: 'video/mp4' });
    const whole = await get(last.url);
    expect([whole.status, whole.headers.get('content-type'), (await whole.arrayBuffer()).byteLength]).toEqual([200, 'video/mp4', 5000]);
    const part = await get(last.url, undefined, { range: 'bytes=100-103' });
    expect([part.status, part.headers.get('content-range'), [...new Uint8Array(await part.arrayBuffer())]]).toEqual([206, 'bytes 100-103/5000', [100, 101, 102, 103]]);
    expect((await get(last.url.replace(/.$/, (c) => (c === '0' ? '1' : '0')))).status).toBe(404); // a guess
    expect((await get(`/v1/node/shown/${r.show_id}`)).status).toBe(401);
    const other = box();
    const q = await paired({}, other);
    expect((await get(`/v1/node/shown/${r.show_id}`, tokenOf(other))).status).toBe(404); // another page's
    q.node.stop();
    // The next thing takes its place, and the file is gone.
    await show(p, { what: 'clock' });
    await eventually('the file to go', async () => (await get(last.url)).status === 404);
    await expect(show(p, { what: 'image', file: join(files, 'none.png') })).rejects.toThrow();
  });

  it('shows a page of one\'s own in a closed frame, or an address', async () => {
    const p = await paired();
    await show(p, { what: 'page', html: '<h1>Lights</h1><script>1</script>' });
    const own = p.shows.at(-1) as Show & { what: 'page' };
    expect(own).toMatchObject({ what: 'page', own: true });
    const r = await get(own.url);
    expect(r.headers.get('content-security-policy')).toMatch(/^sandbox/);
    expect(r.headers.get('content-security-policy')).not.toMatch(/allow-same-origin/);
    expect(await r.text()).toContain('<h1>Lights</h1>');
    await show(p, { what: 'page', value: 'https://example.org/a' });
    expect(p.shows.at(-1)).toEqual({ what: 'page', name: 'https://example.org/a', url: 'https://example.org/a', own: false });
    for (const bad of ['javascript:alert(1)', 'file:///etc/hosts', 'https://me:secret@example.org/']) {
      await expect(show(p, { what: 'page', value: bad }), bad).rejects.toThrow(/address/);
    }
    expect(await send(p, 'screen.show', { what: 'page', text: 'javascript:alert(1)' })).toMatchObject({ status: 'invalid_args' });
  });

  it('shows what a board says, while it says it, and may watch nothing else', async () => {
    const s = box();
    const p = await paired({}, s);
    pad.state(1, 1, new Uint8Array([8, 0]));
    await show(p, { what: 'view', value: 'pad/button' });
    expect(p.shows.at(-1)).toMatchObject({ what: 'view', name: 'pad/button', cap: 'fr.button', by: 'values' });
    await eventually('the value', () => p.values.at(-1)?.values.length);
    const before = JSON.stringify(p.values.at(-1));
    pad.state(1, 1, new Uint8Array([8, 1]));
    await eventually('the next value', () => JSON.stringify(p.values.at(-1)) !== before);
    expect(p.values.at(-1)).toMatchObject({ online: true });
    const door = (device: string, instance: string) =>
      new Promise<{ code: number; reason: string }>((r) => {
        const ws = new WebSocket(`${port().replace('http', 'ws')}/v1/stream`);
        ws.onopen = () => ws.send(JSON.stringify({ t: 'stream.hello', v: 1, token: tokenOf(s), device, instance }));
        ws.onclose = (e) => r({ code: e.code, reason: e.reason });
      });
    expect(await door('pad', 'button')).toMatchObject({ code: 4403 });
    await expect(show(p, { what: 'view', value: 'pad/nothing' })).rejects.toThrow(/no instance nothing/);
  });

  it('shows a camera of another page live, and lets go of it with the next thing', async () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 1, 2, 3, 4, 0xff, 0xd9]);
    const cam = camera({ open: async () => ({ take: async () => (await pause(20), { jpeg, width: 640, height: 480 }), close: () => undefined }) });
    const q = await paired({ more: { cam } });
    const s = box();
    const p = await paired({}, s);
    const name = `${q.node.alias}/cam`;
    await show(p, { what: 'view', value: name });
    expect(p.shows.at(-1)).toMatchObject({ what: 'view', cap: 'fr.camera', by: 'live', device: q.node.deviceId, instance: 'cam' });
    const blocks: Uint8Array[] = [];
    const notes: (string | null)[] = [];
    const view = p.shows.at(-1) as Show & { what: 'view' };
    const leave = view.watch({ block: (b) => blocks.push(b), note: (w) => notes.push(w) });
    await eventually('pictures', () => blocks.length > 5);
    expect(parseJpegBlock(blocks[0]!)).toMatchObject({ width: 640, height: 480, quality: expect.any(Number) });
    expect([...parseJpegBlock(blocks[0]!).jpeg]).toEqual([...jpeg]);
    await show(p, { what: 'text', value: 'enough' });
    await eventually('the door to close', () => notes.length > 2);
    expect(notes).toEqual(['starting', null, expect.stringMatching(/.+/)]);
    leave();
    await eventually('the camera to rest', async () => (await state(q))['cam.streaming'] === false);
  });

  it('is there again when the page is loaded anew, unless its time was over', async () => {
    const s = box();
    const p = await paired({}, s);
    await show(p, { what: 'page', html: '<b>panel</b>' });
    p.node.stop();
    const again = page(s);
    again.node.start();
    await eventually('the page to be back', () => again.shows.at(-1)?.what === 'page');
    await online(again);
    await show(again, { what: 'text', value: 'soon', for_s: 1 });
    again.node.stop();
    await pause(1100);
    const third = page(s);
    third.node.start();
    await online(third);
    await pause(200);
    expect(third.shows).toEqual([]);
    expect(third.scr.shown.what).toBe('clock');
  });

  it('takes what boards draw too, and layouts, whose buttons can be pressed', async () => {
    const p = await paired();
    expect(await send(p, 'screen.text', { x: 4, y: 4, text: 'hello', size: 2 })).toMatchObject({ status: 'ok' });
    expect(p.drawn[0]).toEqual(['text', expect.objectContaining({ x: 4, y: 4, text: 'hello', size: 2, color: 0xffffff })]);
    await eventually('the hub to know', async () => (await state(p))['screen.showing'] === 'drawing');
    const layout = { bg: 0, widgets: [{ id: 'ok', kind: 'button', x: 10, y: 10, w: 100, h: 40, text: 'OK' }] };
    expect(await send(p, 'screen.ui_load', { layout })).toMatchObject({ status: 'ok', fields: { widgets: 1 } });
    const said = await hears(p);
    p.scr.ui('ok', 'clicked');
    await eventually('the press', async () => (await said('screen.ui'))[0]?.id === 'ok');
    expect(await send(p, 'screen.refresh', {})).toMatchObject({ status: 'unsupported' });
    await expect(show(await paired(), { what: 'text', value: '' })).rejects.toThrow(/needs value/);
  });

  it('a screen that refuses keeps what it had, and so does the hub', async () => {
    const p = await paired();
    await show(p, { what: 'text', value: 'first' });
    p.refuse = new Error('no');
    await expect(show(p, { what: 'text', value: 'second' })).rejects.toThrow();
    expect((await state(p))['screen.shown']).toBe('first');
    await expect(hub.api.ok('screen_show', { device: 'pad', what: 'clock' })).rejects.toThrow(/no screen/);
  });
});

describe('pressing, hearing, seeing', { timeout: 40_000 }, () => {
  it('a press is a press: at once, in order, clicks counted, a long one', async () => {
    const p = await paired();
    const said = await hears(p);
    p.btn.click();
    p.btn.click();
    await eventually('the click', async () => (await said('button.click'))[0]?.count === 2);
    expect([(await said('button.down')).length, (await said('button.up')).length]).toEqual([2, 2]);
    p.btn.press();
    await eventually('the long press', async () => (await said('button.long_press'))[0]?.held_ms >= 590);
    expect((await state(p))['button.pressed']).toBe(true);
    p.btn.release();
    await pause(400);
    expect(await said('button.click')).toHaveLength(1);
    expect(await send(p, 'button.inject', { gesture: 'click' })).toMatchObject({ status: 'ok' });
    await eventually('the injected click', async () => (await said('button.click'))[1]?.count === 1);
    p.tch.down(100, 50);
    p.tch.move(300, 60);
    p.tch.up();
    await eventually('the swipe', async () => (await said('touch.gesture'))[0]?.kind === 'swipe_right');
    expect((await said('touch.down'))[0]).toMatchObject({ x: 100, y: 50 });
    expect((await said('touch.up'))[0]).toMatchObject({ x: 300, y: 60 });
  });

  it('a press while the hub is away arrives when it is back, an old one never', async () => {
    const p = await paired();
    const said = await hears(p);
    p.node.stop();
    p.btn.click();
    await pause(300);
    p.node.start();
    await online(p);
    await pause(400);
    expect(await said('button.click')).toEqual([]); // start() is a new boot: nothing of the one before
    p.btn.click();
    await eventually('the click', async () => (await said('button.click')).length === 1);
  });

  it('starts a flow, and a flow writes on it', async () => {
    const p = await paired();
    await hub.api.ok('flow_set', {
      name: 'bell',
      blocks: { ring: { trigger: { event: `${p.node.alias}.button.click` } }, say: { show: { on: p.node.alias!, text: 'Somebody rang', emoji: '🔔', for_s: 30 }, after: 'ring' } },
    });
    p.btn.click();
    await eventually('the words', () => p.shows.at(-1)?.what === 'text' && (p.shows.at(-1) as { text: string }).text === 'Somebody rang');
    await expect(hub.api.ok('flow_set', { name: 'bad', blocks: { ring: { trigger: { event: `${p.node.alias}.button.click` } }, say: { show: { on: 'pad', text: 'x' }, after: 'ring' } } })).rejects.toThrow(/screen/);
    await hub.api.ok('flow_remove', { name: 'bell' });
  });

  it('plays a tone and a file, one at a time, and says how it ended', async () => {
    const p = await paired();
    const said = await hears(p);
    expect(await send(p, 'speaker.tone', { freq_hz: 1000, ms: 100 })).toMatchObject({ status: 'ok' });
    await eventually('the end of it', async () => (await said('speaker.play_done')).length === 1);
    expect((await said('speaker.play_done'))[0]).toMatchObject({ play_id: 0, reason: 'done', samples: 4800, underruns: 0 });
    expect(Math.max(...Ear.all[0]!.heard)).toBeGreaterThan(25_000);
    expect(Ear.all[0]!.loud).toBeCloseTo(0.36);
    const wav = join(files, 'bell.wav');
    writeFileSync(wav, wavOf(8000, 4000));
    const job = await hub.api.ok<Job>('audio_play', { device: p.node.alias!, file: wav, wait_s: 20 });
    expect(job).toMatchObject({ status: 'completed' });
    const ear = Ear.all.at(-1)!;
    expect(ear.heard.length / ear.rate).toBeCloseTo(0.5, 1);
    expect(Math.max(...ear.heard)).toBeGreaterThan(5000);
    await eventually('the end of it', async () => (await said('speaker.play_done')).length === 2);
    expect(p.spk.playing).toBe(false);
    const slow = await paired({ slow: 30 });
    const heard = await hears(slow);
    await send(slow, 'speaker.tone', { freq_hz: 440, ms: 60_000 });
    await send(slow, 'speaker.tone', { freq_hz: 880, ms: 60_000 });
    await eventually('the first to stop', async () => (await heard('speaker.play_done')).length === 1);
    await send(slow, 'speaker.stop');
    await eventually('the second to stop', async () => (await heard('speaker.play_done')).length === 2);
    expect((await heard('speaker.play_done')).map((x) => x.reason)).toEqual(['stopped', 'stopped']);
    expect((await state(slow))['speaker.playing']).toBe(false);
  });

  it('gives a photo to who asks: its pictures go up the second socket', async () => {
    // A real JPEG, since the hub looks into what it keeps.
    const jpeg = grayJpeg(640, 480, (x, y) => ((x ^ y) & 7) * 32);
    const cam = camera({ open: async () => ({ take: async () => ({ jpeg, width: 640, height: 480 }), close: () => undefined }) });
    const p = await paired({ more: { cam } });
    const said = await hears(p);
    const job = await hub.api.ok<Job>('capture_take', { device: p.node.alias!, take: 'photo', from: 'cam', wait_s: 30 });
    expect(job).toMatchObject({ status: 'completed', result: { medium: 'photo', width: 640, height: 480 } });
    expect((await eventually('the end', async () => (await said('cam.stream_ended'))[0])).reason).toMatch(/done|stopped/);
    // An entry on a screen is its picture.
    await show(p, { what: 'entry', value: (job.result as { entry: string }).entry });
    const last = p.shows.at(-1) as Show & { what: 'image' };
    expect(last).toMatchObject({ what: 'image', type: 'image/jpeg' });
    expect((await (await get(last.url)).arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it('its microphone is recorded to the sample, and what the browser swallowed is silence', async () => {
    let n = 0;
    const mic = microphone({
      open: async (run) => {
        // 20 ms at a time, counting up from 1: a zero in the file is one that never came.
        const t = setInterval(() => run.heard(Int16Array.from({ length: run.sample_hz / 50 }, () => 1 + (n++ % 9000))), 20);
        return { close: () => clearInterval(t) };
      },
    });
    const p = await paired({ more: { mic } });
    const out = join(hub.home, 'heard.wav');
    const job = await hub.api.ok<Job>('audio_record', { device: p.node.alias!, seconds: 1, sample_hz: 22050, out, wait_s: 20 });
    expect(job).toMatchObject({ status: 'completed', result: { samples: 22050, sample_hz: 22050, dropped_samples: 0, reason: 'done' } });
    const wav = readFileSync(out);
    const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
    expect(pcm).toHaveLength(22050);
    expect(pcm.findIndex((v, i) => v !== 1 + ((pcm[0]! - 1 + i) % 9000))).toBe(-1);
    expect(mic.streaming).toBe(false);
    const { dbfs } = await hub.api.ok<{ dbfs: number }>('audio_level', { device: p.node.alias! });
    expect(dbfs).toBeGreaterThan(-20);
  });

  it('what the person switched off is off for the hub, in those words; STOP on the page ends what runs', async () => {
    const jpeg = grayJpeg(320, 240, (x, y) => ((x ^ y) & 7) * 32);
    const cam = camera({ access: 'off', open: async () => ({ take: async () => (await pause(20), { jpeg, width: 320, height: 240 }), close: () => undefined }) });
    const p = await paired({ more: { cam } });
    const a = p.node.alias!;
    const said = await hears(p);
    const photo = () => hub.api.ok<Job>('capture_take', { device: a, take: 'photo', from: 'cam', wait_s: 20 }).then((j) => (j.error as { message?: string } | undefined)?.message ?? j.status, (e: Error) => e.message);
    expect((await state(p))['cam.access']).toBe('off');
    expect(await photo()).toMatch(/switched off on the device/);
    cam.allow('taken');
    await eventually('the hub to know', async () => (await state(p))['cam.access'] === 'taken');
    const waits = photo(); // in use on the device itself: a capture waits its turn
    await pause(600);
    cam.allow('open');
    expect(await waits).toBe('completed');
    const q = await paired();
    await show(q, { what: 'view', value: `${a}/cam` });
    const view = q.shows.at(-1) as Show & { what: 'view' };
    const notes: (string | null)[] = [];
    view.watch({ block: () => undefined, note: (w) => notes.push(w) });
    await eventually('it to run', () => cam.streaming && notes.at(-1) === null);
    cam.stop();
    await eventually('the end', async () => (await said('cam.stream_ended')).at(-1)?.reason === 'stopped');
    await pause(1500);
    expect(cam.streaming, 'a view does not undo what the person did').toBe(false);
  });

  it('one press on it takes a photo with another device and shows it here (the manual\'s flow)', async () => {
    const jpeg = grayJpeg(320, 240, (x, y) => ((x ^ y) & 7) * 32);
    const q = await paired({ more: { cam: camera({ open: async () => ({ take: async () => ({ jpeg, width: 320, height: 240 }), close: () => undefined }) }) } });
    const p = await paired();
    await hub.api.ok('flow_set', {
      name: 'look',
      blocks: {
        press: { trigger: { event: `${p.node.alias}.button.click` } },
        shot: { capture: { device: q.node.alias!, take: 'photo' }, after: 'press' },
        show: { show: { on: p.node.alias!, entry: '{shot.entry}', for_s: 30 }, after: 'shot' },
      },
    });
    p.btn.click();
    await eventually('the photo on the screen', () => p.shows.at(-1)?.what === 'image');
    const last = p.shows.at(-1) as Show & { what: 'image' };
    expect((await (await get(last.url)).arrayBuffer()).byteLength).toBeGreaterThan(100);
    await hub.api.ok('flow_remove', { name: 'look' });
  });
});

/** A WAV file of one channel: a sine of 440 Hz. */
function wavOf(rate: number, n: number): Buffer {
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 20_000), 44 + i * 2);
  }
  return b;
}
