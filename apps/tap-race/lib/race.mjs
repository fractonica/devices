// The round: who pressed first after the reference signal (design tap-race-t1 D3, D4). Pure: no I/O, no clock of its
// own. Its owner passes `now()` (hub µs), `timer(ms, fn)` (returns a cancel function) and `emit(type, payload)`, and
// feeds it presses with their own time (`t_us`, the event's tHubUs). Every time here is hub µs; every `*_ms` a number
// of milliseconds.
//
//   idle --arm--> armed --go--> live --first valid press + window--> decided
//                   \             \--timeout_ms with no press------> no_winner
//                    \--reset (any phase)---------------------------> idle

export const DEFAULTS = Object.freeze({
  window_ms: 80,
  timeout_ms: 0,
  false_start: 'lockout',
  light: Object.freeze({ effect: 'solid', ms: 5000 }),
  sound: 'buzz',
});

export const LIGHT_EFFECTS = ['solid', 'blink', 'breathe'];
export const SOUNDS = ['buzz', 'beep', 'none'];
const MAX_PRESSES = 64;

export class RaceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const bad = (message) => new RaceError('invalid_args', message);
const intIn = (v, lo, hi, name) => {
  if (!Number.isInteger(v) || v < lo || v > hi) {
    throw bad(`${name} must be a whole number from ${lo} to ${hi}`);
  }
  return v;
};

/** A round's options from `arm`'s fields, defaults filled in; `ids` are the players set now. Throws invalid_args. */
export function roundOptions(input, ids) {
  const o = input ?? {};
  const out = {
    window_ms: o.window_ms === undefined ? DEFAULTS.window_ms : intIn(o.window_ms, 0, 1000, 'window_ms'),
    timeout_ms: o.timeout_ms === undefined ? DEFAULTS.timeout_ms : intIn(o.timeout_ms, 0, 600000, 'timeout_ms'),
    false_start: o.false_start ?? DEFAULTS.false_start,
    light: { ...DEFAULTS.light },
    sound: DEFAULTS.sound,
    players: [...ids],
  };
  if (out.false_start !== 'lockout' && out.false_start !== 'ignore') {
    throw bad('false_start must be "lockout" or "ignore"');
  }
  if (o.players !== undefined) {
    if (!Array.isArray(o.players) || o.players.length === 0) {
      throw bad('players must be a list of player numbers');
    }
    for (const p of o.players) {
      if (!ids.includes(p)) {
        throw bad(`there is no player ${JSON.stringify(p)} (players: ${ids.join(', ')})`);
      }
    }
    out.players = [...new Set(o.players)].sort((a, b) => a - b);
  }
  if (o.light !== undefined) {
    if (o.light === 'none' || o.light === null) {
      out.light = { effect: 'none', ms: 0 };
    } else {
      if (typeof o.light !== 'object' || Array.isArray(o.light)) {
        throw bad('light must be {effect, ms} or "none"');
      }
      const effect = o.light.effect ?? DEFAULTS.light.effect;
      if (!LIGHT_EFFECTS.includes(effect)) {
        throw bad(`light.effect must be one of ${LIGHT_EFFECTS.join(', ')}`);
      }
      out.light = { effect, ms: o.light.ms === undefined ? DEFAULTS.light.ms : intIn(o.light.ms, 0, 600000, 'light.ms') };
    }
  }
  if (o.sound !== undefined) {
    if (typeof o.sound === 'string') {
      if (!SOUNDS.includes(o.sound)) {
        throw bad(`sound must be one of ${SOUNDS.join(', ')}, or {freq_hz: [...], ms: [...]}`);
      }
      out.sound = o.sound;
    } else if (o.sound && typeof o.sound === 'object' && Array.isArray(o.sound.freq_hz) && Array.isArray(o.sound.ms)) {
      const { freq_hz, ms } = o.sound;
      if (freq_hz.length === 0 || freq_hz.length > 32 || ms.length !== freq_hz.length) {
        throw bad('sound needs 1 to 32 notes: freq_hz and ms of the same length');
      }
      freq_hz.forEach((f) => f === 0 || intIn(f, 20, 20000, 'sound.freq_hz'));
      ms.forEach((m) => intIn(m, 1, 10000, 'sound.ms'));
      out.sound = { freq_hz: [...freq_hz], ms: [...ms] };
    } else {
      throw bad('sound must be one of buzz, beep, none, or {freq_hz: [...], ms: [...]}');
    }
  }
  return out;
}

