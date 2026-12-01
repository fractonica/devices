// The UNO Q's front panel (design tap-race-t1 D7), through the APPS-1 shell's panel API: TCP 127.0.0.1:7530 (or
// QONU_PANEL), one JSON object a line. The app is TAP RACE on the shell's APPS page; in front it shows the players and
// the round on the display, the round on the digits, one LED per player online and the round on the ring. S1 runs a
// round with the hub's beep as the cue (no client needed), S2 opens PLAYERS (choose the players from the hub's devices,
// D11), S8 resets. On a hub with no panel it keeps trying, quietly.

import net from 'node:net';

import { COLORS, MAX_PLAYERS } from './players.mjs';

const W = 320;
const RETRY_MS = 2000;
/** PLAYERS: rows shown at once, and their height. */
export const PICK_ROWS = 6;
const ROW_H = 20;
const LOW = { hz: 220, ms: 150 };

/** ISO 8859-1 only (the display's fonts): anything else becomes '?'. */
const latin1 = (s) => String(s ?? '').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const clip = (s, n) => {
  const t = latin1(s);
  return t.length > n ? `${t.slice(0, Math.max(1, n - 1))}.` : t;
};
const secs = (ms) => (ms == null ? '' : (ms / 1000).toFixed(3));

const WHY_WORDS = { timeout: 'nobody pressed in time', false_starts: 'everyone false-started', reset: 'reset' };

/** The display's ops for a state (a full screen). Pure, so the test and the page can check it. */
export function screenOps(s) {
  const ops = [{ op: 'clear', color: '#000' }];
  const n = s.players.length;
  const ready = s.players.filter((p) => p.ready).length;
  ops.push({ op: 'rect', x: 0, y: 0, w: W, h: 18, color: '#111' });
  ops.push({ op: 'text', x: 4, y: 3, text: 'TAP RACE', font: 'medium', color: '#9ab' });
  ops.push({ op: 'text', x: W - 4, y: 3, text: n ? `${ready} of ${n} ready` : 'no players', font: 'medium', align: 'right', color: n && ready === n ? '#3c3' : '#fa0' });

  const r = s.round;
  let big = 'READY';
  let bigColor = '#3c3';
  let small = '';
  let smallColor = '#9ab';
  let font = 'huge';
  if (!n) {
    big = 'NO PLAYERS';
    bigColor = '#888';
    font = 'large';
    small = 'press S2 to choose them';
  } else if (!r || r.phase === 'idle') {
    if (!s.ready) {
      big = 'NOT READY';
      bigColor = '#fa0';
      small = s.why ?? '';
    } else {
      small = 'S1: a round, the hub beeps for go';
    }
  } else if (r.phase === 'armed') {
    big = 'ARMED';
    bigColor = '#fa0';
    small = `round ${r.id}: waiting for go`;
  } else if (r.phase === 'live') {
    big = 'GO!';
    bigColor = '#3c3';
    small = `round ${r.id}`;
  } else if (r.phase === 'decided' && r.winner) {
    const p = s.players.find((x) => x.id === r.winner.player);
    big = clip(p?.label ?? `player ${r.winner.player}`, 18);
    bigColor = p?.color ?? '#fff';
    small = `${secs(r.winner.reaction_ms)} s${r.winner.margin_ms != null ? `, ahead by ${r.winner.margin_ms} ms` : ''}`;
    smallColor = '#fff';
  } else if (r.phase === 'no_winner') {
    big = 'NO WINNER';
    bigColor = '#888';
    small = WHY_WORDS[r.why] ?? r.why ?? '';
  }
  ops.push({ op: 'text', x: W / 2, y: 36, text: big, font, align: 'center', color: bigColor });
  if (small) {
    ops.push({ op: 'text', x: W / 2, y: 78, text: clip(small, 39), font: 'medium', align: 'center', color: smallColor });
  }
  if (r?.false_starts?.length) {
    const names = r.false_starts.map((id) => s.players.find((p) => p.id === id)?.label ?? `player ${id}`);
    ops.push({ op: 'text', x: W / 2, y: 100, text: clip(`false start: ${names.join(', ')}`, 52), font: 'small', align: 'center', color: '#f44' });
  }

  // The players: one column each.
  if (n) {
    const top = 122;
    const cw = Math.floor(W / n);
    s.players.forEach((p, i) => {
      const x = i * cw;
      ops.push({ op: 'rect', x: x + 2, y: top, w: cw - 4, h: 3, color: p.color });
      ops.push({ op: 'text', x: x + Math.floor(cw / 2), y: top + 7, text: clip(p.label, Math.max(2, Math.floor((cw - 4) / 6))), font: 'small', align: 'center', color: p.online ? '#ddd' : '#666' });
      let line = p.ready ? 'ready' : p.online ? 'sync' : 'off';
      let color = p.ready ? '#3c3' : p.online ? '#fa0' : '#f44';
      const press = r?.presses?.filter((x) => x.player === p.id);
      if (r?.false_starts?.includes(p.id)) {
        line = 'false';
        color = '#f44';
      } else if (r?.winner?.player === p.id) {
        line = `${Math.round(r.winner.reaction_ms)} ms`;
        color = p.color;
      } else if (press?.some((x) => x.counted || x.why === 'after_decision')) {
        const first = press.find((x) => x.reaction_ms != null && x.reaction_ms >= 0);
        if (first) {
          line = `${Math.round(first.reaction_ms)} ms`;
          color = '#aaa';
        }
      }
      ops.push({ op: 'text', x: x + Math.floor(cw / 2), y: top + 22, text: clip(line, Math.max(2, Math.floor((cw - 4) / 6))), font: 'small', align: 'center', color });
    });
  }
  ops.push({ op: 'text', x: W / 2, y: 160, text: 'S1 round   S2 players   S8 reset', font: 'small', align: 'center', color: '#567' });
  return ops;
}

