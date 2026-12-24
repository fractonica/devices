// A phone as the hub sees one (design phone-p1, stage A): a FakeNode with two cameras and a microphone that stream over
// HTTP as fr.camera 1.1 and fr.audio_in 1.2 do, switches the person holds (`access`), a STOP on the phone, an app that
// is left (goodbye, sleep) and opened again, and a network that goes away. With `sensors`, what else a phone has
// (fake-sensors.ts): motion, compass, air, near, light, place, and a button.

import type { AddressInfo } from 'node:net';
import { connect as tcpConnect, type Socket } from 'node:net';

import { decodeMember, encodeMember, findCap } from '@fractonica/protocol/gen';
import { encodeJpegBlock } from '@fractonica/sdk/camera';

import { type AppServerPart, createAppServer } from '../src/apps/server.ts';
import type { HubContext, HubRunOptions, StaticSite, WsServer } from '../src/context.ts';
import { buildServer } from '../src/http.ts';
import { block, chunk, LAST_CHUNK, sine } from './audio-util.ts';
import { type FakeNode, type OtaRig, otaRig, STATUS } from './fake-node.ts';
import { FakeSensors, SENSOR_CAPS } from './fake-sensors.ts';

export const TOKEN = 'test-token-0123456789abcdef0123456789';
const RUN: HubRunOptions = { apiHost: '127.0.0.1', apiPort: 0, nodeHost: '127.0.0.1', nodePort: 0, nodeHttpPort: 0, noAdvert: true, serial: false };
const NOOP: WsServer & StaticSite = { start() {}, stop() {}, routes() {}, dashboard: () => ({ url: 'http://127.0.0.1:7420/', built: false, stale: false }) };

export const PHONE = { mac: 'c0ffee000001', addr: 0x51, alias: 'iphone' };
const PORTS = { back: 2, front: 3, mic: 4 } as const;
export type Instrument = keyof typeof PORTS;
const CAP = { back: 'fr.camera', front: 'fr.camera', mic: 'fr.audio_in' } as const;
const CAPS = Object.entries(PORTS).map(([name, port]) => ({ port, cap_id: findCap(CAP[name as Instrument])!.id, name }));

const enc = (cap: string, part: 'event' | 'state' | 'result', member: string, v: unknown): Uint8Array => {
  const e = encodeMember(cap, part, member, v);
  if (!e.ok) {
    throw new Error(`${cap}.${member}: ${e.detail}`);
  }
  return e.value;
};
const dec = <T>(cap: string, member: string, bytes: Uint8Array): T => {
  const d = decodeMember(cap, 'args', member, bytes);
  if (!d.ok) {
    throw new Error(`${cap}.${member}: ${d.error}`);
  }
  return d.value as T;
};
const idOf = (cap: string, list: 'commands' | 'events' | 'properties', name: string) => findCap(cap)![list].find((m) => m.name === name)!.id;

/** A JPEG as far as a parser looks: its size in a SOF0, then some bytes. */
export function jpeg(w: number, h: number, pad = 40): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x0b, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x01, 0x01, 0x11, 0x00];
  return Uint8Array.from([0xff, 0xd8, ...sof, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, ...Array.from({ length: pad }, (_, i) => (i * 7 + 3) & 0xfe), 0xff, 0xd9]);
}

interface Run {
  id: number;
  sock: Socket;
  timer: NodeJS.Timeout;
  sent: number;
}

export interface FakePhoneOptions {
  /** The hub's node HTTP port. */
  httpPort: number;
  /** The hub's events in the same process: back() waits for the phone's device.online there. */
  events?: OtaRig['events'];
  /** What the cameras see and the microphone hears (tools/fake-phone.ts); absent: a JPEG that only parses, and a 440 Hz sine. */
  picture?: (on: Instrument, i: number) => { width: number; height: number; jpeg: Uint8Array };
  sound?: (n: number, hz: number, from: number) => Int16Array;
  /** A picture, or a block of sound, each so many ms (25). */
  everyMs?: number;
  /** It has sensors and a button too (`FakePhone.sensors`). */
  sensors?: boolean;
}

