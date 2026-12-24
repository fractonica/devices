// A trigger, a condition, a capture or a flow held against the boards and the catalog (design flow-f1 §4): every device,
// event, value, command and argument it names must be there, and the graph must end. Asked when one is set, and again
// whenever it is shown, so a board that is gone or got another firmware is said where the flow is, not found out at
// night. An error names the block and what would be right.

import { BLOCK_OUTPUTS, type BlockKind, blockKind, CAP_MEDIA, type CaptureSpec, type Condition, type FlowBlock, type FlowSpec, FrError, triggerKind, type TriggerSpec } from '@fractonica/protocol';
import { TimeError } from '@fractonica/time';
import type { z } from 'zod';

import { audioInstance } from '../audio/common.ts';
import type { HubContext } from '../context.ts';
import { cameraInstance } from '../camera/ops.ts';
import { pageScreen, viewOf } from '../screens/index.ts';
import { encodeArgs } from '../router/ops.ts';
import type { FlowClock } from './clock.ts';
import { OWN_PLACES } from './entry.ts';
import { placesOf, textsOf } from './fill.ts';
import { commandRef, deviceOf, eventRef, idOf, splitCapture, valueOn, valueRef } from './refs.ts';
import type { FlowStore } from './store.ts';

export interface CheckDeps {
  hub: HubContext;
  clock: FlowClock;
  store: FlowStore;
}

const bad = (message: string): FrError => new FrError('INVALID_ARGS', message);

/** A clock's refusal as an op's. */
function clocked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw e instanceof TimeError ? bad(e.message) : e;
  }
}

type Issue = { code?: string; path: PropertyKey[]; message: string; errors?: Issue[][]; issues?: Issue[] };

/** An issue in the words of the form that was meant: of a name or an object, the one whose sort the value is. */
function plain(issue: Issue, at: readonly PropertyKey[] = []): { path: string; message: string }[] {
  const path = [...at, ...issue.path];
  if (issue.code === 'invalid_union' && issue.errors?.length) {
    const meant = issue.errors.find((list) => !list.some((i) => i.code === 'invalid_type' && !i.path.length)) ?? issue.errors.at(-1)!;
    return meant.flatMap((i) => plain(i, path));
  }
  if (issue.code === 'invalid_key' && issue.issues?.length) {
    return issue.issues.flatMap((i) => plain({ ...i, path: [] }, path)); // what a name may be, not only that it may not be this one
  }
  return [{ path: path.map(String).join('.'), message: issue.message }];
}

/** `v` by a schema of flow-spec.ts; what is wrong names its field: `blocks.shot.capture.every_s: …`. */
export function parse<T>(schema: z.ZodType<T>, v: unknown): T {
  const r = schema.safeParse(v);
  if (r.success) {
    return r.data;
  }
  const issues = (r.error.issues as Issue[]).flatMap((i) => plain(i)).slice(0, 8);
  throw new FrError('INVALID_ARGS', issues.map((i) => `${i.path ? `${i.path}: ` : ''}${i.message}`).join('; '), { details: { issues } });
}

export function checkTrigger({ hub, clock }: CheckDeps, t: TriggerSpec): void {
  switch (triggerKind(t)) {
    case 'event': {
      const ref = eventRef(hub, t.event!);
      const fields = ref.event?.fields.map((f) => f.name) ?? [];
      const unknown = Object.keys(t.where ?? {}).find((k) => !fields.includes(k));
      if (unknown !== undefined) {
        throw bad(`where: ${t.event} carries no ${unknown} (${fields.join(', ') || 'it carries nothing'})`);
      }
      return;
    }
    case 'schedule':
      if (clocked(() => clock.next(clock.schedule({ ...t, schedule: t.schedule! }), clock.now())) === null) {
        throw bad('schedule: no moment of it is to come that this clock can tell');
      }
      return;
    case 'time':
      clocked(() => clock.instant(t.time!));
      return;
    case 'value':
      valueRef(hub, t.value!, true);
      return;
    default:
  }
}

export function checkCondition(d: CheckDeps, c: Condition): void {
  if ('device' in c) {
    deviceOf(d.hub, c.device);
  } else if ('period' in c) {
    clocked(() => d.clock.periodName(c.period));
  } else if ('value' in c) {
    valueRef(d.hub, c.value, c.equals === undefined);
  } else if ('not' in c) {
    checkCondition(d, c.not);
  } else {
    for (const x of 'all' in c ? c.all : c.any) {
      checkCondition(d, x);
    }
  }
}

export function checkCapture({ hub, clock }: CheckDeps, c: CaptureSpec): void {
  const dev = deviceOf(hub, c.device);
  if (c.take === 'value' || c.take === 'curve') {
    valueOn(hub, dev, c.from!, true);
    if (c.over !== undefined) {
      clocked(() => clock.periodName(c.over!));
    }
  } else {
    const inst = c.take === 'audio' ? audioInstance(hub, dev, 'fr.audio_in', c.from) : cameraInstance(hub, dev, c.from);
    if (!CAP_MEDIA[inst.cap]?.includes(c.take)) {
      throw bad(`${dev.alias}'s ${inst.name} gives no ${c.take}`);
    }
  }
}

