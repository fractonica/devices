// The round logic with exact times: node --test apps/tap-race/test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Race, RaceError, roundOptions } from '../lib/race.mjs';

const T0 = 1_764_500_000_000_000; // hub µs

/** A Race on a fake clock: `at(ms)` moves the clock (firing due timers), `events` collects what it emitted. */
function rig(firstRound = 1) {
  let now = T0;
  let timers = [];
  const events = [];
  const race = new Race({
    now: () => now,
    timer: (ms, fn) => {
      const t = { due: now + ms * 1000, fn };
      timers.push(t);
      return () => {
        timers = timers.filter((x) => x !== t);
      };
    },
    emit: (type, payload) => events.push({ type, ...payload }),
    firstRound,
  });
  const at = (ms) => {
    const target = T0 + ms * 1000;
    for (;;) {
      const due = timers.filter((t) => t.due <= target).sort((a, b) => a.due - b.due)[0];
      if (!due) {
        break;
      }
      now = due.due;
      timers = timers.filter((t) => t !== due);
      due.fn();
    }
    now = target;
  };
  /** A press made at `madeMs` that reaches the app at `arriveMs`. */
  const press = (player, madeMs, arriveMs = madeMs, extra = {}) => {
    at(arriveMs);
    return race.press({ player, t_us: T0 + madeMs * 1000, ...extra });
  };
  const of = (type) => events.filter((e) => e.type === type);
  return { race, at, press, events, of, timers: () => timers.length };
}

test('the first press after go wins; the later one does nothing', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  at(1000);
  race.go();
  press(1, 1230, 1240);
  press(2, 1300, 1310);
  const [w] = of('winner');
  assert.equal(w.player, 1);
  assert.equal(w.reaction_ms, 230);
  assert.equal(w.margin_ms, 70);
  assert.equal(w.second, 2);
  assert.equal(race.phase, 'decided');
  assert.equal(of('winner').length, 1);
});

test('device time decides, not arrival: an earlier press that arrives later still wins inside the window', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  at(0);
  race.go();
  press(2, 205, 215); // arrives first
  press(1, 200, 260); // made 5 ms earlier, arrives 45 ms later (a held ordered port, a slow hop)
  const [w] = of('winner');
  assert.equal(w.player, 1);
  assert.equal(w.margin_ms, 5);
});

test('it decides at once when every eligible player has pressed', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  at(0);
  race.go();
  press(1, 300, 305);
  assert.equal(of('winner').length, 0);
  press(2, 310, 320);
  const [w] = of('winner');
  assert.equal(w.player, 1);
  assert.equal(w.decided_ms, 15); // decided at the second arrival, not after the window
});

test('with one press it decides when the window ends', () => {
  const { race, at, press, of, timers } = rig();
  race.arm([1, 2], { window_ms: 80 });
  at(0);
  race.go();
  press(1, 300, 305);
  at(384);
  assert.equal(of('winner').length, 0);
  at(385);
  assert.equal(of('winner')[0].player, 1);
  assert.equal(of('winner')[0].decided_ms, 80);
  assert.equal(of('winner')[0].margin_ms, null);
  assert.equal(timers(), 0);
});

test('a press before go is a false start: locked out, and the other player can still win', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  const fs = press(1, 500);
  assert.equal(fs.why, 'false_start');
  assert.deepEqual(of('false_start').map((e) => [e.player, e.locked_out]), [[1, true]]);
  at(1000);
  race.go();
  const again = press(1, 1150, 1155);
  assert.equal(again.counted, false);
  assert.equal(again.why, 'locked_out');
  press(2, 1300, 1310);
  const [w] = of('winner');
  assert.equal(w.player, 2);
  assert.equal(w.decided_ms, 0); // the only player left pressed: no need to wait
});

test('a press made before go but arriving after it is still a false start', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  at(1000);
  race.go();
  const p = press(1, 995, 1010);
  assert.equal(p.why, 'false_start');
  assert.equal(p.reaction_ms, -5);
  assert.equal(of('false_start').length, 1);
  press(2, 1200, 1210);
  assert.equal(of('winner')[0].player, 2);
});

test('a mashing player wins nothing under lockout, but would under ignore', () => {
  for (const policy of ['lockout', 'ignore']) {
    const { race, at, press, of } = rig();
    race.arm([1, 2], { false_start: policy });
    press(1, 900);
    press(1, 950);
    at(1000);
    race.go();
    press(1, 1020, 1025); // the first mash after go: 20 ms, faster than any honest reaction
    press(2, 1180, 1190);
    at(2000);
    assert.equal(of('winner')[0].player, policy === 'lockout' ? 2 : 1, policy);
  }
});

test('everyone false-started: the round ends with no winner at go', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  press(1, 100);
  press(2, 200);
  assert.equal(of('no_winner').length, 0); // the client may still send go
  at(1000);
  race.go();
  assert.deepEqual(of('no_winner').map((e) => e.why), ['false_starts']);
  assert.equal(race.phase, 'no_winner');
});

test('the last player in the race false-starting after go ends it too', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  press(1, 100);
  at(1000);
  race.go();
  press(2, 990, 1010); // made before go
  assert.deepEqual(of('no_winner').map((e) => e.why), ['false_starts']);
});