/** The digits, LEDs and ring for a state. */
export function outputs(s) {
  const r = s.round;
  let text = s.players.length ? (s.ready ? 'READY' : 'WAIT') : '--------';
  let ring = { effect: 'off' };
  if (r?.phase === 'armed') {
    text = 'ARMED';
    ring = { effect: 'breathe', color: '#ff9f0a', period_ms: 1500 };
  } else if (r?.phase === 'live') {
    text = 'GO';
    ring = { color: '#30d158' };
  } else if (r?.phase === 'decided' && r.winner) {
    text = `P${r.winner.player} ${secs(r.winner.reaction_ms)}`;
    ring = { color: s.players.find((p) => p.id === r.winner.player)?.color ?? '#ffffff' };
  } else if (r?.phase === 'no_winner') {
    text = 'nO WIn';
  }
  let leds = 0;
  s.players.forEach((p, i) => {
    if (p.online && i < 8) {
      leds |= 1 << i;
    }
  });
  return { panel: { text, leds, level: 2 }, ring };
}

/**
 * The PLAYERS screen as data: the candidates (players.candidates()) with each one's player number and colour in the
 * draft, and where the cursor and the scroll are. `pick` is {draft: [device id], cursor: device id, index, top, msg}.
 */
export function pickerView(candidates, pick) {
  const rows = candidates.map((c) => {
    const n = pick.draft.indexOf(c.device);
    return {
      device: c.device,
      alias: c.alias,
      online: Boolean(c.online),
      light: Boolean(c.light),
      sound: Boolean(c.sound),
      player: n >= 0 ? n + 1 : null,
      color: n >= 0 ? COLORS[n % COLORS.length] : null,
    };
  });
  let cursor = rows.findIndex((r) => r.device === pick.cursor);
  if (cursor < 0) {
    cursor = rows.length ? Math.min(Math.max(0, pick.index ?? 0), rows.length - 1) : -1;
  }
  let top = Math.min(Math.max(0, pick.top ?? 0), Math.max(0, rows.length - PICK_ROWS));
  if (cursor >= 0 && cursor < top) {
    top = cursor;
  } else if (cursor >= top + PICK_ROWS) {
    top = cursor - PICK_ROWS + 1;
  }
  return { rows, cursor, top, chosen: pick.draft.length, msg: pick.msg ?? null, msgColor: pick.msgColor ?? null };
}