/** The places of a capture that stands by itself: there is no flow whose blocks they could name. */
export function checkOwnPlaces(c: CaptureSpec): void {
  for (const place of [c.title, c.text].flatMap((x) => (x ? placesOf(x) : []))) {
    if (!(OWN_PLACES as readonly string[]).includes(place)) {
      throw bad(`{${place}}: a capture can fill in ${OWN_PLACES.map((p) => `{${p}}`).join(' ')}`);
    }
  }
}

/** A block's `after` with every output named: `press` is `press.fired`. */
export function outputsAfter(blocks: FlowSpec['blocks'], b: FlowBlock): { block: string; out: string }[] {
  return (b.after === undefined ? [] : Array.isArray(b.after) ? b.after : [b.after]).map((text) => {
    const [block, out, more] = text.split('.');
    const from = Object.hasOwn(blocks, block) ? blocks[block] : undefined;
    if (!from || more !== undefined) {
      throw bad(`after ${JSON.stringify(text)}: there is no block ${JSON.stringify(block)}`);
    }
    const outputs = BLOCK_OUTPUTS[blockKind(from)!];
    if (out !== undefined && !outputs.includes(out)) {
      throw bad(`after ${JSON.stringify(text)}: ${block} (${blockKind(from)}) gives ${outputs.join(' or ')}`);
    }
    return { block, out: out ?? outputs[0] };
  });
}

/** The blocks in an order in which each comes after those it follows. A circle is an error that names it. */
export function orderOf(blocks: FlowSpec['blocks']): string[] {
  const order: string[] = [];
  const path: string[] = [];
  const visit = (name: string) => {
    if (order.includes(name)) {
      return;
    }
    if (path.includes(name)) {
      throw bad(`the blocks go in a circle: ${[...path.slice(path.indexOf(name)), name].join(' after ')}`);
    }
    path.push(name);
    for (const { block } of inBlock(name, () => outputsAfter(blocks, blocks[name]))) {
      visit(block);
    }
    path.pop();
    order.push(name);
  };
  Object.keys(blocks).forEach(visit);
  return order;
}

/** Runs a check of one block; what it finds wrong begins with the block's name. */
export function inBlock<T>(name: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof FrError) {
      throw new FrError(e.code, `block ${name}: ${e.message}`, { ...(e.hint ? { hint: e.hint } : {}), ...(e.remediation ? { remediation: e.remediation } : {}) });
    }
    throw e;
  }
}

/** What a trigger gives to the blocks after it, by name; null when only its caller knows. */
function given(d: CheckDeps, t: TriggerSpec): string[] | null {
  const words = ['helion', 'number', 'stamp', 'at'];
  switch (triggerKind(t)) {
    case 'event':
      return ['device', 'event', ...words, ...(eventRef(d.hub, t.event!).event?.fields.map((f) => f.name) ?? [])];
    case 'schedule':
      return ['period', 'moment', ...words];
    case 'time':
      return words;
    case 'value':
      return ['device', 'raw', 'value', 'unit', 'reading', 'measures', ...words];
    default:
      return null;
  }
}

/** What a block gives to those after it, by name; null when that is not known beforehand. */
export function gives(d: CheckDeps, b: FlowBlock): string[] | null {
  const kind = blockKind(b)!;
  if (kind === 'trigger') {
    const t = typeof b.trigger === 'string' ? d.store.trigger(b.trigger)?.spec : b.trigger;
    return t ? given(d, t) : null;
  }
  if (kind === 'command') {
    return ['device', 'status', ...(commandRef(d.hub, b.command!).command.result?.map((f) => f.name) ?? [])];
  }
  if (kind === 'show') {
    return ['device', 'what', 'shown'];
  }
  return kind === 'capture' ? null : kind === 'entry' ? ['entry', 'type'] : kind === 'if' ? ['says'] : [];
}

/** The texts of a block that may have places to fill in, and whether an entry's own words count there. */
function placed(b: FlowBlock): { places: string[]; own: boolean } {
  const entry = b.entry ?? (typeof b.capture === 'object' ? b.capture : undefined);
  const texts = entry ? [entry.title, entry.text].filter((x) => x !== undefined) : [...textsOf(b.args), ...textsOf(b.message?.data), ...textsOf([b.show?.text, b.show?.entry])];
  return { places: texts.flatMap(placesOf), own: entry !== undefined };
}

