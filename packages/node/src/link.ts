// The node's side of the hub link (spec 05): what fr_net does on a board, over whatever carries envelopes. HELLO until
// WELCOME, a window on the hub's frames so a repeated command runs once, the RESULT again for a repeat, heartbeats, the
// hub's clock questions, events sent again until the hub acknowledged them, properties as LATEST state.
//
// Not here, since a page has none of it: UDP, ESP-NOW, OTA, sending to other nodes. Bindings (what a board does for
// another without the hub) are refused: a page is only there while its hub is.

import {
  ADDR,
  boardHash,
  CLS,
  decodeEnvelope,
  decodeMember,
  decodeMsgMsg,
  decodeNetWelcome,
  decodeNodeSetAliasArgs,
  decodePresencePing,
  decodeTimeSyncReq,
  encodeDescriptor,
  encodeEnvelope,
  encodeMember,
  encodeNodeDescribeResult,
  encodePresenceBye,
  encodePresenceHeartbeat,
  encodePresenceHello,
  encodePresencePong,
  encodeTimeSyncRes,
  encodeTraits,
  type Envelope,
  EXT,
  extTlv,
  type ExtTlv,
  extValue,
  findCap,
  FLAG,
  fnv1a32,
  type Header,
  KIND,
  type NetWelcome,
  PORT,
  STATUS,
} from './wire.ts';
import { type Instrument, Refused } from './instrument.ts';
import type { Timers } from './timers.ts';

export interface LinkIdentity {
  /** 12 hex digits. */
  device_id: string;
  addr: number;
  net: number;
  alias: string;
  alias_rev: number;
  /** This boot's; higher than any before it, kept before it is used. */
  epoch: number;
}

export interface LinkOptions {
  identity: LinkIdentity;
  board: string;
  profile: string;
  /** What this program is and which version: the hub's `fw` for it. */
  firmware: string;
  /** Port order: the first is 1. */
  instruments: readonly { name: string; instrument: Instrument }[];
  timers: Timers;
  heartbeatMs: number;
  /** The hub named the device anew. */
  onAlias(alias: string, rev: number): void;
  onWelcome(w: NetWelcome): void;
  /** Somebody asks which one it is. */
  onIdentify(ms: number): void;
  onMessage(topic: string, data: Uint8Array): void;
}

const EMPTY = new Uint8Array(0);
/** HELLO again after this while there is no WELCOME. */
const HELLO_MS = 1000;
/** An event is sent again after this until its ACK is here, at most so often. */
const RESEND_MS = 400;
const RESENDS = 8;
/** Events that happened while the hub was away: this many, and none older than this. A press of an hour ago is no press. */
const QUEUE_MAX = 64;
const QUEUE_MS = 10_000;
/** Answers kept for a repeat of their request (05 §5.8 asks for 8). */
const ANSWERS = 32;
/** Requests remembered behind the newest: anything older is a repeat. */
const WINDOW = 1024;
const SCHEDULED_MAX = 8;
const EXEC_AHEAD_US = 2_000_000;
/** HELLO `caps`: b1 wifi, b4 inject_enabled, b5 provisioned. */
const HELLO_CAPS = (1 << 1) | (1 << 4) | (1 << 5);
/** HELLO `chip` of a node that is no ESP32 (fr_posix kChipLinux). */
const CHIP_NONE = 255;

interface Waiting {
  atUs: number;
  cls: number;
  kind: number;
  port: number;
  body: Uint8Array;
  urgent: boolean;
  ext?: ExtTlv[];
  /** Once sent: its bytes, so a repeat is the same frame. */
  bytes?: Uint8Array;
  tries: number;
}

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

