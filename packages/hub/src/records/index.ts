// The records part of the hub (design unify-u1 D2-D3, spec 12-13): it opens the record store in FR_HOME/records,
// starts the client port on it and advertises that port as `_fractonica-hub._tcp`. The data plane lives here, apart
// from hub.db: the control plane (devices, jobs, events) never reads these files, and a hub whose store cannot be
// opened or whose client port is taken still runs its devices, with a warning in hub_status.

import { paths } from '@fractonica/host';
import { CLIENT_PORT, FrError, HUB_VERSION } from '@fractonica/protocol';

import type { Advert, AdvertStatus, HubContext, HubPart, HubRunOptions } from '../context.ts';
import { type AdvertOptions, createAdvert } from '../lan/advert.ts';
import { fleetNetId } from '../network.ts';
import { advertised, hubIdentity } from '../peers/identity.ts';
import { type BlobFiles, openBlobs } from './blobs.ts';
import { createFleet, type Fleet } from './fleet.ts';
import { type FxReader, loadFx } from './fx.ts';
import { clientNode } from './node.ts';
import { type ClientPort, startClientPort } from './server.ts';
import { type Client, openStore, type RecordStore, type StoreOptions } from './store.ts';

/** The Bonjour service the client port answers to: what an app browses for (spec 13 §13.1). */
export const CLIENT_ADVERT_SERVICE = '_fractonica-hub._tcp';

/** The client port a hub run as `run` asks for: the one given, else 7424. */
export function clientPortOf(run: Pick<HubRunOptions, 'clientPort'> | undefined): number {
  return run?.clientPort ?? CLIENT_PORT;
}

/** hub_status `records`, and the head of record_status. */
export interface RecordsStatus {
  /** `open` once the store answers; `failed` when it could not be opened (the reason in `error`). */
  state: 'starting' | 'open' | 'failed' | 'stopped';
  error?: string;
  /** The store's folder. */
  dir: string;
  /** The bound client port; null while it is not listening (the reason in `listen_error`). */
  port: number | null;
  listen_error?: string;
  /** The base URL a client is given (pairing links carry it); null while the port is not listening. */
  url: string | null;
  advert: AdvertStatus;
  /** The store's own identity (`h_…`), kept through an import of the journal hub's data. */
  store_id?: string;
  records?: number;
  tombstones?: number;
  /** The newest change number. */
  rev?: number;
  /** The store's current epoch (spec 12 §12.6). */
  epoch?: string;
  /** Clients with a working token. */
  clients?: number;
  blobs?: number;
  blob_bytes?: number;
  worker?: { connected: boolean; model: string; queued: number; parked: number };
}

export interface Records extends HubPart {
  /** The open store; ENV_MISSING while there is none. */
  store(): RecordStore;
  /** The blob files of the open store. */
  blobs(): BlobFiles;
  status(): RecordsStatus;
  /** The base URL clients reach this hub's client port at, or null while it is not listening. */
  url(): string | null;
  /** The client a device is (an app, design unify-u1-stage3 D5), or null; null too while the store is not open. */
  clientOf(deviceId: string): Client | null;
}

export interface RecordsOptions {
  /** Another folder than FR_HOME/records (tests). */
  dir?: string;
  /** Passed to the store (tests: a clock, short leases). */
  store?: Partial<StoreOptions>;
  /** The temporal core's reader, when the caller has one loaded already. */
  fx?: FxReader;
  /** The node links' bound TCP port (main.ts gives the router's; default: the one the hub was asked to bind). */
  nodePort?: () => number;
  advert?: AdvertOptions;
  /** Where the part's own problems go (default: one JSON line on stderr, like the hub's other parts). */
  log?: (event: string, fields: Record<string, unknown>) => void;
}

