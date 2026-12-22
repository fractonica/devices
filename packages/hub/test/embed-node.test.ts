// An app as a device (design unify-u1-stage3 D5, D7, D8), whole: the Swift example of firmware/components/fr_embed on
// the package devices/Package.swift, against a real hub process on loopback. It pairs with a code, is a device of the
// fleet with a battery, hears `node identify`, lends its camera and its microphone (design phone-p1 D3), sleeps and wakes,
// restarts when asked, and is none once it is revoked.
// `node tools/host-test.mjs` builds the example on a Mac and runs this file; without the binary it is skipped.

import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connect, type JpegBlock, type PcmBlock, type StreamEvent } from '@fractonica/sdk';

import { readWav } from '../src/audio/wav.ts';
import { peakHz } from './audio-util.ts';

import { type RealHub, startRealHub } from './real-hub.ts';
import { until } from './records-util.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BIN = process.env.FR_EMBED_EXAMPLE_BIN ? resolve(process.env.FR_EMBED_EXAMPLE_BIN) : join(REPO, 'build', 'swift-embed', 'debug', 'fr-embed-example');

/** The program: its lines, and a line to it. */
class Example {
  readonly lines: string[] = [];
  exited: number | null = null;
  readonly #proc: ChildProcessWithoutNullStreams;

  constructor(url: string, code: string, folder: string) {
    this.#proc = spawn(BIN, [url, code, folder]);
    let buf = '';
    this.#proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buf += chunk;
      const parts = buf.split('\n');
      buf = parts.pop()!;
      this.lines.push(...parts);
    });
    this.#proc.stdin.on('error', () => undefined);
    this.#proc.on('exit', (c, signal) => (this.exited = c ?? (signal ? 128 : 0)));
  }

  tell(line: string): void {
    this.#proc.stdin.write(`${line}\n`);
  }
  /** Waits for a line that starts so, from the `from`th line on. */
  said(start: string, from = 0): Promise<unknown> {
    return until(() => this.lines.slice(from).some((l) => l.startsWith(start)), 15_000);
  }
  kill(): void {
    this.#proc.kill('SIGKILL');
  }
}

it('Package.swift names the sources fractonica-posix.cmake names, and fr_embed', () => {
  const cmake = readFileSync(join(REPO, 'firmware/components/fr_posix/fractonica-posix.cmake'), 'utf8');
  const swift = readFileSync(join(REPO, 'Package.swift'), 'utf8');
  const inCmake = [...cmake.matchAll(/\$\{_fr_components\}\/(\S+)\/\*\.cpp/g)].map((m) => m[1]);
  const sources = /sources: \[([\s\S]*?)\]/.exec(swift)![1]!;
  const inSwift = [...sources.matchAll(/"\\\(c\)\/([^"]+)"/g)].map((m) => m[1]);
  expect(inCmake.length).toBeGreaterThan(10);
  expect(inSwift.sort()).toEqual([...inCmake, 'fr_embed/src'].sort());
});

