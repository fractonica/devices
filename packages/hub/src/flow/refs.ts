// How a trigger, a capture or a flow names a board and what is on it (design flow-f1 D2-D5), and what the catalog knows
// about it: which events, numbers and commands there are is read from the capability catalog and the board's own
// firmware, so a new capability can be used here without a line of code.
//
// A person writes a board's alias; what is kept is its id (`id:<12 hex>`), so a board that is renamed stays connected.
// `bindSpec` turns names into ids when something is kept and `showSpec` turns them back when it is shown.

import {
  type CaptureSpec,
  channelWords,
  type Condition,
  type FlowBlock,
  type FlowSpec,
  FrError,
  lanCommand,
  QUANTITIES,
  readingUnit,
  readingValue,
  type SensorChannel,
  sensorChannels,
  sensorValue,
  type TriggerSpec,
} from '@fractonica/protocol';
import { CATALOG, type CatalogCapability, type CatalogCommand, type CatalogEvent, type CatalogProperty, MEASURES } from '@fractonica/protocol/gen';

import type { Device, HubContext } from '../context.ts';
import { netPresence } from '../peers/index.ts';
import { instanceNamed, type PortCap } from '../router/caps.ts';
import { routerInfo } from '../router/index.ts';
import { instancesOf } from '../router/ops.ts';

const ID = /^id:([0-9a-f]{12})$/;
/** The capabilities by name (app-facing ones: a test instrument is no part of a flow). */
const CAPS = new Map(CATALOG.capabilities.map((c) => [c.name, c]));
/** Events that are the board coming or going. */
export const LIFECYCLE = ['online', 'offline'] as const;
export const comesOrGoes = (event: string): boolean => (LIFECYCLE as readonly string[]).includes(event.slice(event.indexOf('.') + 1));

const bad = (message: string): FrError => new FrError('INVALID_ARGS', message);

export const capOf = (name: string): CatalogCapability | undefined => CAPS.get(name);
export const isNumberType = (type: string): boolean => /^[ui](8|16|32|64)$|^f(32|64)$/.test(type);
export const measureOf = (cap: string, member: string): string | null => MEASURES[cap]?.[member] ?? null;

/** One board by its alias, `id:…` or any selector that names exactly one; NOT_FOUND and INVALID_ARGS say what is wrong. */
export function deviceOf(hub: HubContext, text: string): Device {
  const id = ID.exec(text.trim())?.[1];
  const known = id !== undefined ? hub.registry.get(id) : null;
  if (known) {
    return known;
  }
  const found = id !== undefined ? [] : hub.registry.resolve(text, netPresence(hub));
  if (!found.length) {
    throw new FrError('NOT_FOUND', id !== undefined ? `the board ${id} is gone from the registry` : `no device matches ${text}`, { remediation: [{ tool: 'device_list', cli: 'fr devices ls' }] });
  }
  if (found.length > 1) {
    throw bad(`${text} names ${found.length} boards (${found.map((d) => d.alias).join(', ')}): give one`);
  }
  return found[0];
}

export const isOnline = (hub: HubContext, deviceId: string): boolean => ['online', 'suspect'].includes(netPresence(hub)(deviceId));

/** `<device>.<rest>` split at its first dot. */
function split(text: string, what: string): { device: string; rest: string } {
  const dot = text.indexOf('.');
  if (dot <= 0 || dot === text.length - 1) {
    throw bad(`${what} ${JSON.stringify(text)}: expected <device>.<instance>.<name>`);
  }
  return { device: text.slice(0, dot), rest: text.slice(dot + 1) };
}

export interface MemberRef {
  device: Device;
  instance: string;
  member: string;
  /** The capability of the instance. */
  cap: CatalogCapability;
}
export interface EventRef extends MemberRef {
  /** The event, or null when it is the board coming or going (`member` online or offline). */
  event: CatalogEvent | null;
  /** The type of the hub event it is. */
  type: string;
}

/** The instance a reference names on a board, with its capability; what is wrong says what there is. */
function instance(hub: HubContext, dev: Device, name: string): { name: string; cap: CatalogCapability; traits: PortCap['traits'] } {
  const all = instancesOf(hub, dev);
  const inst = instanceNamed(all, name);
  const cap = inst && CAPS.get(inst.cap);
  if (!inst || !cap) {
    throw new FrError('NOT_FOUND', all ? `${dev.alias} has no instance ${name} (it has ${all.map((c) => c.name).join(', ') || 'none'})` : `what ${dev.alias} can do is not known: this hub has never seen its firmware`);
  }
  return { name: inst.name, cap, traits: inst.traits };
}

const twoWords = (rest: string, what: string): [string, string] => {
  const parts = rest.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw bad(`${what} ${JSON.stringify(rest)}: expected <instance>.<name>`);
  }
  return [parts[0], parts[1]];
};

const names = (list: readonly { name: string }[]): string => list.map((x) => x.name).join(', ') || 'none';

