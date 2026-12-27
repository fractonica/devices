// An app as a device of the fleet (design unify-u1-stage3 D5, spec 13 §13.10). A client with the scope `node` gives the
// hub a device id of its own making and gets what a board gets from a flash: an address, an alias and where the node
// port is. The registry's half is device_enroll's (registry/enroll.ts), with the row tagged `app` instead of `new` (the
// pairing code was the owner's consent) and naming the client; the store's half is `clients.node`. One device a client.
//
// A client can never take a board's row: its id must be locally administered (a factory MAC is not), and a provisioned
// row that no client of this hub enrolled is refused unless it is an app another hub of the network enrolled.

import { aliasProblem, ALIAS_MAX, FrError } from '@fractonica/protocol';

import type { Device, HubContext, HubRunOptions } from '../context.ts';
import { advertised } from '../peers/identity.ts';
import { checkDeviceId, enrollOp } from '../registry/enroll.ts';
import { registryOf } from '../registry/hub.ts';
import { checkAlias } from '../registry/names.ts';
import { markAppLeft, provisionOf, TAG_APP } from '../registry/store.ts';
import { nowUs } from '../ring.ts';
import { screensOf } from '../screens/index.ts';
import { widgetsOf } from '../widgets/index.ts';
import { deviceAppsOf } from '../device-apps/index.ts';
import { liveStreams } from '../streams/live.ts';
import type { Client, ClientNode, RecordStore } from './store.ts';
import { ApiError, bad, conflict, isObj, unavailable } from './util.ts';

/** The `node` block of `POST /v1/pair` and the body of `PUT /v1/me/node`. */
export interface NodeBlock {
  /** 12 hex digits, made at random by the app and kept: locally administered (the second hex digit 2, 6, a or e). */
  device_id: string;
  /** What it runs on, e.g. `apple-iphone`. */
  board: string;
  /** Which app it is, e.g. `fractonica`. */
  profile: string;
  /** The name of a device new to the fleet; a known one keeps the alias it has (device_update renames it). */
  alias?: string;
}

/** What the app keeps and starts its node with: what a flash writes into fr_ident, and the node port. */
export interface NodeAnswer extends ClientNode {
  addr: number;
  net: number;
  alias_rev: number;
  /** The lowest boot epoch the node may start with (spec 05 §5.5). */
  epoch_floor: number;
  /** This hub, by mDNS name and by IPv4 address (null when it has none), and its node port. */
  host: string;
  ip: string | null;
  port: number;
}

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

/** The block, checked; `bad_request` says what is wrong with it. */
export function checkNodeBlock(v: unknown): NodeBlock {
  if (!isObj(v)) {
    throw bad('node must be an object: { device_id, board, profile, alias? }');
  }
  let deviceId: string;
  try {
    deviceId = checkDeviceId(typeof v.device_id === 'string' ? v.device_id : '');
  } catch {
    throw bad('node.device_id must be 12 hex digits');
  }
  if (!(parseInt(deviceId.slice(0, 2), 16) & 2)) {
    throw bad('node.device_id must be locally administered (its second hex digit is 2, 6, a or e): an app makes its own id, a factory MAC is a board\'s');
  }
  for (const k of ['board', 'profile'] as const) {
    if (typeof v[k] !== 'string' || !NAME_RE.test(v[k])) {
      throw bad(`node.${k} must be 1 to 48 lower-case letters, digits, ".", "_" and "-"`);
    }
  }
  let alias: string | undefined;
  if (v.alias !== undefined && v.alias !== null) {
    try {
      alias = checkAlias(typeof v.alias === 'string' ? v.alias : '');
    } catch (e) {
      throw bad((e as Error).message);
    }
  }
  return { device_id: deviceId, board: v.board as string, profile: v.profile as string, ...(alias !== undefined ? { alias } : {}) };
}

/** A client's name as an alias nobody has: `Studio iPhone` → `studio-iphone`, then `studio-iphone-2`; `app` when none is left of it. */
export function aliasFrom(name: string, taken: (alias: string) => boolean): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f'\u2019]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, ALIAS_MAX - 5)
    .replace(/-+$/, '');
  const base = slug && aliasProblem(slug) === null ? slug : 'app';
  for (let n = 1; ; n++) {
    const alias = n === 1 ? base : `${base}-${n}`;
    if (!taken(alias)) {
      return alias;
    }
  }
}

/** The registry's refusals as the client port says them. */
function refusal(e: unknown): unknown {
  if (!(e instanceof FrError)) {
    return e;
  }
  switch (e.code) {
    case 'ENV_MISSING':
    case 'NOT_FOUND':
      // No network is stored (or none called `default`): there is no net id to give.
      return unavailable('this hub has no network stored, so it has no address to give a device: its owner sets one first', 60);
    case 'HUB_UNREACHABLE':
    case 'HUB_VERSION_MISMATCH':
    case 'TIMEOUT':
      return unavailable('the hub that hands out this network\'s addresses does not answer now; ask again', 30);
    case 'INVALID_ARGS':
      return e.details?.alias !== undefined ? conflict(e.message, { alias: e.details.alias }) : bad(e.message);
    default:
      return e;
  }
}

