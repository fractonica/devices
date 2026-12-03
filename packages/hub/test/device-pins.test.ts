// device_pins (design wiring-w2 D2): the pins from the running build's manifest when it recorded them, else from the
// profile in the checkout (the real one, read only) with a note and the drift, else none; the board's headers, its
// free pins left and the pins the board itself uses.

import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { findOp } from '@fractonica/protocol';

import type { HubContext } from '../src/context.ts';
import { HANDLERS } from '../src/ops.ts';
import { device, webRig, type WebRig } from './web-rig.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const output = findOp('device_pins')!.output!;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) {
    await c();
  }
});

function openRig(devices: NonNullable<Parameters<typeof webRig>[0]>['devices']): { r: WebRig; hub: HubContext } {
  const r = webRig({ devices });
  cleanups.push(() => r.close());
  return { r, hub: { ...r.hub, hubSourceDir: REPO } as HubContext };
}

function addArtifact(r: WebRig, o: { profile: string; board: string; fw: string; caps: unknown[]; test_pin?: number | null }): string {
  const buildId = `node/${o.profile}/debug/${o.fw.slice(0, 12)}`;
  const manifest = {
    schema: 'fractonica.artifact/1',
    build_id: buildId,
    app: 'node',
    profile: o.profile,
    build_type: 'debug',
    board: o.board,
    target: 'esp32',
    chip_id: 0,
    part_profile: 'fr-4mb-v1',
    version: 'v1',
    source_dir: '/src',
    git: { sha: 'abc', dirty: false },
    idf: { version: 'v6.1', commit: 'def' },
    fw_id: o.fw,
    elf_sha256: '00',
    size: 1,
    built_at: '2026-12-01T10:00:00.000Z',
    flash: { mode: 'dio', freq: '40m', size: '4MB', files: [] },
    partitions: [],
    caps: o.caps,
    ...(o.test_pin !== undefined ? { test_pin: o.test_pin } : {}),
  };
  const path = join(r.dir, `${buildId.replaceAll('/', '_')}.json`);
  writeFileSync(path, JSON.stringify(manifest));
  r.db
    .prepare('INSERT INTO artifacts (build_id, source_dir, profile, build_type, fw_id, built_at, manifest_path, fault) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(buildId, '/src', o.profile, 'debug', o.fw, '2026-12-01T10:00:00.000Z', path, null);
  return buildId;
}

const cap = (name: string, port: number, c: string, driver: string, extra: Record<string, unknown> = {}) => ({ name, port, cap: c, cap_id: 1, version: '1.0', driver, config: {}, ...extra });

describe('device_pins (design wiring-w2 D2)', () => {
  it("reads the running build's pins, the board's headers and the free pins it left", async () => {
    const fw = 'cd'.repeat(32);
    const { r, hub } = openRig([device('a0b1c2d3e4f5', 'cam-esp32-2', { fw_id: fw, profile: 'e32a-cam', board: 'aithinker-esp32-cam', chip: 'esp32' })]);
    const buildId = addArtifact(r, {
      profile: 'e32a-cam',
      board: 'aithinker-esp32-cam',
      fw,
      test_pin: null,
      caps: [
        cap('status', 1, 'fr.led', 'led_gpio', { bind: 'leds.red', pins: [{ gpio: 33, role: 'gpio' }] }),
        cap('matrix', 4, 'fr.pixels', 'pixels_ws2812', { bind: 'gpio.13', pins: [{ gpio: 13, role: 'gpio' }] }),
      ],
    });
    const out = (await HANDLERS.device_pins({ device: 'cam-esp32-2' }, hub)) as Record<string, unknown>;
    expect(output.safeParse(out).success).toBe(true);
    expect(out).toMatchObject({
      device_id: 'a0b1c2d3e4f5',
      alias: 'cam-esp32-2',
      source: 'build',
      note: null,
      fw_id: fw,
      build_id: buildId,
      profile: 'e32a-cam',
      board: 'aithinker-esp32-cam',
      board_pins: [],
      headers_confidence: 'H',
      free: [12], // the board's free 12 and 13; the matrix is on 13
      drift: [],
    });
    expect(out.board_name).toMatch(/^AI-Thinker ESP32-CAM/);
    expect(out.instances).toEqual([
      { name: 'status', port: 1, cap: 'fr.led', driver: 'led_gpio', bind: 'leds.red', pins: [{ gpio: 33, role: 'gpio' }] },
      { name: 'matrix', port: 4, cap: 'fr.pixels', driver: 'pixels_ws2812', bind: 'gpio.13', pins: [{ gpio: 13, role: 'gpio' }] },
    ]);
    expect(out.headers).toEqual({ left: ['5V', 'GND', 12, 13, 15, 14, 2, 4], right: ['3V3', 16, 0, 'GND', 'VCC', 'U0R', 'U0T', 'GND_R'] });
  });

  it('falls back to the profile when the build predates pins, says so and names what differs', async () => {
    const fw = 'ef'.repeat(32);
    const { r, hub } = openRig([device('a0b1c2d3e4f5', 'stepper-c3', { fw_id: fw, profile: 'c3s-stepper', board: 'esp32c3-supermini', chip: 'esp32c3' })]);
    addArtifact(r, {
      profile: 'c3s-stepper',
      board: 'esp32c3-supermini',
      fw,
      caps: [cap('boot', 1, 'fr.button', 'button_gpio'), cap('status', 2, 'fr.led', 'led_gpio'), cap('motor', 3, 'fr.stepper', 'drv8833_stepper'), cap('old', 9, 'fr.led', 'led_gpio')],
    });
    const out = (await HANDLERS.device_pins({ device: 'stepper-c3' }, hub)) as Record<string, any>;
    expect(output.safeParse(out).success).toBe(true);
    expect(out.source).toBe('profile');
    expect(out.note).toMatch(/built before builds recorded their pins.*c3s-stepper/);
    expect(out.instances.find((i: { name: string }) => i.name === 'motor').pins).toEqual([
      { gpio: 6, role: 'ain1' },
      { gpio: 5, role: 'ain2' },
      { gpio: 10, role: 'bin1' },
      { gpio: 20, role: 'bin2' },
      { gpio: 7, role: 'sleep' },
    ]);
    // the build had `old`, the profile has buzzer, cap, kick and buzz; boot, status and motor are the same
    expect(out.drift).toEqual(['buzz', 'buzzer', 'cap', 'kick', 'old']);
    expect(out.headers).toHaveProperty('left');
    // every pin of the supermini's free list is taken by an instance (test_pin none in this profile)
    expect(out.board_pins).toEqual([]);
    expect(out.free).toEqual([2, 21]);
  });

  it('reads the profile for firmware this hub did not build, and knows nothing of a profile the checkout lacks', async () => {
    const { hub } = openRig([
      device('a0b1c2d3e4f5', 'pad-c6', { fw_id: 'aa'.repeat(32) }),
      device('a0b1c2d3e4f6', 'uriel', { fw_id: null, profile: 'uno-q', board: 'arduino-uno-q', chip: 'linux' as never }),
    ]);
    const pad = (await HANDLERS.device_pins({ device: 'pad-c6' }, hub)) as Record<string, any>;
    expect(output.safeParse(pad).success).toBe(true);
    expect(pad).toMatchObject({ source: 'profile', profile: 'c6-pad', board: 'esp32c6-supermini', build_id: null, board_pins: [{ gpio: 20, role: 'test_pin' }] });
    expect(pad.note).toMatch(/no build of the firmware it runs/);
    expect(pad.instances.map((i: { name: string; pins: unknown[] }) => [i.name, i.pins])).toEqual([
      ['boot', [{ gpio: 9, role: 'gpio' }]],
      ['status', [{ gpio: 8, role: 'gpio' }]],
      ['tx', []],
    ]);
    expect(pad.free).not.toContain(20);

    const uriel = (await HANDLERS.device_pins({ device: 'uriel' }, hub)) as Record<string, any>;
    expect(output.safeParse(uriel).success).toBe(true);
    expect(uriel).toMatchObject({ source: 'none', instances: [], headers: {}, free: [], board_name: null });
    expect(uriel.note).toMatch(/no profile uno-q/);
    await expect(Promise.resolve().then(() => HANDLERS.device_pins({ device: 'nope' }, hub))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