/** `<device>.<instance>.<event>`, or `<device>.online` and `<device>.offline`. */
export function eventRef(hub: HubContext, text: string): EventRef {
  const { device, rest } = split(text, 'event');
  const dev = deviceOf(hub, device);
  if ((LIFECYCLE as readonly string[]).includes(rest)) {
    return { device: dev, instance: 'node', member: rest, cap: CAPS.get('fr.node')!, event: null, type: `device.${rest}` };
  }
  const [name, member] = twoWords(rest, 'event');
  const inst = instance(hub, dev, name);
  const event = inst.cap.events.find((e) => e.name === member);
  if (!event) {
    throw new FrError('NOT_FOUND', `${dev.alias}'s ${name} (${inst.cap.name}) has no event ${member}: ${names(inst.cap.events)}`);
  }
  return { device: dev, instance: inst.name, member, cap: inst.cap, event, type: `${inst.name}.${member}` };
}

export interface ValueRef extends MemberRef {
  property: CatalogProperty;
  /** It is a channel of an fr.sensor (`air.pressure`), whose numbers are in the unit people read (quantities.ts). */
  channel?: Pick<SensorChannel, 'name' | 'quantity'>;
}

const SENSOR = 'fr.sensor';

/** `<instance>.<property>` of a board, or `<instance>.<channel>` of its fr.sensor; `numeric`: it has to be a number. */
export function valueOn(hub: HubContext, dev: Device, rest: string, numeric: boolean): ValueRef {
  const [name, member] = twoWords(rest, 'value');
  const inst = instance(hub, dev, name);
  if (inst.cap.name === SENSOR && !inst.cap.properties.some((p) => p.name === member)) {
    return channelOn(hub, dev, inst, member);
  }
  const property = inst.cap.properties.find((p) => p.name === member);
  if (!property) {
    throw new FrError('NOT_FOUND', `${dev.alias}'s ${name} (${inst.cap.name}) has no property ${member}: ${names(inst.cap.properties)}`);
  }
  if (numeric && !isNumberType(property.type)) {
    throw bad(`${dev.alias}.${rest} is ${property.type}, not a number`);
  }
  return { device: dev, instance: inst.name, member, cap: inst.cap, property };
}

function channelOn(hub: HubContext, dev: Device, inst: ReturnType<typeof instance>, member: string): ValueRef {
  if (inst.traits?.quiet === true) {
    throw bad(`${dev.alias}'s ${inst.name} says nothing by itself, only when somebody asks (fr sensor read ${dev.alias} ${inst.name}): it is no part of a flow`);
  }
  const all = channelsOn(hub, dev.device_id, inst.name);
  const channel = all?.find((c) => c.name === member);
  if (all && !channel) {
    throw new FrError('NOT_FOUND', `${dev.alias}'s ${inst.name} measures no ${member}: ${names(all)}`);
  }
  // A device says what it measures when it connects. Until then (after a hub's start, say) the name is taken as it is.
  const { unit } = QUANTITIES[channel?.quantity ?? 'number'];
  return { device: dev, instance: inst.name, member, cap: inst.cap, property: { name: member, id: 0, type: 'f64', ...(unit ? { unit } : {}) }, channel: { name: member, quantity: channel?.quantity ?? 'number' } };
}

export function valueRef(hub: HubContext, text: string, numeric: boolean): ValueRef {
  const { device, rest } = split(text, 'value');
  return valueOn(hub, deviceOf(hub, device), rest, numeric);
}

/** Whether a flow may send a command: what a client on the LAN with `devices` may, and nothing that needs more. */
export const mayCommand = (cap: string, command: string): boolean => lanCommand(cap, command, CATALOG.capabilities) === 'devices';

/** `<device>.<instance>.<command>`, one a flow may send. */
export function commandRef(hub: HubContext, text: string): MemberRef & { command: CatalogCommand } {
  const { device, rest } = split(text, 'command');
  const dev = deviceOf(hub, device);
  const [name, member] = twoWords(rest, 'command');
  const inst = instance(hub, dev, name);
  const command = inst.cap.commands.find((c) => c.name === member);
  const open = inst.cap.commands.filter((c) => mayCommand(inst.cap.name, c.name));
  if (!command) {
    throw new FrError('NOT_FOUND', `${dev.alias}'s ${name} (${inst.cap.name}) has no command ${member}: ${names(open)}`);
  }
  if (!mayCommand(inst.cap.name, member)) {
    throw new FrError('INVALID_ARGS', `a flow may not send ${inst.cap.name} ${member}: nothing in a flow erases, restarts or rewires a board, or starts a stream by hand (a capture does that)`);
  }
  return { device: dev, instance: inst.name, member, cap: inst.cap, command };
}

/** `<device>/<capture>`. */
export function splitCapture(text: string): { device: string; name: string } {
  const at = text.lastIndexOf('/');
  return { device: text.slice(0, at), name: text.slice(at + 1) };
}

