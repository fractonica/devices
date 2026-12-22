// WIRING-2 (design wiring-w2): which GPIO each instance of a device uses. One op at the end of the registry
// (device_pins), the pins a build manifest carries, and the REGISTRY_HASH they move.
import { describe, expect, it } from 'vitest';

import { DEVICE_PINS_OPS, DevicePinsSchema, findOp, ManifestCapSchema, OPS, PIN_SOURCES, REGISTRY_HASH, registryHashOf, registryInputsHashOf } from '../src/index.ts';
import { beforePhone } from './before-phone.ts';
import { beforeSpec3 } from './before-spec3.ts';

const CAP = { name: 'matrix', port: 4, cap: 'fr.pixels', cap_id: 13, version: '1.0', driver: 'pixels_ws2812', config: {} };

const PINS = {
  device_id: 'a0b1c2d3e4f5',
  alias: 'cam-esp32-2',
  source: 'build',
  note: null,
  fw_id: '0123456789ab',
  build_id: 'node/e32a-cam/debug/0123456789ab',
  profile: 'e32a-cam',
  board: 'aithinker-esp32-cam',
  board_name: 'AI-Thinker ESP32-CAM',
  instances: [{ name: 'matrix', port: 4, cap: 'fr.pixels', driver: 'pixels_ws2812', bind: 'gpio.13', pins: [{ gpio: 13, role: 'gpio' }] }],
  board_pins: [],
  headers: { left: ['5V', 'GND', 12, 13], right: ['3V3', 16, 0, 'GND'] },
  headers_confidence: 'H',
  free: [12],
  drift: [],
};

describe('WIRING-2 ops (design wiring-w2 D2)', () => {
  it('adds device_pins at the end, a read query on `fr devices pins <device>` that runs where the board is, and moves REGISTRY_HASH', () => {
    // UNIFY-1 adds fourteen after it (protocol-records.test.ts).
    const ops = beforePhone(OPS).filter((o) => !/^record_|^client_(list|update|revoke)$|^pairing_make$/.test(o.name));
    expect(ops).toHaveLength(139);
    expect(ops.at(-1)!.name).toBe('device_pins');
    expect(DEVICE_PINS_OPS.map((o) => o.name)).toEqual(['device_pins']);
    expect(findOp('device_pins')).toMatchObject({ target: 'device', kind: 'query', tier: 'read', cli: { path: ['devices', 'pins'], positional: ['device'] } });
    expect(findOp('device_pins')!.summary.length).toBeLessThan(1000);
    // WIRING-2's own pins, before SPEC 3.0.0's stamps in time_convert's text (protocol-time.test.ts pins the current ones).
    expect(registryInputsHashOf(beforeSpec3(ops))).toBe('1ab334be6ddf');
    expect(registryHashOf(beforeSpec3(ops))).toBe('699ed87a3209');
    expect(REGISTRY_HASH).not.toBe('699ed87a3209');
  });

  it('a manifest instance may carry its bind and pins; a build before WIRING-2 has neither', () => {
    expect(ManifestCapSchema.parse(CAP)).not.toHaveProperty('pins');
    const cap = ManifestCapSchema.parse({ ...CAP, bind: 'gpio.13', pins: [{ gpio: 13, role: 'gpio' }, { gpio: 2, role: 'd0', of: 'store' }, { gpio: 4, role: 'idle_high', held: true }] });
    expect(cap.pins).toEqual([{ gpio: 13, role: 'gpio' }, { gpio: 2, role: 'd0', of: 'store' }, { gpio: 4, role: 'idle_high', held: true }]);
    expect(ManifestCapSchema.safeParse({ ...CAP, pins: [{ gpio: 64, role: 'gpio' }] }).success).toBe(false);
    expect(ManifestCapSchema.safeParse({ ...CAP, pins: [{ gpio: 3, role: 'gpio', of: 'bus' }] }).success).toBe(false);
  });

  it('checks the input and the answer', () => {
    const input = findOp('device_pins')!.input;
    expect(input.parse({ device: 'cam-esp32-2' })).toEqual({ device: 'cam-esp32-2' });
    expect(input.safeParse({}).success).toBe(false);
    expect(PIN_SOURCES).toEqual(['build', 'profile', 'none']);
    expect(DevicePinsSchema.safeParse(PINS).success).toBe(true);
    expect(DevicePinsSchema.safeParse({ ...PINS, source: 'guess' }).success).toBe(false);
    expect(DevicePinsSchema.safeParse({ ...PINS, source: 'profile', note: 'the build it runs predates pins in manifests', drift: ['matrix'] }).success).toBe(true);
  });
});
