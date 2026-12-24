// A trigger, a condition, a capture and a flow said in words (design flow-f1 §5): what `fr flow ls`, an agent and a page
// show, so nobody has to read the JSON to know what a flow does. Devices are given by their names now.

import { type CaptureSpec, type Condition, type FlowBlock, type FlowSpec, type MomentName, triggerKind, type TriggerSpec } from '@fractonica/protocol';

import type { FlowClock } from './clock.ts';
import { kindOf, outputsAfter } from './check.ts';

const and = (list: readonly string[], word = 'and'): string => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} ${word} ${list.at(-1)}`);
const nth = (n: number): string => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
/** `desk.battery.mv` as "desk battery.mv". */
const spaced = (ref: string): string => ref.replace('.', ' ');

const limits = (c: { above?: number; below?: number }, verbs: readonly [above: string, below: string], both: string): string =>
  c.above !== undefined && c.below !== undefined ? `${both} ${c.below} to ${c.above}` : c.above !== undefined ? `${verbs[0]} ${c.above}` : `${verbs[1]} ${c.below}`;

export function triggerWords(clock: FlowClock, t: TriggerSpec): string {
  const once = t.once && t.time === undefined ? ', once' : '';
  switch (triggerKind(t)) {
    case 'event': {
      const [device, ...rest] = t.event!.split('.');
      const where = t.where && Object.entries(t.where).map(([k, v]) => `${k} ${String(v)}`);
      return rest.length === 1 ? `when ${device} ${rest[0] === 'online' ? 'comes online' : 'goes offline'}${once}` : `when ${device} says ${rest.join('.')}${where?.length ? ` with ${and(where)}` : ''}${once}`;
    }
    case 'schedule': {
      const at: readonly MomentName[] = t.at ?? ['ascent'];
      const every = t.every && t.every > 1 ? `every ${nth(t.every)} ${clock.periodName(t.schedule!)}` : `each ${clock.periodName(t.schedule!)}`;
      const off = t.offset ? `, ${t.offset.trim()}` : '';
      return `at the ${and(at)} of ${every}${off}${t.missed === 'once' ? ', late when missed' : ''}${once}`;
    }
    case 'time':
      return `once at ${clock.words(clock.instant(t.time!)).stamp}${t.missed === 'once' ? ', late when missed' : ''}`;
    case 'value':
      return `when ${spaced(t.value!)} ${limits(t, ['rises above', 'falls below'], 'leaves')}${t.hold_s ? ` for ${t.hold_s} s` : ''}${once}`;
    default:
      return `when it is called${once}`;
  }
}

export function conditionWords(clock: FlowClock, c: Condition): string {
  if ('device' in c) {
    return `${c.device} is ${c.is}`;
  }
  if ('period' in c) {
    const name = clock.periodName(c.period);
    return [...(c.numbers ? [`it is ${name} ${and(c.numbers.map(String), 'or')}`] : []), ...(c.from ? [`the ${name} is between its ${c.from} and its ${c.to}`] : [])].join(' and ');
  }
  if ('value' in c) {
    const parts = [...(c.above !== undefined ? [`above ${c.above}`] : []), ...(c.below !== undefined ? [`below ${c.below}`] : []), ...(c.equals !== undefined ? [String(c.equals)] : [])];
    return `${spaced(c.value)} is ${and(parts)}`;
  }
  if ('not' in c) {
    return `not (${conditionWords(clock, c.not)})`;
  }
  const [list, word] = 'all' in c ? ([c.all, 'and'] as const) : ([c.any, 'or'] as const);
  return list.map((x) => ('all' in x || 'any' in x ? `(${conditionWords(clock, x)})` : conditionWords(clock, x))).join(` ${word} `);
}

export function captureWords(clock: FlowClock, c: CaptureSpec): string {
  const what =
    c.take === 'photo'
      ? 'a photo'
      : c.take === 'timelapse'
        ? `a timelapse, a picture every ${c.every_s} s for ${c.length_s} s,`
        : c.take === 'video'
          ? `a video of ${c.length_s} s`
          : c.take === 'audio'
            ? `a recording of ${c.length_s} s`
          : c.take === 'value'
            ? `the value of ${c.from}`
            : `a curve of ${c.from} over ${c.over !== undefined ? `the ${clock.periodName(c.over)}` : `the last ${c.length_s} s`}`;
  const more = [...(c.size ? [c.size] : []), ...(c.type && c.type !== c.take ? [`as ${c.type}`] : []), ...(c.keep ? [`the last ${c.keep} kept`] : [])];
  return `${what} from ${c.device}${more.length ? `, ${more.join(', ')}` : ''}`;
}

export function blockWords(clock: FlowClock, b: FlowBlock): string {
  switch (kindOf(b)) {
    case 'trigger':
      return typeof b.trigger === 'string' ? `trigger ${b.trigger}` : triggerWords(clock, b.trigger!);
    case 'if':
      return `if ${conditionWords(clock, b.if!)}`;
    case 'capture':
      return typeof b.capture === 'string' ? `capture ${b.capture}` : captureWords(clock, b.capture!);
    case 'command':
      return `${spaced(b.command!)}${b.args && Object.keys(b.args).length ? ` ${JSON.stringify(b.args)}` : ''}`;
    case 'message':
      return `message ${b.message!.topic} to ${b.message!.to}`;
    case 'entry':
      return `an entry in the Feed${b.entry!.title ? `: ${b.entry!.title}` : ''}`;
    case 'show': {
      const { on, text, emoji, entry, view, page, for_s } = b.show!;
      const what = text !== undefined ? JSON.stringify([emoji, text].filter(Boolean).join(' ')) : (entry !== undefined ? `the entry ${entry}` : view !== undefined ? `${view} live` : (page ?? 'the clock'));
      return `show ${what} on ${on}${for_s ? ` for ${for_s} s` : ''}`;
    }
    case 'wait_s':
      return `wait ${b.wait_s} s`;
    default:
      return `fire ${b.fire}`;
  }
}

/** A flow, a line for each block in the order they run: `shot, after there.yes: a photo from cam`. */
export function flowWords(clock: FlowClock, spec: FlowSpec, order: readonly string[]): string[] {
  return order.map((name) => {
    const b = spec.blocks[name];
    const after = outputsAfter(spec.blocks, b).map((a) => (a.out === 'fired' || a.out === 'done' ? a.block : `${a.block}.${a.out}`));
    return `${name}${after.length ? `, after ${and(after, b.join === 'all' ? 'and' : 'or')}` : ''}: ${blockWords(clock, b)}`;
  });
}