const ms = (us) => Math.round(us / 100) / 10; // 0.1 ms is all the clocks are worth

export class Race {
  #now;
  #timer;
  #emit;
  #next;
  /** The current round, or null before the first arm. */
  #r = null;
  #cancelWindow = null;
  #cancelTimeout = null;

  /** `firstRound`: the number of the first round (kept across restarts by the owner, so a stale `go` cannot match). */
  constructor({ now, timer, emit, firstRound = 1 }) {
    this.#now = now;
    this.#timer = timer;
    this.#emit = emit;
    this.#next = firstRound;
  }

  /** The number the next round will get. */
  get nextRound() {
    return this.#next;
  }

  get phase() {
    return this.#r?.phase ?? 'idle';
  }

  /** Opens a new round over `ids` (the players set now) with `arm`'s fields; an open round ends first (no_winner). */
  arm(ids, input) {
    if (!ids.length) {
      throw new RaceError('no_players', 'no players are set: players.set first');
    }
    const options = roundOptions(input, ids);
    this.#close('reset');
    const r = {
      id: this.#next++,
      phase: 'armed',
      options,
      armed_us: this.#now(),
      go_us: null,
      decided_us: null,
      locked_out: [],
      false_starts: [],
      presses: [],
      winner: null,
      why: null,
      /** player -> its earliest valid press (internal). */
      candidates: new Map(),
    };
    this.#r = r;
    this.#emit('armed', { round: r.id, players: options.players, options: this.#publicOptions(options) });
    return this.snapshot();
  }