function checkArgs(hub: HubContext, b: FlowBlock): void {
  const ref = commandRef(hub, b.command!);
  const args = b.args ?? {};
  if (!textsOf(args).some((x) => placesOf(x).length)) {
    encodeArgs(ref.cap.name, ref.member, args);
    return;
  }
  // Values that come with the run: what can be said now is which arguments there are.
  const fields = ref.command.fields;
  const unknown = Object.keys(args).find((k) => !fields.some((f) => f.name === k));
  const missing = fields.find((f) => !f.optional && f.default === undefined && args[f.name] === undefined);
  if (unknown !== undefined || missing) {
    throw bad(`${ref.member} takes ${fields.map((f) => f.name).join(', ') || 'no arguments'}${missing ? `; ${missing.name} is missing` : ''}`);
  }
}

/** One block by itself: what it names is there. */
export function checkBlock(d: CheckDeps, b: FlowBlock): void {
  const kind = blockKind(b)!;
  switch (kind) {
    case 'trigger':
    case 'fire': {
      const name = kind === 'fire' ? b.fire! : typeof b.trigger === 'string' ? b.trigger : undefined;
      if (name === undefined) {
        checkTrigger(d, b.trigger as TriggerSpec);
        return;
      }
      const t = d.store.trigger(name);
      if (!t) {
        throw new FrError('NOT_FOUND', `there is no trigger ${name}`, { remediation: [{ tool: 'trigger_list', cli: 'fr trigger ls' }] });
      }
      checkTrigger(d, t.spec);
      return;
    }
    case 'if':
      checkCondition(d, b.if!);
      return;
    case 'capture': {
      if (typeof b.capture === 'object') {
        checkCapture(d, b.capture);
        return;
      }
      const { device, name } = splitCapture(b.capture!);
      const dev = deviceOf(d.hub, device);
      const kept = d.store.capture(dev.device_id, name);
      if (!kept) {
        const others = d.store.captures().filter((c) => c.device === dev.device_id).map((c) => c.name);
        throw new FrError('NOT_FOUND', `${dev.alias} has no capture ${name} (${others.join(', ') || 'it has none: make one with capture_set'})`);
      }
      checkCapture(d, kept.spec);
      return;
    }
    case 'command':
      checkArgs(d.hub, b);
      return;
    case 'message':
      if (b.message!.to !== 'all') {
        deviceOf(d.hub, b.message!.to);
      }
      return;
    case 'show':
      pageScreen(d.hub, deviceOf(d.hub, b.show!.on));
      if (b.show!.view !== undefined) {
        viewOf(d.hub, b.show!.view);
      }
      return;
    default:
  }
}

/** A whole flow; answers its blocks in the order they can run. */
export function checkFlow(d: CheckDeps, spec: FlowSpec): string[] {
  const { blocks } = spec;
  const order = orderOf(blocks);
  const isTrigger = (name: string) => blockKind(blocks[name]) === 'trigger';
  if (!order.some(isTrigger)) {
    throw bad('a flow begins with a trigger: give one block "trigger" ({"api": true} for one that is only called)');
  }
  const before = new Map<string, Set<string>>();
  for (const name of order) {
    inBlock(name, () => {
      const b = blocks[name];
      checkBlock(d, b);
      const after = outputsAfter(blocks, b);
      before.set(name, new Set(after.flatMap(({ block }) => [block, ...before.get(block)!])));
      if (b.join === 'all' && new Set(after.filter((a) => isTrigger(a.block)).map((a) => a.block)).size > 1) {
        throw bad('join all over two triggers never comes: a run begins with one of them');
      }
      const twice = after.find((a) => after.some((x) => x.block === a.block && x.out !== a.out));
      if (b.join === 'all' && twice) {
        throw bad(`join all over two outputs of ${twice.block} never comes: it gives one`);
      }
      const { places, own } = placed(b);
      for (const place of places) {
        const [from, field] = place.split('.');
        if (own && field === undefined && (OWN_PLACES as readonly string[]).includes(from)) {
          continue;
        }
        if (field === undefined || !before.get(name)!.has(from)) {
          const near = [...before.get(name)!].join(', ');
          throw bad(`{${place}}: ${own ? `${OWN_PLACES.map((p) => `{${p}}`).join(' ')}, or ` : ''}{<block>.<value>} of a block before it (${near || 'there is none'})`);
        }
        const known = gives(d, blocks[from]);
        if (known && !known.includes(field)) {
          throw bad(`{${place}}: ${from} gives ${known.join(', ') || 'nothing'}`);
        }
      }
    });
  }
  return order;
}

/** What a check finds wrong, in words; undefined when it holds. */
export function wrong(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Whether a kept flow uses a capture or a trigger of this name. */
export const usesCapture = (spec: FlowSpec, device: string, name: string): boolean =>
  Object.values(spec.blocks).some((b) => {
    if (typeof b.capture !== 'string') {
      return false;
    }
    const at = splitCapture(b.capture);
    return idOf(at.device) === device && at.name === name;
  });
export const usesTrigger = (spec: FlowSpec, name: string): boolean => Object.values(spec.blocks).some((b) => b.trigger === name || b.fire === name);
export const kindOf = (b: FlowBlock): BlockKind => blockKind(b)!;
