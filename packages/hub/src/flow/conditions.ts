// Asking a condition (design flow-f1 D5). What the hub does not know (the value of a board that is away) is neither yes
// nor no: a condition that hangs on it does not hold, and neither does its opposite. The answer says why.

import type { Condition } from '@fractonica/protocol';

import type { HubContext } from '../context.ts';
import type { FlowClock } from './clock.ts';
import { deviceOf, isOnline, readValue, valueRef } from './refs.ts';

/** null: not known. */
export interface Answer {
  yes: boolean | null;
  says: string;
}

const same = (a: unknown, b: unknown): boolean => a === b || String(a) === String(b);

export function ask(hub: HubContext, clock: FlowClock, c: Condition): Answer {
  if ('device' in c) {
    const dev = deviceOf(hub, c.device);
    const online = isOnline(hub, dev.device_id);
    return { yes: online === (c.is === 'online'), says: `${dev.alias} is ${online ? 'online' : 'offline'}` };
  }
  if ('period' in c) {
    const now = clock.now();
    const yes = clock.within(c, now);
    return { yes, says: `${yes ? 'in' : 'outside'} the asked part of the ${clock.periodName(c.period)}` };
  }
  if ('value' in c) {
    const ref = valueRef(hub, c.value, false);
    const v = readValue(hub, ref.device.device_id, ref.instance, ref.member);
    const name = `${ref.device.alias} ${ref.instance}.${ref.member}`;
    if (v === null || v === undefined) {
      return { yes: null, says: `${name} is not known${isOnline(hub, ref.device.device_id) ? ' yet' : `: ${ref.device.alias} is offline`}` };
    }
    const yes = (c.equals === undefined || same(v, c.equals)) && (c.above === undefined || (typeof v === 'number' && v > c.above)) && (c.below === undefined || (typeof v === 'number' && v < c.below));
    return { yes, says: `${name} is ${String(v)}` };
  }
  if ('not' in c) {
    const a = ask(hub, clock, c.not);
    return { yes: a.yes === null ? null : !a.yes, says: a.says };
  }
  const all = 'all' in c;
  const answers = (all ? c.all : c.any).map((x) => ask(hub, clock, x));
  // One `no` settles all of them, one `yes` settles any of them; else a part that is not known leaves it open.
  const settles = answers.find((a) => a.yes === !all);
  const open = answers.find((a) => a.yes === null);
  const says = settles?.says ?? open?.says ?? answers.map((a) => a.says).join('; ');
  return { yes: settles ? !all : open ? null : all, says };
}
