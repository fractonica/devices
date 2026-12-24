// A phone's sensors and its button as the hub sees them (design phone-p1 D2, device-app D3-D9): fr.sensor instances on a
// FakeNode that report slowly, answer `read`, and stream smp1 blocks over HTTP as firmware's SensorService does, and one
// fr.button. Used by the tests (fake-phone.ts `sensors`) and by the scratch hub's phone (tools/fake-phone.ts).

import { connect as tcpConnect, type Socket } from 'node:net';

import type { SensorQuantity } from '@fractonica/protocol/gen';
import { decodeMember, encodeJson, encodeMember, findCap } from '@fractonica/protocol/gen';
import { encodeSampleBlock } from '@fractonica/sdk/samples';

import { chunk, LAST_CHUNK } from './audio-util.ts';
import { type FakeNode, STATUS } from './fake-node.ts';

const CAP = 'fr.sensor';
const cap = findCap(CAP)!;
const enc = (of: string, part: 'event' | 'state' | 'result', member: string, v: unknown): Uint8Array => {
  const e = encodeMember(of, part, member, v);
  if (!e.ok) {
    throw new Error(`${of}.${member}: ${e.detail}`);
  }
  return e.value;
};
const idOf = (list: 'commands' | 'events' | 'properties', name: string) => cap[list].find((m) => m.name === name)!.id;

export const NONE = -2147483648;

export interface FakeSensorDef {
  port: number;
  channels: [name: string, quantity: SensorQuantity][];
  maxHz: number;
  quiet?: boolean;
  /** Every channel at `s` seconds, in the unit people read; null: it cannot say it. */
  at(s: number): (number | null)[];
}

const PER: Partial<Record<SensorQuantity, number>> = { pressure: 100_000, position: 10_000_000, near: 1, number: 1 };
const turn = (s: number, every: number, by = 0) => Math.sin((2 * Math.PI * s) / every + by);

/** What a phone has: the names the app gives them. */
export const PHONE_SENSORS = {
  motion: {
    port: 5,
    channels: [
      ['ax', 'acceleration'],
      ['ay', 'acceleration'],
      ['az', 'acceleration'],
      ['gx', 'turn_rate'],
      ['gy', 'turn_rate'],
      ['gz', 'turn_rate'],
      ['roll', 'angle'],
      ['pitch', 'angle'],
      ['yaw', 'angle'],
    ],
    maxHz: 100,
    at: (s) => [2.4 * turn(s, 3), 1.1 * turn(s, 2.1, 1), -9.4 + 0.5 * turn(s, 1.3), 60 * turn(s, 3, 1.57), 25 * turn(s, 2.1), 12 * turn(s, 5), 18 * turn(s, 3), 9 * turn(s, 4.2, 1), 40 * turn(s, 11)],
  },
  compass: {
    port: 6,
    channels: [
      ['heading', 'angle'],
      ['mx', 'magnetic_field'],
      ['my', 'magnetic_field'],
      ['mz', 'magnetic_field'],
    ],
    maxHz: 50,
    at: (s) => {
      const h = (((312 + 50 * turn(s, 14)) % 360) + 360) % 360;
      return [h, 22 * Math.cos((h * Math.PI) / 180), -22 * Math.sin((h * Math.PI) / 180), -41 + turn(s, 3)];
    },
  },
  air: {
    port: 7,
    channels: [
      ['pressure', 'pressure'],
      ['height', 'length'],
    ],
    maxHz: 1,
    at: (s) => [1013.25 + 0.4 * turn(s, 40), -3.4 * turn(s, 40)],
  },
  near: { port: 8, channels: [['near', 'near']], maxHz: 10, at: (s) => [s % 12 > 9 ? 1 : 0] },
  light: { port: 9, channels: [['light', 'illuminance']], maxHz: 5, at: (s) => [180 + 60 * turn(s, 20)] },
  place: {
    port: 10,
    channels: [
      ['lat', 'position'],
      ['lon', 'position'],
      ['height', 'length'],
      ['speed', 'speed'],
      ['accuracy', 'length'],
    ],
    maxHz: 1,
    quiet: true,
    // The middle of the Atlantic: nobody's place.
    at: (s) => [30 + s * 1e-5, -40, null, 1.2, 8],
  },
} satisfies Record<string, FakeSensorDef>;
export type SensorName = keyof typeof PHONE_SENSORS;
const DEFS: Readonly<Record<SensorName, FakeSensorDef>> = PHONE_SENSORS;
const NAMES = Object.keys(DEFS) as SensorName[];

