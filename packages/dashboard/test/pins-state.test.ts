// WIRING-2 (design wiring-w2 D3): a device's pins in words: a row's short line, the list by GPIO with shared bus
// lines and the board's own pins, the header rows with what sits on each position, and the guides about a device.

import { describe, expect, it } from 'vitest';

import { byGpio, guidesFor, headerSlots, offHeader, pinNote, pinsShort, pinText, sourceWords, userText, type PinsView } from '../src/state/pins.ts';

const CAM: PinsView = {
  source: 'build',
  instances: [
    { name: 'status', cap: 'fr.led', bind: 'leds.red', pins: [{ gpio: 33, role: 'gpio' }] },
    { name: 'flash', cap: 'fr.led', bind: 'leds.flash', pins: [{ gpio: 4, role: 'gpio' }] },
    {
      name: 'cam',
      cap: 'fr.camera',
      bind: 'cameras.main',
      pins: [
        { gpio: 0, role: 'xclk' },
        { gpio: 26, role: 'sda' },
        { gpio: 14, role: 'clk', of: 'store' },
        { gpio: 15, role: 'cmd', of: 'store' },
        { gpio: 2, role: 'd0', of: 'store' },
      ],
    },
    { name: 'matrix', cap: 'fr.pixels', bind: 'gpio.13', pins: [{ gpio: 13, role: 'gpio' }] },
  ],
  board_pins: [],
  headers: { left: ['5V', 'GND', 12, 13, 15, 14, 2, 4], right: ['3V3', 16, 0, 'GND'] },
  free: [12],
};

const STEPPER = [
  { gpio: 6, role: 'ain1' },
  { gpio: 5, role: 'ain2' },
  { gpio: 10, role: 'bin1' },
  { gpio: 20, role: 'bin2' },
  { gpio: 7, role: 'sleep' },
];

describe('pins in words', () => {
  it('a pin is its GPIO, with the driver’s word when it has more than one', () => {
    expect(pinText({ gpio: 13, role: 'gpio' })).toBe('GPIO 13');
    expect(pinText({ gpio: 6, role: 'ain1' })).toBe('GPIO 6 ain1');
    expect(pinNote({ gpio: 2, role: 'd0', of: 'store' })).toBe('its card');
    expect(pinNote({ gpio: 4, role: 'idle_high', held: true })).toBe('held');
    expect(pinNote({ gpio: 7, role: 'sclk', shared: true })).toBe('shared bus');
    expect(pinNote({ gpio: 13, role: 'gpio' })).toBeNull();
  });

  it('a row’s short line names up to five GPIOs in the driver’s order, counts more, and leaves held pins out', () => {
    expect(pinsShort([{ gpio: 13, role: 'gpio' }])).toBe('GPIO 13');
    expect(pinsShort(STEPPER)).toBe('GPIO 6 · 5 · 10 · 20 · 7');
    expect(pinsShort(CAM.instances[2]!.pins)).toBe('GPIO 0 · 26 · 14 · 15 · 2');
    expect(pinsShort([...STEPPER, { gpio: 3, role: 'sense' }])).toBe('6 GPIOs');
    expect(pinsShort([{ gpio: 7, role: 'sclk', shared: true }, { gpio: 4, role: 'idle_high', held: true }])).toBe('GPIO 7');
    expect(pinsShort([])).toBeNull();
    expect(pinsShort(undefined)).toBeNull();
  });

  it('every GPIO in use, lowest first; a shared line has each user; the board’s own pins in words', () => {
    const rows = byGpio({ ...CAM, board_pins: [{ gpio: 20, role: 'test_pin' }] });
    expect(rows.map((r) => r.gpio)).toEqual([0, 2, 4, 13, 14, 15, 20, 26, 33]);
    expect(rows.find((r) => r.gpio === 2)!.users).toEqual([{ instance: 'cam', role: 'd0', note: 'its card' }]);
    expect(userText(rows.find((r) => r.gpio === 13)!.users[0]!)).toBe('matrix');
    expect(userText(rows.find((r) => r.gpio === 0)!.users[0]!)).toBe('cam xclk');
    expect(userText(rows.find((r) => r.gpio === 20)!.users[0]!)).toBe('test pin');
    const shared = byGpio({
      ...CAM,
      instances: [
        { name: 'screen', cap: 'fr.display', bind: 'displays.lcd', pins: [{ gpio: 7, role: 'sclk', shared: true }] },
        { name: 'card', cap: 'fr.storage', bind: 'sd_cards.card', pins: [{ gpio: 7, role: 'sclk', shared: true }] },
      ],
    });
    expect(shared[0]!.users.map(userText)).toEqual(['screen sclk', 'card sclk']);
  });

  it('the header rows as on the board, pin 1 first, with who sits where and the free ones', () => {
    const [left, right] = headerSlots(CAM);
    expect(left!.name).toBe('left');
    expect(left!.slots.map((s) => s.label)).toEqual(['5V', 'GND', 'GPIO 12', 'GPIO 13', 'GPIO 15', 'GPIO 14', 'GPIO 2', 'GPIO 4']);
    expect(left!.slots[3]).toEqual({ pos: 4, label: 'GPIO 13', gpio: 13, users: [{ instance: 'matrix', role: 'gpio', note: null }], free: false });
    expect(left!.slots[2]).toMatchObject({ pos: 3, gpio: 12, users: [], free: true });
    expect(left!.slots[0]).toMatchObject({ pos: 1, gpio: null, users: [], free: false });
    expect(right!.slots[2]!.users.map(userText)).toEqual(['cam xclk']);
    // the camera's FPC and the red LED are on no header
    expect(offHeader(CAM)).toEqual([26, 33]);
    expect(headerSlots({ ...CAM, headers: {} })).toEqual([]);
  });

  it('says where the pins came from, and finds the guides about a device', () => {
    expect(sourceWords('build', 'e32a-cam')).toBe('from the firmware it runs');
    expect(sourceWords('profile', 'c3t-tap')).toBe('from its profile c3t-tap, as the checkout has it now');
    expect(sourceWords('none', null)).toBe('not known');
    const guides = [
      { id: 'a', device: 'scale-c6', profile: 'c6w-scale' },
      { id: 'b', device: null, profile: 'c3s-stepper' },
      { id: 'c', device: null, profile: null },
    ];
    expect(guidesFor(guides, 'scale-c6', null).map((g) => g.id)).toEqual(['a']);
    expect(guidesFor(guides, 'stepper-c3', 'c3s-stepper').map((g) => g.id)).toEqual(['b']);
    expect(guidesFor(guides, 'pad', null)).toEqual([]);
  });
});
