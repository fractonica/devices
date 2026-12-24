// capture_*, trigger_*, flow_* (packages/protocol/src/ops/{flow,watch}.ts), spread into HANDLERS (packages/hub/src/ops.ts): what
// is made is checked against the boards, kept with their ids (refs.ts, store.ts) and handed to the engine; what is shown
// has their names of now, the words of it, and what in it cannot work.

import {
  BLOCK_KINDS,
  BLOCK_OUTPUTS,
  CAP_MEDIA,
  type CaptureSpec,
  CaptureSpecSchema,
  type CaptureView,
  channelWords,
  type FlowBlock,
  type FlowBlocks,
  type FlowOpName,
  type FlowSpec,
  FlowSpecSchema,
  type FlowTest,
  type FlowView,
  FrError,
  MAX_WAIT_S,
  MOMENTS,
  QUANTITIES,
  type RunView,
  triggerKind,
  type TriggerSpec,
  TriggerSpecSchema,
  type TriggerView,
  SOUND_MAX_S,
  VIDEO_MAX_S,
} from '@fractonica/protocol';
import type { CatalogField } from '@fractonica/protocol/gen';

import type { Device, Handler, HubContext, OpInput } from '../context.ts';
import { netPresence } from '../peers/index.ts';
import { requestClientId } from '../jobs.ts';
import { learnInstances } from '../peers/instances.ts';
import { local } from '../records/ops.ts';
import { instancesOf } from '../router/ops.ts';
import { startCapture } from './capture.ts';
import { type CheckDeps, checkCapture, checkFlow, checkOwnPlaces, checkTrigger, inBlock, kindOf, orderOf, outputsAfter, parse, usesCapture, usesTrigger, wrong } from './check.ts';
import { ask } from './conditions.ts';
import { blockKey, type Flows, triggerKey } from './engine.ts';
import { fillText, type Values } from './fill.ts';
import { capOf, channelsOn, commandRef, deviceOf, isNumberType, isOnline, LIFECYCLE, mapBlock, mapCapture, mapFlow, mapTrigger, mayCommand, measureOf, readValue, splitCapture, toAlias, toId } from './refs.ts';
import { type KeptCapture, type KeptFlow, type KeptTrigger, NO_TRIGGER_MEMORY } from './store.ts';
import { needFfmpeg } from './video.ts';
import { blockWords, captureWords, flowWords, triggerWords } from './words.ts';

function part(hub: HubContext): Flows {
  if (!hub.flows) {
    throw new FrError('ENV_MISSING', 'this hub runs without flows');
  }
  return hub.flows;
}

const iso = (us: number | null): string | null => (us === null ? null : new Date(us / 1000).toISOString());
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON given as a value (REST, MCP) or as JSON text (the CLI). */
function object(v: Record<string, unknown> | string | undefined, name: string): Record<string, unknown> | undefined {
  let value: unknown = v;
  if (typeof v === 'string') {
    try {
      value = JSON.parse(v);
    } catch (e) {
      throw new FrError('INVALID_ARGS', `${name} is not JSON: ${(e as Error).message}`);
    }
  }
  if (value !== undefined && !isObject(value)) {
    throw new FrError('INVALID_ARGS', `${name} must be a JSON object`);
  }
  return value;
}

/** An object without its undefined fields. */
const given = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

// ---- views ----

const flowsWith = (d: CheckDeps, uses: (f: KeptFlow) => boolean): string[] => d.store.flows().filter(uses).map((f) => f.name);

const triggerProblem = (d: CheckDeps, t: KeptTrigger) => wrong(() => checkTrigger(d, t.spec));

function triggerView(d: CheckDeps, t: KeptTrigger): TriggerView {
  const engine = part(d.hub);
  const m = engine.memory(triggerKey(t.name));
  const spec = mapTrigger(t.spec, toAlias(d.hub));
  const problem = triggerProblem(d, t);
  return {
    name: t.name,
    kind: triggerKind(t.spec)!,
    spec,
    words: triggerWords(d.clock, spec),
    on: t.on,
    spent: m.spent,
    fired: m.fired,
    last: iso(m.last),
    next: iso(engine.due(triggerKey(t.name))),
    flows: flowsWith(d, (f) => usesTrigger(f.spec, t.name)),
    ...(problem ? { problem } : {}),
  };
}

