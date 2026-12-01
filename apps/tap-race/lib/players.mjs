// The players: devices with a button, chosen by a client (design tap-race-t1 D2), and what their lights and buzzers
// do (D5). It speaks to the hub only through the SDK's device handles (`hub.devices`, `device.on`, `device.raw.call`),
// so a test hands it a fake hub.

export const COLORS = ['#ff3b30', '#0a84ff', '#30d158', '#ffd60a', '#bf5af2', '#ff9f0a', '#64d2ff', '#ffffff'];
/** A device counts as ready this long after it comes online: the hub syncs its clock at connect (05 §5.12.4). */
export const READY_AFTER_MS = 3000;
export const MAX_PLAYERS = 8;

const BUTTON = 'fr.button';
const PIXELS = 'fr.pixels';
const LED = 'fr.led';
const BUZZER = 'fr.buzzer';
const CMD_TIMEOUT_MS = 2000;

export class PlayerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** '#rrggbb' or '#rgb' -> 0xRRGGBB; throws on anything else. */
export function rgb(color) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color));
  if (!m) {
    throw new PlayerError('invalid_args', `colour ${JSON.stringify(color)} is not "#rrggbb"`);
  }
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return parseInt(h, 16);
}

const byCap = (d, cap) => (d?.instances ?? []).filter((i) => i.cap === cap).map((i) => i.name);

/** The button a device plays with: a named one before the board's own `boot`. */
export function pickButton(d) {
  const all = byCap(d, BUTTON);
  return all.find((n) => n !== 'boot') ?? all[0] ?? null;
}

/** Its light: the first fr.pixels, else the first fr.led (a board's status LED). */
export function pickLight(d) {
  const px = byCap(d, PIXELS)[0];
  if (px) {
    return { inst: px, cap: PIXELS };
  }
  const led = byCap(d, LED)[0];
  return led ? { inst: led, cap: LED } : null;
}

export function pickSound(d) {
  return byCap(d, BUZZER)[0] ?? null;
}

/** The commands that show `effect` ('solid', 'blink', 'breathe' or 'off') in `color` on a light. */
export function lightCommands(light, effect, color, inst) {
  if (light.cap === PIXELS) {
    switch (effect) {
      case 'off':
        return [['set', { color: 0 }]];
      case 'solid':
        return [['set', { on: true, color }]];
      case 'blink':
        return [['set', { on: true }], ['play', { effect: 'breathe', color, period_ms: 400 }]];
      case 'breathe':
        return [['set', { on: true }], ['play', { effect: 'breathe', color, period_ms: 1500 }]];
    }
  } else {
    // fr.led: a colour only where the LED is RGB
    const mono = inst?.traits && (inst.traits.color === 'mono' || inst.traits.color === 0);
    const c = mono ? {} : { color };
    switch (effect) {
      case 'off':
        return [['set', { on: false }]];
      case 'solid':
        return [['set', { on: true, ...c }]];
      case 'blink':
        return [['blink', { on_ms: 150, off_ms: 150, count: 0, ...c }]];
      case 'breathe':
        return [['blink', { on_ms: 600, off_ms: 600, count: 0, ...c }]];
    }
  }
  throw new PlayerError('invalid_args', `no light effect ${JSON.stringify(effect)}`);
}

/** The buzzer command for a round's `sound`, or null for none. */
export function soundCommand(sound) {
  if (sound === 'none' || sound == null) {
    return null;
  }
  if (sound === 'buzz') {
    return ['melody', { freq_hz: [988, 1319], ms: [120, 360], gap_ms: 10 }];
  }
  if (sound === 'beep') {
    return ['beep', { count: 1, on_ms: 200, off_ms: 100 }];
  }
  return ['melody', { freq_hz: sound.freq_hz, ms: sound.ms, gap_ms: 10 }];
}

export class Players {
  #hub;
  #store;
  #now;
  #onPress;
  #onChange;
  #log;
  /** [{id, device, alias, label, color, button?, light?, sound?}] as set (button, light, sound: names, if given). */
  #list = [];
  #unsub = [];
  /** device id -> ms it came online (a device online when the app started counts as ready at once). */
  #since = new Map();
  /** player id -> the cancel of its light's off timer; a player in here may be lit. */
  #lit = new Map();
  /** device/instance -> the last command chain: one instance's commands go in the order they were asked. */
  #chains = new Map();
  /** Listeners to every candidate's buttons (the panel's PLAYERS screen), and their subscriptions. */
  #watchers = new Set();
  #watchUnsub = [];

