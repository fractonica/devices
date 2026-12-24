// The engine of triggers and flows (design flow-f1 D2, D5, D7, §4). It runs on the hub the flows were made on, listens
// to the whole fleet (this hub's boards and those of the other hubs of its network; a flow lives on one hub, so it acts
// once), keeps one timer for the clock's next moment, and runs each flow as a graph of blocks.
//
// What it can be relied on for:
//   - A firing is remembered before anything it sets off begins, so a restart repeats nothing: a run that was cut off is
//     marked `interrupted`. A moment that passed while the hub was off is skipped, or made up for once if the trigger
//     says so; one the restart itself covered (a minute) is not lost.
//   - A flow runs once at a time. Set off again meanwhile it skips, waits or starts over, as it says.
//   - Nothing goes round for ever: a trigger fired by a flow counts how deep it is, and a flow set off far too often
//     switches itself off and says so.
//   - Every run is written down block by block.
//   - It goes on: one trigger or run that fails, or a disk that takes nothing for a while, stops no other. What could not
//     be written is known in memory until the next time it can.

import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';

import { paths } from '@fractonica/host';
import { type CaptureSpec, findOp, type FlowBlock, FLOW_BUSY, FrError, type HubEvent, type RunView, triggerKind, type TriggerSpec } from '@fractonica/protocol';

import type { HubContext, HubPart } from '../context.ts';
import { guarded } from '../crash.ts';
import { subscribeFleet } from '../events/index.ts';
import { matchWhere } from '../events/match.ts';
import { requestClient, requestClientId } from '../jobs.ts';
import { commandAnywhere, runOp } from '../peers/passing.ts';
import { presenceView } from '../peers/index.ts';
import { nowUs, wallUs } from '../ring.ts';
import { type CaptureResult, startCapture, sweepCaptures } from './capture.ts';
import { type CheckDeps, checkFlow, kindOf, outputsAfter, wrong } from './check.ts';
import { type FlowClock, loadFlowClock, type Occurrence, type Schedule } from './clock.ts';
import { ask } from './conditions.ts';
import { writeEntry } from './entry.ts';
import { fillValue, type Values } from './fill.ts';
import { pause, unless } from './pause.ts';
import { channelsOn, channelValue, commandRef, comesOrGoes, deviceOf, idOf, isOnline, readingOf, readValue, splitCapture, valueRef } from './refs.ts';
import { FlowStore, type FlowMemory, type KeptFlow, NO_TRIGGER_MEMORY, type TriggerMemory } from './store.ts';

/** An event older than this when it arrives (a board's backlog after an outage) sets nothing off. */
export const OLD_US = 30_000_000;
/** A moment the hub sees this late still fires as if in time; the timer looks at the wall clock at least this often. */
export const GRACE_US = 60_000_000;
const MAX_WAIT_MS = 60_000;
/** Moments looked at one by one after a time off (a Preon's of a month). */
const CATCH_UP_MAX = 5000;
/** After its start a hub waits this long for its boards to come back before it says that one is gone. */
export const SETTLE_MS = 90_000;
/** What the hub holds of a board's presence has to differ this long from what was said of it. */
const DOUBT_MS = 45_000;
/** How many flows one firing may go through, one setting off the next. */
export const DEPTH_MAX = 8;
/** Set off more often than this in a minute, a flow switches itself off. */
export const STORM = 300;
/** Firings that wait for their turn (busy: wait). */
const QUEUE_MAX = 16;
const COMMAND_TIMEOUT_MS = 5000;

export type FiredBy = RunView['by'];

/** A trigger the engine watches: a named one, or one written out in a flow. */
interface Armed {
  key: string;
  spec: TriggerSpec;
  name?: string;
  flow?: string;
  block?: string;
  memory: TriggerMemory;
  schedule?: Schedule;
  /** A value past its limit that has not held long enough yet. */
  hold?: NodeJS.Timeout;
  /** Since when the hub holds something else of the board's presence than the memory (`there`), ms. */
  doubt?: number;
}

interface Active {
  view: RunView;
  /** When its flow was first set, Unix s. */
  made: number;
  startedUs: number;
  abort: AbortController;
  ended: Promise<void>;
}

interface Firing {
  flow: string;
  block: string;
  by: FiredBy;
  values: Values;
  depth: number;
}