const captureTag = (c: KeptCapture): string => `${c.device}/${c.name}`;
/** What stands in a capture's way besides its board being away. */
function captureProblem(d: CheckDeps, c: CaptureSpec): string | undefined {
  return wrong(() => {
    checkCapture(d, c);
    if (c.take === 'video' || c.take === 'timelapse') {
      needFfmpeg();
    }
  });
}

async function captureView(d: CheckDeps, c: KeptCapture): Promise<CaptureView> {
  const spec = mapCapture(c.spec, toAlias(d.hub));
  const problem = captureProblem(d, c.spec);
  return {
    capture: `${spec.device}/${c.name}`,
    device: c.device,
    alias: spec.device,
    name: c.name,
    take: spec.take,
    spec,
    words: captureWords(d.clock, spec),
    entries: d.hub.records?.status().state === 'open' ? await local(d.hub, (store, me) => store.tagged(me, `capture:${captureTag(c)}`).count) : 0,
    flows: flowsWith(d, (f) => usesCapture(f.spec, c.device, c.name)),
    ...(problem ? { problem } : {}),
  };
}

function flowView(d: CheckDeps, f: KeptFlow, whole: boolean): FlowView {
  const engine = part(d.hub);
  const spec = mapFlow(f.spec, toAlias(d.hub));
  const memory = engine.flowMemory(f.name);
  const running = engine.running(f.name);
  const due = Object.entries(f.on ? f.spec.blocks : {})
    .map(([name, b]) => (typeof b.trigger === 'string' ? engine.due(triggerKey(b.trigger)) : b.trigger ? engine.due(blockKey(f.name, name)) : null))
    .filter((x) => x !== null);
  const problem = (f.on ? undefined : memory.off) ?? wrong(() => checkFlow(d, f.spec));
  return {
    name: f.name,
    on: f.on,
    busy: f.spec.busy,
    min_gap_s: f.spec.min_gap_s ?? null,
    note: f.spec.note ?? null,
    ...(whole ? { blocks: spec.blocks } : {}),
    words: flowWords(d.clock, spec, orderOf(f.spec.blocks)),
    running: running.length,
    runs: d.store.countRuns(f.name),
    skipped: memory.skipped,
    last: running.at(-1) ?? d.store.runs(f.name, 1)[0] ?? null,
    next: due.length ? iso(Math.min(...due)) : null,
    ...(problem ? { problem } : {}),
  };
}

// ---- finding ----

function theCapture(d: CheckDeps, device: string, name: string): { dev: Device; kept: KeptCapture } {
  const dev = deviceOf(d.hub, device);
  const kept = d.store.capture(dev.device_id, name);
  if (!kept) {
    const has = d.store.captures().filter((c) => c.device === dev.device_id).map((c) => c.name);
    throw new FrError('NOT_FOUND', `${dev.alias} has no capture ${name} (${has.join(', ') || 'none yet'})`, { remediation: [{ tool: 'capture_list', cli: `fr capture ls ${dev.alias}` }] });
  }
  return { dev, kept };
}

function theFlow(d: CheckDeps, name: string): KeptFlow {
  const f = d.store.flow(name);
  if (!f) {
    throw new FrError('NOT_FOUND', `there is no flow ${name}`, { remediation: [{ tool: 'flow_list', cli: 'fr flow ls' }] });
  }
  return f;
}

/** The trigger block to begin with: the one named, else the first. */
function beginning(spec: FlowSpec, from: string | undefined): string {
  const triggers = Object.keys(spec.blocks).filter((b) => kindOf(spec.blocks[b]) === 'trigger');
  if (from !== undefined && !triggers.includes(from)) {
    throw new FrError('INVALID_ARGS', `from ${from}: the flow begins with ${triggers.join(' or ')}`);
  }
  return from ?? triggers[0];
}