/** The PLAYERS screen's display ops. */
export function pickerOps(v) {
  const ops = [{ op: 'clear', color: '#000' }];
  ops.push({ op: 'rect', x: 0, y: 0, w: W, h: 18, color: '#111' });
  ops.push({ op: 'text', x: 4, y: 3, text: 'PLAYERS', font: 'medium', color: '#9ab' });
  const pos = v.rows.length ? `, ${v.cursor + 1} of ${v.rows.length}` : '';
  ops.push({ op: 'text', x: W - 4, y: 3, text: `${v.chosen} chosen${pos}`, font: 'medium', align: 'right', color: v.chosen ? '#3c3' : '#fa0' });
  if (!v.rows.length) {
    ops.push({ op: 'text', x: W / 2, y: 50, text: 'NO BUTTONS', font: 'large', align: 'center', color: '#888' });
    ops.push({ op: 'text', x: W / 2, y: 90, text: 'no device on this hub has a button', font: 'medium', align: 'center', color: '#9ab' });
  }
  for (let i = 0; i < PICK_ROWS && v.top + i < v.rows.length; i++) {
    const r = v.rows[v.top + i];
    const y = 22 + i * ROW_H;
    if (v.top + i === v.cursor) {
      ops.push({ op: 'rect', x: 0, y, w: W, h: ROW_H, color: '#1c3248' });
    }
    if (r.player) {
      ops.push({ op: 'rect', x: 4, y: y + 3, w: 26, h: 14, color: r.color });
      ops.push({ op: 'text', x: 17, y: y + 5, text: `P${r.player}`, font: 'small', align: 'center', color: '#000' });
    }
    ops.push({ op: 'text', x: 38, y: y + 3, text: clip(r.alias, 20), font: 'medium', color: r.online ? '#ddd' : '#777' });
    const has = [r.light && 'light', r.sound && 'sound'].filter(Boolean).join(' ') || 'button only';
    ops.push({ op: 'text', x: 272, y: y + 6, text: has, font: 'small', align: 'right', color: '#888' });
    ops.push({ op: 'text', x: W - 4, y: y + 6, text: r.online ? 'on' : 'off', font: 'small', align: 'right', color: r.online ? '#3c3' : '#f44' });
  }
  ops.push({ op: 'text', x: W / 2, y: 146, text: clip(v.msg ?? "press a device's button to find its row", 52), font: 'small', align: 'center', color: v.msgColor ?? '#9ab' });
  ops.push({ op: 'text', x: W / 2, y: 160, text: 'up/down move  center choose  S2 save  S8 back', font: 'small', align: 'center', color: '#567' });
  return ops;
}

/** What the digits can show of a name: letters, digits, space and '-', 8 at most. */
const digitsText = (s) => String(s ?? '').replace(/[^A-Za-z0-9 -]/g, '').slice(0, 8);

/** The PLAYERS screen's digits (the row under the cursor), LEDs (one per chosen player) and ring (its colour). */
export function pickerOutputs(v) {
  const r = v.cursor >= 0 ? v.rows[v.cursor] : null;
  const text = r ? digitsText(r.player ? `P${r.player} ${r.alias}` : r.alias) || '--------' : '--------';
  const leds = (1 << Math.min(v.chosen, 8)) - 1;
  return { panel: { text, leds, level: 2 }, ring: r?.player ? { color: r.color } : { effect: 'off' } };
}

export class Panel {
  #app;
  #addr;
  #log;
  #socket = null;
  #focus = { display: false, outputs: false, keys: false };
  #state = null;
  #lastScreen = '';
  #lastOut = '';
  #warned = false;
  #stopped = false;
  /** 'main', or 'players' while the PLAYERS screen is open (D11). */
  #mode = 'main';
  /** PLAYERS: {draft: [device id], cursor: device id, index, top, msg, msgColor, dirty}. */
  #pick = null;
  #unwatch = null;
  #poll = null;
  #saving = false;

  constructor({ app, addr = process.env.QONU_PANEL ?? '127.0.0.1:7530', log = console.log }) {
    this.#app = app;
    this.#addr = addr;
    this.#log = log;
  }

  /** On the display now. */
  get shown() {
    return this.#focus.display;
  }

  /** 'main' or 'players'. */
  get mode() {
    return this.#mode;
  }