  constructor({ hub, store, now = Date.now, onPress, onChange = () => {}, log = () => {} }) {
    this.#hub = hub;
    this.#store = store;
    this.#now = now;
    this.#onPress = onPress;
    this.#onChange = onChange;
    this.#log = log;
    for (const d of hub.devices.all()) {
      if (d.online) {
        this.#since.set(d.id, now() - READY_AFTER_MS);
      }
    }
    hub.on('device.online', (d) => this.#presence(d, true));
    hub.on('device.suspect', (d) => this.#presence(d, true));
    hub.on('device.offline', (d) => this.#presence(d, false));
    hub.on('connected', () => {
      for (const d of hub.devices.all()) {
        this.#presence(d, d.online);
      }
    });
    // A player's device that comes (back) into the registry gets its button listened to.
    hub.devices.on('added', (d) => {
      if (this.#list.some((p) => p.device === d.id)) {
        this.#subscribe();
        this.#onChange();
      }
      if (this.#watchers.size) {
        this.#subscribeWatch();
      }
    });
    const saved = store.load()?.players;
    if (Array.isArray(saved)) {
      this.#list = saved.filter((p) => p && typeof p.device === 'string').slice(0, MAX_PLAYERS).map((p, i) => ({ ...p, id: i + 1 }));
      this.#subscribe();
      // Their lights' state is unknown after a restart: the first arm turns them all off.
      for (const p of this.#list) {
        this.#lit.set(p.id, null);
      }
    }
  }

  ids() {
    return this.#list.map((p) => p.id);
  }

  /** The players as they were set: [{id, device, alias, label, color, button?, light?, sound?}]. */
  entries() {
    return this.#list.map((p) => ({ ...p }));
  }

  /**
   * Calls fn({device, inst}) for a press of any button of any candidate, player or not, until the returned function
   * is called. The panel's PLAYERS screen uses it to find a device by pressing it.
   */
  watchButtons(fn) {
    this.#watchers.add(fn);
    if (this.#watchers.size === 1) {
      this.#subscribeWatch();
    }
    return () => {
      if (this.#watchers.delete(fn) && !this.#watchers.size) {
        this.#unsubscribeWatch();
      }
    };
  }

  /** The devices that could play: every device on the hub with a button. */
  candidates() {
    return this.#hub.devices
      .all()
      .filter((d) => byCap(d, BUTTON).length > 0)
      .map((d) => ({
        device: d.id,
        alias: d.alias,
        online: d.online,
        profile: d.profile ?? null,
        buttons: byCap(d, BUTTON),
        button: pickButton(d),
        light: pickLight(d),
        sound: pickSound(d),
      }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.alias.localeCompare(b.alias));
  }

  /** Sets the players from `[{device, label?, color?, button?, light?, sound?}]`; throws PlayerError. */
  set(input) {
    if (!Array.isArray(input) || input.length < 1 || input.length > MAX_PLAYERS) {
      throw new PlayerError('invalid_args', `players must be a list of 1 to ${MAX_PLAYERS}`);
    }
    const out = [];
    const used = new Set();
    input.forEach((p, i) => {
      if (!p || typeof p !== 'object' || typeof p.device !== 'string' || !p.device) {
        throw new PlayerError('invalid_args', `player ${i + 1} needs {device: alias or id}`);
      }
      const d = this.#find(p.device);
      if (!d) {
        throw new PlayerError('not_found', `no device ${JSON.stringify(p.device)} on the hub`);
      }
      for (const [field, cap] of [['button', BUTTON], ['sound', BUZZER]]) {
        if (p[field] !== undefined && !byCap(d, cap).includes(p[field])) {
          throw new PlayerError('invalid_args', `${d.alias} has no ${cap} named ${JSON.stringify(p[field])}`);
        }
      }
      if (p.light !== undefined && ![...byCap(d, PIXELS), ...byCap(d, LED)].includes(p.light)) {
        throw new PlayerError('invalid_args', `${d.alias} has no fr.pixels or fr.led named ${JSON.stringify(p.light)}`);
      }
      const button = p.button ?? pickButton(d);
      if (!button && d.instances.length) {
        throw new PlayerError('invalid_args', `${d.alias} has no button`);
      }
      const key = `${d.id}/${button}`;
      if (used.has(key)) {
        throw new PlayerError('invalid_args', `${d.alias}'s ${button} is already player ${[...used].indexOf(key) + 1}`);
      }
      used.add(key);
      const label = p.label === undefined ? d.alias : String(p.label).slice(0, 24);
      const color = p.color === undefined ? COLORS[i] : p.color;
      rgb(color); // throws on a bad colour
      out.push({
        id: i + 1,
        device: d.id,
        alias: d.alias,
        label,
        color,
        ...(p.button !== undefined ? { button: p.button } : {}),
        ...(p.light !== undefined ? { light: p.light } : {}),
        ...(p.sound !== undefined ? { sound: p.sound } : {}),
      });
    });
    // Players that are no longer players keep nothing lit.
    const leaving = [...this.#lit.keys()];
    void this.off(leaving);
    this.#list = out;
    this.#subscribe();
    this.#store.save({ players: out.map(({ id, ...rest }) => rest) });
    this.#onChange();
    return this.view();
  }

  /** The players as clients see them. */
  view() {
    const now = this.#now();
    return this.#list.map((p) => {
      const d = this.#hub.devices.byId(p.device);
      const button = d ? (p.button ?? pickButton(d)) : null;
      const light = d ? this.#light(p, d) : null;
      const sound = d ? (p.sound ?? pickSound(d)) : null;
      const since = d ? this.#since.get(d.id) : undefined;
      let why = null;
      if (!d) {
        why = 'is not on the hub';
      } else if (!d.online) {
        why = 'is offline';
      } else if (!button) {
        why = 'has no button';
      } else if (since === undefined || now - since < READY_AFTER_MS) {
        why = 'is syncing its clock';
      }
      return {
        id: p.id,
        label: p.label,
        color: p.color,
        device: p.device,
        alias: d?.alias ?? p.alias,
        online: Boolean(d?.online),
        ready: why === null,
        why,
        button,
        light: light ? light.inst : null,
        light_cap: light ? light.cap : null,
        sound,
      };
    });
  }

  /** Every player ready? `why` names the first that is not. */
  readiness() {
    const v = this.view();
    if (!v.length) {
      return { ready: false, why: 'no players are set' };
    }
    const bad = v.find((p) => !p.ready);
    return bad ? { ready: false, why: `player ${bad.id} (${bad.label}) ${bad.why}` } : { ready: true, why: null };
  }

  /**
   * Lights player `id`'s light: `effect` solid, blink or breathe, in its colour, off again after `ms` (0: until off).
   * Resolves 'ok', 'none' (it has no light) or 'failed: ...'.
   */
  async light(id, { effect, ms }) {
    const p = this.#player(id);
    const d = this.#hub.devices.byId(p.device);
    const light = d && this.#light(p, d);
    if (!light) {
      return 'none';
    }
    this.#lit.get(id)?.();
    this.#lit.set(id, null);
    const inst = d.instances.find((i) => i.name === light.inst);
    const result = await this.#run(d, light.inst, lightCommands(light, effect, rgb(p.color), inst));
    if (ms > 0) {
      const t = setTimeout(() => {
        if (this.#lit.get(id) === cancel) {
          void this.off([id]);
        }
      }, ms);
      const cancel = () => clearTimeout(t);
      this.#lit.set(id, cancel);
    }
    return result;
  }

  /** Plays a round's `sound` on player `id`'s buzzer: 'ok', 'none' or 'failed: ...'. */
  async sound(id, sound) {
    const p = this.#player(id);
    const d = this.#hub.devices.byId(p.device);
    const inst = d ? (p.sound ?? pickSound(d)) : null;
    const cmd = soundCommand(sound);
    if (!inst || !cmd) {
      return 'none';
    }
    return this.#run(d, inst, [cmd]);
  }

  /** Turns the lights of `ids` off (those this app may have lit) and stops their sounds. */
  async off(ids = [...this.#lit.keys()]) {
    const jobs = [];
    for (const id of ids) {
      if (!this.#lit.has(id)) {
        continue;
      }
      this.#lit.get(id)?.();
      this.#lit.delete(id);
      const p = this.#list.find((x) => x.id === id);
      const d = p && this.#hub.devices.byId(p.device);
      if (!d || !d.online) {
        continue;
      }
      const light = this.#light(p, d);
      if (light) {
        jobs.push(this.#run(d, light.inst, lightCommands(light, 'off', 0, d.instances.find((i) => i.name === light.inst))));
      }
      const s = p.sound ?? pickSound(d);
      if (s) {
        jobs.push(this.#run(d, s, [['stop', {}]]));
      }
    }
    await Promise.all(jobs);
  }

  /** Lights and sounds one player for a second: "which button is player 2?" */
  async test(id) {
    this.#player(id);
    const [light, sound] = await Promise.all([this.light(id, { effect: 'solid', ms: 1000 }), this.sound(id, 'beep')]);
    return { light, sound };
  }

  #player(id) {
    const p = this.#list.find((x) => x.id === id);
    if (!p) {
      throw new PlayerError('invalid_args', `there is no player ${JSON.stringify(id)}`);
    }
    return p;
  }

  #light(p, d) {
    if (p.light !== undefined) {
      const i = d.instances.find((x) => x.name === p.light);
      return i ? { inst: i.name, cap: i.cap } : null;
    }
    return pickLight(d);
  }

  #find(key) {
    const all = this.#hub.devices.all();
    return all.find((d) => d.id === key) ?? all.find((d) => d.alias === key) ?? all.find((d) => d.alias.toLowerCase() === key.toLowerCase()) ?? null;
  }

  /** Runs commands in order, after the ones already queued for that instance: 'ok' or 'failed: ...'. */
  #run(d, inst, cmds) {
    const key = `${d.id}/${inst}`;
    const prev = this.#chains.get(key) ?? Promise.resolve();
    const next = prev.then(() => this.#send(d, inst, cmds));
    this.#chains.set(key, next);
    void next.then(() => {
      if (this.#chains.get(key) === next) {
        this.#chains.delete(key);
      }
    });
    return next;
  }

  /** Each command answered (the hub retries it); one more try for one that fails. */
  async #send(d, inst, cmds) {
    for (const [cmd, args] of cmds) {
      let err = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await d.raw.call(inst, cmd, args, { timeoutMs: CMD_TIMEOUT_MS });
          err = null;
          break;
        } catch (e) {
          err = e;
          if (/invalid|not_found|unsupported/i.test(`${e?.status ?? ''} ${e?.code ?? ''}`)) {
            break;
          }
        }
      }
      if (err) {
        this.#log(`${d.alias} ${inst}.${cmd}: ${err.message ?? err}`);
        return `failed: ${err.message ?? err}`;
      }
    }
    return 'ok';
  }