function refuseUsed(what: string, flows: string[]): void {
  if (flows.length) {
    throw new FrError('INVALID_ARGS', `${what} is used by ${flows.length === 1 ? 'the flow' : 'the flows'} ${flows.join(', ')}`, { hint: 'change or remove those first' });
  }
}

/** A flow as given, checked and with ids for names. */
function bindFlow(d: CheckDeps, v: Record<string, unknown>): FlowSpec {
  const spec = parse(FlowSpecSchema, v);
  const bound: FlowSpec = { ...spec, blocks: Object.fromEntries(Object.entries(spec.blocks).map(([name, b]) => [name, inBlock(name, () => mapBlock(b, toId(d.hub)))])) };
  checkFlow(d, bound);
  const now = d.clock.now();
  for (const [name, b] of Object.entries(bound.blocks)) {
    if (typeof b.trigger === 'object') {
      inBlock(name, () => refusePast(d, b.trigger as TriggerSpec, now));
    }
  }
  return bound;
}

const hasPassed = (d: CheckDeps, t: string | TriggerSpec | undefined, now: number): boolean => typeof t === 'object' && t.time !== undefined && d.clock.instant(t.time) <= now;

function refusePast(d: CheckDeps, t: TriggerSpec, now: number): void {
  if (hasPassed(d, t, now)) {
    throw new FrError('INVALID_ARGS', `time: ${d.clock.words(d.clock.instant(t.time!)).stamp} has passed`);
  }
}

// ---- a dry run ----

/** What would happen now, block by block. Nothing is sent or taken; conditions are asked. */
function dryRun(d: CheckDeps, spec: FlowSpec, from: string, values: Values): FlowTest {
  const { hub, clock, store } = d;
  const order = checkFlow(d, spec);
  const shown = mapFlow(spec, toAlias(hub)).blocks;
  const came = new Set<string>();
  const known: Record<string, unknown> = { [from]: { at: clock.now() / 1e6, ...clock.words(clock.now()), ...values } };
  const away = (dev: Device) => (isOnline(hub, dev.device_id) ? undefined : `${dev.alias} is offline`);
  const now = (name: string, b: FlowBlock): { out: string; says: string; problem?: string } => {
    const says = blockWords(clock, shown[name]);
    const act = (problem: string | undefined) => ({ out: problem ? 'failed' : 'done', says, ...(problem ? { problem } : {}) });
    switch (kindOf(b)) {
      case 'trigger':
        return { out: 'fired', says };
      case 'if': {
        const a = ask(hub, clock, b.if!);
        return { out: a.yes ? 'yes' : 'no', says: `${says}: ${a.says}` };
      }
      case 'capture': {
        const at = typeof b.capture === 'string' ? splitCapture(b.capture) : undefined;
        const c = at ? store.capture(deviceOf(hub, at.device).device_id, at.name)!.spec : (b.capture as CaptureSpec);
        const dev = deviceOf(hub, c.device);
        const silent = c.take === 'value' && readValue(hub, dev.device_id, ...(c.from!.split('.') as [string, string])) === null ? `${dev.alias} has not said its ${c.from} yet` : undefined;
        return { ...act((c.take === 'curve' ? undefined : away(dev)) ?? silent ?? captureProblem(d, c)), says: at ? `${says}: ${captureWords(clock, mapCapture(c, toAlias(hub)))}` : says };
      }
      case 'command':
        return act(away(commandRef(hub, b.command!).device));
      case 'message':
        return act(b.message!.to === 'all' ? undefined : away(deviceOf(hub, b.message!.to)));
      case 'entry':
        return { out: 'done', says: b.entry!.title ? `an entry in the Feed: ${fillText(b.entry!.title, { ...known, ...clock.words(clock.now()) })}` : says };
      case 'fire': {
        const t = store.trigger(b.fire!)!;
        const spent = part(hub).memory(triggerKey(t.name)).spent;
        return act(!t.on ? `the trigger ${t.name} is off` : spent ? `the trigger ${t.name} is spent` : undefined);
      }
      default:
        return { out: 'done', says };
    }
  };
  const rows = order.map((name) => {
    const b = spec.blocks[name];
    const after = outputsAfter(spec.blocks, b).map((a) => came.has(`${a.block}.${a.out}`));
    const reached = name === from || (kindOf(b) !== 'trigger' && (b.join === 'all' ? after.every(Boolean) : after.some(Boolean)));
    if (!reached) {
      return { block: name, kind: kindOf(b), reached, out: null, says: blockWords(clock, shown[name]) };
    }
    const r = now(name, b);
    came.add(`${name}.${r.out}`);
    return { block: name, kind: kindOf(b), reached, ...r };
  });
  return { from, blocks: rows, ok: rows.every((r) => !('problem' in r)) };
}

