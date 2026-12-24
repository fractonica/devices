// One `show` of a screen that is a page, and whether it came up. A browser's page answers the command itself, when it can
// show the thing. An app's screen (fr.display trait `lent`, design screen-s1 D2) answers at once, since the page inside it
// is another program: how it went is its event `showed`, by the `ref` the command carried.

import { randomInt } from 'node:crypto';

import type { HubEvent } from '@fractonica/protocol';

import type { Device, HubContext } from '../context.ts';
import { type CommandOutcome, instancesOf, sendCommandTo } from '../router/ops.ts';

/** An app answers within 10 s of having it (spec 13 §13.13). */
const SHOWED_MS = 12_000;

const WHY: Readonly<Record<string, string>> = {
  unsupported: 'it cannot show that',
  busy: 'it is busy',
  failed: 'it could not show it',
  not_found: 'what it was to show is gone',
  invalid_args: 'it does not understand it',
};

export async function sendShow(hub: HubContext, dev: Device, instance: string, args: Record<string, unknown>, timeoutMs: number): Promise<CommandOutcome> {
  const lent = instancesOf(hub, dev)?.find((c) => c.name === instance)?.traits?.lent === true;
  if (!lent) {
    return sendCommandTo(hub, dev, instance, 'show', args, { ack: 'result', timeoutMs });
  }
  const ref = randomInt(1, 0xffffffff);
  let came!: (how: string | null) => void;
  const showed = new Promise<string | null>((r) => (came = r));
  const off = hub.events.subscribe((e: HubEvent) => {
    if (e.device !== dev.device_id) {
      return;
    }
    if (e.type === `${instance}.showed` && e.part === 'event' && e.fields?.ref === ref) {
      came(String(e.fields.how));
    } else if (e.type === 'device.offline') {
      came(null);
    }
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const o = await sendCommandTo(hub, dev, instance, 'show', { ...args, ref }, { ack: 'result', timeoutMs: 5000 });
    if (o.status !== 'ok') {
      return o;
    }
    const how = await Promise.race([showed, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), SHOWED_MS)))]);
    if (how === 'up') {
      return o;
    }
    if (how === null) {
      return { ...o, status: 'offline', error: 'it went offline' };
    }
    if (how === undefined) {
      return { ...o, status: 'timeout', error: 'the app did not say whether it shows it' };
    }
    return { ...o, status: (how in WHY ? how : 'failed') as CommandOutcome['status'], error: WHY[how] ?? how };
  } finally {
    clearTimeout(timer);
    off();
  }
}
