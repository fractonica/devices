// What a board of another hub has on it (design flow-f1 D7). A hub learns a board's instances from the firmware it built
// or from the board itself, so of a board that has only ever been on another hub it knows none. That hub does: it is
// asked, and what it said is kept (router/caps.ts), so a flow made here still works when this hub has just started.

import { findOp } from '@fractonica/protocol';

import type { HubContext } from '../context.ts';
import { keepInstances, type PortCap } from '../router/caps.ts';
import { instancesKnownHere } from '../router/ops.ts';
import { runOp } from './passing.ts';

/** A hub that does not answer in this time costs the names of its boards, not the op that asked. */
const ASK_MS = 5000;

/** Asks the other hubs what those boards have that this hub does not know by itself. Never throws. */
export async function learnInstances(hub: HubContext): Promise<void> {
  const op = findOp('capability_list')!;
  const unknown = hub.registry.list().filter((d) => hub.peers?.holder(d.device_id) && !instancesKnownHere(hub, d));
  await Promise.all(
    unknown.map(async (d) => {
      const r = await runOp(hub, op, { device: `id:${d.device_id}` }, { signal: AbortSignal.timeout(ASK_MS), cursor: '' });
      const said = r.ok ? (r.data as { device?: { instances?: PortCap[] } }).device?.instances : undefined;
      if (said?.length) {
        keepInstances(hub.db, d.device_id, said.map(({ name, port, cap, cap_id, traits }) => ({ name, port, cap, cap_id, ...(traits ? { traits } : {}) })));
      }
    }),
  );
}
