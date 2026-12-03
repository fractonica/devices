// Human rendering of `fr devices pins <device>` (design wiring-w2 D2): where the pins come from, each instance's pins
// with their roles, then every GPIO in use and the free ones left.

import { describe, expect, it } from 'vitest';

import { renderResult } from '../src/render.ts';

const ok = (data: unknown) => ({ ok: true as const, cursor: '', data });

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
  instances: [
    { name: 'status', port: 1, cap: 'fr.led', driver: 'led_gpio', bind: 'leds.red', pins: [{ gpio: 33, role: 'gpio' }] },
    { name: 'cam', port: 3, cap: 'fr.camera', driver: 'dvp_camera', bind: 'cameras.main', pins: [{ gpio: 0, role: 'xclk' }, { gpio: 2, role: 'd0', of: 'store' }] },
    { name: 'matrix', port: 4, cap: 'fr.pixels', driver: 'pixels_ws2812', bind: 'gpio.13', pins: [{ gpio: 13, role: 'gpio' }] },
  ],
  board_pins: [],
  headers: { left: ['5V', 'GND', 12, 13] },
  headers_confidence: 'H',
  free: [12],
  drift: [],
};

describe('fr devices pins output', () => {
  it('lists each instance with its pins, then by GPIO, then the free ones', () => {
    expect(renderResult('device_pins', ok(PINS)).out).toBe(
      [
        'cam-esp32-2: pins from the build it runs (node/e32a-cam/debug/0123456789ab), board AI-Thinker ESP32-CAM',
        '',
        '  status  fr.led        GPIO33  (leds.red)',
        '  cam     fr.camera     GPIO0 xclk, GPIO2 d0 (store)  (cameras.main)',
        '  matrix  fr.pixels     GPIO13',
        '',
        'By GPIO:',
        '  GPIO0  cam xclk',
        '  GPIO2  cam d0 (store)',
        '  GPIO13 matrix',
        '  GPIO33 status',
        '',
        'Free: GPIO12',
      ].join('\n'),
    );
  });

  it('says when the pins are the profile\'s, and when they are not known', () => {
    const text = renderResult('device_pins', ok({ ...PINS, source: 'profile', build_id: null, note: 'This hub has no build of the firmware it runs.', drift: ['matrix'] })).out;
    expect(text).toContain('pins from its profile e32a-cam in the checkout');
    expect(text).toContain('This hub has no build of the firmware it runs.');
    expect(text).toContain('! the profile differs from what it runs in: matrix');
    const none = renderResult('device_pins', ok({ ...PINS, source: 'none', instances: [], free: [], board: null, note: 'It does not know its pins.' })).out;
    expect(none).toBe('cam-esp32-2: pins not known\nIt does not know its pins.');
  });
});
