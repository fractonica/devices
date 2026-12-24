// The Hub page's logic (src/state/hub-instrument.ts, hub-earth.ts, hub-home.ts): the face of the clock read from the core
// at SPEC vector A (the numbers the design states for that instant: 29ι lit on the bezel, 8 of 9 θ beads, the next
// threshold an END, the Helion Jesse), its geometry and ink, the Earth's pixels, when it asks to be drawn again (never a
// fixed poll), and nothing of Earth time; then the fleet's order and words, the health line, the banner and the
// threshold line.

import { beforeAll, describe, expect, it } from 'vitest';

import { type Core, loadCore, readHelion } from '@fractonica/time';
import type { HubEvent, Prompt } from '@fractonica/protocol/client';

import { theme } from '../src/design/hub-tokens.ts';
import { earthPixels } from '../src/state/hub-earth.ts';
import { BEZEL, createFace, hubFocus, nestInk, nestPath, nowPoint, REFERENCE, settledKey } from '../src/state/hub-instrument.ts';
import { checkName, healthLine } from '../src/state/checks.ts';
import { bannerItems, fleetSummary, latestThresholds, needsPerson, portName } from '../src/state/hub-home.ts';
import { pureSafe } from '../src/state/pure-text.ts';
import { eventWords, fleetCount } from '../src/state/words.ts';

