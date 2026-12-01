// The players over a fake hub: node --test apps/tap-race/test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lightCommands, pickButton, Players, READY_AFTER_MS, rgb, soundCommand } from '../lib/players.mjs';

/** A device handle shaped like the SDK's. */
function device(id, alias, instances, online = true) {
  const listeners = [];
  const calls = [];
  return {
    id,
    alias,
    online,
    profile: 'test',
    instances,
    calls,
    on(type, fn) {
      const e = { type, fn };
      listeners.push(e);
      return () => listeners.splice(listeners.indexOf(e), 1);
    },
    /** A button's down event, as the SDK dispatches it. */
    down(inst, tHubUs, extra = {}) {
      for (const l of [...listeners]) {
        if (l.type === '*.down' || l.type === `${inst}.down`) {
          l.fn({ inst, type: `${inst}.down`, tHubUs, ...extra });
        }
      }
    },
    raw: {
      call: async (inst, cmd, args) => {
        calls.push([inst, cmd, args]);
        return { status: 'ok' };
      },
    },
  };
}

function fakeHub(devices) {
  const hubListeners = {};
  return {
    devices: {
      all: () => devices,
      byId: (id) => devices.find((d) => d.id === id),
      on: () => () => {},
    },
    on(type, fn) {
      (hubListeners[type] ??= []).push(fn);
      return () => {};
    },
    emit(type, d) {
      for (const fn of hubListeners[type] ?? []) fn(d);
    },
  };
}

const TAP = [
  { name: 'boot', cap: 'fr.button' },
  { name: 'button', cap: 'fr.button' },
  { name: 'strip', cap: 'fr.pixels' },
  { name: 'buzzer', cap: 'fr.buzzer' },
];
const PAD = [
  { name: 'boot', cap: 'fr.button' },
  { name: 'status', cap: 'fr.led', traits: { color: 'rgb' } },
];
const ANALOG = [{ name: 'level', cap: 'fr.analog_in' }];

function rig({ now = () => 1_000_000 } = {}) {
  const a = device('aa', 'tap-a', TAP);
  const b = device('bb', 'pad-b', PAD);
  const c = device('cc', 'sensor', ANALOG);
  const hub = fakeHub([a, b, c]);
  let saved = null;
  const presses = [];
  let changes = 0;
  const players = new Players({
    hub,
    store: { load: () => saved, save: (v) => { saved = v; } },
    now,
    onPress: (p) => presses.push(p),
    onChange: () => changes++,
  });
  return { a, b, c, hub, players, presses, saved: () => saved, changes: () => changes };
}

test('candidates: every device with a button, and what it has', () => {
  const { players } = rig();
  const c = players.candidates();
  assert.deepEqual(c.map((d) => d.alias), ['pad-b', 'tap-a']);
  const tap = c.find((d) => d.alias === 'tap-a');
  assert.equal(tap.button, 'button'); // a named button before boot
  assert.deepEqual(tap.light, { inst: 'strip', cap: 'fr.pixels' });
  assert.equal(tap.sound, 'buzzer');
  const pad = c.find((d) => d.alias === 'pad-b');
  assert.deepEqual(pad.light, { inst: 'status', cap: 'fr.led' });
  assert.equal(pad.sound, null);
});

test('set: by alias or id, defaults, saved; bad input refused', () => {
  const { players, saved } = rig();
  const v = players.set([{ device: 'tap-a', label: 'Smiths' }, { device: 'bb' }]);
  assert.deepEqual(v.map((p) => [p.id, p.label, p.color, p.button, p.light, p.sound]), [
    [1, 'Smiths', '#ff3b30', 'button', 'strip', 'buzzer'],
    [2, 'pad-b', '#0a84ff', 'boot', 'status', null],
  ]);
  assert.equal(saved().players.length, 2);
  assert.throws(() => players.set([{ device: 'nope' }]), (e) => e.code === 'not_found');
  assert.throws(() => players.set([{ device: 'tap-a' }, { device: 'tap-a' }]), /already player 1/);
  assert.throws(() => players.set([{ device: 'tap-a', color: 'red' }]), (e) => e.code === 'invalid_args');
  assert.throws(() => players.set([{ device: 'tap-a', button: 'strip' }]), /no fr.button named/);
  assert.throws(() => players.set([]), (e) => e.code === 'invalid_args');
  // one device, two buttons: two players
  assert.equal(players.set([{ device: 'tap-a' }, { device: 'tap-a', button: 'boot' }]).length, 2);
});

test('presses: only the chosen button of a player, with its own time', () => {
  const { a, b, players, presses } = rig();
  players.set([{ device: 'tap-a' }, { device: 'pad-b' }]);
  a.down('boot', 5); // not tap-a's chosen button
  a.down('button', 10, { replayed: true });
  b.down('boot', 20);
  assert.deepEqual(presses, [
    { player: 1, t_us: 10, replayed: true, late: false },
    { player: 2, t_us: 20, replayed: false, late: false },
  ]);
  players.set([{ device: 'pad-b' }]);
  a.down('button', 30);
  b.down('boot', 40);
  assert.deepEqual(presses.slice(2), [{ player: 1, t_us: 40, replayed: false, late: false }]);
});

