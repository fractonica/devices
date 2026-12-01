// The app: the round (race.mjs), the players (players.mjs), its clients and the panel, tied together. Every client
// gets every event and the whole state after each change; any client may command (design tap-race-t1 D6).

import { Race, RaceError } from './race.mjs';
import { PlayerError, Players } from './players.mjs';

export const API = 1;
const COMMANDS = ['hello', 'ping', 'state', 'devices', 'players.set', 'test', 'arm', 'go', 'reset'];

export class TapRaceApp {
  #hub;
  #store;
  #nowUs;
  #log;
  #rev = 0;
  /** conn -> {name} */
  #clients = new Map();
  /** The winner's light and sound as they were acknowledged: {round, light, sound, ms}. */
  #feedback = null;
  #panel = null;
  #localGo = null;
  version;
  race;
  players;

  constructor({ hub, store, version, nowUs, log = console.log }) {
    this.#hub = hub;
    this.#store = store;
    this.#nowUs = nowUs;
    this.#log = log;
    this.version = version;
    const saved = store.load() ?? {};
    this.race = new Race({
      now: nowUs,
      timer: (ms, fn) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
      emit: (type, payload) => this.#event(type, payload),
      firstRound: Number.isInteger(saved.next_round) && saved.next_round > 0 ? saved.next_round : 1,
    });
    this.players = new Players({
      hub,
      store: {
        load: () => store.load(),
        save: (v) => store.save({ ...(store.load() ?? {}), ...v }),
      },
      onPress: (p) => this.race.press(p),
      onChange: () => this.#broadcastState(),
      log,
    });
  }

  /** The panel (panel.mjs) gets every state; it calls localRound() and command(). */
  set panel(p) {
    this.#panel = p;
    p?.update(this.state());
  }

  get clientCount() {
    return this.#clients.size;
  }