/** SPEC vector A: 2026-10-08T12:00:00Z, ε#7 34η 29ι 8λ 8ν. */
const A = 1_791_460_800_000_000n;
/** Anything Earth: a clock time, a civil date word, a zone, an Earth unit, the Earth sign. */
const EARTH = /⊕|\d{1,2}:\d{2}|\b(UTC|GMT|MON|TUE|WED|THU|FRI|SAT|SUN|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b|\b\d+\s?(h|min|s|ms|Hz|m)\b|%/;

let core: Core;
beforeAll(async () => {
  core = await loadCore();
});

describe('the face of the clock at SPEC vector A', () => {
  const at = (t: bigint = A) => {
    const face = createFace(core);
    return { face, g: face.geometry, r: face.read(t) };
  };

  it('is the app’s: the Helion’s ring with room for the Earth in its middle, and a row for the name above', () => {
    const { g } = at();
    expect(g.focus).toBe(hubFocus(core.frc));
    expect(core.frc.formatLevelName(g.focus)).toBe('η');
    expect(g.carrier).toBe(REFERENCE.R);
    expect(g.bezel).toBeCloseTo(BEZEL * REFERENCE.R, 6);
    // two nested layers: 18 θ half-cycles, then 4 ι half-cycles on each
    expect(g.nest.layers.map((l) => l.arcs.length)).toEqual([18, 72]);
    // the Earth stays clear of the threshold ticks; the box holds every arc and the row
    expect(g.earth.radius).toBeLessThan(g.bezel - REFERENCE.thresholdTick);
    const [x, y, w, h] = g.box;
    expect(-x).toBeGreaterThan(g.outer);
    expect(y + h).toBeGreaterThan(g.outer);
    for (const s of [g.earth, ...g.pair]) {
      expect(s.left).toBeGreaterThanOrEqual(-0.01);
      expect(s.left + s.width).toBeLessThanOrEqual(100.01);
      expect(s.top).toBeGreaterThanOrEqual(-0.01);
    }
    // the pair stands above the ring, one disc at each side of the name
    expect(y + ((g.pair[0].top / 100) * h + (g.pair[0].width / 100) * w)).toBeLessThan(-g.outer);
    expect(g.pair[0].left + g.pair[1].left + g.pair[1].width).toBeCloseTo(100, 6);
  });

  it('lights what the design states for A, and names the Helion', () => {
    const { r } = at();
    expect(r.lit).toBe(true);
    expect(r.helion).toEqual({ number: 34, name: 'Jesse', meaning: 'gift' });
    expect(r.beads).toEqual({ count: 9, lit: 7 }); // θ: 8 of 9 lit
    expect(r.graduations.count).toBe(36); // 36 Preons in a Helion
    expect(r.graduations.lit).toBe(29); // the bezel's lit ticks minus one: 29ι
    expect(r.next).toBe(3); // Quarter.END: η END IN 6ι 16λ
    expect(r.fraction).toBeCloseTo(core.cat.cycleAt(A, r.focus).fraction, 12);
    // the path to now: the 15th θ half (the 8th θ cycle, its first half: θ's phase is 0.33 at A) and its ι half
    expect(r.steps![0]!.local).toBe(14);
    expect(r.steps).toHaveLength(2);
    // the Earth is the running Flavon's, and changes with it
    expect(r.flavon).not.toBeNull();
    expect(r.flavon!).toBeLessThanOrEqual(A);
    expect(r.changes.some((c) => c > A && core.cat.cycleAt(c, 8).start !== null)).toBe(true);
  });

  it('says itself in core notation only', () => {
    const { r } = at();
    expect(r.label).toContain('34η');
    expect(r.label).toContain('Jesse, gift');
    expect(r.label).toMatch(/End in 6ι 16λ/i);
    expect(r.label).not.toMatch(EARTH);
  });

  it('names every Helion of a Nuclide, and closes the circle as the app does', () => {
    const start = core.cat.cycleAt(core.cat.cycleAt(A, 4).start!, 6).cycle;
    const names = Array.from({ length: 77 }, (_, i) => readHelion(core, core.cat.cyclePoints(6, start + BigInt(i))[2]!)!);
    expect(names.map((n) => n.number)).toEqual(Array.from({ length: 77 }, (_, i) => i + 1));
    expect(names.every((n) => n.name && n.meaning)).toBe(true);
    expect(names[0]).toMatchObject({ name: 'Adam', meaning: 'man, of the ground' });
    expect(names[76]).toEqual({ number: 77, name: 'YHWH', meaning: 'he who is' });
    // the longest of them still fit between the two discs
    const { face, g } = at();
    for (const helion of names) {
      const t = face.title({ ...face.read(A), helion })!;
      expect(t.name.size * 0.6 * t.name.text.length).toBeLessThanOrEqual(g.title.width + 1e-6);
      expect(t.meaning.text).toBe(helion.meaning!.toUpperCase());
    }
  });

  it('draws from the core’s arcs: settled ink keyed by the running arcs, the lit part apart, now on the deepest arc', () => {
    const { g, r } = at();
    const path = nestPath(g.nest, r.steps!);
    expect(path.map((p) => p.index)).toEqual([14, 14 * 4 + r.steps![1]!.local]);
    expect(settledKey(path)).toBe(path.map((p) => p.index).join('.'));
    expect(settledKey(null)).toBe('-');
    const settled = nestInk(core.frc, g.nest, path, 'settled');
    expect(settled).toHaveLength(2);
    // first layer: 14 elapsed arcs, the running one and the three after it to come
    expect((settled[0]!.elapsed.match(/M/g) ?? []).length).toBe(14);
    expect((settled[0]!.toCome.match(/M/g) ?? []).length).toBe(4);
    expect(settled[1]!.near).not.toBe(''); // the θ cycle that holds now is brighter
    const current = nestInk(core.frc, g.nest, path, 'current');
    expect(current[0]!.current).toMatch(/^M/);
    expect(current[0]!.toCome).toBe('');
    const engraved = nestInk(core.frc, g.nest, null, 'settled');
    expect(engraved.every((l) => l.elapsed === '' && l.near === '')).toBe(true);
    const now = nowPoint(core.frc, g.nest, path)!;
    expect(Math.hypot(now.x, now.y)).toBeGreaterThan(g.bezel);
    expect(Math.hypot(now.x, now.y)).toBeLessThanOrEqual(g.outer + 1e-6);
  });

  it('puts it together as marks, back to front, with the next threshold lit', () => {
    const { face, r } = at();
    const marks = face.marks(r, theme());
    const by = (id: string) => marks.find((m) => m.id === id)!;
    expect(new Set(marks.map((m) => m.id)).size).toBe(marks.length);
    expect((by('grads-lit').d!.match(/M/g) ?? []).length).toBe(30);
    expect((by('grads').d!.match(/M/g) ?? []).length).toBe(6);
    expect(marks.filter((m) => m.cls === 'bead on')).toHaveLength(8);
    expect(marks.filter((m) => m.id.startsWith('threshold-')).map((m) => m.cls)).toEqual(['now', 'etch3', 'etch3', 'etch3']);
    expect(marks.at(-1)!.id).toBe('core'); // the point of now lies over all of it
  });

  it('asks to be drawn again at its next change or when its ink has moved, never on a fixed poll', () => {
    const { face, r } = at();
    const wake = face.next(r)!;
    expect(wake).toBeGreaterThan(A);
    // within a minute, and not sooner than a quarter of a second
    expect(wake - A).toBeGreaterThanOrEqual(250_000n);
    expect(wake - A).toBeLessThanOrEqual(60_000_000n);
    for (const c of r.changes) {
      expect(wake).toBeLessThanOrEqual(c);
    }
  });

  it('stays engraved outside the catalogue, without a name or an Earth', () => {
    const { face, r } = at(core.cat.instant(0)! - 1_000_000_000n);
    expect(r.lit).toBe(false);
    expect(r.steps).toBeNull();
    expect(r.helion).toBeNull();
    expect(r.flavon).toBeNull();
    expect(face.title(r)).toBeNull();
    expect(face.next(r)).toBeNull();
    expect(face.marks(r, theme()).some((m) => /lumen|now|on$/.test(m.cls))).toBe(false);
    expect(r.label).not.toMatch(EARTH);
  });
});

describe('the Earth seen from the Moon', () => {
  const colours = { light: '#ffffff', dark: '#000000', limb: '#ff0000' };
  const SIDE = 112;
  const pixel = (p: Uint8ClampedArray, x: number, y: number) => [...p.subarray((y * SIDE + x) * 4, (y * SIDE + x) * 4 + 4)];

  it('is a disc in a clear square, land light by day', () => {
    const [whole] = earthPixels(core, A, 'whole', SIDE, 1, colours)!;
    expect(pixel(whole!, 0, 0)[3]).toBe(0);
    expect(pixel(whole!, SIDE / 2, SIDE / 2)[3]).toBe(255);
    let there = 0;
    let light = 0;
    for (let i = 0; i < whole!.length; i += 4) {
      there += whole![i + 3]! / 255;
      light += whole![i + 3]! === 255 && whole![i]! > 250 && whole![i + 1]! > 250 ? 1 : 0;
    }
    // Half of the limb's line lies outside the disc.
    expect(there / (SIDE * SIDE)).toBeCloseTo((Math.PI * (SIDE / 2.24 + 0.5) ** 2) / SIDE ** 2, 2);
    expect(light / there).toBeGreaterThan(0.1);
    expect(light / there).toBeLessThan(0.7);
  });

  it('is mirrored as a pair: each disc is its own mirror image', () => {
    const pair = earthPixels(core, A, 'pair', SIDE, 1, colours)!;
    expect(pair).toHaveLength(2);
    for (const disc of pair) {
      let odd = 0;
      for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE / 2; x++) {
          odd += Math.abs(pixel(disc, x, y)[0]! - pixel(disc, SIDE - 1 - x, y)[0]!) > 64 ? 1 : 0;
        }
      }
      expect(odd / ((SIDE * SIDE) / 2)).toBeLessThan(0.03);
    }
  });

  it('is nothing where the core has no view', () => {
    expect(earthPixels(core, -(10n ** 17n), 'whole', 16, 1, colours)).toBeNull();
  });
});

