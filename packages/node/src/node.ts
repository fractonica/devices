// A device of a hub, as a program: pairing, what it keeps between runs, and the one connection everything goes over
// (`GET /v1/node` of the client port, spec 13 §13.11). link.ts speaks the hub link over it; here is who the node is and
// that it comes back: after a lost network, a hub that restarted, a computer that slept.

import { type Instrument, type InstrumentPort, type OutStream } from './instrument.ts';
import { NodeLink } from './link.ts';
import { hostTimers, type Timers } from './timers.ts';

/** Protocol of the text frames (`node.hello`), as `/app` counts it. */
const V = 1;
const KEY = 'fractonica.node';
const HEARTBEAT_MS = 2000;
/** Connecting again: at once, then slower and slower up to this. */
const BACK_MIN_MS = 500;
const BACK_MAX_MS = 15_000;
/** A connection that held this long was a good one. */
const STEADY_MS = 10_000;
/** The socket is open and the hub does not say WELCOME: what this node is may have changed there; ask. */
const WELCOME_MS = 6000;
/** With another address to try, one that does not even open is given up after this: a system takes a minute to say so. */
const OPEN_MS = 4000;
/** The two clocks drifted apart by so much since the boot. */
const SLEPT_MS = 1500;
/** Nothing from the hub for so many heartbeats (it speaks at least once in each): the network is gone, whatever the socket says. */
const SILENT_BEATS = 4;
/** A stream drops blocks rather than have more than this waiting to leave. */
const STREAM_BEHIND = 2 * 1024 * 1024;

/** What a node keeps between runs: one small text. `localStorage` is one; a Node program gives a file. */
export interface NodeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface NodeState {
  /**
   * unpaired: a code is needed. connecting: on its way. online: a device of the fleet. waiting: the hub is not there;
   * tried again by itself. elsewhere: the same device was opened somewhere else (another window), and this one waits
   * for start(). refused: the hub does not take it (its owner removed it: pair again; or its version differs).
   * stopped: stop() was called.
   */
  is: 'unpaired' | 'connecting' | 'online' | 'waiting' | 'elsewhere' | 'refused' | 'stopped';
  why?: string;
}

export interface NodeOptions {
  /**
   * The client port, `http://hub.local:7424`; or every address of this one hub, best first, asked for anew at each try:
   * where one does not answer the next is taken, and the one that did is kept to. Only addresses that prove to be the
   * hub belong there: each is given the token. Absent: the one it paired with, or in a page the server of the page.
   */
  hub?: string | (() => readonly string[]);
  /** What people call it. Its alias comes from this, once. */
  name: string;
  /** By instance name (`button`, `screen`), in port order: keep names and order between versions, others refer to them. */
  instruments: Record<string, Instrument>;
  storage: NodeStorage;
  /** What it runs on (`browser`, `raspberry-pi`) and which program it is: lower-case names. */
  board?: string;
  profile?: string;
  /** The program's version, as text. */
  version?: string;
  /** The system, in words, for the list of clients. */
  platform?: string;
  timers?: Timers;
  heartbeatMs?: number;
  onState?(state: NodeState): void;
  /** Somebody asks which one it is: show it, for `ms`. */
  onIdentify?(ms: number): void;
  onAlias?(alias: string): void;
  /** A message sent to it, or to everyone. */
  onMessage?(topic: string, data: Uint8Array): void;
}

export interface Node {
  readonly state: NodeState;
  /** Its name in the fleet, once paired. */
  readonly alias: string | null;
  readonly deviceId: string | null;
  /** The hub's address it uses now. */
  readonly hub: string;
  /**
   * With the code of `fr records pair`, or the link its QR code carries; `name`: what it is called from now on, instead
   * of createNode's. Throws HubRefusal, or a network error.
   */
  pair(code: string, name?: string): Promise<void>;
  /**
   * A code for this same device to go on from another address of its hub (a page, from http to https): the browser keeps
   * what a page remembers apart for each. It works once, for ten minutes; used, this one is refused from then on. With
   * it in the link goes `id`, this node's deviceId, so that it stays the device it is.
   */
  move(): Promise<{ code: string; expires: number }>;
  start(): void;
  /** `sleep`: it says it will be back by itself. */
  stop(reason?: 'shutdown' | 'sleep'): void;
  /** Try now instead of when the wait is over: the network is back, the page is looked at again. */
  wake(): void;
  /** Leaves the hub for good, there and here. */
  leave(): Promise<void>;
}