// ---- what there is ----

/** The first sentence of a line of the catalog's documentation. */
const brief = (doc: string | undefined): { says?: string } => (doc ? { says: doc.split(/(?<=[.;:])\s/)[0].slice(0, 160) } : {});
const fieldsOf = (fields: readonly CatalogField[]) =>
  fields.map((f) => ({ name: f.name, type: f.type, ...(f.optional || f.default !== undefined ? { optional: true } : {}), ...(f.range ? { range: f.range } : {}), ...(f.unit ? { unit: f.unit } : {}) }));

/** Everything of one board a flow can use, from the catalog and its firmware's instances. */
function boardBlocks(hub: HubContext, dev: Device): FlowBlocks['devices'][number] {
  const out: FlowBlocks['devices'][number] = { device: dev.device_id, alias: dev.alias, online: isOnline(hub, dev.device_id), events: LIFECYCLE.map((event) => ({ event: `${dev.alias}.${event}` })), values: [], captures: [], commands: [] };
  for (const inst of instancesOf(hub, dev) ?? []) {
    const cap = capOf(inst.cap);
    if (!cap) {
      continue;
    }
    const at = `${dev.alias}.${inst.name}`;
    // An fr.sensor's channels are its values; one that is quiet says none by itself.
    for (const c of (cap.name === 'fr.sensor' && inst.traits?.quiet !== true && channelsOn(hub, dev.device_id, inst.name)) || []) {
      const { unit } = QUANTITIES[c.quantity];
      const now = readValue(hub, dev.device_id, inst.name, c.name);
      const from = `${inst.name}.${c.name}`;
      out.values.push({ value: `${at}.${c.name}`, ...(unit ? { unit } : {}), measures: channelWords(inst.name, c.name), ...(now !== null ? { now } : {}) });
      out.captures.push({ take: 'value', from }, { take: 'curve', from });
    }
    for (const e of cap.events) {
      out.events.push({ event: `${at}.${e.name}`, ...brief(e.doc), ...(e.fields.length ? { fields: fieldsOf(e.fields) } : {}) });
    }
    for (const p of cap.properties) {
      const now = readValue(hub, dev.device_id, inst.name, p.name);
      const measures = measureOf(cap.name, p.name);
      if ((!isNumberType(p.type) && p.type !== 'bool' && !p.type.startsWith('str')) || (cap.name === 'fr.sensor' && p.name === 'names')) {
        continue;
      }
      out.values.push({ value: `${at}.${p.name}`, ...(isNumberType(p.type) ? {} : { type: p.type }), ...(p.unit ? { unit: p.unit } : {}), ...(measures ? { measures } : {}), ...(now !== null && now !== undefined ? { now } : {}) });
      if (measures) {
        out.captures.push({ take: 'value', from: `${inst.name}.${p.name}` }, { take: 'curve', from: `${inst.name}.${p.name}` });
      }
    }
    for (const take of CAP_MEDIA[cap.name] ?? []) {
      out.captures.push({ take, from: inst.name });
    }
    for (const c of cap.commands) {
      if (c.visibility !== 'test' && mayCommand(cap.name, c.name)) {
        out.commands.push({ command: `${at}.${c.name}`, ...brief(c.doc), ...(c.fields.length ? { args: fieldsOf(c.fields) } : {}) });
      }
    }
  }
  return out;
}