export interface FlowEngineOptions {
  clock?: FlowClock;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

export interface Flows extends HubPart {
  deps(): CheckDeps;
  /** Reads the kept triggers and flows again. `renewed`: these begin anew: not spent, looking from now. */
  arm(renewed?: readonly string[]): void;
  memory(key: string): TriggerMemory;
  flowMemory(flow: string): FlowMemory;
  setFlowMemory(flow: string, m: FlowMemory): void;
  /** A schedule's or a time's next firing, Unix µs. */
  due(key: string): number | null;
  /** Fires a named trigger. */
  fire(name: string, by: FiredBy, data: Values, depth?: number): { runs: string[]; skipped: string[] };
  /** Sets a flow off by hand, from one of its trigger blocks. */
  run(flow: string, block: string, data: Values): RunView;
  /** Resolves when a run has ended, or after `ms`. */
  ended(run: string, ms: number): Promise<RunView>;
  running(flow: string): RunView[];
  /** Cancels what a flow runs and what waits. */
  cancel(flow: string): Promise<void>;
}

/** An error's text without the folders of this machine: an event goes to whoever listens (AGENTS.md rule 10). */
export const withoutPaths = (text: string): string => text.replaceAll(paths.home(), '').replaceAll(homedir(), '').replace(/(?<![\w:/.])\/(?:[^\s'"/]+\/)*([^\s'"/]+)/g, '$1');

export const triggerKey = (name: string): string => `trigger/${name}`;
export const blockKey = (flow: string, block: string): string => `block/${flow}/${block}`;

export function createFlows(hub: () => HubContext, opts: FlowEngineOptions = {}): Flows {
  const log = opts.log ?? ((event, fields) => console.error(JSON.stringify({ event, ...fields })));
  let clock: FlowClock | null = opts.clock ?? null;
  let store: FlowStore | null = null;
  let armed = new Map<string, Armed>();
  /** `<device>|<event type>` -> the triggers that wait for it. */
  let onEvent = new Map<string, Armed[]>();
  let onValue = new Map<string, Armed[]>();
  let timer: NodeJS.Timeout | null = null;
  let unsubscribe: (() => void) | null = null;
  let stopped = true;
  const active = new Map<string, Active[]>();
  const queues = new Map<string, Firing[]>();
  const bursts = new Map<string, number[]>();
  const lastStart = new Map<string, number>();
  const waiting = new Map<string, Set<() => void>>();
  /** Flows whose next firing in the queue waits for the time between two starts to pass. */
  const spaced = new Map<string, NodeJS.Timeout>();
  let startedMs = 0;

  const deps = (): CheckDeps => {
    if (!clock || !store) {
      throw new FrError('ENV_MISSING', 'this hub runs without flows');
    }
    return { hub: hub(), clock, store };
  };

  // ---- what is watched ----

  function arm(renewed: readonly string[] = []): void {
    const { store: s, clock: c } = deps();
    const old = armed;
    armed = new Map();
    onEvent = new Map();
    onValue = new Map();
    const add = (key: string, spec: TriggerSpec, more: Pick<Armed, 'name' | 'flow' | 'block'>) => {
      const was = old.get(key);
      const anew = renewed.includes(key);
      if (was && !anew && JSON.stringify(was.spec) === JSON.stringify(spec)) {
        armed.set(key, was);
      } else {
        clearTimeout(was?.hold);
        let memory = s.memory<TriggerMemory>(key, NO_TRIGGER_MEMORY);
        if (anew) {
          memory = { fired: memory.fired, last: memory.last, spent: false };
          s.remember(key, memory);
        }
        const a: Armed = { key, spec, ...more, memory };
        try {
          prepare(a, c);
        } catch (e) {
          log('trigger_not_armed', { trigger: key, message: (e as Error).message }); // its flow says so too (`problem`)
          return;
        }
        armed.set(key, a);
      }
      const a = armed.get(key)!;
      const put = (map: Map<string, Armed[]>, k: string) => map.set(k, [...(map.get(k) ?? []), a]);
      const dot = (ref: string): [string, string] => [idOf(ref.slice(0, ref.indexOf('.'))), ref.slice(ref.indexOf('.') + 1)];
      if (spec.event !== undefined) {
        const [device, type] = dot(spec.event);
        put(onEvent, `${device}|${type.includes('.') ? type : `device.${type}`}`);
      } else if (spec.value !== undefined) {
        const [device, type] = dot(spec.value);
        put(onValue, `${device}|${type}`);
      }
    };
    for (const t of s.triggers()) {
      if (t.on) {
        add(triggerKey(t.name), t.spec, { name: t.name });
      }
    }
    for (const f of s.flows()) {
      for (const [block, b] of Object.entries(f.on ? f.spec.blocks : {})) {
        if (typeof b.trigger === 'object') {
          add(blockKey(f.name, block), b.trigger, { flow: f.name, block });
        }
      }
    }
    for (const [key, a] of old) {
      if (armed.get(key) !== a) {
        clearTimeout(a.hold);
      }
    }
    tick();
  }

  function prepare(a: Armed, c: FlowClock): void {
    const { spec, memory } = a;
    if (spec.schedule !== undefined) {
      a.schedule = c.schedule({ ...spec, schedule: spec.schedule });
    } else if (spec.time !== undefined && memory.due === undefined && !memory.spent) {
      remember(a, { due: c.instant(spec.time) });
    } else if (spec.value !== undefined && memory.past === undefined) {
      const ref = valueRef(hub(), spec.value, true);
      const v = readValue(hub(), ref.device.device_id, ref.instance, ref.member);
      if (typeof v === 'number') {
        remember(a, { past: isPast(spec, v, false) });
      }
    } else if (spec.event !== undefined && comesOrGoes(spec.event) && memory.there === undefined) {
      remember(a, { there: isOnline(hub(), idOf(spec.event.slice(0, spec.event.indexOf('.')))) });
    }
  }

  function remember(a: Armed, change: Partial<TriggerMemory>): void {
    Object.assign(a.memory, change);
    written(a.key, () => store!.remember(a.key, a.memory));
  }

  /** Writes; a disk that takes nothing is logged and stops nothing. */
  function written(what: string, write: () => void): void {
    try {
      write();
    } catch (e) {
      log('flow_not_written', { what, message: (e as Error).message });
    }
  }

  // ---- the clock ----

  /** Fires what is due and waits for the next. */
  function tick(): void {
    if (stopped) {
      return;
    }
    if (timer) {
      clearTimeout(timer);
    }
    const now = clock!.now();
    let next = Infinity;
    try {
      const due: Due[] = [];
      for (const a of armed.values()) {
        try {
          const d = lookAt(a, now);
          if (d) {
            due.push(d);
          }
        } catch (e) {
          log('trigger_failed', { trigger: a.key, message: (e as Error).message }); // looked at again with the next tick
        }
        if (!a.memory.spent && typeof a.memory.due === 'number') {
          next = Math.min(next, a.memory.due > now ? a.memory.due : Infinity);
        }
      }
      due.sort((x, y) => x.us - y.us);
      for (const { a, values } of due) {
        try {
          fired(a, 'itself', values);
        } catch (e) {
          log('trigger_failed', { trigger: a.key, message: (e as Error).message });
        }
      }
      compare();
    } finally {
      clearTimeout(timer ?? undefined); // one of those may have armed again
      timer = setTimeout(guarded('flow.tick', tick), Math.min(MAX_WAIT_MS, Math.max(1, Math.ceil((next - now) / 1000))));
      timer.unref();
    }
  }

  interface Due {
    a: Armed;
    us: number;
    values: Values;
  }
  /** What a trigger of the clock has to fire now, if anything. */
  function lookAt(a: Armed, now: number): Due | null {
    const c = clock!;
    if (a.memory.spent) {
      return null;
    }
    if (a.schedule) {
      const o = passed(a, a.schedule, now);
      return o && { a, us: o.us, values: c.about(a.schedule, o) };
    }
    if (a.spec.time === undefined || typeof a.memory.due !== 'number' || a.memory.due > now) {
      return null;
    }
    const us = a.memory.due;
    if (now - us <= GRACE_US || a.spec.missed === 'once') {
      return { a, us, values: { at: us / 1e6, ...c.words(us) } };
    }
    remember(a, { spent: true, due: null }); // it passed while the hub was off
    log('trigger_missed', { trigger: a.key });
    return null;
  }

  /** The newest of a schedule's moments that has passed and is to fire now, if any; its next one is remembered. */
  function passed(a: Armed, s: Schedule, now: number): Occurrence | null {
    const c = clock!;
    const from = typeof a.memory.due === 'number' ? a.memory.due - 1 : now;
    let o = c.next(s, from);
    let last: Occurrence | null = null;
    // After days off a Preon's schedule has many behind it: only the last counts.
    for (let n = 0; o && o.us <= now; n++) {
      last = o;
      o = c.next(s, n < CATCH_UP_MAX ? o.us : Math.max(o.us, now - GRACE_US));
    }
    if (a.memory.due !== (o?.us ?? null)) {
      remember(a, { due: o?.us ?? null });
    }
    if (last && now - last.us > GRACE_US && a.spec.missed !== 'once') {
      log('trigger_missed', { trigger: a.key });
      return null;
    }
    return last;
  }

  // ---- events and values ----

  function take(e: HubEvent): void {
    if (e.device === undefined || (!onEvent.size && !onValue.size)) {
      return;
    }
    if (e.type === 'device.online' || e.type === 'device.offline') {
      // A board that only moved to another hub of the network has not gone.
      const there = e.type === 'device.online' || e.fields?.at !== undefined || (e.hub === undefined && hub().peers?.holder(e.device) != null);
      if (!there) {
        for (const [key, list] of onValue) {
          if (key.startsWith(`${e.device}|`)) {
            list.forEach(dropHold); // what it would have held is not known any more
          }
        }
      }
      cameOrWent(e.device, there, e.t_hub_us, e.fields);
      return;
    }
    const key = `${e.device}|${e.type}`;
    if (e.part === 'state') {
      const v = e.member === undefined || e.late ? undefined : e.fields?.[e.member];
      if (typeof v === 'number') {
        for (const a of onValue.get(key) ?? []) {
          said(a, v);
        }
      } else if (e.member === 'values' && Array.isArray(v)) {
        // An fr.sensor's: each of its channels is a value of its own.
        const instance = e.type.slice(0, -'.values'.length);
        for (const c of channelsOn(hub(), e.device, instance) ?? []) {
          const list = onValue.get(`${e.device}|${instance}.${c.name}`);
          const now = list && channelValue(hub(), e.device, instance, c.name, v);
          list?.forEach((a) => (typeof now === 'number' ? said(a, now) : dropHold(a)));
        }
      }
      return;
    }
    const list = onEvent.get(key);
    if (!list || nowUs() - e.t_hub_us > OLD_US) {
      return;
    }
    const alias = hub().registry.get(e.device)?.alias ?? e.alias ?? e.device;
    const at = wallUs(e.t_hub_us);
    for (const a of list) {
      if (matchWhere(a.spec.where ?? null, e)) {
        fired(a, 'itself', { device: alias, event: e.member ?? e.type.slice('device.'.length), at: at / 1e6, ...clock!.words(at), ...e.fields });
      }
    }
  }

  const COMING = ['device.online', 'device.offline'] as const;
  /**
   * A board is there or is not. Its triggers fire where that changes from what was last known of it, through a restart
   * too: a session that only recovered, or that begins again because the hub did, is no coming.
   */
  function cameOrWent(device: string, there: boolean, hubUs: number, fields: Values = {}): void {
    const type = there ? COMING[0] : COMING[1];
    for (const t of COMING) {
      for (const a of onEvent.get(`${device}|${t}`) ?? []) {
        delete a.doubt;
        if (a.memory.there === there) {
          continue;
        }
        remember(a, { there });
        if (t === type && nowUs() - hubUs <= OLD_US) {
          const at = wallUs(hubUs);
          fired(a, 'itself', { device: hub().registry.get(device)?.alias ?? device, event: type.slice('device.'.length), at: at / 1e6, ...clock!.words(at), ...fields });
        }
      }
    }
  }

  /**
   * What the hub holds now against what it was told: a board may go while the hub is off, and what a board of another
   * hub does while the way there is broken comes as its state, not as an event.
   */
  function compare(): void {
    const h = hub();
    for (const [key, list] of Date.now() - startedMs >= SETTLE_MS ? onEvent : []) {
      const [device, type] = key.split('|');
      if (type !== COMING[0] && type !== COMING[1]) {
        continue;
      }
      const seen = presenceView(h, device);
      if (seen.presence === 'unknown' && seen.at !== null) {
        continue; // its hub is away: nobody knows
      }
      const there = isOnline(h, device);
      for (const a of list) {
        if (a.memory.there === there) {
          delete a.doubt;
        } else if (Date.now() - (a.doubt ??= Date.now()) >= DOUBT_MS) {
          cameOrWent(device, there, nowUs());
        }
      }
    }
    for (const [key, list] of onValue) {
      const [device, name] = key.split('|');
      const own = h.router.presence(device);
      if (own === 'online' || own === 'suspect') {
        continue; // this hub hears every report of it
      }
      const dot = name.lastIndexOf('.');
      const v = readValue(h, device, name.slice(0, dot), name.slice(dot + 1));
      list.forEach((a) => (typeof v === 'number' ? said(a, v) : dropHold(a)));
    }
  }

  function isPast(t: TriggerSpec, v: number, was: boolean): boolean {
    const back = was ? (t.back ?? 0) : 0;
    return (t.above !== undefined && (was && back > 0 ? v > t.above - back : v > t.above)) || (t.below !== undefined && (was && back > 0 ? v < t.below + back : v < t.below));
  }

  const dropHold = (a: Armed) => {
    clearTimeout(a.hold);
    delete a.hold;
  };

  /** A board said a value: the trigger fires where it goes past the limit, not while it stays there. */
  function said(a: Armed, v: number): void {
    const { spec, memory } = a;
    const past = isPast(spec, v, memory.past === true);
    if (memory.past === undefined) {
      remember(a, { past }); // the first it hears: where it stands
      return;
    }
    if (!past) {
      dropHold(a);
      if (memory.past) {
        remember(a, { past: false });
      }
      return;
    }
    if (memory.past || a.hold) {
      return;
    }
    const go = () => {
      dropHold(a);
      const ref = valueRef(hub(), spec.value!, true);
      const now = readValue(hub(), ref.device.device_id, ref.instance, ref.member);
      if (spec.hold_s && typeof now !== 'number') {
        return; // the board is not there any more: whether it held nobody knows
      }
      const value = typeof now === 'number' ? now : v;
      remember(a, { past: true });
      const at = clock!.now();
      fired(a, 'itself', { device: ref.device.alias, ...readingOf(ref, value), at: at / 1e6, ...clock!.words(at) });
    };
    if (spec.hold_s) {
      a.hold = setTimeout(guarded('flow.hold', go), spec.hold_s * 1000);
      a.hold.unref();
    } else {
      go();
    }
  }

  // ---- firing ----

  function fired(a: Armed, by: FiredBy, values: Values, depth = 0): { runs: string[]; skipped: string[] } {
    if (a.memory.spent) {
      return { runs: [], skipped: [] };
    }
    // Fired by hand a moment is still to come; what fires once has.
    const spent = a.spec.once === true || (a.spec.time !== undefined && by === 'itself');
    remember(a, { fired: a.memory.fired + 1, last: clock!.now(), ...(spent ? { spent: true, due: null } : {}) });
    const targets: { flow: string; block: string }[] = [];
    if (a.flow !== undefined) {
      targets.push({ flow: a.flow, block: a.block! });
    } else {
      for (const f of store!.flows()) {
        const block = f.on ? Object.keys(f.spec.blocks).find((b) => f.spec.blocks[b].trigger === a.name) : undefined;
        if (block !== undefined) {
          targets.push({ flow: f.name, block });
        }
      }
      publish('trigger.fired', { trigger: a.name, by, flows: targets.map((t) => t.flow) });
    }
    const runs: string[] = [];
    const skipped: string[] = [];
    for (const t of targets) {
      try {
        const run = setOff({ ...t, by, values, depth });
        if (run === null) {
          skipped.push(t.flow);
        } else if (run) {
          runs.push(run.view.run);
        }
      } catch (e) {
        log('flow_failed', { flow: t.flow, message: (e as Error).message });
      }
    }
    return { runs, skipped };
  }

  const publish = (type: 'trigger.fired' | 'flow.run', fields: Record<string, unknown>) => hub().events.publish({ type, t_hub_us: nowUs(), fields });
  const flowMemory = (flow: string): FlowMemory => store!.memory<FlowMemory>(`flow/${flow}`, { skipped: 0 });
  const setFlowMemory = (flow: string, m: FlowMemory) => store!.remember(`flow/${flow}`, m);

  /** A flow is set off: it runs, waits (undefined) or skips (null), as it says. */
  function setOff(f: Firing): Active | null | undefined {
    const flow = store!.flow(f.flow);
    if (!flow || !flow.on) {
      return null;
    }
    const skip = () => {
      const m = flowMemory(f.flow);
      setFlowMemory(f.flow, { ...m, skipped: m.skipped + 1 });
      return null;
    };
    const t = Date.now();
    if (gapLeft(flow) > 0) {
      return skip();
    }
    const running = active.get(f.flow) ?? [];
    const busy = flow.spec.busy ?? FLOW_BUSY[0];
    const queue = queues.get(f.flow) ?? [];
    if (running.length && (busy === 'skip' || (busy === 'wait' && queue.length >= QUEUE_MAX))) {
      return skip();
    }
    // Only what makes it run counts as too often: a noisy sensor a flow mostly skips is no circle.
    const burst = [...(bursts.get(f.flow) ?? []).filter((x) => t - x < 60_000), t];
    bursts.set(f.flow, burst);
    if (burst.length > STORM) {
      const off = `it switched itself off: set off more than ${STORM} times in a minute. Look for a circle (what it does sets it off again), or give it min_gap_s`;
      store!.setFlow({ ...flow, on: false });
      setFlowMemory(f.flow, { ...flowMemory(f.flow), off });
      bursts.delete(f.flow);
      queues.delete(f.flow);
      log('flow_storm', { flow: f.flow });
      arm();
      return null;
    }
    if (running.length) {
      // Starting over: the one that runs is cancelled, and only the newest firing comes after it.
      queues.set(f.flow, busy === 'wait' ? [...queue, f] : [f]);
      if (busy === 'restart') {
        running.forEach((r) => r.abort.abort(new FrError('INTERNAL', 'it was set off again and started over')));
      }
      return undefined;
    }
    return begin(flow, f);
  }

  /** What is left of the shortest time between two starts of a flow, ms. */
  const gapLeft = (flow: KeptFlow): number => (flow.spec.min_gap_s ?? 0) * 1000 - (Date.now() - (lastStart.get(flow.name) ?? -Infinity));

  /** Begins the next firing that waited, once the flow does not run and its shortest time between starts has passed. */
  function nextOf(name: string): void {
    clearTimeout(spaced.get(name));
    spaced.delete(name);
    const [next, ...rest] = queues.get(name) ?? [];
    if (!next || stopped || active.get(name)?.length) {
      return;
    }
    const flow = store!.flow(name);
    if (!flow?.on) {
      queues.delete(name);
      return;
    }
    const left = gapLeft(flow);
    if (left > 0) {
      const t = setTimeout(guarded('flow.queue', () => nextOf(name)), left);
      t.unref();
      spaced.set(name, t);
      return;
    }
    queues.set(name, rest);
    begin(flow, next);
  }

  /** Writes a run down and says how it stands. */
  function tell(run: Active): void {
    const { view } = run;
    written(`run ${view.run}`, () => store!.setRun(view, run.startedUs));
    written(`run ${view.run}`, () =>
      publish('flow.run', { flow: view.flow, run: view.run, from: view.from, state: view.state, entries: view.entries, ...(view.error ? { error: withoutPaths(view.error) } : {}) }),
    );
  }

  function begin(flow: KeptFlow, f: Firing): Active {
    lastStart.set(flow.name, Date.now());
    const view: RunView = {
      run: `r_${randomBytes(6).toString('hex')}`,
      flow: flow.name,
      from: f.block,
      by: f.by,
      state: 'running',
      started: new Date().toISOString(),
      ended: null,
      blocks: [],
      entries: [],
    };
    const run: Active = { view, made: flow.made, startedUs: nowUs(), abort: new AbortController(), ended: Promise.resolve() };
    active.set(flow.name, [...(active.get(flow.name) ?? []), run]);
    tell(run);
    // Not in the name of whoever called: a flow is the hub's own, and it goes on when the caller has left.
    run.ended = requestClient.exit(() => requestClientId.exit(() => graph(flow, run, f)))
      .catch((e: unknown) => {
        view.state = 'failed';
        view.error = (e as Error).message;
      })
      .then(() => finish(flow.name, run));
    return run;
  }

  function finish(name: string, run: Active): void {
    const { view } = run;
    view.ended = new Date().toISOString();
    if (view.state === 'running') {
      view.state = run.abort.signal.aborted ? (stopped ? 'interrupted' : 'cancelled') : view.error !== undefined ? 'failed' : 'done';
    }
    if (run.abort.signal.aborted) {
      view.error = (run.abort.signal.reason as Error).message;
    }
    active.set(name, (active.get(name) ?? []).filter((r) => r !== run));
    tell(run);
    waiting.get(view.run)?.forEach((fn) => fn());
    waiting.delete(view.run);
    try {
      nextOf(name);
    } catch (e) {
      log('flow_failed', { flow: name, message: (e as Error).message }); // the rest of the queue goes with its next run
    }
  }

  // ---- a run ----

  /** Runs the graph from one trigger: a block runs once, when an output it follows comes (with `join: all`, all of them). */
  async function graph(flow: KeptFlow, run: Active, f: Firing): Promise<void> {
    const { blocks } = flow.spec;
    const { view, abort } = run;
    const values: Record<string, unknown> = { [f.block]: f.values };
    const came = new Set<string>();
    const started = new Set<string>([f.block]);
    const pending = new Set<Promise<void>>();

    const reach = (block: string, out: string): boolean => {
      came.add(`${block}.${out}`);
      let used = false;
      for (const [name, b] of Object.entries(blocks)) {
        const after = outputsAfter(blocks, b);
        if (!after.some((a) => a.block === block && a.out === out)) {
          continue;
        }
        used = true;
        if (started.has(name) || abort.signal.aborted || (b.join === 'all' && !after.every((a) => came.has(`${a.block}.${a.out}`)))) {
          continue;
        }
        started.add(name);
        const p = one(name, b).finally(() => pending.delete(p));
        pending.add(p);
      }
      return used;
    };

    const one = async (name: string, b: FlowBlock): Promise<void> => {
      const t0 = performance.now();
      let out: string;
      let given: Values = {};
      let error: string | undefined;
      try {
        ({ out, values: given } = await act(name, b, run, values, f.depth));
      } catch (e) {
        out = 'failed';
        error = (e as Error).message;
        given = { error };
      }
      values[name] = given;
      view.blocks.push({ block: name, kind: kindOf(b), out: abort.signal.aborted && error !== undefined ? null : out, ms: Math.round(performance.now() - t0), ...(error !== undefined ? { error } : {}), ...(Object.keys(given).length && error === undefined ? { values: given } : {}) });
      if (typeof given.entry === 'string') {
        view.entries.push(given.entry);
      }
      written(`run ${view.run}`, () => store!.setRun(view, run.startedUs));
      if (abort.signal.aborted) {
        return;
      }
      const used = reach(name, out);
      if (error !== undefined && !used) {
        view.error ??= `${name}: ${error}`; // nobody in the flow deals with it: the run has failed
      }
    };

    view.blocks.push({ block: f.block, kind: 'trigger', out: 'fired', ms: null, ...(Object.keys(f.values).length ? { values: f.values } : {}) });
    reach(f.block, 'fired');
    while (pending.size) {
      await Promise.all([...pending]);
    }
  }

  async function act(name: string, b: FlowBlock, run: Active, values: Values, depth: number): Promise<{ out: string; values: Values }> {
    const h = hub();
    const c = clock!;
    const { signal } = run.abort;
    const source = { flow: run.view.flow, run: run.view.run };
    const kind = kindOf(b);
    switch (kind) {
      case 'if': {
        const a = ask(h, c, b.if!);
        return { out: a.yes ? 'yes' : 'no', values: { says: a.says } };
      }
      case 'capture': {
        const { spec, ...from } = captureOf(b.capture!, `${run.view.flow}/${name}`, run.made);
        const { job, done } = startCapture(h, c, spec, { ...source, ...from }, values);
        const r: CaptureResult = await unless(done, signal, () => void h.jobs.cancel(job.job_id).catch(() => undefined));
        return { out: 'done', values: r };
      }
      case 'command': {
        const ref = commandRef(h, b.command!);
        const o = await unless(commandAnywhere(h, ref.device, ref.instance, ref.member, fillValue(b.args ?? {}, values) as Record<string, unknown>, { ack: 'result', timeoutMs: COMMAND_TIMEOUT_MS }), signal);
        if (o.status !== 'ok' && o.status !== 'sent') {
          throw new FrError('INTERNAL', o.status === 'offline' ? `${ref.device.alias} is offline` : `${ref.device.alias} ${ref.instance}.${ref.member}: ${o.error ?? o.status}`);
        }
        return { out: 'done', values: { ...o.fields, device: ref.device.alias, status: o.status } };
      }
      case 'message': {
        const { to, topic, data } = b.message!;
        const op = findOp('message_send')!;
        const input = { to: to === 'all' ? 'all' : `id:${deviceOf(h, to).device_id}`, topic, ...(data !== undefined ? { data: fillValue(data, values) } : {}) };
        const r = await runOp(h, op, op.input.parse(input) as Record<string, unknown>, { signal, cursor: '' });
        if (!r.ok) {
          throw new FrError(r.error!.code, r.error!.message);
        }
        return { out: 'done', values: {} };
      }
      case 'entry': {
        const e = await writeEntry(h, c, { id: `feed:${run.view.run}.${name}`, look: b.entry!, medium: 'note', time: c.now() / 1e6, source: { ...source, tag: `${run.view.flow}/${name}` }, values });
        return { out: 'done', values: e };
      }
      case 'show': {
        const { on, text, entry, view, page, color, emoji, for_s } = b.show!;
        const op = findOp('screen_show')!;
        const r = await runOp(
          h,
          op,
          op.input.parse({
            device: `id:${deviceOf(h, on).device_id}`,
            ...(text !== undefined ? { what: 'text', value: String(fillValue(text, values)) } : entry !== undefined ? { what: 'entry', value: String(fillValue(entry, values)) } : view !== undefined ? { what: 'view', value: view } : page !== undefined ? { what: 'page', value: page } : { what: 'clock' }),
            ...(color !== undefined ? { color } : {}),
            ...(emoji !== undefined ? { emoji } : {}),
            ...(for_s !== undefined ? { for_s } : {}),
          }) as Record<string, unknown>,
          { signal, cursor: '' },
        );
        if (!r.ok) {
          throw new FrError(r.error!.code, r.error!.message);
        }
        const { alias, what, shown } = r.data as { alias: string; what: string; shown: string };
        return { out: 'done', values: { device: alias, what, shown } };
      }
      case 'wait_s':
        await pause(b.wait_s! * 1000, signal);
        return { out: 'done', values: {} };
      case 'fire': {
        if (depth + 1 > DEPTH_MAX) {
          throw new FrError('INVALID_ARGS', `flows set one another off more than ${DEPTH_MAX} deep: they go in a circle`);
        }
        const { runs, skipped } = fire(b.fire!, 'flow', { flow: run.view.flow }, depth + 1);
        return { out: 'done', values: { runs: runs.length, skipped: skipped.length } };
      }
      default:
        throw new FrError('INTERNAL', `a ${kind} is not run`);
    }
  }

  /** A block's capture: the kept one it names, or the one written out, with the tag its entries are counted by. */
  function captureOf(c: string | CaptureSpec, own: string, made: number): { spec: CaptureSpec; tag: string; since: number; capture?: string } {
    if (typeof c !== 'string') {
      return { spec: c, tag: own, since: made };
    }
    const at = splitCapture(c);
    const id = deviceOf(hub(), at.device).device_id;
    const kept = store!.capture(id, at.name);
    if (!kept) {
      throw new FrError('NOT_FOUND', `the capture ${at.name} is gone`);
    }
    return { spec: kept.spec, tag: `${id}/${at.name}`, capture: at.name, since: kept.made };
  }

  function fire(name: string, by: FiredBy, data: Values, depth = 0): { runs: string[]; skipped: string[] } {
    const kept = deps().store.trigger(name);
    if (!kept) {
      throw new FrError('NOT_FOUND', `there is no trigger ${name}`, { remediation: [{ tool: 'trigger_list', cli: 'fr trigger ls' }] });
    }
    const a = armed.get(triggerKey(name));
    if (!kept.on || !a) {
      throw new FrError('INVALID_ARGS', kept.on ? `the trigger ${name} cannot fire: ${wrong(() => valueOrEvent(kept.spec)) ?? 'it is not watched'}` : `the trigger ${name} is off`, kept.on ? {} : { hint: `fr trigger set ${name} --on` });
    }
    if (a.memory.spent) {
      throw new FrError('INVALID_ARGS', `the trigger ${name} was to fire once, and has`, { hint: 'trigger_set makes it ready again' });
    }
    return fired(a, by, { at: clock!.now() / 1e6, ...clock!.words(clock!.now()), ...data }, depth);
  }
  const valueOrEvent = (t: TriggerSpec) => triggerKind(t) === 'value' && valueRef(hub(), t.value!, true);

  return {
    deps,
    arm,
    memory: (key) => armed.get(key)?.memory ?? deps().store.memory<TriggerMemory>(key, NO_TRIGGER_MEMORY),
    flowMemory: (flow) => (deps(), flowMemory(flow)),
    setFlowMemory: (flow, m) => (deps(), setFlowMemory(flow, m)),
    due: (key) => {
      const a = armed.get(key);
      return a && !a.memory.spent && typeof a.memory.due === 'number' ? a.memory.due : null;
    },
    fire,

    run(name, block, data) {
      const flow = deps().store.flow(name)!;
      if (active.get(name)?.length) {
        throw new FrError('LOCKED', `the flow ${name} is running`, { hint: `fr flow runs ${name}` });
      }
      return begin(flow, { flow: name, block, by: 'call', values: { at: clock!.now() / 1e6, ...clock!.words(clock!.now()), ...data }, depth: 0 }).view;
    },

    async ended(id, ms) {
      const live = [...active.values()].flat().find((r) => r.view.run === id);
      if (live && ms > 0) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ms);
          const list = waiting.get(id) ?? new Set();
          waiting.set(id, list.add(() => (clearTimeout(t), resolve())));
        });
      }
      return live?.view ?? deps().store.run(id)!;
    },
    running: (flow) => (active.get(flow) ?? []).map((r) => r.view),

    async cancel(flow) {
      queues.delete(flow);
      clearTimeout(spaced.get(flow));
      spaced.delete(flow);
      const runs = active.get(flow) ?? [];
      runs.forEach((r) => r.abort.abort(new FrError('INTERNAL', 'cancelled')));
      await Promise.all(runs.map((r) => r.ended));
    },

    async start() {
      clock ??= await loadFlowClock();
      store = new FlowStore(hub().db);
      sweepCaptures();
      const cut = store.interrupt();
      if (cut) {
        log('flow_runs_interrupted', { runs: cut });
      }
      for (const f of store.flows()) {
        const last = store.runs(f.name, 1)[0];
        if (last) {
          lastStart.set(f.name, Date.parse(last.started));
        }
      }
      stopped = false;
      startedMs = Date.now();
      unsubscribe = subscribeFleet(hub().events, guarded('flow.event', take));
      arm();
    },

    async stop() {
      stopped = true;
      unsubscribe?.();
      if (timer) {
        clearTimeout(timer);
      }
      for (const a of armed.values()) {
        dropHold(a);
      }
      spaced.forEach((t) => clearTimeout(t));
      spaced.clear();
      const runs = [...active.values()].flat();
      runs.forEach((r) => r.abort.abort(new FrError('INTERNAL', 'the hub stopped while it ran')));
      await Promise.all(runs.map((r) => r.ended));
    },

    warnings() {
      if (!store || !clock) {
        return [];
      }
      const d = deps();
      return store.flows().flatMap((f) => {
        const why = f.on ? wrong(() => checkFlow(d, f.spec)) : flowMemory(f.name).off;
        return why ? [`flow ${f.name}: ${why}`] : [];
      });
    },
  };
}