describe.skipIf(!existsSync(BIN))('a Swift program as a device', () => {
  let h: RealHub;
  let folder: string;
  let app: Example | undefined;
  const row = async (device: string): Promise<any> => (await h.api.call('device_get', { device })).data ?? null;
  const presence = (device: string, is: string) => until(async () => (await row(device))?.presence === is, 15_000);
  const battery = async (): Promise<any> => (await h.api.ok<any>('battery_status', {})).batteries[0];

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'fr-embed-app-'));
    h = await startRealHub();
    await h.api.ok('network_set', { ssid: 'test-net' });
  }, 60_000);
  afterAll(async () => {
    app?.kill();
    await h?.stop();
    rmSync(folder, { recursive: true, force: true });
  }, 60_000);

  it('pairs, is in the fleet, answers, sleeps, wakes, restarts, and is no device once it is revoked', async () => {
    const url = `http://127.0.0.1:${Number(h.lines.findLast((l) => l.event === 'listening')!.client_port)}`;
    const { code } = await h.api.ok<any>('pairing_make', {});
    app = new Example(url, code, folder);
    await app.said('link up');
    expect(app.lines).toContain('paired');
    await presence('embed-example', 'online');
    const d = await row('embed-example');
    expect(d).toMatchObject({ board: 'mac', profile: 'embed-example', chip: null, provisioned: true, tags: ['app'], client: { name: 'Embed Example' } });
    expect(statSync(join(folder, 'client.json')).mode & 0o077).toBe(0);

    // Its heartbeats come over UDP too, so the hub does not take it for a node behind a firewall.
    await until(async () => typeof (await row('embed-example')).router.udp_ms_ago === 'number');
    expect((await row('embed-example')).router).toMatchObject({ links: ['tcp'], udp_blocked: false });

    // Its instances, and a battery that has no volts (D7).
    const caps = await h.api.ok<any>('capability_list', { device: 'embed-example' });
    expect(JSON.stringify(caps)).toContain('fr.battery');
    await until(async () => (await battery())?.percent === 80);
    expect(await battery()).toMatchObject({ alias: 'embed-example', percent: 80, charger: 'charging', level: 'ok', mv: null });
    app.tell('battery 15 1');
    await until(async () => (await battery())?.level === 'low');
    expect(await battery()).toMatchObject({ percent: 15, charger: 'unplugged', mv: null });
    app.tell('battery 10 1');
    await until(async () => (await battery())?.level === 'critical');

    const send = async (command: string, args: Record<string, unknown> = {}) =>
      (await h.api.ok<any>('command_send', { selector: 'embed-example', command, args })).results[0];
    expect((await send('node.identify')).status).toBe('ok');
    await app.said('identify');
    expect((await send('battery.load', { on: true, seconds: 5 })).status).toBe('unsupported');

    // ---- its camera and its microphone, live (design phone-p1): real JPEGs and sound over HTTP, as a board sends them
    const token = (JSON.parse(readFileSync(join(h.home, 'secrets.json'), 'utf8')) as { app_token: string }).app_token;
    const link = await connect({ url: `${h.url.replace('http', 'ws')}/app`, token });
    const pictures: JpegBlock[] = [];
    const sound: PcmBlock[] = [];
    const said: Record<'back' | 'mic', string[]> = { back: [], mic: [] };
    const hears = (on: 'back' | 'mic') => (e: StreamEvent) => void said[on].push('reason' in e && e.reason ? `${e.type} ${e.reason}` : e.type);
    const runs = async (of: unknown[]) => {
      const n = of.length;
      await until(() => of.length > n + 5, 15_000);
    };
    const offs = [
      link.streams.subscribe('embed-example', 'back', (b) => void pictures.push(b as JpegBlock), { start: {}, keep: true, onEvent: hears('back') }),
      link.streams.subscribe('embed-example', 'mic', (b) => void sound.push(b as PcmBlock), { start: {}, keep: true, onEvent: hears('mic') }),
    ];
    await runs(pictures);
    await runs(sound);
    // held upright: the short side is the width; every picture whole
    expect(pictures.at(-1)).toMatchObject({ width: 720, height: 1280, frameSize: 'hd' });
    expect([...pictures.at(-1)!.jpeg.slice(0, 2), ...pictures.at(-1)!.jpeg.slice(-2)]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(sound.at(-1)).toMatchObject({ sampleHz: 48000 });
    const n = Math.min(4800, sound.at(-1)!.samples.length);
    expect(peakHz(sound.at(-1)!.samples.slice(0, n), 48000, 300, 600)).toBeGreaterThan(400);

    // A photo and a recording while somebody watches: from the same streams.
    const snap = await h.api.job('camera_snap', { device: 'embed-example', wait_s: 30 });
    expect(readFileSync((snap.result as { path: string }).path).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const take = await h.api.job('audio_record', { device: 'embed-example', seconds: 1, out: join(h.home, 'audio', 'take.wav'), wait_s: 30 });
    expect(take.result).toMatchObject({ sample_hz: 48000, samples: 48000, shared: true });
    expect(peakHz(readWav((take.result as { path: string }).path).mono.slice(4800, 9600), 48000, 300, 600)).toBeCloseTo(440, -1);

    // The person's switch: the watcher is told why, a photo is refused, and it goes on by itself when it is open again.
    app.tell('access 0 1');
    await until(() => said.back.includes('waiting off'), 15_000);
    await app.said('camera rests');
    const refused = await h.api.call('camera_snap', { device: 'embed-example', wait_s: 10 });
    expect(JSON.stringify(refused)).toMatch(/switched off|UNSUPPORTED/);
    app.tell('access 0 0');
    await runs(pictures);
    // The program needs its microphone itself for a while.
    app.tell('access 1 2');
    await until(() => said.mic.includes('waiting busy'), 15_000);
    app.tell('access 1 0');
    await runs(sound);
    // STOP pressed there: it stays stopped.
    app.tell('stop 0');
    await until(() => said.back.includes('waiting stopped'), 15_000);
    const still = pictures.length;
    await new Promise((r) => setTimeout(r, 2500));
    expect(pictures.length).toBe(still);
    offs[0]!();
    offs[0] = link.streams.subscribe('embed-example', 'back', (b) => void pictures.push(b as JpegBlock), { start: {}, keep: true, onEvent: hears('back') });
    await runs(pictures);

    // The app leaves the screen, and is back: another boot of the same device.
    const last = async (types: string) => (await h.api.ok<any>('events_read', { types, max_events: 50 })).events.at(-1);
    const epoch = (await row('embed-example')).last_epoch;
    app.tell('sleep');
    await app.said('asleep');
    await presence('embed-example', 'offline');
    expect(await last('device.offline')).toMatchObject({ device: d.device_id, fields: { reason: 'sleep' } });
    await until(() => said.back.at(-1) === 'waiting sleep' && said.mic.at(-1) === 'waiting sleep', 15_000);
    let from = app.lines.length;
    app.tell('wake');
    await app.said('link up', from);
    await presence('embed-example', 'online');
    expect((await row('embed-example')).last_epoch).toBeGreaterThan(epoch);
    // whoever watched and listened sees and hears again
    await runs(pictures);
    await runs(sound);

    // Switched off while the app was away, as every switch of a phone starts: it says so, and switched on in the first
    // moment after the start it is seen again (the ios session found this one, 2026-12-22).
    app.tell('sleep');
    await until(() => said.back.at(-1) === 'waiting sleep' && said.mic.at(-1) === 'waiting sleep', 15_000);
    app.tell('access 0 1');
    app.tell('access 1 1');
    from = app.lines.length;
    app.tell('wake');
    await app.said('link up', from);
    await until(() => said.back.at(-1) === 'waiting off' && said.mic.at(-1) === 'waiting off', 15_000);
    app.tell('access 0 0');
    app.tell('access 1 0');
    await runs(pictures);
    await runs(sound);
    from = app.lines.length;
    offs.forEach((off) => off());
    await app.said('camera rests', from);
    await app.said('microphone rests', from);
    await link.close();

    // `node reboot`: the node starts again inside the same program, and a new name reaches it.
    from = app.lines.length;
    expect((await send('node.reboot')).status).toBe('ok');
    await app.said('link down', from);
    await app.said('link up', from);
    await presence('embed-example', 'online');
    await h.api.ok('device_update', { device: 'embed-example', alias: 'pocket' });
    await app.said('log node: alias pocket', from);

    // It ends and runs again without a code: the same device, under the owner's name for it.
    app.tell('quit');
    await until(() => app!.exited !== null);
    expect([app.exited, app.lines.at(-1)]).toEqual([0, 'stopped']);
    await presence('pocket', 'offline');
    expect(await last('device.offline')).toMatchObject({ fields: { reason: 'shutdown' } });
    app = new Example(url, '-', folder);
    await app.said(`started ${d.device_id}`);
    await presence('pocket', 'online');
    expect((await row('pocket')).addr).toBe(d.addr);

    // Revoked while somebody watches and listens: not a block more is taken, its session ends, the row stays without
    // being a device, its cameras and microphone rest, and the hub does not answer its HELLOs again.
    const again = await connect({ url: `${h.url.replace('http', 'ws')}/app`, token });
    said.back.length = said.mic.length = 0;
    again.streams.subscribe('pocket', 'back', (b) => void pictures.push(b as JpegBlock), { start: {}, keep: true, onEvent: hears('back') });
    again.streams.subscribe('pocket', 'mic', (b) => void sound.push(b as PcmBlock), { start: {}, keep: true, onEvent: hears('mic') });
    await runs(pictures);
    await runs(sound);
    from = app.lines.length;
    await h.api.ok('client_revoke', { id: d.client.id });
    await new Promise((r) => setTimeout(r, 300)); // what was on its way to the watcher
    const taken = [pictures.length, sound.length];
    await app.said('link down', from);
    await app.said('camera rests', from);
    await app.said('microphone rests', from);
    await until(() => said.back.at(-1) === 'waiting offline' && said.mic.at(-1) === 'waiting offline', 15_000);
    await until(async () => (await h.api.ok<any>('hub_status')).router.counters.unpaired_hello > 0, 15_000);
    expect([pictures.length, sound.length]).toEqual(taken);
    expect(app.lines.slice(from)).not.toContain('link up');
    expect(await row('pocket')).toMatchObject({ provisioned: false, addr: d.addr, presence: 'offline' });
    await again.close();
    app.tell('sleep');
    app.tell('wake');
    await app.said('error PUT /v1/me/node: 401', from);
  }, 240_000);
});