/** Whole flows, made of boards that are here: what an agent begins from. */
function examples(boards: FlowBlocks['devices']): Record<string, unknown>[] {
  const camera = boards.find((b) => b.captures.some((c) => c.take === 'photo'));
  const click = boards.flatMap((b) => b.events).find((e) => e.event.endsWith('.click'))?.event;
  const measured = boards.flatMap((b) => b.values).find((v) => v.measures);
  const cam = camera?.alias ?? 'cam';
  const beep = boards.flatMap((b) => b.commands).find((c) => /\.(beep|blink)$/.test(c.command))?.command;
  const photo = { device: cam, take: 'photo', emoji: 'random', title: 'Photo at {stamp}' };
  return [
    {
      name: 'photo-on-press',
      blocks: {
        press: { trigger: { event: click ?? 'big-button.button.click' } },
        there: { if: { device: cam, is: 'online' }, after: 'press' },
        shot: { capture: photo, after: 'there.yes' },
        ...(beep ? { bad: { command: beep, args: { count: 3 }, after: ['there.no', 'shot.failed'] } } : {}),
      },
    },
    { name: 'helion-turns', blocks: { turn: { trigger: { schedule: 'Helion', at: ['ascent', 'descent'] } }, shot: { capture: photo, after: 'turn' } } },
    {
      name: 'too-low',
      blocks: {
        low: { trigger: { value: measured?.value ?? 'desk.battery.mv', below: 3500, back: 100, hold_s: 60 } },
        say: { entry: { type: 'alarm', emoji: '🪫', title: '{low.device}: {low.measures} {low.reading}' }, after: 'low' },
      },
    },
  ];
}

// ---- the ops ----