/** The hub answered, and it was no. */
export class HubRefusal extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'HubRefusal';
    this.status = status;
    this.code = code;
  }
}

/** `fractonica://pair?hub=…&code=…`, or a page's `…/device#code=…&name=…` (`&id=…`: move()), or a bare code. */
export function parsePairLink(text: string): { hub?: string; code: string; name?: string; id?: string } {
  const t = text.trim();
  const app = /^fractonica:\/\/pair\?(.*)$/i.exec(t);
  const page = /^(https?:\/\/[^/]+)\/device\/?#(.*)$/i.exec(t);
  const q = new URLSearchParams(app?.[1] ?? page?.[2] ?? '');
  const hub = app ? q.get('hub') : page?.[1];
  const code = q.get('code');
  const name = q.get('name');
  const id = page && OWN_ID_RE.test(q.get('id') ?? '') ? q.get('id') : null;
  return code ? { code, ...(hub ? { hub } : {}), ...(name ? { name } : {}), ...(id ? { id } : {}) } : { code: t };
}

/** What is kept. */
interface Kept {
  hub: string;
  token: string;
  device_id: string;
  addr: number;
  net: number;
  alias: string;
  alias_rev: number;
  /** The last boot's. */
  epoch: number;
}

/** An id a node made up (madeUpId). */
const OWN_ID_RE = /^[0-9a-f][26ae][0-9a-f]{10}$/;