export class NodeLink {
  readonly #o: LinkOptions;
  readonly #descriptor: Uint8Array;
  readonly #descriptorHash: number;
  readonly #fwPrefix: Uint8Array;
  #out: ((bytes: Uint8Array) => void) | null = null;
  #seq = 0;
  #latest = 0;
  #stateSeq = 0;
  #welcome: NetWelcome | null = null;
  /** The hub's requests: the highest seq seen and those near it. */
  #top = 0;
  #floor = 0;
  #seen = new Set<number>();
  #answers = new Map<string, Uint8Array>();
  /** Hub broadcasts have a space of their own; the watermark is the highest with every one before it taken. */
  #bcast = 0;
  #bseen = new Set<number>();
  /** Frames of other nodes the hub passed on, by source and boot. */
  #others = new Map<string, Set<number>>();
  #synced = false;
  #pending = new Map<number, Waiting>();
  #queue: Waiting[] = [];
  #scheduled = new Map<string, unknown>();
  #portSeq = new Map<number, number>();
  #props = new Map<string, unknown>();
  #hello: unknown = null;
  #beat: unknown = null;
  #resend: unknown = null;

  constructor(o: LinkOptions) {
    this.#o = o;
    this.#fwPrefix = prefixOf(o.firmware);
    this.#descriptor = encodeDescriptor({
      frame_version: 1,
      fw_id_prefix: this.#fwPrefix,
      profile: o.profile,
      board: o.board,
      caps: o.instruments.map(({ name, instrument }, i) => {
        const cap = findCap(instrument.cap);
        if (!cap) {
          throw new Error(`${name}: there is no capability ${instrument.cap}`);
        }
        const traits = encodeTraits(cap.id, instrument.traits ?? {});
        if (!traits.ok) {
          throw new Error(`${name}: its traits are not ${instrument.cap}'s: ${traits.detail ?? traits.error}`);
        }
        return { port: i + 1, cap_id: cap.id, version: (cap.version.major << 8) | cap.version.minor, name, traits: traits.value };
      }),
    });
    this.#descriptorHash = fnv1a32(this.#descriptor);
  }

  get up(): boolean {
    return this.#welcome !== null && this.#out !== null;
  }

  /** µs on this node's own clock. */
  #us(ms = this.#o.timers.now()): number {
    return Math.round(ms * 1000);
  }

  /** The way to the hub is open: `send` takes one envelope. */
  open(send: (bytes: Uint8Array) => void): void {
    this.closed();
    this.#out = send;
    this.#greet();
  }

  /** It is gone: what waited for an answer waits for the next one. */
  closed(): void {
    const t = this.#o.timers;
    const was = this.#welcome !== null;
    this.#out = null;
    this.#welcome = null;
    this.#synced = false;
    for (const h of [this.#hello, this.#beat, this.#resend, ...this.#scheduled.values()]) {
      t.clear(h);
    }
    this.#hello = this.#beat = this.#resend = null;
    this.#scheduled.clear();
    // An event the hub never acknowledged goes again, as the frame it was: it may have arrived.
    this.#queue = [...this.#pending.values(), ...this.#queue].slice(-QUEUE_MAX);
    this.#pending.clear();
    if (was) {
      for (const { instrument } of this.#o.instruments) {
        instrument.link?.(false);
      }
    }
  }

  /** Says goodbye: the hub knows at once instead of after a silence. `sleep`: it will be back by itself. */
  bye(reason: 'shutdown' | 'sleep'): void {
    if (this.#out) {
      this.#emit(CLS.PRESENCE, KIND.PRESENCE.BYE, PORT.NODE, encodePresenceBye({ reason: reason === 'sleep' ? 3 : 0 }));
    }
  }

  #greet(): void {
    const t = this.#o.timers;
    t.clear(this.#hello);
    if (!this.#out) {
      return;
    }
    const { identity: id } = this.#o;
    this.#emit(
      CLS.PRESENCE,
      KIND.PRESENCE.HELLO,
      PORT.NODE,
      encodePresenceHello({
        mac: hexToBytes(id.device_id),
        chip: CHIP_NONE,
        fw_id_prefix: this.#fwPrefix,
        descriptor_hash: this.#descriptorHash,
        board_hash: boardHash(this.#o.board),
        role: 'node',
        caps: HELLO_CAPS,
        hb_interval_ms: this.#o.heartbeatMs,
        ota_state: 'undefined',
        alias: id.alias,
        alias_rev: id.alias_rev,
      }),
      { flags: FLAG.ACK_REQ },
    );
    this.#hello = t.set(() => this.#greet(), HELLO_MS);
  }

  // ---- what the instruments say ----

  event(port: number, cap: string, name: string, fields: Record<string, unknown>, atMs?: number): void {
    const info = findCap(cap)!;
    const ev = info.events.find((e) => e.name === name);
    const body = encodeMember(cap, 'event', name, fields);
    if (!ev || !body.ok) {
      throw new Error(`${cap} ${name}: ${body.ok ? 'no such event' : (body.detail ?? body.error)}`);
    }
    let ext: ExtTlv[] | undefined;
    if (info.ordered) {
      const n = ((this.#portSeq.get(port) ?? 0) + 1) & 0xffff;
      this.#portSeq.set(port, n);
      ext = [extTlv(EXT.PORT_SEQ, n)];
    }
    const w: Waiting = { atUs: this.#us(atMs), cls: CLS.EVENT, kind: ev.id, port, body: body.value, urgent: ev.priority === 'realtime', tries: 0, ...(ext ? { ext } : {}) };
    if (ev.priority === 'bulk') {
      if (this.up) {
        this.#write(this.#event(w, 0).bytes); // never sent again, never kept
      }
      return;
    }
    if (this.up) {
      this.#sendEvent(w);
    } else {
      this.#queue.push(w);
      if (this.#queue.length > QUEUE_MAX) {
        this.#queue.shift();
      }
    }
  }

  changed(port: number, cap: string, property: string, value: unknown): void {
    this.#props.set(`${port}/${property}`, value);
    if (this.up) {
      this.#state(port, cap, property, value);
    }
  }

  #state(port: number, cap: string, property: string, value: unknown): void {
    const p = findCap(cap)?.properties.find((x) => x.name === property);
    const body = encodeMember(cap, 'state', property, { [property]: value });
    if (!p || !body.ok) {
      throw new Error(`${cap} ${property}: ${body.ok ? 'no such property' : (body.detail ?? body.error)}`);
    }
    const seq = ++this.#latest;
    this.#stateSeq = seq;
    this.#write(this.#encode(seq, CLS.STATE, p.id, port, body.value, FLAG.LATEST, { prefix: { type: 'time', t_us: this.#us() >>> 0 } }));
  }

  /** Every property of every instrument, as it is now. */
  #allState(): void {
    this.#o.instruments.forEach(({ instrument }, i) => {
      for (const [name, value] of Object.entries(instrument.properties?.() ?? {})) {
        this.#props.set(`${i + 1}/${name}`, value);
        this.#state(i + 1, instrument.cap, name, value);
      }
    });
  }

  #event(w: Waiting, flags: number): { seq: number; bytes: Uint8Array } {
    const seq = ++this.#seq;
    return { seq, bytes: this.#encode(seq, w.cls, w.kind, w.port, w.body, flags | (w.urgent ? FLAG.URGENT : 0), { prefix: { type: 'time', t_us: w.atUs >>> 0 }, ...(w.ext ? { ext: w.ext } : {}) }) };
  }

  #sendEvent(w: Waiting): void {
    let seq: number;
    if (w.bytes) {
      const d = decodeEnvelope(w.bytes);
      seq = d.ok ? d.value.header.seq : ++this.#seq;
    } else {
      const f = this.#event(w, FLAG.ACK_REQ);
      seq = f.seq;
      w.bytes = f.bytes;
    }
    w.tries = 1;
    this.#pending.set(seq, w);
    this.#write(w.bytes);
    this.#resend ??= this.#o.timers.set(() => this.#again(), RESEND_MS);
  }

  #again(): void {
    this.#resend = null;
    for (const [seq, w] of this.#pending) {
      if (w.tries++ > RESENDS) {
        this.#pending.delete(seq); // the hub is there and does not take it: it is not coming back for it
      } else {
        this.#write(w.bytes!);
      }
    }
    if (this.#pending.size) {
      this.#resend = this.#o.timers.set(() => this.#again(), RESEND_MS);
    }
  }

  // ---- what the hub says ----

  receive(bytes: Uint8Array): void {
    const d = decodeEnvelope(bytes);
    if (!d.ok || !this.#out) {
      return;
    }
    const { header: h, prefix, body } = d.value;
    if (h.cls === CLS.NET && h.kind === KIND.NET.WELCOME) {
      this.#welcomed(body);
      return;
    }
    if (h.cls === CLS.NET || (h.cls === CLS.PRESENCE && h.src !== ADDR.HUB)) {
      return; // the directory and the neighbours: a page sends to its hub only
    }
    if (h.src !== ADDR.HUB) {
      const key = `${h.src}/${h.epoch}`;
      let seen = this.#others.get(key);
      if (!seen) {
        this.#others.set(key, (seen = new Set()));
        if (this.#others.size > 64) {
          this.#others.delete(this.#others.keys().next().value!);
        }
      }
      this.#once(seen, h, () => this.#take(h, prefix, body.slice()));
      return;
    }
    if (h.dst === ADDR.BROADCAST) {
      if (((h.seq - this.#bcast) | 0) <= 0 || this.#bseen.has(h.seq)) {
        return;
      }
      this.#bseen.add(h.seq);
      while (this.#bseen.delete((this.#bcast + 1) >>> 0)) {
        this.#bcast = (this.#bcast + 1) >>> 0;
      }
      this.#take(h, prefix, body.slice());
      return;
    }
    if (h.seq <= this.#floor || h.seq + WINDOW <= this.#top) {
      return;
    }
    this.#top = Math.max(this.#top, h.seq);
    this.#once(this.#seen, h, () => this.#take(h, prefix, body.slice()));
  }

  /** Runs `then` for a frame not seen before; a repeat gets the answer the first one got. */
  #once(seen: Set<number>, h: Header, then: () => void): void {
    if (seen.has(h.seq)) {
      const answer = this.#answers.get(`${h.src}/${h.epoch}/${h.seq}`);
      if (answer && h.flags & FLAG.ACK_REQ) {
        this.#write(answer);
      }
      return;
    }
    seen.add(h.seq);
    if (seen.size > WINDOW) {
      seen.delete(seen.values().next().value!);
    }
    then();
  }

  #welcomed(body: Uint8Array): void {
    const w = decodeNetWelcome(body);
    if (!w.ok) {
      return;
    }
    const t = this.#o.timers;
    const again = this.#welcome !== null;
    t.clear(this.#hello);
    this.#hello = null;
    this.#welcome = w.value;
    this.#floor = this.#top = w.value.ucast_floor;
    this.#seen.clear();
    this.#answers.clear();
    this.#bcast = w.value.bcast_base;
    this.#bseen.clear();
    this.#heartbeat();
    if (!again) {
      const now = this.#us();
      const queued = this.#queue.filter((q) => now - q.atUs < QUEUE_MS * 1000);
      this.#queue = [];
      for (const q of queued) {
        this.#sendEvent(q);
      }
      for (const { instrument } of this.#o.instruments) {
        instrument.link?.(true);
      }
      this.#o.onWelcome(w.value);
    }
  }

  #heartbeat(): void {
    const t = this.#o.timers;
    t.clear(this.#beat);
    if (!this.up) {
      return;
    }
    this.#emit(
      CLS.PRESENCE,
      KIND.PRESENCE.HEARTBEAT,
      PORT.NODE,
      encodePresenceHeartbeat({ uptime_s: Math.floor(t.now() / 1000), state: 0b11 | (this.#synced ? 0b1000 : 0), state_seq: this.#stateSeq, bcast_watermark: this.#bcast }),
    );
    this.#beat = t.set(() => this.#heartbeat(), this.#o.heartbeatMs);
  }

  #take(h: Header, prefix: Envelope['prefix'], body: Uint8Array): void {
    switch (h.cls) {
      case CLS.TIME:
        if (h.kind === KIND.TIME.SYNC_REQ) {
          const t2 = BigInt(this.#us());
          const req = decodeTimeSyncReq(body);
          this.#synced = true;
          this.#emit(CLS.TIME, KIND.TIME.SYNC_RES, PORT.NODE, encodeTimeSyncRes({ t1: req.ok ? req.value.t1 : 0n, t2, t3: BigInt(this.#us()) }));
        }
        return;
      case CLS.PRESENCE:
        if (h.kind === KIND.PRESENCE.PING) {
          const ping = decodePresencePing(body);
          this.#emit(CLS.PRESENCE, KIND.PRESENCE.PONG, PORT.NODE, encodePresencePong({ t0: ping.ok ? ping.value.t0 : 0, t1: this.#us() >>> 0 }));
        } else if (h.kind === KIND.PRESENCE.BYE) {
          this.#welcome = null; // the hub ended the session but not the connection: greet again
          this.#o.timers.clear(this.#beat);
          this.#greet();
        }
        return;
      case CLS.ACK:
      case CLS.RESULT:
        if (prefix.type === 'result') {
          this.#pending.delete(prefix.req_seq);
        }
        return;
      case CLS.CMD:
        this.#command(h, body);
        return;
      case CLS.MSG: {
        const m = decodeMsgMsg(body);
        if (h.flags & FLAG.ACK_REQ) {
          this.#answer(h, CLS.ACK, KIND.ACK.ACK, EMPTY, STATUS.OK);
        }
        if (m.ok) {
          this.#o.onMessage(m.value.topic, m.value.data.slice());
        }
        return;
      }
      default:
    }
  }

  #command(h: Header, args: Uint8Array): void {
    const now = this.#us() >>> 0;
    const refuse = (status: number) => {
      if (h.flags & FLAG.ACK_REQ) {
        this.#answer(h, CLS.RESULT, h.kind, EMPTY, status);
      }
    };
    const expire = extValue(h, EXT.EXPIRE_AT_US);
    if (expire !== undefined && this.#synced && ((now - expire) | 0) > 0) {
      refuse(STATUS.EXPIRED);
      return;
    }
    const execAt = extValue(h, EXT.EXEC_AT_US);
    if (execAt === undefined) {
      void this.#run(h, args);
      return;
    }
    const ahead = (execAt - now) | 0;
    if (h.src !== ADDR.HUB) {
      refuse(STATUS.UNSUPPORTED);
    } else if (!this.#synced || this.#scheduled.size >= SCHEDULED_MAX) {
      refuse(STATUS.BUSY);
    } else if (ahead < 0 || ahead > EXEC_AHEAD_US) {
      refuse(STATUS.LATE);
    } else if (h.flags & FLAG.BULK) {
      refuse(STATUS.INVALID_ARGS);
    } else {
      const key = `${h.epoch}/${h.seq}`;
      this.#scheduled.set(
        key,
        this.#o.timers.set(() => {
          this.#scheduled.delete(key);
          void this.#run(h, args);
        }, ahead / 1000),
      );
    }
  }

  async #run(h: Header, args: Uint8Array): Promise<void> {
    let status: number = STATUS.OK;
    let fields: Uint8Array = EMPTY;
    try {
      fields = await (h.port === PORT.NODE ? this.#ofNode(h.kind, args) : this.#ofInstrument(h, args));
    } catch (e) {
      status = e instanceof Refused ? STATUS[e.status.toUpperCase() as keyof typeof STATUS] : STATUS.FAILED;
      if (!(e instanceof Refused)) {
        console.error('a command failed:', e);
      }
    }
    if (h.flags & FLAG.ACK_REQ && this.#out) {
      this.#answer(h, CLS.RESULT, h.kind, fields, status);
    }
  }

  async #ofInstrument(h: Header, args: Uint8Array): Promise<Uint8Array> {
    const it = this.#o.instruments[h.port - 1]?.instrument;
    const cmd = it && findCap(it.cap)!.commands.find((c) => c.id === h.kind);
    if (!it || !cmd) {
      throw new Refused('not_found');
    }
    const a = decodeMember(it.cap, 'args', cmd.id, args);
    if (!a.ok) {
      throw new Refused('invalid_args');
    }
    if (!it.command) {
      throw new Refused('unsupported');
    }
    const r = (await it.command(cmd.name, a.value)) ?? {};
    if (!cmd.result) {
      return EMPTY;
    }
    const out = encodeMember(it.cap, 'result', cmd.id, r);
    if (!out.ok) {
      throw new Error(`${it.cap} ${cmd.name}: its answer is not the capability's: ${out.detail ?? out.error}`);
    }
    return out.value;
  }

  /** fr.node, port 0. */
  #ofNode(kind: number, args: Uint8Array): Uint8Array {
    switch (findCap('fr.node')!.commands.find((c) => c.id === kind)?.name) {
      case 'identify': {
        const a = decodeMember('fr.node', 'args', kind, args);
        this.#o.onIdentify(a.ok ? Number(a.value.ms) : 3000);
        return EMPTY;
      }
      case 'describe':
        return encodeNodeDescribeResult({ descriptor: this.#descriptor });
      case 'set_alias': {
        const a = decodeNodeSetAliasArgs(args);
        if (!a.ok || !a.value.alias) {
          throw new Refused('invalid_args');
        }
        if (a.value.rev >= this.#o.identity.alias_rev) {
          this.#o.identity.alias = a.value.alias;
          this.#o.identity.alias_rev = a.value.rev;
          this.#o.onAlias(a.value.alias, a.value.rev);
        }
        return EMPTY;
      }
      case 'get_state':
        this.#allState();
        return EMPTY;
      default:
        throw new Refused('unsupported');
    }
  }

  #answer(h: Header, cls: number, kind: number, fields: Uint8Array, status: number): void {
    const bytes = this.#encode(++this.#seq, cls, kind, h.port, fields, h.flags & FLAG.BULK, { dst: h.src, prefix: { type: 'result', req_epoch: h.epoch, req_seq: h.seq, status } });
    this.#answers.set(`${h.src}/${h.epoch}/${h.seq}`, bytes);
    if (this.#answers.size > ANSWERS) {
      this.#answers.delete(this.#answers.keys().next().value!);
    }
    this.#write(bytes);
  }

  // ---- out ----

  #emit(cls: number, kind: number, port: number, body: Uint8Array, o: { flags?: number } = {}): void {
    this.#write(this.#encode(++this.#seq, cls, kind, port, body, o.flags ?? 0));
  }

  #encode(seq: number, cls: number, kind: number, port: number, body: Uint8Array, flags: number, o: { dst?: number; prefix?: Envelope['prefix']; ext?: ExtTlv[] } = {}): Uint8Array {
    const { identity: id } = this.#o;
    return encodeEnvelope({
      header: { flags: o.ext ? flags | FLAG.EXT : flags, cls, kind, seq, net: id.net, src: id.addr, dst: o.dst ?? ADDR.HUB, epoch: id.epoch, ttl: 0x22, port, ...(o.ext ? { ext: o.ext } : {}) },
      ...(o.prefix ? { prefix: o.prefix } : {}),
      body,
    });
  }

  #write(bytes: Uint8Array): void {
    this.#out?.(bytes);
  }
}

/** Eight bytes that change with the program's version: a page has no image to hash. */
function prefixOf(firmware: string): Uint8Array {
  const out = new Uint8Array(8);
  const v = new DataView(out.buffer);
  v.setUint32(0, fnv1a32(firmware));
  v.setUint32(4, fnv1a32(`${firmware}\0`));
  return out;
}