  /** A WebSocket client (send(obj), on('message'), on('close')). */
  attach(conn) {
    this.#clients.set(conn, { name: null });
    conn.on('message', async (text) => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        conn.send({ t: 'error', code: 'invalid_json', message: 'each message is one JSON object' });
        return;
      }
      conn.send(await this.command(msg, conn));
    });
    conn.on('close', () => {
      this.#clients.delete(conn);
      this.#broadcastState();
    });
    this.#broadcastState(); // its first state, and the others see one more client
  }

  /** One command, from a socket or HTTP: its answer (ok, error, or a message of its own kind). */
  async command(msg, conn = null) {
    const id = msg && typeof msg === 'object' ? msg.id : undefined;
    const ok = (fields = {}) => ({ t: 'ok', ...(id !== undefined ? { id } : {}), ...fields });
    const fail = (code, message) => ({ t: 'error', ...(id !== undefined ? { id } : {}), code, message });
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') {
      return fail('invalid_args', 'a message is {t: <command>, ...}');
    }
    try {
      switch (msg.t) {
        case 'hello': {
          if (msg.api !== undefined && msg.api !== API) {
            return fail('unsupported', `this is api ${API}`);
          }
          const c = conn && this.#clients.get(conn);
          if (c) {
            c.name = typeof msg.name === 'string' ? msg.name.slice(0, 40) : null;
            this.#broadcastState();
          }
          return { t: 'welcome', ...(id !== undefined ? { id } : {}), app: 'tap-race', version: this.version, api: API, hub_us: this.#hubUs(), state: this.state() };
        }
        case 'ping':
          return { t: 'pong', ...(id !== undefined ? { id } : {}), seq: msg.seq ?? null, hub_us: this.#hubUs() };
        case 'state':
          return { ...this.state(), ...(id !== undefined ? { id } : {}) };
        case 'devices':
          return { t: 'devices', ...(id !== undefined ? { id } : {}), devices: this.players.candidates() };
        case 'players.set': {
          if (this.race.phase === 'armed' || this.race.phase === 'live') {
            return fail('busy', `round ${this.race.snapshot().id} is ${this.race.phase}: reset it first`);
          }
          const players = this.players.set(msg.players);
          return ok({ players });
        }
        case 'test':
          return ok(await this.players.test(msg.player));
        case 'arm': {
          const { t, id: _id, ...fields } = msg;
          this.#cancelLocal();
          void this.players.off();
          this.#feedback = null;
          const round = this.race.arm(this.players.ids(), fields);
          this.#saveRound();
          return ok({ round: round.id, players: round.players });
        }
        case 'go':
          this.#cancelLocal();
          return ok(this.race.go(msg.round));
        case 'reset':
          this.#cancelLocal();
          this.race.reset();
          void this.players.off();
          return ok();
        default:
          return fail('unknown', `no command ${JSON.stringify(msg.t)}; the commands: ${COMMANDS.join(', ')}`);
      }
    } catch (e) {
      if (e instanceof RaceError || e instanceof PlayerError) {
        return fail(e.code, e.message);
      }
      this.#log(`command ${msg.t}: ${e?.stack ?? e}`);
      return fail('internal', String(e?.message ?? e));
    }
  }

  /** Everything a client shows. */
  state() {
    const r = this.race.snapshot();
    const { ready, why } = this.players.readiness();
    if (r?.winner && this.#feedback?.round === r.id) {
      Object.assign(r.winner, { light: this.#feedback.light, sound: this.#feedback.sound, feedback_ms: this.#feedback.ms });
    }
    return {
      t: 'state',
      rev: this.#rev,
      app: 'tap-race',
      version: this.version,
      hub_us: this.#hubUs(),
      players: this.players.view(),
      ready,
      why,
      round: r,
      clients: [...this.#clients.values()].map((c) => c.name ?? 'unnamed'),
      panel: { shown: Boolean(this.#panel?.shown) },
    };
  }

  /**
   * A round run from the panel (the UNO Q's S1), for trying it with no client: arm, then go after 2 to 5 s with the
   * hub's own beep as the cue.
   */
  localRound(cue = () => {}) {
    const res = this.race.arm(this.players.ids(), {});
    void this.players.off();
    this.#feedback = null;
    this.#saveRound();
    const id = res.id;
    const delay = 2000 + Math.floor(Math.random() * 3000);
    const t = setTimeout(() => {
      this.#localGo = null;
      if (this.race.snapshot()?.id === id && this.race.phase === 'armed') {
        cue();
        this.race.go(id);
      }
    }, delay);
    this.#localGo = () => clearTimeout(t);
    return id;
  }

  /** Called when the panel is shown or hidden. */
  panelChanged() {
    this.#broadcastState();
  }

  #cancelLocal() {
    this.#localGo?.();
    this.#localGo = null;
  }

  #saveRound() {
    this.#store.save({ ...(this.#store.load() ?? {}), next_round: this.race.nextRound });
  }

  #hubUs() {
    return Math.round(this.#nowUs());
  }

  #event(type, payload) {
    const msg = { t: type, ...payload };
    for (const conn of this.#clients.keys()) {
      conn.send(msg);
    }
    if (type === 'winner') {
      this.#feedbackFor(payload);
    }
    if (type === 'winner' || type === 'no_winner' || type === 'false_start') {
      this.#log(`round ${payload.round}: ${type} ${JSON.stringify(payload)}`);
    }
    this.#broadcastState();
  }

  /** Only the winner lights and sounds (D5). */
  #feedbackFor(w) {
    const o = this.race.options;
    const t0 = this.#nowUs();
    const lightJob = o.light.effect === 'none' ? Promise.resolve('none') : this.players.light(w.player, o.light);
    this.#feedback = { round: w.round, light: 'sending', sound: 'sending', ms: null };
    void Promise.all([lightJob, this.players.sound(w.player, o.sound)]).then(([light, sound]) => {
      const ms = Math.round((this.#nowUs() - t0) / 100) / 10;
      if (this.#feedback?.round !== w.round) {
        return;
      }
      this.#feedback = { round: w.round, light, sound, ms };
      this.#event('feedback', { round: w.round, player: w.player, light, sound, ms });
    });
  }

  #broadcastState() {
    this.#rev++;
    const s = this.state();
    for (const conn of this.#clients.keys()) {
      conn.send(s);
    }
    this.#panel?.update(s);
  }
}