test('a timeout ends a round nobody pressed in; a press stops the timeout', () => {
  const a = rig();
  a.race.arm([1, 2], { timeout_ms: 5000 });
  a.at(0);
  a.race.go();
  a.at(5000);
  assert.equal(a.of('no_winner')[0].why, 'timeout');
  const b = rig();
  b.race.arm([1, 2], { timeout_ms: 5000 });
  b.at(0);
  b.race.go();
  b.press(1, 4990, 4995);
  b.at(6000);
  assert.equal(b.of('no_winner').length, 0);
  assert.equal(b.of('winner')[0].player, 1);
});

test('the decision is final: a later press is reported, flagged when it was earlier than the winner', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  at(0);
  race.go();
  press(2, 300, 305);
  at(385); // window over: 2 wins
  const late = press(1, 290, 600); // made 10 ms before the winner, arrived 215 ms after it
  assert.equal(of('winner').length, 1);
  assert.equal(of('winner')[0].player, 2);
  assert.equal(late.why, 'after_decision');
  assert.equal(late.earlier_than_winner, true);
  const later = press(1, 700, 705);
  assert.equal(later.why, 'after_decision');
  assert.equal(later.earlier_than_winner, undefined);
});

test('a steal round: only the eligible players count', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2, 3], { players: [2] });
  at(0);
  race.go();
  const p = press(1, 100, 105);
  assert.equal(p.why, 'not_eligible');
  press(2, 400, 410);
  assert.equal(of('winner')[0].player, 2);
  assert.equal(of('winner')[0].decided_ms, 0);
});

test('only a player own earliest press counts; a repeat does not', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2, 3]);
  at(0);
  race.go();
  press(1, 300, 305);
  const r = press(1, 320, 325);
  assert.equal(r.why, 'repeat');
  assert.equal(r.counted, false);
  at(1000);
  assert.equal(of('winner')[0].player, 1);
  assert.deepEqual(of('winner')[0].order.map((o) => o.player), [1]);
});

test('presses with no round, or a round not armed, count for nothing', () => {
  const { race, press } = rig();
  assert.equal(press(1, 10).why, 'not_armed');
  race.arm([1, 2]);
  race.reset();
  assert.equal(press(1, 20).why, 'not_armed');
});

test('go checks the round: a stale client cannot start another round', () => {
  const { race } = rig(41);
  race.arm([1, 2]);
  assert.throws(() => race.go(40), (e) => e instanceof RaceError && e.code === 'wrong_round');
  assert.equal(race.go(41).round, 41);
  assert.throws(() => race.go(41), (e) => e.code === 'not_armed');
  assert.equal(race.nextRound, 42);
});

test('arming over an open round ends it (no_winner reset); reset goes idle', () => {
  const { race, at, of } = rig();
  race.arm([1, 2]);
  at(0);
  race.go();
  race.arm([1, 2]);
  assert.deepEqual(of('no_winner').map((e) => [e.round, e.why]), [[1, 'reset']]);
  assert.equal(race.snapshot().id, 2);
  race.reset();
  assert.equal(race.phase, 'idle');
  assert.equal(race.snapshot(), null);
  assert.deepEqual(of('no_winner').map((e) => e.round), [1, 2]);
});

test('arm needs players; options are checked', () => {
  const { race } = rig();
  assert.throws(() => race.arm([]), (e) => e.code === 'no_players');
  assert.throws(() => race.arm([1, 2], { players: [3] }), (e) => e.code === 'invalid_args');
  assert.throws(() => race.arm([1, 2], { window_ms: 5000 }), (e) => e.code === 'invalid_args');
  assert.throws(() => race.arm([1, 2], { false_start: 'void' }), (e) => e.code === 'invalid_args');
  assert.throws(() => race.arm([1, 2], { light: { effect: 'rainbow' } }), (e) => e.code === 'invalid_args');
  assert.throws(() => race.arm([1, 2], { sound: { freq_hz: [440], ms: [] } }), (e) => e.code === 'invalid_args');
  assert.equal(race.phase, 'idle');
});

test('options get their defaults', () => {
  assert.deepEqual(roundOptions({}, [1, 2]), {
    window_ms: 80,
    timeout_ms: 0,
    false_start: 'lockout',
    light: { effect: 'solid', ms: 5000 },
    sound: 'buzz',
    players: [1, 2],
  });
  assert.deepEqual(roundOptions({ light: 'none', sound: { freq_hz: [440, 0], ms: [100, 50] } }, [1]).light, { effect: 'none', ms: 0 });
});

test('the same press time: the earlier arrival wins', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  at(0);
  race.go();
  press(2, 300, 302);
  press(1, 300, 303);
  assert.equal(of('winner')[0].player, 2);
  assert.equal(of('winner')[0].margin_ms, 0);
});

test('a replayed or late press counts by its time while the round is open', () => {
  const { race, at, press, of } = rig();
  race.arm([1, 2]);
  at(0);
  race.go();
  press(2, 300, 305);
  const p = press(1, 280, 340, { replayed: true });
  assert.equal(p.counted, true);
  assert.equal(p.replayed, true);
  assert.equal(of('winner')[0].player, 1);
});

test('the events come in order: armed, go, press, winner', () => {
  const { race, at, press, events } = rig();
  race.arm([1, 2]);
  at(0);
  race.go();
  press(1, 300, 305);
  at(1000);
  assert.deepEqual(events.map((e) => e.type), ['armed', 'go', 'press', 'winner']);
});