/** A value as an entry and a flow can say it: as people read it, and `raw` as the catalog has it. */
export const readingOf = (ref: ValueRef, raw: number): Record<string, unknown> => {
  if (ref.channel) {
    const { unit, reads } = QUANTITIES[ref.channel.quantity];
    const value = raw.toFixed(reads);
    return { raw, value, unit, reading: unit ? `${value} ${unit}` : value, measures: wordsOf(ref) };
  }
  return {
    raw,
    value: readingValue(raw, ref.property.unit, true),
    unit: readingUnit(ref.property.unit),
    reading: readingValue(raw, ref.property.unit),
    measures: wordsOf(ref) ?? `${ref.instance}.${ref.member}`,
  };
};

/** What a value is in words, or null when the catalog has none for it. */
export const wordsOf = (ref: ValueRef): string | null => (ref.channel ? channelWords(ref.instance, ref.member) : measureOf(ref.cap.name, ref.member));

/** What the hub holds of a board's properties: its own mirror while the board is here, else what its hub relays. */
export function propertiesOf(hub: HubContext, deviceId: string): Record<string, unknown> | undefined {
  const here = hub.router.presence(deviceId) === 'online' || hub.router.presence(deviceId) === 'suspect' ? routerInfo(hub.router, deviceId)?.properties : undefined;
  return here ?? hub.peers?.events.properties(deviceId) ?? undefined;
}

/** What each value of a board's fr.sensor instance is; null while the board has not said it to this hub. */
export function channelsOn(hub: HubContext, deviceId: string, instanceName: string): SensorChannel[] | null {
  const all = propertiesOf(hub, deviceId);
  return sensorChannels(all?.[`${instanceName}.names`], all?.[`${instanceName}.quantities`]);
}

/** What the hub holds of a board's property (or an fr.sensor's channel) now; null while the board is away or has not said it. */
export function readValue(hub: HubContext, deviceId: string, instanceName: string, member: string): unknown {
  if (!isOnline(hub, deviceId)) {
    return null;
  }
  const all = propertiesOf(hub, deviceId);
  const v = all?.[`${instanceName}.${member}`];
  return v ?? channelValue(hub, deviceId, instanceName, member, all?.[`${instanceName}.values`]);
}

/** One channel out of an fr.sensor's `values`, in the unit people read; null when there is none. */
export function channelValue(hub: HubContext, deviceId: string, instanceName: string, member: string, values: unknown): number | null {
  const c = Array.isArray(values) ? channelsOn(hub, deviceId, instanceName)?.find((x) => x.name === member) : undefined;
  return c ? sensorValue((values as unknown[])[c.index], c.quantity) : null;
}

// ---- names and ids ----

type Swap = (device: string) => string;

const first = (text: string, sep: '.' | '/', f: Swap): string => {
  const at = sep === '.' ? text.indexOf('.') : text.lastIndexOf('/');
  return at < 0 ? text : `${f(text.slice(0, at))}${text.slice(at)}`;
};

export const mapTrigger = (t: TriggerSpec, f: Swap): TriggerSpec => ({
  ...t,
  ...(t.event !== undefined ? { event: first(t.event, '.', f) } : {}),
  ...(t.value !== undefined ? { value: first(t.value, '.', f) } : {}),
});
export const mapCapture = (c: CaptureSpec, f: Swap): CaptureSpec => ({ ...c, device: f(c.device) });

export function mapCondition(c: Condition, f: Swap): Condition {
  if ('device' in c) {
    return { ...c, device: f(c.device) };
  }
  if ('value' in c) {
    return { ...c, value: first(c.value, '.', f) };
  }
  if ('all' in c) {
    return { all: c.all.map((x) => mapCondition(x, f)) };
  }
  if ('any' in c) {
    return { any: c.any.map((x) => mapCondition(x, f)) };
  }
  return 'not' in c ? { not: mapCondition(c.not, f) } : c;
}

export const mapBlock = (b: FlowBlock, f: Swap): FlowBlock => ({
  ...b,
  ...(typeof b.trigger === 'object' ? { trigger: mapTrigger(b.trigger, f) } : {}),
  ...(b.if ? { if: mapCondition(b.if, f) } : {}),
  ...(b.capture !== undefined ? { capture: typeof b.capture === 'string' ? first(b.capture, '/', f) : mapCapture(b.capture, f) } : {}),
  ...(b.command !== undefined ? { command: first(b.command, '.', f) } : {}),
  ...(b.message ? { message: { ...b.message, to: b.message.to === 'all' ? 'all' : f(b.message.to) } } : {}),
  ...(b.show ? { show: { ...b.show, on: f(b.show.on), ...(b.show.view !== undefined ? { view: first(b.show.view, '/', f) } : {}) } } : {}),
});
export const mapFlow = (s: FlowSpec, f: Swap): FlowSpec => ({ ...s, blocks: Object.fromEntries(Object.entries(s.blocks).map(([k, b]) => [k, mapBlock(b, f)])) });

/** A name as it is kept: the board's id. */
export const toId = (hub: HubContext): Swap => (text) => `id:${deviceOf(hub, text).device_id}`;
/** An id as it is shown: the board's name now, or the id of one that is gone. */
export const toAlias = (hub: HubContext): Swap => (text) => hub.registry.get(ID.exec(text)?.[1] ?? '')?.alias ?? text;
export const idOf = (text: string): string => ID.exec(text)?.[1] ?? text;
