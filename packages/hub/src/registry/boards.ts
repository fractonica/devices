// Which devices are boards (design unify-u1-stage3 D6). An app that is a device (records/node.ts) and a program on a
// computer (a Linux node) have no chip this hub builds for: nothing is flashed or offered to them.

import { FrError } from '@fractonica/protocol';

import type { Device, HubContext } from '../context.ts';
import { routerInfo } from '../router/index.ts';
import { provisionOf, TAG_APP } from './store.ts';

/** HELLO `chip` of a node that is no ESP32 (fr_posix kChipLinux). */
const CHIP_NONE = 0xff;

type Hub = Pick<HubContext, 'db'> & Partial<Pick<HubContext, 'router' | 'records'>>;

export interface LeftOut {
  device: string;
  alias: string;
  message: string;
}

/**
 * Why nothing can be flashed or offered to this device, in words; null for a board, and for a row whose chip nothing has
 * said yet. A device with a chip is a board whatever its tags say.
 */
export function noBoard(hub: Hub, d: Device): string | null {
  if (d.chip) {
    return null;
  }
  // The client it is, or what its row says: at another hub of the network only the tag does.
  if (hub.records?.clientOf(d.device_id) || provisionOf(hub.db, d.device_id)?.client !== undefined || d.tags.includes(TAG_APP)) {
    return `${d.alias} is an app, not a board: an app updates through its store`;
  }
  if (routerInfo(hub.router, d.device_id)?.chip_id === CHIP_NONE) {
    return `${d.alias} is a program on a computer, not a board: it is updated there`;
  }
  return null;
}

/** For an op that takes one board: refuses a device that is none. */
export function requireBoard(hub: Hub, d: Device): void {
  const why = noBoard(hub, d);
  if (why) {
    throw new FrError('CAPABILITY_UNSUPPORTED', why);
  }
}

/**
 * For an op over a selector: the boards it names, and what it names besides, which such an op leaves out (a phone in
 * the fleet does not fail an update of `all`). Refuses a selector that names no board at all.
 */
export function boardsOf(hub: Hub, devices: readonly Device[]): { boards: Device[]; leftOut: LeftOut[] } {
  const boards: Device[] = [];
  const leftOut: LeftOut[] = [];
  for (const d of devices) {
    const message = noBoard(hub, d);
    if (message) {
      leftOut.push({ device: d.device_id, alias: d.alias, message });
    } else {
      boards.push(d);
    }
  }
  if (!boards.length && leftOut.length) {
    throw new FrError('CAPABILITY_UNSUPPORTED', leftOut.map((l) => l.message).join('; '));
  }
  return { boards, leftOut };
}