export const BUTTON = { port: 11, cap_id: findCap('fr.button')!.id, name: 'button' };
export const SENSOR_CAPS = [
  ...NAMES.map((name) => {
    const traits = encodeJson(cap.traits, { max_hz: DEFS[name].maxHz, quiet: DEFS[name].quiet === true });
    if (!traits.ok) {
      throw new Error('traits');
    }
    return { port: DEFS[name].port, cap_id: cap.id, name, traits: traits.value };
  }),
  BUTTON,
];

interface Run {
  id: number;
  sock: Socket;
  timer: NodeJS.Timeout;
  samples: number;
}

export interface FakeSensorsOptions {
  httpPort: number;
  /** A block each so many ms (50). */
  everyMs?: number;
}

export class FakeSensors {
  readonly #node: FakeNode;
  readonly #o: FakeSensorsOptions;
  readonly starts: { on: SensorName; args: Record<string, any> }[] = [];
  readonly stops: SensorName[] = [];
  readonly access = Object.fromEntries(NAMES.map((n) => [n, 'open'])) as Record<SensorName, 'open' | 'off' | 'taken'>;
  /** `read` of a quiet one answers BUSY this often before it has a value. */
  slow = 2;
  /** Samples `motion` loses once, before its 4th block. */
  skip = 0;
  readonly #asked = new Map<SensorName, number>();
  readonly #runs = new Map<SensorName, Run>();
  #slow: NodeJS.Timeout | null = null;

