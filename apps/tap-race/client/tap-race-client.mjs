// A client for tap-race, for a browser or Node 22+ (both have WebSocket). No dependencies: copy it into a game, or
// import it from the app itself (http://<hub>:8310/client/tap-race-client.mjs).
//
//   import { TapRaceClient } from './tap-race-client.mjs';
//   const race = new TapRaceClient('ws://uriel:8310/v1', { name: 'Family Feud' });
//   race.on('winner', (w) => console.log('player', w.player, 'in', w.reaction_ms, 'ms'));
//   await race.ready();                                   // connected and welcomed
//   await race.setPlayers([{ device: 'pad-a', label: 'Smiths' }, { device: 'pad-b', label: 'Joneses' }]);
//   const { round } = await race.arm();
//   await race.go(round);                                 // the reference signal: show your cue now
//
// Events (race.on(type, fn), returns the unsubscribe): every message the app sends by its `t` (state, armed, go,
// press, false_start, winner, no_winner, feedback, idle), plus `connection` ({connected}) and `*` (every message).
// It reconnects by itself (0.5 s, doubling to 5 s) and says hello again; requests in flight when the link drops
// reject. API: http://<hub>:8310/v1/docs.

export class TapRaceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export class TapRaceClient {
  /** The last state the app sent (null until the first). */
  state = null;
  /** The last ping's round trip, and the hub's clock minus this one's (ms), from the pings every 2 s. */
  rttMs = null;
  hubOffsetMs = null;
  #url;
  #name;
  #ws = null;
  #listeners = new Map();
  #pending = new Map();
  #nextId = 1;
  #retryMs = 500;
  #closed = false;
  #welcomed = false;
  #waiters = [];
  #pinger = null;
  #seq = 0;
  #pings = new Map();

  constructor(url, { name = 'client' } = {}) {
    this.#url = url;
    this.#name = name;
    this.#open();
  }

  get connected() {
    return this.#welcomed;
  }

  /** Resolves once connected and welcomed (at once when it already is). */
  ready() {
    return this.#welcomed ? Promise.resolve() : new Promise((resolve) => this.#waiters.push(resolve));
  }

  on(type, fn) {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  /** Hub µs now, from this clock and the pings' offset (null before the first pong). */
  hubNowUs() {
    return this.hubOffsetMs == null ? null : Math.round((Date.now() + this.hubOffsetMs) * 1000);
  }

  devices() {
    return this.request({ t: 'devices' }).then((r) => r.devices);
  }

  /** [{device: alias or id, label?, color?: '#rrggbb', button?, light?, sound?}], 1 to 8. */
  setPlayers(players) {
    return this.request({ t: 'players.set', players });
  }

  /** Lights and sounds one player for a second. */
  test(player) {
    return this.request({ t: 'test', player });
  }

  /** Opens a round: {players?, false_start?, window_ms?, timeout_ms?, light?, sound?}; resolves {round, players}. */
  arm(options = {}) {
    return this.request({ t: 'arm', ...options });
  }

  /** The reference signal for `round`: resolves {round, go_us}. */
  go(round) {
    return this.request({ t: 'go', ...(round !== undefined ? { round } : {}) });
  }

  reset() {
    return this.request({ t: 'reset' });
  }

  /** Any command: resolves its answer, rejects TapRaceError for an error answer, a timeout or a dropped link. */
  request(msg, timeoutMs = 5000) {
    if (!this.#ws || this.#ws.readyState !== 1) {
      return Promise.reject(new TapRaceError('offline', 'not connected to tap-race'));
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new TapRaceError('timeout', `no answer to ${msg.t} in ${timeoutMs} ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify({ ...msg, id }));
    });
  }

  close() {
    this.#closed = true;
    clearInterval(this.#pinger);
    this.#ws?.close();
  }

  #emit(type, payload) {
    for (const key of [type, '*']) {
      for (const fn of this.#listeners.get(key) ?? []) {
        try {
          fn(payload);
        } catch (e) {
          console.error('tap-race listener:', e);
        }
      }
    }
  }

  #open() {
    const ws = new WebSocket(this.#url);
    this.#ws = ws;
    ws.onopen = () => {
      this.#retryMs = 500;
      this.request({ t: 'hello', api: 1, name: this.#name })
        .then((w) => {
          this.state = w.state;
          this.#welcomed = true;
          this.#emit('connection', { connected: true });
          for (const resolve of this.#waiters.splice(0)) {
            resolve();
          }
          this.#ping();
        })
        .catch(() => ws.close());
      clearInterval(this.#pinger);
      this.#pinger = setInterval(() => this.#ping(), 2000);
    };
    ws.onmessage = (ev) => {
      let m;
      try {
        m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (m.t === 'pong' && this.#pings.has(m.seq)) {
        const sent = this.#pings.get(m.seq);
        this.#pings.delete(m.seq);
        const now = Date.now();
        this.rttMs = now - sent;
        this.hubOffsetMs = m.hub_us / 1000 - (sent + now) / 2;
        return;
      }
      if (m.id !== undefined && this.#pending.has(m.id)) {
        const p = this.#pending.get(m.id);
        this.#pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.t === 'error') {
          p.reject(new TapRaceError(m.code, m.message));
        } else {
          p.resolve(m);
        }
        return;
      }
      if (m.t === 'state') {
        this.state = m;
      }
      this.#emit(m.t, m);
    };
    ws.onclose = () => {
      clearInterval(this.#pinger);
      const was = this.#welcomed;
      this.#welcomed = false;
      for (const [id, p] of this.#pending) {
        clearTimeout(p.timer);
        p.reject(new TapRaceError('offline', 'the link to tap-race dropped'));
        this.#pending.delete(id);
      }
      if (was) {
        this.#emit('connection', { connected: false });
      }
      if (!this.#closed) {
        setTimeout(() => this.#open(), this.#retryMs);
        this.#retryMs = Math.min(this.#retryMs * 2, 5000);
      }
    };
    ws.onerror = () => {};
  }

  #ping() {
    if (this.#ws?.readyState !== 1) {
      return;
    }
    const seq = ++this.#seq;
    this.#pings.set(seq, Date.now());
    if (this.#pings.size > 10) {
      this.#pings.delete(this.#pings.keys().next().value);
    }
    this.#ws.send(JSON.stringify({ t: 'ping', seq }));
  }
}