describe('the fleet', () => {
  const devices = [
    { device_id: 'a1', alias: 'porch-analog', presence: 'online', profile: 'c3o-analog', last_seen: '2026-10-08T11:59:00Z' },
    { device_id: 'a2', alias: 'attic-pad', presence: 'unknown', profile: 'c6-pad', last_seen: null },
    { device_id: 'a3', alias: 'desk-pad', presence: 'online', profile: null, board: 'esp32-c6-devkit' },
    { device_id: 'a4', alias: 'hall-pad', presence: 'suspect', chip: 'esp32c6' },
    { device_id: 'a5', alias: 'bench-analog', presence: 'offline', profile: 'c3o-analog', last_seen: '2026-10-08T10:00:00Z' },
    { device_id: 'f1', alias: 'fixture', presence: 'online', role: 'fixture' },
  ];

  it('orders by presence (lit first, as a bead counter reads), then by name, and leaves the HIL fixture out', () => {
    const s = fleetSummary(devices);
    expect(s.rows.map((r) => r.alias)).toEqual(['desk-pad', 'porch-analog', 'hall-pad', 'bench-analog', 'attic-pad']);
    expect(s.rows.map((r) => r.bead)).toEqual(['online', 'online', 'waiting', 'offline', 'idle']);
    expect(s).toMatchObject({ total: 5, online: 2, waiting: 1, offline: 2 });
    expect(s.rows.map((r) => r.kind)).toEqual(['esp32-c6-devkit', 'c3o-analog', 'esp32c6', 'c3o-analog', 'c6-pad']);
    expect(s.rows.find((r) => r.alias === 'attic-pad')!.presence).toBe('not heard yet');
  });

  it('gives each device its last word: the newest live event, else when the registry last heard it', () => {
    const s = fleetSummary(devices, { a1: { type: 'button.down', t_hub_us: 1_791_460_799_000_000 }, a4: { type: 'device.suspect', t_hub_us: 5 } });
    const by = Object.fromEntries(s.rows.map((r) => [r.alias, r.last]));
    expect(by['porch-analog']).toEqual({ what: 'button down', at: 1_791_460_799_000_000 });
    expect(by['hall-pad']).toEqual({ what: 'went quiet', at: 5 });
    expect(by['bench-analog']).toEqual({ what: 'last heard', at: '2026-10-08T10:00:00Z' });
    expect(by['attic-pad']).toBeNull();
    expect(eventWords({ type: 'device.online' })).toBe('came online');
    expect(eventWords({ type: 'status.color' })).toBe('colour changed');
    // the device page's Lately and Activity: a command sent and a stream, in words
    expect(eventWords({ type: 'op.called', fields: { op: 'command_send', instance: 'flash', command: 'blink', client: 'dashboard' } })).toBe('the dashboard asked flash to blink');
    expect(eventWords({ type: 'op.called', fields: { op: 'command_send', command: 'status.set', client: 'dashboard' } })).toBe('the dashboard asked status to change');
    expect(eventWords({ type: 'op.called', fields: { op: 'command_send', instance: 'status', command: 'toggle', client: 'cli' } })).toBe('the CLI asked status to toggle');
    expect(eventWords({ type: 'op.called', fields: { op: 'command_send', instance: 'cam', command: 'stream_stop', client: 'dashboard' } })).toBe('the dashboard asked cam to stop its stream');
    expect(eventWords({ type: 'op.called', fields: { op: 'input_simulate', client: 'mcp' } })).toBe('an agent ran input simulate');
    expect(eventWords({ type: 'stream.started', fields: { instance: 'cam' } })).toBe('cam started a stream');
    expect(eventWords({ type: 'cam.stream_ended' })).toBe('cam said its stream ended');
    expect(eventWords({ type: 'stream.ended', fields: { instance: 'cam', reason: 'stopped', records: 949 } })).toBe('cam ended a stream: stopped, 949 frames');
    expect(eventWords({ type: 'stream.ended', fields: { kind: 'samples', instance: 'motion', reason: 'stopped', records: 1 } })).toBe('motion ended a stream: stopped, 1 sample');
    // a camera stream names what it was for (its `use`, `to` and `recording`)
    expect(eventWords({ type: 'stream.started', fields: { instance: 'cam', use: 'view', to: 'hub' } })).toBe('cam started the live view');
    expect(eventWords({ type: 'stream.ended', fields: { instance: 'cam', use: 'view', reason: 'stopped', records: 38 } })).toBe('cam’s live view ended: stopped, 38 frames');
    expect(eventWords({ type: 'stream.ended', fields: { instance: 'cam', use: 'photo', reason: 'done', records: 1 } })).toBe('cam took a photo');
    expect(eventWords({ type: 'stream.ended', fields: { instance: 'cam', use: 'photo', reason: 'error', records: 0 } })).toBe('cam’s photo ended: error, 0 frames');
    expect(eventWords({ type: 'stream.started', fields: { instance: 'cam', use: 'record', to: 'sd' } })).toBe('cam started a recording to the card');
    expect(eventWords({ type: 'stream.ended', fields: { instance: 'cam', use: 'record', to: 'both', reason: 'done', records: 100 } })).toBe('cam’s recording to the hub and the card ended: done, 100 frames');
    expect(eventWords({ type: 'stream.ended', fields: { instance: 'cam', use: 'play', recording: 7, reason: 'done', records: 100 } })).toBe('cam sent recording 7 from the card: done, 100 frames');
    // the hub's own bookkeeping is not a device's last word: when it was last heard instead
    const internal = fleetSummary(devices, { a5: { type: 'op.called', t_hub_us: 9 } });
    expect(internal.rows.find((r) => r.alias === 'bench-analog')!.last).toEqual({ what: 'last heard', at: '2026-10-08T10:00:00Z' });
    // the list puts what needs a look first; the carrier stays lit first
    expect(s.listRows.map((r) => r.bead)).toEqual([...s.rows.map((r) => r.bead)].sort((a, b) => ['waiting', 'offline', 'idle', 'online'].indexOf(a) - ['waiting', 'offline', 'idle', 'online'].indexOf(b)));
  });

  it('counts in words, never a percentage', () => {
    expect(fleetCount({ total: 6, online: 5 })).toBe('5 of 6 online');
    expect(fleetCount({ total: 6, online: 6 })).toBe('all 6 online');
    expect(fleetCount({ total: 1, online: 1 })).toBe('online');
    expect(fleetCount({ total: 3, online: 0 })).toBe('none of 3 online');
    expect(fleetCount({ total: 0, online: 0 })).toBe('no devices');
  });
});