  /** The reference signal: presses count from now on. `round` (optional) must be the armed round. */
  go(round) {
    const r = this.#r;
    if (round !== undefined && round !== null && (!r || r.id !== round)) {
      throw new RaceError('wrong_round', `round ${round} is not the current round${r ? ` (${r.id})` : ''}`);
    }
    if (!r || r.phase !== 'armed') {
      throw new RaceError('not_armed', `no round is armed${r ? ` (round ${r.id} is ${r.phase})` : ''}`);
    }
    r.phase = 'live';
    r.go_us = this.#now();
    if (r.options.timeout_ms > 0) {
      this.#cancelTimeout = this.#timer(r.options.timeout_ms, () => {
        this.#cancelTimeout = null;
        if (this.#r === r && r.phase === 'live' && r.candidates.size === 0) {
          this.#close('timeout');
        }
      });
    }
    this.#emit('go', { round: r.id, go_us: r.go_us });
    this.#maybeDecideEarly(r); // everyone already false-started: nobody can win
    return { round: r.id, go_us: r.go_us };
  }

  /** Ends the round (no_winner reset when it was still open) and goes idle. */
  reset() {
    this.#close('reset');
    if (this.#r) {
      this.#r = null;
    }
    this.#emit('idle', {});
  }

  /** A button's press: `t_us` its own time (hub µs). Returns the press as reported (also emitted). */
  press({ player, t_us, replayed = false, late = false }) {
    const r = this.#r;
    const arrival = this.#now();
    const p = { round: r?.id ?? null, player, t_us, arrival_us: arrival, reaction_ms: null, counted: false };
    if (replayed) {
      p.replayed = true;
    }
    if (late) {
      p.late = true;
    }
    if (r?.go_us != null) {
      p.reaction_ms = ms(t_us - r.go_us);
    }
    if (!r || r.phase === 'idle') {
      p.why = 'not_armed';
    } else if (r.phase === 'decided' || r.phase === 'no_winner') {
      p.why = 'after_decision';
      const w = r.winner;
      if (w && r.go_us != null && t_us >= r.go_us && t_us < w.t_us && r.options.players.includes(player) && !r.locked_out.includes(player)) {
        p.earlier_than_winner = true; // the decision stands; a client can show the call as disputed
      }
    } else if (!r.options.players.includes(player)) {
      p.why = 'not_eligible';
    } else if (r.locked_out.includes(player)) {
      p.why = 'locked_out';
    } else if (r.phase === 'armed' || t_us < r.go_us) {
      // Before the reference signal, by the press's own time: arriving after go does not make it valid.
      p.why = 'false_start';
      if (!r.false_starts.includes(player)) {
        r.false_starts.push(player);
      }
      const lock = r.options.false_start === 'lockout';
      if (lock) {
        r.locked_out.push(player);
        // Its earlier-arriving valid press (possible only if its own presses came out of order) no longer counts.
        const had = r.candidates.get(player);
        if (had) {
          had.counted = false;
          had.why = 'locked_out';
          r.candidates.delete(player);
          if (r.candidates.size === 0) {
            this.#cancelWindow?.();
            this.#cancelWindow = null;
          }
        }
      }
      this.#record(r, p);
      this.#emit('press', p);
      this.#emit('false_start', { round: r.id, player, locked_out: lock, t_us, reaction_ms: p.reaction_ms });
      if (lock) {
        this.#maybeDecideEarly(r);
      }
      return p;
    } else if (r.candidates.has(player)) {
      // Only a player's earliest press counts; a second one inside the window cannot help it.
      const first = r.candidates.get(player);
      if (t_us < first.t_us) {
        r.candidates.set(player, p);
        first.counted = false;
        first.why = 'repeat';
        p.counted = true;
      } else {
        p.why = 'repeat';
      }
    } else {
      p.counted = true;
      r.candidates.set(player, p);
      if (r.candidates.size === 1) {
        this.#cancelTimeout?.();
        this.#cancelTimeout = null;
        this.#cancelWindow = this.#timer(r.options.window_ms, () => {
          this.#cancelWindow = null;
          if (this.#r === r && r.phase === 'live') {
            this.#decide(r);
          }
        });
      }
    }
    this.#record(r, p);
    this.#emit('press', p);
    if (r && r.phase === 'live' && p.counted) {
      this.#maybeDecideEarly(r);
    }
    return p;
  }

  /** The round as clients see it (null before the first arm and after a reset). */
  snapshot() {
    const r = this.#r;
    if (!r) {
      return null;
    }
    return {
      id: r.id,
      phase: r.phase,
      players: r.options.players,
      options: this.#publicOptions(r.options),
      armed_us: r.armed_us,
      go_us: r.go_us,
      decided_us: r.decided_us,
      false_starts: [...r.false_starts],
      locked_out: [...r.locked_out],
      presses: r.presses.map((p) => ({ ...p })),
      winner: r.winner ? { ...r.winner } : null,
      why: r.why,
    };
  }

  /** The round's options as stored (the owner reads light and sound from it at the decision). */
  get options() {
    return this.#r?.options ?? null;
  }

  #publicOptions(o) {
    return { window_ms: o.window_ms, timeout_ms: o.timeout_ms, false_start: o.false_start, light: { ...o.light }, sound: o.sound };
  }

  #record(r, p) {
    if (!r) {
      return;
    }
    r.presses.push(p);
    if (r.presses.length > MAX_PRESSES) {
      r.presses.shift();
    }
  }

  /**
   * Decides at once when every eligible player still in the race has a valid press; ends the round with no winner
   * when every one of them is locked out.
   */
  #maybeDecideEarly(r) {
    if (r.phase !== 'live') {
      return;
    }
    if (r.options.players.every((id) => r.locked_out.includes(id))) {
      this.#close('false_starts');
      return;
    }
    if (r.candidates.size === 0) {
      return;
    }
    const left = r.options.players.filter((id) => !r.locked_out.includes(id) && !r.candidates.has(id));
    if (left.length === 0) {
      this.#decide(r);
    }
  }

  #decide(r) {
    this.#cancelWindow?.();
    this.#cancelWindow = null;
    this.#cancelTimeout?.();
    this.#cancelTimeout = null;
    const ranked = [...r.candidates.values()].sort((a, b) => a.t_us - b.t_us || a.arrival_us - b.arrival_us);
    const w = ranked[0];
    const second = ranked[1];
    r.phase = 'decided';
    r.decided_us = this.#now();
    r.winner = {
      player: w.player,
      t_us: w.t_us,
      reaction_ms: ms(w.t_us - r.go_us),
      margin_ms: second ? ms(second.t_us - w.t_us) : null,
      second: second ? second.player : null,
      decided_ms: ms(r.decided_us - w.arrival_us),
      order: ranked.map((p) => ({ player: p.player, reaction_ms: ms(p.t_us - r.go_us) })),
    };
    this.#emit('winner', { round: r.id, ...r.winner });
  }

  /** Ends an open round without a winner. */
  #close(why) {
    const r = this.#r;
    this.#cancelWindow?.();
    this.#cancelWindow = null;
    this.#cancelTimeout?.();
    this.#cancelTimeout = null;
    if (r && (r.phase === 'armed' || r.phase === 'live')) {
      r.phase = 'no_winner';
      r.why = why;
      r.decided_us = this.#now();
      this.#emit('no_winner', { round: r.id, why });
    }
  }
}
