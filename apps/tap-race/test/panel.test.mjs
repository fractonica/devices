// The panel's screen and outputs for each phase: node --test apps/tap-race/test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { outputs, pickerOps, pickerOutputs, pickerView, PICK_ROWS, screenOps } from '../lib/panel.mjs';

const players = [
  { id: 1, label: 'Smiths', color: '#ff3b30', online: true, ready: true },
  { id: 2, label: 'Joneses', color: '#0a84ff', online: false, ready: false, why: 'is offline' },
];
const base = { players, ready: false, why: 'player 2 (Joneses) is offline', round: null, clients: [] };
const texts = (ops) => ops.filter((o) => o.op === 'text').map((o) => o.text);

test('every op has whole-number coordinates and Latin-1 text', () => {
  const many = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, label: `Ωmega ${i}`, color: '#fff', online: true, ready: true }));
  for (const s of [base, { ...base, players: many, ready: true }, { players: [], round: null, clients: [] }]) {
    for (const o of screenOps(s)) {
      for (const k of ['x', 'y', 'w', 'h']) {
        if (o[k] !== undefined) assert.ok(Number.isInteger(o[k]), `${o.op}.${k} = ${o[k]}`);
      }
      if (o.text !== undefined) assert.match(o.text, /^[\x20-\x7e\xa0-\xff]*$/);
    }
  }
});

test('idle, not ready: says who', () => {
  const t = texts(screenOps(base));
  assert.ok(t.includes('NOT READY'));
  assert.ok(t.includes('player 2 (Joneses) is offline'));
  assert.ok(t.includes('1 of 2 ready'));
  assert.deepEqual(outputs(base).panel, { text: 'WAIT', leds: 0b01, level: 2 });
});

test('armed, live, decided, no winner', () => {
  const armed = { ...base, ready: true, round: { id: 3, phase: 'armed', presses: [], false_starts: [1] } };
  assert.ok(texts(screenOps(armed)).includes('ARMED'));
  assert.ok(texts(screenOps(armed)).includes('false start: Smiths'));
  assert.equal(outputs(armed).panel.text, 'ARMED');
  assert.equal(outputs(armed).ring.effect, 'breathe');
  const live = { ...armed, round: { ...armed.round, phase: 'live', false_starts: [] } };
  assert.ok(texts(screenOps(live)).includes('GO!'));
  const decided = { ...base, round: { id: 3, phase: 'decided', presses: [], false_starts: [], winner: { player: 2, reaction_ms: 231.4, margin_ms: 12 } } };
  const ops = screenOps(decided);
  const big = ops.find((o) => o.text === 'Joneses');
  assert.equal(big.font, 'huge');
  assert.equal(big.color, '#0a84ff');
  assert.ok(texts(ops).includes('0.231 s, ahead by 12 ms'));
  assert.deepEqual(outputs(decided).panel.text, 'P2 0.231');
  assert.deepEqual(outputs(decided).ring, { color: '#0a84ff' });
  const none = { ...base, round: { id: 4, phase: 'no_winner', why: 'timeout', presses: [], false_starts: [] } };
  assert.ok(texts(screenOps(none)).includes('nobody pressed in time'));
  assert.deepEqual(outputs(none).ring, { effect: 'off' });
});

test('no players: says where to choose them', () => {
  const s = { players: [], ready: false, why: 'no players are set', round: null, clients: [] };
  assert.ok(texts(screenOps(s)).includes('NO PLAYERS'));
  assert.ok(texts(screenOps(s)).includes('press S2 to choose them'));
  assert.ok(texts(screenOps(s)).includes('S1 round   S2 players   S8 reset'));
  assert.equal(outputs(s).panel.text, '--------');
});

const cands = Array.from({ length: 9 }, (_, i) => ({ device: `d${i}`, alias: `tap-${i}`, online: i !== 4, light: i % 2 ? { inst: 'strip' } : null, sound: i < 3 ? 'buzzer' : null }));

test('PLAYERS: rows numbered in the order chosen, in the players colours', () => {
  const v = pickerView(cands, { draft: ['d2', 'd0'], cursor: 'd2' });
  assert.equal(v.rows.length, 9);
  assert.equal(v.chosen, 2);
  assert.deepEqual([v.rows[2].player, v.rows[2].color], [1, '#ff3b30']);
  assert.deepEqual([v.rows[0].player, v.rows[0].color], [2, '#0a84ff']);
  assert.equal(v.rows[1].player, null);
  assert.equal(v.cursor, 2);
  const t = texts(pickerOps(v));
  assert.ok(t.includes('2 chosen, 3 of 9'));
  assert.ok(t.includes('P1') && t.includes('P2'));
  assert.ok(t.includes('light sound') && t.includes('button only') && t.includes('off'));
  assert.deepEqual(pickerOutputs(v), { panel: { text: 'P1 tap-2', leds: 0b11, level: 2 }, ring: { color: '#ff3b30' } });
});

test('PLAYERS: the scroll follows the cursor, which follows its device', () => {
  let v = pickerView(cands, { draft: [], cursor: 'd8', top: 0 });
  assert.equal(v.cursor, 8);
  assert.equal(v.top, 8 - PICK_ROWS + 1);
  const shown = pickerOps(v).filter((o) => o.op === 'text' && /^tap-/.test(o.text)).map((o) => o.text);
  assert.deepEqual(shown, ['tap-3', 'tap-4', 'tap-5', 'tap-6', 'tap-7', 'tap-8']);
  v = pickerView(cands, { draft: [], cursor: 'd1', top: 3 });
  assert.equal(v.top, 1);
  // The device under the cursor left the hub: the cursor stays at its place in the list.
  v = pickerView(cands.slice(0, 5), { draft: [], cursor: 'gone', index: 7 });
  assert.equal(v.cursor, 4);
  assert.deepEqual(pickerOutputs(v).panel, { text: 'tap-4', leds: 0, level: 2 });
  assert.deepEqual(pickerOutputs(v).ring, { effect: 'off' });
});

test('PLAYERS: no devices with a button', () => {
  const v = pickerView([], { draft: [], cursor: null });
  assert.equal(v.cursor, -1);
  const t = texts(pickerOps(v));
  assert.ok(t.includes('NO BUTTONS'));
  assert.ok(t.includes('0 chosen'));
  assert.equal(pickerOutputs(v).panel.text, '--------');
});

test('PLAYERS: whole-number coordinates and Latin-1 text', () => {
  const odd = [{ device: 'x', alias: 'Ωmega-button-with-a-very-long-name', online: true, light: null, sound: null }];
  for (const v of [pickerView(cands, { draft: ['d1', 'd3', 'd5', 'd7', 'd0', 'd2', 'd4', 'd6'], cursor: 'd5', msg: 'choose at least one player' }), pickerView(odd, { draft: ['x'], cursor: 'x' })]) {
    for (const o of pickerOps(v)) {
      for (const k of ['x', 'y', 'w', 'h']) {
        if (o[k] !== undefined) assert.ok(Number.isInteger(o[k]), `${o.op}.${k} = ${o[k]}`);
      }
      if (o.text !== undefined) assert.match(o.text, /^[\x20-\x7e\xa0-\xff]*$/);
    }
    assert.ok(pickerOutputs(v).panel.text.length <= 8);
  }
});