describe('hub health', () => {
  const checks = [
    { id: 'node', level: 'ok' as const, detail: 'v24' },
    { id: 'shim', level: 'warn' as const, detail: 'the fr shim points elsewhere', fix: 'fr doctor --fix' },
    { id: 'pytools', level: 'error' as const, detail: 'sidecar venv missing', fix: 'fr doctor --fix' },
    { id: 'idf_env', level: 'ok' as const, detail: 'ok' },
  ];

  it('makes each check a bead and lists what needs doing, errors first, each with its fix', () => {
    const h = healthLine(checks);
    expect(h.checks.map((c) => c.bead)).toEqual(['online', 'waiting', 'fault', 'online']);
    expect(h.checks[3]!.label).toBe('IDF environment: ok');
    expect(h.issues.map((c) => c.id)).toEqual(['pytools', 'shim']);
    expect(h.issues[0]!.fix).toBe('fr doctor --fix');
    expect(h).toMatchObject({ ok: 2, warn: 1, error: 1, word: '1 error · 1 warning', bead: 'fault' });
    expect(healthLine(checks.filter((c) => c.level === 'ok'))).toMatchObject({ word: 'all well', bead: 'online', issues: [] });
    expect(healthLine([])).toMatchObject({ word: 'no checks', bead: 'idle' });
    expect(healthLine([checks[1]!, { ...checks[1]!, id: 'x' }]).word).toBe('2 warnings');
    expect(checkName('web_bench')).toBe('app bench');
  });

  it('tells a text with Earth units from one pure mode may show', () => {
    expect(pureSafe('sidecar venv missing')).toBe(true);
    expect(pureSafe('fr doctor --fix')).toBe(true);
    expect(pureSafe('v6.1 at the pinned commit')).toBe(true);
    expect(pureSafe('event loop delay over the last 59 s: p50 0.74 ms, p99 8.11 ms')).toBe(false);
    expect(pureSafe('a 5 GHz network')).toBe(false);
    expect(pureSafe('92% full')).toBe(false);
    expect(pureSafe('checked at 14:05')).toBe(false);
    expect(pureSafe('every 2 minutes')).toBe(false);
  });
});