/** Twelve hex digits of this node's own making: locally administered, so it can never be a board's. */
export function madeUpId(): string {
  const b = crypto.getRandomValues(new Uint8Array(6));
  b[0] = (b[0]! & 0xfc) | 0x02;
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const nextEpoch = (last: number): number => ((last + 1) & 0xffff) || 1;

export function createNode(o: NodeOptions): Node {
  const timers = o.timers ?? hostTimers;
  const beat = o.heartbeatMs ?? HEARTBEAT_MS;
  const board = o.board ?? 'browser';
  const profile = o.profile ?? 'web';
  const instruments = Object.entries(o.instruments).map(([name, instrument]) => ({ name, instrument }));

  let state: NodeState = { is: 'unpaired' };
  let kept = read();
  let link: NodeLink | null = null;
  let ws: WebSocket | null = null;
  let wanted = false;
  let back = 0;
  let retry: unknown = null;
  let welcome: unknown = null;
  let opening: unknown = null;
  let quiet: unknown = null;
  let heard = 0;
  /** When the hub took it, on this connection; 0: not yet. */
  let since = 0;
  /** The wall clock against this node's own when it booted: another difference later means the machine slept. */
  let skew = 0;
  /** The hub's address in use, and how many in a row did not answer. */
  let address: string | null = null;
  let missed = 0;

  function read(): Kept | null {
    try {
      const k = JSON.parse(o.storage.getItem(KEY) ?? 'null') as Kept | null;
      return k && typeof k.token === 'string' && typeof k.device_id === 'string' ? k : null;
    } catch {
      return null;
    }
  }
  function keep(k: Kept): void {
    kept = k;
    o.storage.setItem(KEY, JSON.stringify(k));
  }
  function say(next: NodeState): void {
    if (next.is !== state.is || next.why !== state.why) {
      state = next;
      o.onState?.(next);
    }
  }

  const addresses = (): string[] => {
    const given = typeof o.hub === 'function' ? o.hub() : [o.hub ?? kept?.hub ?? (globalThis as { location?: { origin: string } }).location?.origin ?? ''];
    const all = given.map((a) => a.replace(/\/+$/, '')).filter((a) => a);
    if (!all.length) {
      throw new Error('which hub? give its address, or pair with the whole link');
    }
    return all;
  };
  const base = (): string => {
    const all = addresses();
    if (address === null || !all.includes(address)) {
      address = all[0]!;
      missed = 0;
    }
    return address;
  };
  /** On to the hub's next address. False: every one was tried since the last that answered, so it is time to wait. */
  function next(): boolean {
    const all = addresses();
    address = all[(all.indexOf(base()) + 1) % all.length]!;
    missed = (missed + 1) % all.length;
    return missed !== 0;
  }
  const url = (path: string): string => base() + path;

  async function ask(path: string, init: RequestInit = {}, token = kept?.token): Promise<Response> {
    const headers = new Headers(init.headers);
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return fetch(url(path), { ...init, headers });
  }

  async function answer(r: Response): Promise<Record<string, unknown>> {
    const body = (await r.json().catch(() => null)) as Record<string, unknown> | null;
    if (!r.ok) {
      const e = (body?.error ?? {}) as { code?: string; message?: string };
      throw new HubRefusal(r.status, e.code ?? 'http', e.message ?? `the hub answered ${r.status}`);
    }
    return body ?? {};
  }

  const block = (deviceId: string) => ({ device_id: deviceId, board, profile });

  /** What the hub answered to being asked in: address, name, and the lowest boot number it still takes. */
  function settle(n: Record<string, unknown>, token: string, hub: string, last: number): void {
    keep({
      hub,
      token,
      device_id: String(n.device_id),
      addr: Number(n.addr),
      net: Number(n.net),
      alias: String(n.alias),
      alias_rev: Number(n.alias_rev),
      // epoch_floor is the lowest it may start with; the next start counts one up from what is kept.
      epoch: Math.max(last, Number(n.epoch_floor) - 1),
    });
    o.onAlias?.(String(n.alias));
  }

  // ---- the connection ----

  function socket(path: string, hello: Record<string, unknown>): WebSocket {
    const s = new WebSocket(url(path).replace(/^http/, 'ws'));
    s.binaryType = 'arraybuffer';
    s.addEventListener('open', () => s.send(JSON.stringify({ v: V, ...hello, token: kept?.token ?? '' })));
    return s;
  }

  function clear(): void {
    for (const t of [retry, welcome, opening, quiet]) {
      timers.clear(t);
    }
    retry = welcome = opening = quiet = null;
  }

  /** Lets go of the socket there is, if any: whatever it still says is not heard. */
  function drop(): void {
    clear();
    const s = ws;
    ws = null;
    link?.closed();
    try {
      s?.close(1000, 'done');
    } catch {
      // it was not open yet
    }
  }

  /**
   * A new boot of the node: a new number, a new clock for the hub, the instruments described anew. For the hub it is
   * what a board's restart is.
   */
  function boot(): void {
    skew = Date.now() - timers.now();
    const k = { ...kept!, epoch: nextEpoch(kept!.epoch) };
    keep(k); // before the number is used: two boots with one number would be one boot to the hub
    link = new NodeLink({
      identity: { device_id: k.device_id, addr: k.addr, net: k.net, alias: k.alias, alias_rev: k.alias_rev, epoch: k.epoch },
      board,
      profile,
      firmware: `${profile} ${o.version ?? '0'}`,
      instruments,
      timers,
      heartbeatMs: beat,
      onAlias: (alias, rev) => {
        keep({ ...kept!, alias, alias_rev: rev });
        o.onAlias?.(alias);
      },
      onWelcome: () => {
        timers.clear(welcome);
        welcome = null;
        since = timers.now();
        say({ is: 'online' });
      },
      onIdentify: (ms) => o.onIdentify?.(ms),
      onMessage: (topic, data) => o.onMessage?.(topic, data),
    });
  }

  function connect(): void {
    drop();
    if (!wanted || !kept) {
      return;
    }
    if (state.is !== 'waiting') {
      say({ is: 'connecting' });
    }
    if (Math.abs(Date.now() - timers.now() - skew) > SLEPT_MS) {
      boot(); // the machine slept, and this node's clock with it: what the hub knew of that clock is wrong now
    }
    let s: WebSocket;
    try {
      s = socket('/v1/node', { t: 'node.hello' });
    } catch (e) {
      say({ is: 'refused', why: (e as Error).message });
      return;
    }
    ws = s;
    let greeted = false;
    let opened = false;
    if (addresses().length > 1) {
      opening = timers.set(() => {
        if (ws === s) {
          drop();
          again('the hub does not answer', true);
        }
      }, OPEN_MS);
    }
    s.addEventListener('open', () => {
      if (ws === s) {
        opened = true;
        missed = 0;
        timers.clear(opening);
        opening = null;
      }
    });
    s.addEventListener('message', (m: MessageEvent) => {
      if (ws !== s) {
        return;
      }
      heard = timers.now();
      if (typeof m.data !== 'string') {
        link!.receive(new Uint8Array(m.data as ArrayBuffer));
        return;
      }
      let f: Record<string, unknown>;
      try {
        f = JSON.parse(m.data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (f.t === 'node.welcome') {
        greeted = true;
        link!.open((bytes) => {
          if (s.readyState === s.OPEN) {
            s.send(bytes as Uint8Array<ArrayBuffer>);
          }
        });
        welcome = timers.set(() => void renew(), WELCOME_MS);
        listen(s);
        return;
      }
      for (const { instrument } of instruments) {
        instrument.told?.(f);
      }
    });
    s.addEventListener('close', (e: CloseEvent) => {
      if (ws === s) {
        ws = null;
        clear();
        link?.closed();
        ended(e.code, e.reason, greeted, !opened);
      }
    });
    s.addEventListener('error', () => undefined); // `close` follows and says as much as a page is told
  }

  /** The hub speaks at least every heartbeat; when it does not, the socket is dead and does not know it. */
  function listen(s: WebSocket): void {
    quiet = timers.set(() => {
      if (ws !== s) {
        return;
      }
      if (timers.now() - heard > beat * SILENT_BEATS) {
        drop();
        again('the hub went silent');
      } else {
        listen(s);
      }
    }, beat);
  }

  function ended(code: number, reason: string, greeted: boolean, silent: boolean): void {
    if (!wanted) {
      return;
    }
    if (code === 4401) {
      wanted = false;
      say({ is: 'refused', why: 'its owner removed this device from the hub: pair it again' });
    } else if (code === 4403) {
      void renew();
    } else if (code === 4409) {
      wanted = false;
      say(greeted ? { is: 'elsewhere' } : { is: 'refused', why: reason || 'this program and the hub speak different versions' });
    } else {
      again(reason || 'the hub does not answer', silent);
    }
  }

  /** `silent`: nothing answered at this address; another may. */
  function again(why: string, silent = false): void {
    if (!wanted) {
      return;
    }
    say({ is: 'waiting', why });
    timers.clear(retry);
    if (since && timers.now() - since > STEADY_MS) {
      back = 0; // it was a good connection: the next may come at once
    }
    since = 0;
    if (silent && next()) {
      retry = timers.set(connect, 0);
      return;
    }
    // Never all at once: after a hub's restart every page of the house comes back.
    const ms = back === 0 ? 0 : back * (0.7 + Math.random() * 0.6);
    back = Math.min(BACK_MAX_MS, back ? back * 2 : BACK_MIN_MS);
    retry = timers.set(connect, ms);
  }

  /** Asks the hub who this node is now: its address may have changed with the network, or the hub lost it. */
  async function renew(): Promise<void> {
    drop();
    try {
      const r = await ask('/v1/me/node', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(block(kept!.device_id)) });
      const n = await answer(r);
      if (!wanted || !kept) {
        return;
      }
      settle(((n.node as Record<string, unknown> | undefined) ?? n), kept.token, kept.hub, kept.epoch);
      boot();
      again('its place in the hub was renewed');
    } catch (e) {
      if (!wanted) {
        return;
      }
      if (e instanceof HubRefusal && (e.status === 401 || e.status === 403 || e.status === 409 || e.status === 400)) {
        wanted = false;
        say({ is: 'refused', why: e.status === 401 ? 'its owner removed this device from the hub: pair it again' : e.message });
      } else {
        again((e as Error).message, !(e instanceof HubRefusal));
      }
    }
  }

  function outStream(id: number, s: { kind: string; format: string }): OutStream {
    const sock = socket(`/v1/node/stream/${id}`, { t: 'node.stream', kind: s.kind, format: s.format });
    let open = false;
    let ending = false;
    let done = false;
    let over!: (how: 'done' | 'lost') => void;
    const whenOver = new Promise<'done' | 'lost'>((r) => (over = r));
    sock.addEventListener('open', () => {
      open = true;
      if (ending) {
        sock.send(JSON.stringify({ t: 'node.stream_end' }));
      }
    });
    sock.addEventListener('message', (m: MessageEvent) => {
      if (typeof m.data === 'string' && (JSON.parse(m.data) as { t?: string; status?: number }).status === 200) {
        done = true;
      }
    });
    sock.addEventListener('close', () => {
      open = false;
      over(done ? 'done' : 'lost');
    });
    return {
      send(b) {
        if (!open || ending || sock.bufferedAmount > STREAM_BEHIND) {
          return false;
        }
        sock.send(b as Uint8Array<ArrayBuffer>);
        return true;
      },
      get behind() {
        return sock.bufferedAmount;
      },
      async end() {
        if (!ending) {
          ending = true;
          if (open) {
            sock.send(JSON.stringify({ t: 'node.stream_end' }));
          }
        }
        await whenOver;
      },
      cut() {
        sock.close(1000, 'cut');
      },
      over: whenOver,
    };
  }

  instruments.forEach(({ name, instrument }, i) => {
    const port: InstrumentPort = {
      name,
      port: i + 1,
      event: (ev, fields = {}, at = {}) => link?.event(i + 1, instrument.cap, ev, fields, at.atMs),
      changed: (property, value) => link?.changed(i + 1, instrument.cap, property, value),
      stream: outStream,
      play: async (id, signal) => {
        const r = await ask(`/v1/node/audio/${id}`, signal ? { signal } : {});
        if (!r.ok) {
          await answer(r);
        }
        return r;
      },
      fetch: ask,
      socket,
      url,
      now: () => timers.now(),
      after: (ms, fn) => {
        const t = timers.set(fn, ms);
        return () => timers.clear(t);
      },
    };
    instrument.attach?.(port);
  });
  if (kept) {
    state = { is: 'stopped' };
  }

  return {
    get state() {
      return state;
    },
    get alias() {
      return kept?.alias ?? null;
    },
    get deviceId() {
      return kept?.device_id ?? null;
    },
    get hub() {
      return base();
    },
    async pair(text, name) {
      const from = parsePairLink(text);
      const { hub, code } = from;
      const at = (typeof o.hub === 'string' ? o.hub : typeof o.hub === 'function' ? base() : (hub ?? base())).replace(/\/+$/, '');
      const deviceId = from.id ?? kept?.device_id ?? madeUpId();
      const last = kept?.device_id === deviceId ? kept.epoch : 0;
      const r = await fetch(`${at}/v1/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // `device` is this install: pairing again with it replaces the token and keeps the client.
        body: JSON.stringify({ code, name: name ?? from.name ?? o.name, kind: 'browser', device: `${profile}:${deviceId}`, ...(o.platform ? { platform: o.platform } : {}), node: block(deviceId) }),
      });
      const a = await answer(r);
      if (!a.node) {
        const why = a.node_error as { code?: string; message?: string } | undefined;
        throw new HubRefusal(409, why?.code ?? 'no_node', why?.message ?? 'the hub took the code, but has no place for a device now');
      }
      settle(a.node as Record<string, unknown>, String(a.token), at, last);
      link = null;
    },
    async move() {
      const { code, expires } = await answer(await ask('/v1/me/move', { method: 'POST' }));
      return { code: String(code), expires: Number(expires) };
    },
    start() {
      kept = read(); // another window of the same device may have counted boots meanwhile, or left the hub
      if (!kept) {
        say({ is: 'unpaired' });
        return;
      }
      drop();
      wanted = true;
      back = 0;
      boot();
      connect();
    },
    stop(reason = 'shutdown') {
      wanted = false;
      link?.bye(reason);
      drop();
      say({ is: kept ? 'stopped' : 'unpaired' });
    },
    wake() {
      if (wanted && !link?.up && retry !== null) {
        back = 0;
        connect();
      }
    },
    async leave() {
      wanted = false;
      link?.bye('shutdown');
      drop();
      try {
        await ask('/v1/me', { method: 'DELETE' });
      } finally {
        kept = null;
        link = null;
        o.storage.removeItem(KEY);
        say({ is: 'unpaired' });
      }
    },
  };
}