  #subscribe() {
    for (const u of this.#unsub) {
      u();
    }
    this.#unsub = [];
    for (const p of this.#list) {
      const d = this.#hub.devices.byId(p.device);
      if (!d) {
        continue;
      }
      this.#unsub.push(
        d.on('*.down', (ev) => {
          const button = p.button ?? pickButton(d);
          if (ev.inst !== button) {
            return;
          }
          this.#onPress({ player: p.id, t_us: ev.tHubUs, replayed: Boolean(ev.replayed), late: Boolean(ev.late) });
        }),
      );
    }
  }

  #subscribeWatch() {
    this.#unsubscribeWatch();
    for (const d of this.#hub.devices.all()) {
      const buttons = byCap(d, BUTTON);
      if (!buttons.length) {
        continue;
      }
      this.#watchUnsub.push(
        d.on('*.down', (ev) => {
          if (!buttons.includes(ev.inst) || ev.replayed) {
            return;
          }
          for (const fn of this.#watchers) {
            try {
              fn({ device: d.id, inst: ev.inst });
            } catch (e) {
              this.#log(`watch: ${e?.stack ?? e}`);
            }
          }
        }),
      );
    }
  }

  #unsubscribeWatch() {
    for (const u of this.#watchUnsub) {
      u();
    }
    this.#watchUnsub = [];
  }

  #presence(d, online) {
    const was = this.#since.has(d.id);
    if (online && !was) {
      this.#since.set(d.id, this.#now());
      if (this.#list.some((p) => p.device === d.id)) {
        // ready flips once the clock had time to sync
        setTimeout(() => this.#onChange(), READY_AFTER_MS + 50).unref?.();
      }
    } else if (!online && was) {
      this.#since.delete(d.id);
    }
    if (this.#list.some((p) => p.device === d.id)) {
      this.#onChange();
    }
  }
}