test('ready: online for 3 s; offline and syncing say why', () => {
  let t = 1_000_000;
  const { a, hub, players } = rig({ now: () => t });
  players.set([{ device: 'tap-a' }, { device: 'pad-b' }]);
  assert.deepEqual(players.readiness(), { ready: true, why: null }); // online when the app started
  a.online = false;
  hub.emit('device.offline', a);
  assert.deepEqual(players.readiness(), { ready: false, why: 'player 1 (tap-a) is offline' });
  a.online = true;
  hub.emit('device.online', a);
  assert.equal(players.readiness().why, 'player 1 (tap-a) is syncing its clock');
  t += READY_AFTER_MS - 1;
  assert.equal(players.readiness().ready, false);
  t += 1;
  assert.equal(players.readiness().ready, true);
  assert.deepEqual(rig().players.readiness(), { ready: false, why: 'no players are set' });
});

test('the winner: the strip lights its colour and the buzzer buzzes; off stops both', async () => {
  const { a, b, players } = rig();
  players.set([{ device: 'tap-a' }, { device: 'pad-b' }]);
  assert.equal(await players.light(1, { effect: 'solid', ms: 0 }), 'ok');
  assert.equal(await players.sound(1, 'buzz'), 'ok');
  assert.deepEqual(a.calls, [
    ['strip', 'set', { on: true, color: 0xff3b30 }],
    ['buzzer', 'melody', { freq_hz: [988, 1319], ms: [120, 360], gap_ms: 10 }],
  ]);
  assert.equal(await players.sound(2, 'buzz'), 'none'); // pad-b has no buzzer
  await players.off();
  assert.deepEqual(a.calls.slice(2), [
    ['strip', 'set', { color: 0 }],
    ['buzzer', 'stop', {}],
  ]);
  assert.deepEqual(b.calls, []); // never lit: nothing sent
});

test('a failed command is tried once more, then reported', async () => {
  const { a, players } = rig();
  players.set([{ device: 'tap-a' }]);
  let n = 0;
  a.raw.call = async () => {
    n++;
    throw Object.assign(new Error('offline'), { status: 'offline' });
  };
  assert.equal(await players.light(1, { effect: 'solid', ms: 0 }), 'failed: offline');
  assert.equal(n, 2);
});

test('light commands for strips and LEDs', () => {
  const px = { inst: 'strip', cap: 'fr.pixels' };
  const led = { inst: 'status', cap: 'fr.led' };
  assert.deepEqual(lightCommands(px, 'blink', 0xff0000), [['set', { on: true }], ['play', { effect: 'breathe', color: 0xff0000, period_ms: 400 }]]);
  assert.deepEqual(lightCommands(led, 'solid', 0xff0000, { traits: { color: 'rgb' } }), [['set', { on: true, color: 0xff0000 }]]);
  assert.deepEqual(lightCommands(led, 'solid', 0xff0000, { traits: { color: 'mono' } }), [['set', { on: true }]]);
  assert.deepEqual(lightCommands(led, 'off', 0), [['set', { on: false }]]);
  assert.deepEqual(lightCommands(led, 'blink', 0x00ff00), [['blink', { on_ms: 150, off_ms: 150, count: 0, color: 0x00ff00 }]]);
});

test('sounds, colours and the button choice', () => {
  assert.equal(soundCommand('none'), null);
  assert.deepEqual(soundCommand({ freq_hz: [440, 0], ms: [100, 50] }), ['melody', { freq_hz: [440, 0], ms: [100, 50], gap_ms: 10 }]);
  assert.equal(rgb('#0a84ff'), 0x0a84ff);
  assert.equal(rgb('#f00'), 0xff0000);
  assert.throws(() => rgb('blue'));
  assert.equal(pickButton({ instances: [{ name: 'boot', cap: 'fr.button' }] }), 'boot');
  assert.equal(pickButton({ instances: [] }), null);
});

test('saved players come back after a restart, and their lights are turned off at the first arm', async () => {
  const first = rig();
  first.players.set([{ device: 'tap-a', label: 'Smiths' }]);
  const store = first.saved();
  const a = device('aa', 'tap-a', TAP);
  const hub = fakeHub([a]);
  const again = new Players({ hub, store: { load: () => store, save() {} }, onPress() {} });
  assert.equal(again.view()[0].label, 'Smiths');
  await again.off();
  assert.deepEqual(a.calls.map((c) => c[1]), ['set', 'stop']);
});

test('watchButtons: any candidate button, player or not, until unwatched', () => {
  const { a, b, players } = rig();
  players.set([{ device: 'tap-a' }]);
  const seen = [];
  const stop = players.watchButtons((x) => seen.push(x));
  b.down('boot', 1);
  a.down('button', 2);
  a.down('strip', 3); // not a button
  a.down('boot', 4, { replayed: true }); // an old press, sent again
  assert.deepEqual(seen, [{ device: 'bb', inst: 'boot' }, { device: 'aa', inst: 'button' }]);
  stop();
  b.down('boot', 5);
  assert.equal(seen.length, 2);
  assert.deepEqual(players.entries().map((p) => [p.id, p.device, p.label]), [[1, 'aa', 'tap-a']]);
});