export const FLOW_HANDLERS: Record<FlowOpName | 'capture_take', Handler> = {
  capture_set: async (input: OpInput<'capture_set'>, hub) => {
    const d = part(hub).deps();
    await learnInstances(hub);
    const { name, device, ...rest } = input;
    const dev = deviceOf(hub, device);
    const spec = parse(CaptureSpecSchema, given({ ...rest, device: `id:${dev.device_id}` }));
    checkOwnPlaces(spec);
    checkCapture(d, spec);
    return captureView(d, d.store.setCapture({ device: dev.device_id, name, spec }));
  },

  capture_take: async (input: OpInput<'capture_take'>, hub) => {
    const d = part(hub).deps();
    await learnInstances(hub);
    const { device, wait_s, ...rest } = input;
    const dev = deviceOf(hub, device);
    const until = { video: VIDEO_MAX_S, audio: SOUND_MAX_S }[rest.take as string]; // job_finish ends it
    const spec = parse(CaptureSpecSchema, given({ ...rest, emoji: rest.emoji ?? 'random', length_s: rest.length_s ?? until, device: `id:${dev.device_id}` }));
    checkOwnPlaces(spec);
    checkCapture(d, spec);
    if (spec.take === 'video' || spec.take === 'timelapse') {
      needFfmpeg();
    }
    if (spec.take !== 'curve' && !isOnline(hub, dev.device_id)) {
      throw new FrError('DEVICE_OFFLINE', `${dev.alias} is offline`);
    }
    // An app's own (records/fleet.ts has checked that it may write one): it is told of it and can delete it like any it made.
    const { job } = startCapture(hub, d.clock, spec, {}, {}, requestClientId.getStore());
    return hub.jobs.wait(job.job_id, Math.min(wait_s ?? 0, MAX_WAIT_S));
  },

  capture_list: async (input: OpInput<'capture_list'>, hub) => {
    const d = part(hub).deps();
    const only = input.device === undefined ? null : new Set(hub.registry.resolve(input.device, netPresence(hub)).map((x) => x.device_id));
    const views = await Promise.all(d.store.captures().filter((c) => !only || only.has(c.device)).map((c) => captureView(d, c)));
    return { captures: views.sort((a, b) => a.capture.localeCompare(b.capture)) };
  },

  capture_remove: (input: OpInput<'capture_remove'>, hub) => {
    const d = part(hub).deps();
    const { dev, kept } = theCapture(d, input.device, input.name);
    refuseUsed(`${dev.alias}/${kept.name}`, flowsWith(d, (f) => usesCapture(f.spec, dev.device_id, kept.name)));
    return { removed: d.store.removeCapture(dev.device_id, kept.name) };
  },

  capture_run: (input: OpInput<'capture_run'>, hub) => {
    const d = part(hub).deps();
    const { dev, kept } = theCapture(d, input.device, input.name);
    if (kept.spec.take !== 'curve' && !isOnline(hub, dev.device_id)) {
      throw new FrError('DEVICE_OFFLINE', `${dev.alias} is offline`);
    }
    const { job } = startCapture(hub, d.clock, kept.spec, { tag: captureTag(kept), capture: kept.name, since: kept.made });
    return hub.jobs.wait(job.job_id, Math.min(input.wait_s ?? 0, MAX_WAIT_S));
  },

  trigger_set: async (input: OpInput<'trigger_set'>, hub) => {
    const engine = part(hub);
    const d = engine.deps();
    await learnInstances(hub);
    const { name, turn, ...rest } = input;
    const fields = given(rest);
    const old = d.store.trigger(name);
    let spec: TriggerSpec;
    if (Object.keys(fields).length) {
      spec = parse(TriggerSpecSchema, fields);
      spec = mapTrigger(spec, toId(hub));
      checkTrigger(d, spec);
    } else if (old) {
      spec = old.spec;
    } else {
      throw new FrError('INVALID_ARGS', `there is no trigger ${name} yet: give what sets it off (event, schedule, time, value or api)`);
    }
    const kept: KeptTrigger = { name, on: turn ? turn === 'on' : Object.keys(fields).length > 0 || old!.on, spec };
    if (kept.on) {
      refusePast(d, spec, d.clock.now());
    }
    d.store.setTrigger(kept);
    engine.arm([triggerKey(name)]);
    return triggerView(d, kept);
  },

  trigger_list: (_input: OpInput<'trigger_list'>, hub) => {
    const d = part(hub).deps();
    return { triggers: d.store.triggers().map((t) => triggerView(d, t)) };
  },

  trigger_remove: (input: OpInput<'trigger_remove'>, hub) => {
    const engine = part(hub);
    const d = engine.deps();
    if (!d.store.trigger(input.name)) {
      throw new FrError('NOT_FOUND', `there is no trigger ${input.name}`, { remediation: [{ tool: 'trigger_list', cli: 'fr trigger ls' }] });
    }
    refuseUsed(`the trigger ${input.name}`, flowsWith(d, (f) => usesTrigger(f.spec, input.name)));
    const removed = d.store.removeTrigger(input.name);
    d.store.forget(triggerKey(input.name));
    engine.arm();
    return { removed };
  },

  trigger_fire: (input: OpInput<'trigger_fire'>, hub) => {
    const data = object(input.data, 'data') ?? {};
    return { trigger: input.name, ...part(hub).fire(input.name, 'call', data) };
  },

  flow_set: async (input: OpInput<'flow_set'>, hub) => {
    const engine = part(hub);
    const d = engine.deps();
    await learnInstances(hub);
    const old = d.store.flow(input.name);
    const blocks = object(input.blocks, 'blocks');
    if (!blocks && !old) {
      throw new FrError('INVALID_ARGS', `there is no flow ${input.name} yet: give its blocks`, { remediation: [{ tool: 'flow_blocks', cli: 'fr flow blocks' }] });
    }
    // Given blocks make the flow anew; without them only what is named changes.
    const more = given({ busy: input.busy, min_gap_s: input.min_gap_s, note: input.note });
    const spec = blocks ? bindFlow(d, { ...more, blocks }) : parse(FlowSpecSchema, { ...old!.spec, ...more });
    const kept = d.store.setFlow({ name: input.name, on: input.turn ? input.turn === 'on' : blocks !== undefined || old!.on, spec });
    const { skipped } = engine.flowMemory(kept.name);
    engine.setFlowMemory(kept.name, { skipped: blocks ? 0 : skipped }); // whatever switched it off is over
    const keys = Object.keys(spec.blocks).map((b) => blockKey(kept.name, b));
    d.store.forgetUnder(`block/${kept.name}/`, keys);
    const anew = blocks || input.turn ? keys : [];
    // A moment that passed (it fired then, or the flow was off) does not come back when the flow is switched on.
    const over = blocks ? [] : anew.filter((k, i) => hasPassed(d, Object.values(spec.blocks)[i].trigger, d.clock.now()));
    over.forEach((k) => d.store.remember(k, { ...d.store.memory(k, NO_TRIGGER_MEMORY), spent: true, due: null }));
    engine.arm(anew.filter((k) => !over.includes(k)));
    if (!kept.on) {
      await engine.cancel(kept.name);
    }
    return flowView(d, kept, true);
  },

  flow_list: (input: OpInput<'flow_list'>, hub) => {
    const d = part(hub).deps();
    return { flows: input.name !== undefined ? [flowView(d, theFlow(d, input.name), true)] : d.store.flows().map((f) => flowView(d, f, false)) };
  },

  flow_remove: async (input: OpInput<'flow_remove'>, hub) => {
    const engine = part(hub);
    const d = engine.deps();
    const f = theFlow(d, input.name);
    d.store.setFlow({ ...f, on: false }); // nothing sets it off while it is being cancelled
    await engine.cancel(f.name);
    const removed = d.store.removeFlow(f.name);
    engine.arm();
    return { removed };
  },

  flow_run: (input: OpInput<'flow_run'>, hub): Promise<RunView> => {
    const engine = part(hub);
    const d = engine.deps();
    const f = theFlow(d, input.name);
    checkFlow(d, f.spec);
    const view = engine.run(f.name, beginning(f.spec, input.from), object(input.data, 'data') ?? {});
    return engine.ended(view.run, Math.min(input.wait_s ?? 0, MAX_WAIT_S) * 1000);
  },

  flow_test: async (input: OpInput<'flow_test'>, hub) => {
    const d = part(hub).deps();
    await learnInstances(hub);
    const blocks = object(input.blocks, 'blocks');
    if ((blocks === undefined) === (input.name === undefined)) {
      throw new FrError('INVALID_ARGS', 'give name (a flow that is kept) or blocks (one to try)');
    }
    const spec = blocks ? bindFlow(d, { blocks }) : theFlow(d, input.name!).spec;
    return dryRun(d, spec, beginning(spec, input.from), object(input.data, 'data') ?? {});
  },

  flow_runs: (input: OpInput<'flow_runs'>, hub) => {
    const d = part(hub).deps();
    if (input.name !== undefined) {
      theFlow(d, input.name);
    }
    return { runs: d.store.runs(input.name, input.limit) };
  },

  flow_blocks: async (input: OpInput<'flow_blocks'>, hub): Promise<FlowBlocks> => {
    const d = part(hub).deps();
    await learnInstances(hub);
    const devices = input.device === undefined ? hub.registry.list().filter((x) => x.role !== 'fixture') : hub.registry.resolve(input.device, netPresence(hub));
    if (!devices.length && input.device !== undefined) {
      throw new FrError('NOT_FOUND', `no device matches ${input.device}`, { remediation: [{ tool: 'device_list', cli: 'fr devices ls' }] });
    }
    const boards = devices.map((x) => boardBlocks(hub, x)).sort((a, b) => a.alias.localeCompare(b.alias));
    const alias = toAlias(hub);
    return {
      kinds: BLOCK_KINDS.map((kind) => ({ kind, gives: BLOCK_OUTPUTS[kind] })),
      schedule: { periods: d.clock.periods(), moments: [...MOMENTS] },
      devices: boards,
      triggers: d.store.triggers().map((t) => t.name),
      named_captures: d.store.captures().map((c) => `${alias(`id:${c.device}`)}/${c.name}`),
      examples: examples(boards),
    };
  },
};