describe('the banner', () => {
  const prompts: Prompt[] = [
    { prompt_id: 'p_00000002', text: 'Press BOOT on desk-pad', selector: 'desk-pad', types: ['boot.down'], expires_at: '2026-10-08T12:05:00Z' },
    { prompt_id: 'p_00000001', text: 'Unplug hall-pad', types: ['device.offline'], expires_at: '2026-10-08T12:01:00Z' },
  ];
  const ports = [
    { path: '/dev/cu.usbmodem-test-1', alias: 'hall-pad', lease: { lease_id: 'l_1', holder_pid: 4242, expires_at: '2026-10-08T12:10:00Z' } },
    { path: '/dev/cu.usbmodem-test-2', lease: { lease_id: 'l_2', expires_at: '2026-10-08T12:10:00Z', by: 'job' as const } },
    { path: '/dev/cu.usbmodem-test-3' },
  ];
  const jobs = [
    { job_id: 'j_1', kind: 'provision', status: 'working', stage: 'flash', targets: ['desk-pad'] },
    { job_id: 'j_2', kind: 'build', status: 'completed' },
    { job_id: 'j_3', kind: 'ota', status: 'queued' },
  ];

  it('lists prompts (soonest to end first), lent ports, then running jobs', () => {
    const items = bannerItems(prompts, ports, jobs);
    expect(items.map((i) => i.kind)).toEqual(['prompt', 'prompt', 'lease', 'lease', 'job', 'job']);
    expect(items[0]).toMatchObject({ kind: 'prompt', text: 'Unplug hall-pad', who: '' });
    expect(items[1]).toMatchObject({ who: 'desk-pad' });
    expect(items[2]).toMatchObject({ kind: 'lease', port: 'hall-pad', who: 'pid 4242', byJob: false });
    expect(items[3]).toMatchObject({ kind: 'lease', port: 'cu.usbmodem-test-2', who: 'a job', byJob: true });
    expect(items[4]).toMatchObject({ kind: 'job', title: 'provisioning desk-pad', stage: 'flash', provision: true });
    expect(items[5]).toMatchObject({ kind: 'job', title: 'updating', stage: 'queued', provision: false });
    expect(items.map(needsPerson)).toEqual([true, true, true, false, false, false]);
    // a job's device by its name, and a sidecar step as the ring's stage
    expect(bannerItems([], [], [{ job_id: 'j', kind: 'provision', status: 'working', stage: 'write', targets: ['02f200000018'] }], () => 'porch-light')[0]).toMatchObject({ title: 'provisioning porch-light', stage: 'flash' });
    expect(bannerItems([], [{ path: '/dev/x' }], [{ job_id: 'j', kind: 'build', status: 'failed' }])).toEqual([]);
    expect(portName('/dev/cu.usbmodem-test-1')).toBe('cu.usbmodem-test-1');
  });
});

describe('the threshold line', () => {
  const ev = (seq: number, symbol: string, quarter: string, at: string | undefined, t = 0): HubEvent => ({
    cursor: `c:1.${seq}`,
    seq,
    type: 'time.threshold',
    t_hub_us: t,
    fields: { symbol, quarter, ...(at ? { at } : {}) },
  });

  it('merges the stored and the live ones, each once, newest first, at most three', () => {
    const stored = [ev(1, 'η', 'peak', '1791460000000000'), ev(5, 'η', 'node', '1791460500000000')];
    const live = [ev(5, 'η', 'node', '1791460500000000'), ev(7, 'ι', 'end', '1791460700000000'), ev(8, 'θ', 'valley', undefined, 1_791_460_750_000_000), { ...ev(9, '', '', undefined), type: 'button.down' }];
    const lines = latestThresholds(stored, live);
    expect(lines.map((l) => l.words)).toEqual(['θ valley', 'ι end', 'η node']);
    expect(lines[0]!.at).toBe(1_791_460_750_000_000n);
    expect(lines[1]!.at).toBe(1_791_460_700_000_000n);
    expect(latestThresholds([], [])).toEqual([]);
  });
});