export function createRecords(hub: () => HubContext, run: HubRunOptions, opts: RecordsOptions = {}): Records {
  const dir = opts.dir ?? paths.records();
  const log = opts.log ?? ((event, fields) => console.error(JSON.stringify({ event, ...fields })));
  let state: RecordsStatus['state'] = 'starting';
  let error: string | undefined;
  let listenError: string | undefined;
  let store: RecordStore | null = null;
  let blobs: BlobFiles | null = null;
  let port: ClientPort | null = null;
  let fleet: Fleet | null = null;
  const nodePort = (): number => opts.nodePort?.() ?? run.nodePort;
  let advert: (Advert & { readonly launches: number }) | null = null;

  const url = (): string | null => {
    if (!port) {
      return null;
    }
    const at = advertised(run);
    return `http://${at.addr ?? at.host}:${port.port}`;
  };

  /** What `GET /v1` says about the device network (spec 13 §13.1): no secret, the same facts a node's HELLO carries. */
  const network = (): Record<string, unknown> => {
    const h = hub();
    const id = hubIdentity(h.db);
    return {
      hub: id.id,
      name: id.name,
      net_id: fleetNetId(h.db),
      // The bound ports (a test hub asks for 0).
      node_port: nodePort(),
      node_http_port: h.ota?.httpPort?.() ?? run.nodeHttpPort,
    };
  };

  async function start(): Promise<void> {
    try {
      const fx = opts.fx ?? (await loadFx());
      store = openStore(dir, {
        fx,
        publicUrl: () => url() ?? `http://localhost:${clientPortOf(run)}`,
        hub: () => ({ name: hubIdentity(hub().db).name, version: HUB_VERSION }),
        network,
        device: (id) => clientNode(hub(), id),
        ...opts.store,
      });
      blobs = openBlobs(dir);
      state = 'open';
    } catch (e) {
      state = 'failed';
      error = (e as Error).message;
      log('records_failed', { message: error });
      return;
    }
    // Without the port too: a client revoked on this machine is no device from then on.
    fleet = createFleet(hub, store, run, nodePort);
    try {
      port = await startClientPort(store, blobs, {
        host: run.nodeHost,
        port: clientPortOf(run),
        fleet,
        onError: (e) => log('client_port_error', { message: (e as Error)?.message ?? String(e) }),
      });
    } catch (e) {
      // The port is another program's: the hub stays up, its own ops still reach the store, no client can.
      listenError = (e as Error).message;
      log('client_port_failed', { message: listenError });
      return;
    }
    const id = hubIdentity(hub().db);
    advert = createAdvert(hub, run, {
      ...opts.advert,
      service: {
        type: CLIENT_ADVERT_SERVICE,
        port: port.port,
        txt: ['path=/v1', `hub=${id.id}`, `name=${id.name}`],
        lost: 'apps cannot find this hub by browsing (give them its address)',
      },
    });
    advert.start();
  }

  async function stop(): Promise<void> {
    advert?.stop();
    advert = null;
    const p = port;
    port = null;
    await p?.close().catch(() => undefined);
    fleet = null;
    const s = store;
    store = null;
    blobs = null;
    try {
      s?.close();
    } catch {
      // closed already
    }
    if (state === 'open') {
      state = 'stopped';
    }
  }

  const need = (): RecordStore => {
    if (!store) {
      throw new FrError('ENV_MISSING', state === 'failed' ? `the record store could not be opened: ${error}` : 'the record store is not open yet', {
        hint: state === 'failed' ? `look at ${dir}, then restart the hub` : 'try again in a moment',
      });
    }
    return store;
  };

  function status(): RecordsStatus {
    const out: RecordsStatus = {
      state,
      ...(error ? { error } : {}),
      dir,
      port: port?.port ?? null,
      ...(listenError ? { listen_error: listenError } : {}),
      url: url(),
      advert: advert?.status() ?? { state: 'off' },
    };
    if (store) {
      const w = store.workerStatus();
      Object.assign(out, { store_id: store.identity().id, ...store.counts(), worker: { connected: w.connected, model: w.model, queued: w.queue.queued, parked: w.queue.parked } });
    }
    return out;
  }

  return {
    start,
    stop,
    store: need,
    blobs: () => {
      need();
      return blobs!;
    },
    status,
    url,
    clientOf: (id) => store?.clientOfNode(id) ?? null,
    warnings: () => [
      ...(state === 'failed' ? [`the record store could not be opened (${error}): records, clients and the client port are unavailable`] : []),
      ...(listenError ? [`the client port ${clientPortOf(run)} could not be bound (${listenError}): no app or worker can reach this hub's records`] : []),
      ...(advert?.warnings?.() ?? []),
    ],
  };
}