export interface AppNodes {
  /** Makes the client the device `block` names, or finds it so already. */
  enrol(client: Client, block: NodeBlock): Promise<NodeAnswer>;
  /** The client is no device any more. False when it was none. */
  release(clientId: string): boolean;
}

export function createAppNodes(hub: () => HubContext, store: RecordStore, run: HubRunOptions, nodePort: () => number): AppNodes {
  /** Enrolments one after another: two at once could take one id, or one alias. */
  let queue: Promise<unknown> = Promise.resolve();

  const answer = (d: Device): NodeAnswer => {
    const at = advertised(run);
    return {
      device_id: d.device_id,
      addr: d.addr!,
      net: d.net!,
      alias: d.alias,
      alias_rev: d.alias_rev,
      epoch_floor: ((d.last_epoch ?? 0) + 1) & 0xffff || 1,
      host: at.host,
      ip: at.addr,
      port: nodePort(),
    };
  };

  /** Why the client may not be this device (409), or nothing. */
  function checkFree(h: HubContext, client: Client, id: string, row: Device | null): void {
    const holder = store.clientOfNode(id);
    if (holder && holder.id !== client.id) {
      throw conflict('another client is this device', { device_id: id });
    }
    if (!row || holder) {
      return;
    }
    const rec = provisionOf(h.db, id);
    // `app` without a record: the row came from another hub of the network, where the same app is paired too.
    const app = rec ? rec.client !== undefined : row.tags.includes(TAG_APP);
    if (row.chip !== null || (row.provisioned && !app)) {
      throw conflict('this id is a device of the fleet that is no app', { device_id: id });
    }
  }

  async function enrolNow(client: Client, block: NodeBlock): Promise<NodeAnswer> {
    const h = hub();
    const reg = registryOf(h);
    const id = block.device_id;
    const row = reg.get(id);
    checkFree(h, client, id, row);
    const before = store.nodeOf(client.id);
    const known = row !== null && (row.provisioned || provisionOf(h.db, id) !== null);
    // A device that is one already, with nothing new said about it, is only answered. That is also the row another hub
    // of the network enrolled: this hub holds a copy, and that hub's client is the one it goes with.
    if (!(row?.provisioned && row.addr !== null && row.board === block.board && row.profile === block.profile)) {
      const taken = (a: string) => {
        const d = reg.byAlias(a);
        return d !== null && d.device_id !== id;
      };
      if (!known && block.alias !== undefined && taken(block.alias)) {
        throw conflict(`alias ${block.alias} is taken`, { alias: block.alias });
      }
      const alias = known ? row.alias : (block.alias ?? aliasFrom(client.name, taken));
      try {
        await enrollOp(h, { device_id: id, alias, board: block.board, profile: block.profile }, { client: client.id });
      } catch (e) {
        throw refusal(e);
      }
    }
    store.setNode(client.id, id);
    const now = store.getClient(client.id);
    if (!now || now.revoked !== undefined || !store.has(now, 'node')) {
      // It lost the right while the registrar was asked.
      release(client.id);
      throw new ApiError('forbidden', 'this client was revoked');
    }
    if (before && before !== id) {
      leave(before, client.id);
    }
    return answer(reg.get(id)!);
  }

  /** Takes the device out of the fleet, when it was this client's enrolment here that put it there. */
  function leave(deviceId: string, clientId: string): void {
    const h = hub();
    const row = registryOf(h).get(deviceId);
    if (!row || provisionOf(h.db, deviceId)?.client !== clientId || !markAppLeft(h.db, deviceId)) {
      return;
    }
    liveStreams(h).cut(deviceId); // nobody sees or hears it from here on, whatever the app does
    h.router?.endSessions?.(deviceId, 'unpaired');
    screensOf(h).forget(deviceId); // what its screen showed goes with it
    widgetsOf(h).forget(deviceId); // nobody answers what it asked
    deviceAppsOf(h).forget(deviceId); // its apps end
    h.events.publish({ type: 'registry.drift', device: deviceId, alias: row.alias, t_hub_us: nowUs(), fields: { removed: true, client: clientId } });
    (h.router as { syncDirectory?(): void } | undefined)?.syncDirectory?.();
  }

  function release(clientId: string): boolean {
    const deviceId = store.nodeOf(clientId);
    if (deviceId === null) {
      return false;
    }
    store.setNode(clientId, null);
    leave(deviceId, clientId);
    return true;
  }

  return {
    enrol(client, block) {
      const turn = queue.then(() => enrolNow(client, block));
      queue = turn.catch(() => undefined);
      return turn;
    },
    release,
  };
}

/** A client's device for the store's client view: the fleet's row, or null when it is none now. */
export function clientNode(hub: HubContext, deviceId: string): ClientNode | null {
  const d = registryOf(hub).get(deviceId);
  return d?.provisioned ? { device_id: d.device_id, alias: d.alias, addr: d.addr } : null;
}
