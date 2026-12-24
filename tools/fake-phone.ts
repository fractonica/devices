// A fake phone for the scratch hub (tools/dash-dev.ts --phone; design phone-p1): packages/hub/test/fake-phone.ts's
// FakePhone (two cameras and a microphone that stream as fr.camera 1.1 and fr.audio_in 1.2 do), with pictures a browser
// draws and a sound worth a trace: `back` held upright, `front` on its side, `mic` a note that swells and rests. It has
// a phone's sensors too (packages/hub/test/fake-sensors.ts: motion, compass, air, near, light, place) and a button.
// What happens to a phone is done to it over a small loopback listener, one GET a word:
//   /off/<instrument> /taken/<instrument> /open/<instrument>   the person's switch, the phone's own use, and back
//   /stop/<instrument>                                         STOP pressed on the phone
//   /press                                                     its button is pressed
//   /leave /back                                               the app is left (goodbye, sleep), and opened again
//   /lose                                                      its network is gone without a word (/back brings it)
//   /less/<none|network|heat>                                  the cameras give less than they were asked for
// Never the lab hub: it speaks only to the private hub it is given.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { encodeMember, findCap } from '@fractonica/protocol/gen';

import { FakeNode } from '../packages/hub/test/fake-node.ts';
import { FakePhone, type Instrument } from '../packages/hub/test/fake-phone.ts';
import { PHONE_SENSORS, type SensorName } from '../packages/hub/test/fake-sensors.ts';
import { grayJpeg } from './fake-camera.ts';

export interface StartFakePhoneOptions {
  mac: string;
  addr: number;
  net: number;
  alias: string;
  aliasRev: number;
  epoch: number;
  fwPrefix?: string;
  hub: { tcp: number; udp: number; http: number };
}

/** One turn of the pictures' motion, and how often one comes, ms. */
const FRAMES = 90;
const EVERY_MS = 40;

/** A disc that goes round over a slow slope: `back` 720 × 1280, `front` 1280 × 720. */
function film(w: number, h: number, turn: number): Uint8Array[] {
  const bw = w / 8;
  const bh = h / 8;
  const r = Math.min(bw, bh) / 5;
  return Array.from({ length: FRAMES }, (_, i) => {
    const a = (turn * 2 * Math.PI * i) / FRAMES;
    const cx = bw / 2 + Math.cos(a) * bw * 0.22;
    const cy = bh / 2 + Math.sin(a) * bh * 0.22;
    return grayJpeg(w, h, (x, y) => {
      const d = Math.hypot(x - cx, y - cy);
      const ground = 46 + 60 * (y / bh) + 14 * Math.sin((x + y) / 9);
      return d < r ? 225 - 60 * (d / r) : d < r + 1.5 ? 20 : ground;
    });
  });
}

/** 330 Hz that swells and rests over 6 s, with a little noise under it. */
function sound(n: number, hz: number, from: number): Int16Array {
  return Int16Array.from({ length: n }, (_, k) => {
    const s = (from + k) / hz;
    const swell = Math.max(0, Math.sin((2 * Math.PI * s) / 6)) ** 2;
    return Math.round(swell * 9000 * Math.sin(2 * Math.PI * 330 * s) + (Math.random() - 0.5) * 60);
  });
}

export interface FakePhoneHandle {
  phone: FakePhone;
  /** `http://127.0.0.1:<port>`: what happens to the phone. */
  control: string;
  stop(): Promise<void>;
}

export async function startFakePhone(o: StartFakePhoneOptions): Promise<FakePhoneHandle> {
  const node = new FakeNode({ mac: o.mac, addr: o.addr, net: o.net, alias: o.alias, aliasRev: o.aliasRev, epoch: o.epoch, hub: { tcp: o.hub.tcp, udp: o.hub.udp }, ...(o.fwPrefix ? { fwPrefix: o.fwPrefix } : {}) });
  const films: Partial<Record<Instrument, { width: number; height: number; jpegs: Uint8Array[] }>> = {
    back: { width: 720, height: 1280, jpegs: film(720, 1280, 1) },
    front: { width: 1280, height: 720, jpegs: film(1280, 720, -1) },
  };
  const phone = new FakePhone(node, {
    httpPort: o.hub.http,
    everyMs: EVERY_MS,
    sensors: true,
    sound,
    picture: (on, i) => {
      const f = films[on]!;
      return { width: f.width, height: f.height, jpeg: f.jpegs[i % FRAMES]! };
    },
  });
  const sensors = phone.sensors!;
  const tell = () => {
    (['back', 'front', 'mic'] as const).forEach((on) => phone.tell(on));
    sensors.tell();
  };
  await node.connect(10_000);
  tell();
  const less = findCap('fr.camera')!.properties.find((p) => p.name === 'less')!.id;
  const say = async (what: string, arg: string): Promise<boolean> => {
    const on = (['back', 'front', 'mic'] as const).find((x) => x === arg);
    const sensor = arg in PHONE_SENSORS ? (arg as SensorName) : null;
    if ((what === 'off' || what === 'taken' || what === 'open') && sensor) {
      sensors.set(sensor, what);
    } else if (what === 'stop' && sensor) {
      sensors.end(sensor, 'stopped');
    } else if (what === 'press') {
      sensors.press();
    } else if ((what === 'off' || what === 'taken' || what === 'open') && on) {
      phone.set(on, what);
    } else if (what === 'stop' && on) {
      phone.end(on, 'stopped');
    } else if (what === 'leave') {
      await phone.leave();
    } else if (what === 'lose') {
      phone.lose();
    } else if (what === 'back') {
      await phone.back();
      tell();
    } else if (what === 'less' && ['none', 'network', 'heat'].includes(arg)) {
      const e = encodeMember('fr.camera', 'state', 'less', { less: arg });
      if (e.ok) {
        node.state(2, less, e.value);
        node.state(3, less, e.value);
      }
    } else {
      return false;
    }
    return true;
  };
  const server = createServer((req, res) => {
    const [, what = '', arg = ''] = (req.url ?? '').split('/');
    void say(what, arg).then(
      (ok) => res.writeHead(ok ? 200 : 404).end(ok ? 'ok\n' : 'no such word\n'),
      (e: Error) => res.writeHead(500).end(`${e.message}\n`),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    phone,
    control: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async stop() {
      server.close();
      phone.close();
      node.close();
    },
  };
}