  constructor(node: FakeNode, o: FakeSensorsOptions) {
    this.#node = node;
    this.#o = o;
    for (const on of NAMES) {
      const at = (command: string) => `${DEFS[on].port}/${idOf('commands', command)}`;
      const shut = () => (this.access[on] === 'off' ? STATUS.UNSUPPORTED : STATUS.BUSY);
      node.handlers.set(at('read'), () => {
        if (this.access[on] !== 'open') {
          return { status: shut() };
        }
        const asked = (this.#asked.get(on) ?? 0) + 1;
        this.#asked.set(on, asked);
        if (DEFS[on].quiet && asked <= this.slow) {
          return { status: STATUS.BUSY };
        }
        return { fields: enc(CAP, 'result', 'read', { values: this.#raw(on), age_ms: 12 }) };
      });
      node.handlers.set(at('stream_start'), (args) => {
        const d = decodeMember(CAP, 'args', 'stream_start', args);
        if (!d.ok) {
          return { status: STATUS.INVALID_ARGS };
        }
        const a = d.value as Record<string, any>;
        this.starts.push({ on, args: a });
        if (this.access[on] !== 'open' || this.#runs.has(on)) {
          return { status: shut() };
        }
        const hz = Math.min(a.rate_hz ?? 50, DEFS[on].maxHz);
        setImmediate(() => this.#run(on, a, hz));
        return { fields: enc(CAP, 'result', 'stream_start', { rate_hz: hz }) };
      });
      node.handlers.set(at('stream_stop'), () => {
        this.stops.push(on);
        this.end(on, 'stopped');
        return undefined;
      });
    }
  }

  #now = (): number => Math.floor(performance.now() * 1000);
  /** An instance's channels now (or at `s`), as they go over the wire. */
  #raw(on: SensorName, s = this.#now() / 1e6): number[] {
    const { channels, at } = DEFS[on];
    return at(s).map((v, i) => (v === null ? NONE : Math.round(v * (PER[channels[i]![1]] ?? 1000))));
  }

  #say(on: SensorName, property: string, value: unknown): void {
    this.#node.state(DEFS[on].port, idOf('properties', property), enc(CAP, 'state', property, { [property]: value }));
  }
  /** What a node says when it connects, and then the values about once a second. */
  tell(): void {
    for (const on of NAMES) {
      this.#say(on, 'names', DEFS[on].channels.map((c) => c[0]).join(' '));
      this.#say(on, 'quantities', DEFS[on].channels.map((c) => c[1]));
      this.#say(on, 'access', this.access[on]);
    }
    this.values();
    this.#slow ??= setInterval(() => this.values(), 1000);
    this.#slow.unref();
  }
  /** Every open one's values now, or `raw` as those of `one`. */
  values(one?: SensorName, raw?: number[]): void {
    for (const on of one ? [one] : NAMES) {
      if (!DEFS[on].quiet && this.access[on] === 'open') {
        this.#say(on, 'values', raw ?? this.#raw(on));
      }
    }
  }
  press(count = 1): void {
    const button = findCap('fr.button')!;
    const id = (name: string) => button.events.find((e) => e.name === name)!.id;
    this.#node.event(BUTTON.port, id('down'), new Uint8Array(0));
    this.#node.event(BUTTON.port, id('up'), enc('fr.button', 'event', 'up', { held_ms: 80 }));
    this.#node.event(BUTTON.port, id('click'), enc('fr.button', 'event', 'click', { count }));
  }

  running(on: SensorName): boolean {
    return this.#runs.has(on);
  }

  #run(on: SensorName, a: Record<string, any>, hz: number): void {
    const every = this.#o.everyMs ?? 50;
    const sock = tcpConnect(this.#o.httpPort, '127.0.0.1');
    sock.on('error', () => undefined);
    sock.resume();
    sock.write(`POST /v1/stream/in/${a.stream_id} HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\nX-Fr-Device: ${this.#node.opts.mac}\r\nX-Fr-Kind: samples\r\nX-Fr-Format: smp1\r\nConnection: close\r\n\r\n`);
    const t0 = this.#now();
    let seq = 0;
    const total = a.seconds * hz;
    const run: Run = { id: a.stream_id, sock, timer: undefined as never, samples: 0 };
    this.#runs.set(on, run);
    run.timer = setInterval(() => {
      // As many as the rate has brought by now (a slow one's block has one, and most ticks none).
      const due = Math.min(Math.floor(((this.#now() - t0) / 1e6) * hz) + 1, total || Infinity) - run.samples;
      if (due > 0) {
        if (on === 'motion' && seq === 3) {
          run.samples += this.skip;
          this.skip = 0;
        }
        const samples = Array.from({ length: Math.min(due, 32) }, (_, k) => {
          const tUs = t0 + ((run.samples + k) * 1e6) / hz;
          return { tUs, values: this.#raw(on, tUs / 1e6) };
        });
        sock.write(chunk(Buffer.from(encodeSampleBlock({ seq: seq++, firstIndex: run.samples }, samples))));
        run.samples += samples.length;
      }
      if (total && run.samples >= total) {
        this.end(on, 'done');
      }
    }, every);
  }

  end(on: SensorName, reason: string): void {
    const run = this.#runs.get(on);
    if (!run) {
      return;
    }
    this.#runs.delete(on);
    clearInterval(run.timer);
    run.sock.end(LAST_CHUNK);
    this.#node.event(DEFS[on].port, idOf('events', 'stream_ended'), enc(CAP, 'event', 'stream_ended', { stream_id: run.id, reason, samples: run.samples, dropped: 0 }));
  }
  set(on: SensorName, to: 'open' | 'off' | 'taken'): void {
    this.access[on] = to;
    this.#say(on, 'access', to);
    if (to !== 'open') {
      this.end(on, to === 'off' ? 'stopped' : 'interrupted');
      if (!DEFS[on].quiet) {
        this.#say(on, 'values', []);
      }
    }
  }
  cut(): void {
    if (this.#slow) {
      clearInterval(this.#slow);
      this.#slow = null;
    }
    for (const run of this.#runs.values()) {
      clearInterval(run.timer);
      run.sock.destroy();
    }
    this.#runs.clear();
  }
}