  start() {
    const [host, port] = this.#addr.includes(':') ? [this.#addr.slice(0, this.#addr.lastIndexOf(':')), Number(this.#addr.slice(this.#addr.lastIndexOf(':') + 1))] : ['127.0.0.1', Number(this.#addr)];
    const s = net.connect(port, host);
    this.#socket = s;
    let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => {
      this.#warned = false;
      this.#log(`panel: connected to ${this.#addr}`);
      this.#send({ t: 'hello', app: 'tap-race', title: 'TAP RACE', v: 1 });
    });
    s.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let m;
        try {
          m = JSON.parse(buf.slice(0, i));
        } catch {
          continue;
        }
        this.#message(m);
      }
    });
    s.on('error', (e) => {
      if (!this.#warned) {
        this.#warned = true;
        this.#log(`panel: none at ${this.#addr} (${e.code ?? e.message}); trying every ${RETRY_MS / 1000} s`);
      }
    });
    s.on('close', () => {
      this.#socket = null;
      this.#closePicker(false);
      const was = this.#focus.display;
      this.#focus = { display: false, outputs: false, keys: false };
      if (was) {
        this.#app.panelChanged();
      }
      if (!this.#stopped) {
        setTimeout(() => this.start(), RETRY_MS).unref?.();
      }
    });
  }

  stop() {
    this.#stopped = true;
    this.#closePicker(false);
    this.#socket?.destroy();
  }

  /** Every state the app has: drawn when it changes what the panel shows. */
  update(s) {
    this.#state = s;
    if (this.#mode === 'players' && (s.round?.phase === 'armed' || s.round?.phase === 'live')) {
      this.#closePicker(false); // a client armed a round: show it
    }
    this.#status();
    this.#paint(false);
  }

  #message(m) {
    if (m.t === 'welcome' || m.t === 'focus') {
      const f = m.t === 'welcome' ? m.focus : m;
      const was = this.#focus.display;
      this.#focus = { display: Boolean(f?.display), outputs: Boolean(f?.outputs), keys: Boolean(f?.keys) };
      this.#status();
      this.#paint(true); // each focus: send every part it gives, whole
      if (was !== this.#focus.display) {
        this.#app.panelChanged();
      }
    } else if (m.t === 'key' && m.pressed) {
      this.#key(m.key);
    } else if (m.t === 'error') {
      this.#log(`panel: ${m.message}`);
    }
  }

  #key(key) {
    if (this.#mode === 'players') {
      this.#pickerKey(key);
    } else if (key === 's1') {
      if (!this.#app.players.ids().length) {
        this.#tone(LOW);
        return;
      }
      this.#app.localRound(() => this.#tone({ hz: 1000, ms: 150 }));
    } else if (key === 's2') {
      const phase = this.#app.race.phase;
      if (phase === 'armed' || phase === 'live') {
        this.#tone(LOW);
        return;
      }
      this.#openPicker();
    } else if (key === 's8') {
      void this.#app.command({ t: 'reset' });
    }
  }

  // PLAYERS (D11): a draft of the players, saved with players.set like any client's.

  #openPicker() {
    const candidates = this.#app.players.candidates();
    const known = new Set(candidates.map((c) => c.device));
    const draft = [];
    for (const e of this.#app.players.entries()) {
      if (known.has(e.device) && !draft.includes(e.device)) {
        draft.push(e.device);
      }
    }
    this.#pick = { draft, cursor: draft[0] ?? candidates[0]?.device ?? null, index: 0, top: 0, msg: null, msgColor: null, dirty: false };
    this.#mode = 'players';
    this.#unwatch = this.#app.players.watchButtons(({ device }) => this.#found(device));
    // Devices come and go, and only players' changes reach update(): look again every second (drawn only on change).
    this.#poll = setInterval(() => this.#paint(false), 1000);
    this.#poll.unref?.();
    this.#paint(true);
  }

  #closePicker(paint = true) {
    if (this.#mode !== 'players') {
      return;
    }
    this.#unwatch?.();
    this.#unwatch = null;
    clearInterval(this.#poll);
    this.#poll = null;
    this.#mode = 'main';
    this.#pick = null;
    if (paint) {
      this.#paint(true);
    }
  }

  /** The PLAYERS view, with the cursor and the scroll kept on the device they are on. */
  #view() {
    const v = pickerView(this.#app.players.candidates(), this.#pick);
    this.#pick.cursor = v.rows[v.cursor]?.device ?? null;
    this.#pick.index = v.cursor;
    this.#pick.top = v.top;
    return v;
  }

  #pickerKey(key) {
    const p = this.#pick;
    const v = this.#view();
    if (key === 'up' || key === 'down') {
      if (!v.rows.length) {
        return;
      }
      const i = Math.min(v.rows.length - 1, Math.max(0, v.cursor + (key === 'up' ? -1 : 1)));
      p.cursor = v.rows[i].device;
      p.index = i;
      p.msg = null;
    } else if (key === 'center') {
      const r = v.rows[v.cursor];
      if (!r) {
        this.#tone(LOW);
        return;
      }
      const at = p.draft.indexOf(r.device);
      if (at >= 0) {
        p.draft.splice(at, 1);
      } else if (p.draft.length >= MAX_PLAYERS) {
        this.#say(`${MAX_PLAYERS} players at most`, '#fa0');
        this.#tone(LOW);
        return;
      } else {
        p.draft.push(r.device);
      }
      p.dirty = true;
      p.msg = null;
    } else if (key === 's2' || key === 'left') {
      void this.#save();
      return;
    } else if (key === 's8') {
      this.#closePicker();
      return;
    } else {
      return;
    }
    this.#paint(false);
  }

  async #save() {
    const p = this.#pick;
    if (!p.dirty) {
      this.#closePicker();
      return;
    }
    if (!p.draft.length) {
      this.#say('choose at least one player', '#fa0');
      this.#tone(LOW);
      return;
    }
    if (this.#saving) {
      return;
    }
    // A player that stays keeps its label and button; colours follow the player number.
    const old = this.#app.players.entries();
    const players = p.draft.map((device) => {
      const e = old.find((x) => x.device === device);
      if (!e) {
        return { device };
      }
      const { id: _id, alias, color: _color, label, ...rest } = e;
      return { ...rest, device, ...(label !== alias ? { label } : {}) };
    });
    this.#saving = true;
    const res = await this.#app.command({ t: 'players.set', players });
    this.#saving = false;
    if (this.#pick !== p) {
      return; // closed meanwhile
    }
    if (res.t === 'error') {
      this.#say(res.message, '#f44');
      this.#tone(LOW);
      return;
    }
    this.#tone({ hz: 1500, ms: 60 });
    this.#closePicker();
  }

  /** A candidate's own button was pressed: its row comes under the cursor. */
  #found(device) {
    if (this.#mode !== 'players') {
      return;
    }
    this.#pick.cursor = device;
    this.#pick.msg = null;
    this.#tone({ hz: 2000, ms: 30 });
    this.#paint(false);
  }

  #say(text, color) {
    this.#pick.msg = text;
    this.#pick.msgColor = color;
    this.#paint(false);
  }

  #tone({ hz, ms }) {
    this.#send({ t: 'tone', hz, ms });
  }

  #status() {
    const s = this.#state;
    if (!s) {
      return;
    }
    const n = s.players.length;
    const ready = s.players.filter((p) => p.ready).length;
    const clients = s.clients.length;
    const text = n ? `${ready} of ${n} ready${clients ? `, ${clients} client${clients > 1 ? 's' : ''}` : ''}` : 'no players';
    if (text !== this.#lastStatus) {
      this.#lastStatus = text;
      this.#send({ t: 'status', text });
    }
  }

  #lastStatus = '';

  #paint(whole) {
    const s = this.#state;
    if (!s || !this.#socket) {
      return;
    }
    const v = this.#mode === 'players' && (this.#focus.display || this.#focus.outputs) ? this.#view() : null;
    if (this.#focus.display) {
      const ops = v ? pickerOps(v) : screenOps(s);
      const key = JSON.stringify(ops);
      if (whole || key !== this.#lastScreen) {
        this.#lastScreen = key;
        this.#send({ t: 'draw', ops });
      }
    } else {
      this.#lastScreen = '';
    }
    if (this.#focus.outputs) {
      const o = v ? pickerOutputs(v) : outputs(s);
      const key = JSON.stringify(o);
      if (whole || key !== this.#lastOut) {
        this.#lastOut = key;
        this.#send({ t: 'panel', ...o.panel });
        this.#send({ t: 'ring', ...o.ring });
      }
    } else {
      this.#lastOut = '';
    }
  }

  #send(m) {
    if (this.#socket && !this.#socket.destroyed && this.#socket.readyState === 'open') {
      this.#socket.write(`${JSON.stringify(m)}\n`);
    }
  }
}