export class FakePhone {
  readonly node: FakeNode;
  readonly sensors: FakeSensors | null;
  readonly #o: FakePhoneOptions;
  /** Each stream_start's args, by instrument. */
  readonly starts: { on: Instrument; args: Record<string, any> }[] = [];
  readonly stops: Instrument[] = [];
  readonly access: Record<Instrument, 'open' | 'off' | 'taken'> = { back: 'open', front: 'open', mic: 'open' };
  /** The next stream_starts are answered with these statuses (0 and an empty list: as `access` says). */
  answers: number[] = [];
  readonly #runs = new Map<Instrument, Run>();
  /** Samples the microphone skips once, after its 5th block. */
  skip = 0;

  constructor(node: FakeNode, o: FakePhoneOptions) {
    this.node = node;
    this.#o = o;
    node.describeAs([{ port: 1, cap_id: findCap('fr.battery')!.id, name: 'battery' }, ...CAPS, ...(o.sensors ? SENSOR_CAPS : [])]);
    this.sensors = o.sensors ? new FakeSensors(node, { httpPort: o.httpPort }) : null;
    for (const on of Object.keys(PORTS) as Instrument[]) {
      node.handlers.set(`${PORTS[on]}/${idOf(CAP[on], 'commands', 'stream_start')}`, (args) => {
        const a = dec<Record<string, any>>(CAP[on], 'stream_start', args);
        this.starts.push({ on, args: a });
        const says = this.answers.shift() ?? 0;
        if (says) {
          return { status: says };
        }
        if (this.access[on] !== 'open' || this.#runs.has(on)) {
          return { status: this.access[on] === 'off' ? STATUS.UNSUPPORTED : STATUS.BUSY };
        }
        setImmediate(() => this.#run(on, a));
        return CAP[on] === 'fr.audio_in' ? { fields: enc('fr.audio_in', 'result', 'stream_start', { sample_hz: a.sample_hz ?? 16000 }) } : undefined;
      });
      node.handlers.set(`${PORTS[on]}/${idOf(CAP[on], 'commands', 'stream_stop')}`, () => {
        this.stops.push(on);
        this.end(on, 'stopped');
        return undefined;
      });
    }
  }

  running(on: Instrument): boolean {
    return this.#runs.has(on);
  }

  #run(on: Instrument, a: Record<string, any>): void {
    const cam = CAP[on] === 'fr.camera';
    const hz = a.sample_hz ?? 16000;
    const sock = tcpConnect(this.#o.httpPort, '127.0.0.1');
    sock.on('error', () => undefined);
    sock.resume();
    const run: Run = { id: a.stream_id, sock, timer: undefined as never, sent: 0 };
    this.#runs.set(on, run);
    const path = cam ? `/v1/stream/in/${a.stream_id}` : `/v1/audio/in/${a.stream_id}`;
    const format = cam ? 'X-Fr-Kind: jpeg\r\nX-Fr-Format: mjpg1' : `X-Fr-Format: s16le;rate=${hz};ch=1`;
    sock.write(`POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\nX-Fr-Device: ${this.node.opts.mac}\r\n${format}\r\nConnection: close\r\n\r\n`);
    const n = Math.round((hz * (this.#o.everyMs ?? 25)) / 1000);
    let at = 0;
    const total = cam ? 0 : a.seconds * hz;
    run.timer = setInterval(() => {
      if (cam) {
        const i = run.sent++;
        const p = this.#o.picture?.(on, i) ?? { width: 720, height: 1280, jpeg: jpeg(720, 1280) };
        sock.write(chunk(Buffer.from(encodeJpegBlock({ seq: i, index: i, tUs: this.#o.picture ? this.node.nodeNowUs() : i * 25_000, width: p.width, height: p.height, quality: 12, frameSize: 'hd' }, p.jpeg))));
        if (a.max_frames && run.sent >= a.max_frames) {
          this.end(on, 'done');
        }
        return;
      }
      const seq = run.sent++;
      if (seq === 5) {
        at += this.skip;
        this.skip = 0;
      }
      const len = total ? Math.min(n, total - at) : n;
      sock.write(chunk(block(seq, at, this.#o.sound?.(len, hz, at) ?? sine(len, 440, hz, 12000, at))));
      at += len;
      if (total && at >= total) {
        this.end(on, 'done');
      }
    }, this.#o.everyMs ?? 25);
  }

  /** The stream on `on` ends at the phone with `reason`: the zero chunk, then stream_ended. */
  end(on: Instrument, reason: string): void {
    const run = this.#runs.get(on);
    if (!run) {
      return;
    }
    this.#runs.delete(on);
    clearInterval(run.timer);
    run.sock.end(LAST_CHUNK);
    const counts = CAP[on] === 'fr.camera' ? { frames: run.sent, dropped: 0, bytes: 0 } : { samples: 0, dropped_samples: 0 };
    this.node.event(PORTS[on], idOf(CAP[on], 'events', 'stream_ended'), enc(CAP[on], 'event', 'stream_ended', { stream_id: run.id, reason, ...counts }));
  }

  /** The person's switch, or the phone taking its camera: `access` first, then the end it causes. */
  set(on: Instrument, to: 'open' | 'off' | 'taken'): void {
    this.access[on] = to;
    this.tell(on);
    if (to !== 'open') {
      this.end(on, to === 'off' ? 'stopped' : 'interrupted');
    }
  }
  tell(on: Instrument): void {
    this.node.state(PORTS[on], idOf(CAP[on], 'properties', 'access'), enc(CAP[on], 'state', 'access', { access: this.access[on] }));
  }

  #cut(): void {
    this.sensors?.cut();
    for (const [on, run] of [...this.#runs]) {
      this.#runs.delete(on);
      clearInterval(run.timer);
      run.sock.destroy();
    }
  }
  /** The app is left: it says goodbye, and its connections close. */
  async leave(): Promise<void> {
    this.#cut();
    this.node.bye(3);
    await new Promise((r) => setTimeout(r, 30));
    this.node.close();
  }
  /** Its network is gone without a word. */
  lose(): void {
    this.#cut();
    this.node.close();
  }
  async back(): Promise<void> {
    await this.node.boot();
    if (this.#o.events) {
      await this.node.connected(this.#o.events);
    }
    this.sensors?.tell();
  }
  close(): void {
    this.#cut();
  }
}

export interface PhoneHub {
  r: OtaRig;
  hub: HubContext;
  phone: FakePhone;
  /** `ws://…/app`. */
  url: string;
  app: AppServerPart;
}

/** A hub with the phone in its registry; `connect` false: the phone is not there yet, and this hub never heard of its instruments. */
export async function phoneHub(cleanups: (() => unknown)[], o: { connect?: boolean; sensors?: boolean } = {}): Promise<PhoneHub> {
  const r = await otaRig();
  cleanups.push(() => r.close());
  r.registry.add({ device_id: PHONE.mac, addr: PHONE.addr, alias: PHONE.alias, provisioned: true, net: 0 });
  let hub!: HubContext;
  const app = createAppServer(() => hub, RUN, { token: TOKEN });
  hub = { ...r.hub, appServer: app, wsServer: NOOP, staticSite: NOOP } as HubContext;
  app.start();
  cleanups.push(() => app.stop());
  const http = buildServer(hub, 0);
  cleanups.push(() => http.close());
  await http.listen({ host: '127.0.0.1', port: 0 });
  const phone = new FakePhone(r.node({ ...PHONE, epoch: 1 }), { httpPort: r.httpPort, events: r.events, ...(o.sensors ? { sensors: true } : {}) });
  cleanups.push(() => phone.close());
  if (o.connect !== false) {
    await phone.node.connected(r.events);
    phone.sensors?.tell();
  }
  // Once the clients have left (their cleanups run first): what still runs ends while the database is there.
  cleanups.push(async () => {
    const left = r.jobs.list(100).filter((j) => ['queued', 'working'].includes(j.status));
    left.forEach((j) => r.jobs.cancel(j.job_id));
    await Promise.all(left.map((j) => r.jobs.wait(j.job_id, 5)));
  });
  return { r, hub, phone, app, url: `ws://127.0.0.1:${(http.server.address() as AddressInfo).port}/app` };
}
