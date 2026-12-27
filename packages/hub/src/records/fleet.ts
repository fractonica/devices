// The fleet for the hub's clients (design unify-u1-stage3 D2-D5, spec 13 §13.9): the hub's operations over the client
// port (`POST /v1/op/<name>`), the app socket (`GET /v1/app`, fr-app/1 as apps/server.ts serves it on the loopback API),
// a board's live picture or sound (`GET /v1/stream`, served as `/app/stream`; design watch-w1 D1-D2), and a client as a
// device (node.ts). The client port (server.ts) authenticates and calls this; everything here goes
// through the hub's one dispatch point (peers/passing.ts runOp), so boards held by another hub, jobs and cursors work as
// they do for the CLI.
//
// What a client may do is decided here and nowhere else: the op's `lan` (nobody unless the registry says so), and for
// the ops and frames that carry a command or a MSG, the command's own row in protocol lan.ts. On the loopback API none
// of this applies: there the caller is a person or a program on the hub's own machine.

import type { Socket } from 'node:net';
import { performance } from 'node:perf_hooks';

import { errorResult, feedKind, findOp, FrError, type Job, lanCommand, lanCommands, lanTopic, type OpLan, type Result } from '@fractonica/protocol';
import { CATALOG } from '@fractonica/protocol/gen';
import type { WebSocket } from 'ws';
import { z } from 'zod';

import type { SocketGate } from '../apps/socket.ts';
import type { StreamGate } from '../apps/stream.ts';
import { splitEnd } from '../bindings/index.ts';
import type { Device, HubContext, HubRunOptions, Presence } from '../context.ts';
import { mintCursor } from '../events/index.ts';
import { requestClientId } from '../jobs.ts';
import { HANDLERS } from '../ops.ts';
import { netPresence } from '../peers/index.ts';
import { runOp } from '../peers/passing.ts';
import { instanceNamed } from '../router/caps.ts';
import { instancesOf, splitCommand } from '../router/ops.ts';
import { restStats } from '../router/scale.ts';
import { deviceAppsOf } from '../device-apps/index.ts';
import { type AppsRequest, appsRoute } from '../device-apps/routes.ts';
import { screensOf } from '../screens/index.ts';
import { type AppNodes, checkNodeBlock, createAppNodes, type NodeBlock } from './node.ts';
import type { Client, RecordStore } from './store.ts';
import { bad, forbidden, notFound } from './util.ts';
import { createWebNodes, type NodeWho, type Refusal, type WebNodes } from './web-node.ts';

/** The ops that name a job: a client without `admin` reaches the jobs its own calls started. */
const JOB_OPS: ReadonlySet<string> = new Set(['job_get', 'job_wait', 'job_logs', 'job_cancel', 'job_finish']);
/** What a client of the LAN may watch live. Radio measurements (fr.csi) stay with the hub's own machine. */
const LIVE_CAPS: ReadonlySet<string> = new Set(['fr.camera', 'fr.audio_in']);
/** Jobs remembered as a client's own (the ones another hub runs: this hub's say it themselves, Job.client). */
const JOBS_KEPT = 1000;

export interface Fleet extends AppNodes {
  /** The `node` block of a request, checked before anything is changed. */
  block(v: unknown): NodeBlock;
  /**
   * One op for a client. The answer is the op's Result envelope, a refusal of the op itself included; what the client
   * may not do at all is an ApiError: 404 for no such op, 403 for one the LAN may not call or a scope it lacks.
   */
  op(client: Client, name: string, body: unknown, o: { at?: string; signal: AbortSignal }): Promise<Result>;
  /** One app socket, upgraded already: its hello carries the client's token. */
  socket(ws: WebSocket, raw: Socket): void;
  /** One live stream of a camera or a microphone, upgraded already: its hello carries the client's token. */
  stream(ws: WebSocket, raw: Socket): void;
  /** A page that is a device: its hub link, the streams it sends, what it plays and shows (web-node.ts). */
  web: WebNodes;
  /** What a page asks of the apps that run on it (device-apps/routes.ts). */
  apps(client: Client, q: Omit<AppsRequest, 'command'>): Promise<void>;
  /** The device a client is, when it may be one; 403 otherwise. */
  nodeOf(client: Client): string;
  /** App sockets, live streams and pages' links of clients open now. */
  sockets(): number;
  /** Ends every app socket and live stream (1001: the client connects again). */
  close(): void;
}

export function createFleet(hub: () => HubContext, store: RecordStore, run: HubRunOptions, nodePort: () => number): Fleet {
  const nodes = createAppNodes(hub, store, run, nodePort);
  const open = new Map<{ close(code: number, reason: string): void }, { client: string | null }>();
  const jobs = new Map<string, string>();

  // ---- what a client may send a board ----

  const need = (client: Client, scope: OpLan | null, what: string): void => {
    if (scope === null) {
      throw forbidden(`${what} is not open to clients on the LAN`);
    }
    store.need(client, 'devices');
    if (scope === 'admin') {
      store.need(client, 'admin');
    }
  };

  /** Every device a selector could name, whatever their presence is by the time the op picks them. */
  function candidates(h: HubContext, selector: string): Device[] {
    const found = new Map<string, Device>();
    const presences: ((id: string) => Presence)[] = [netPresence(h), () => 'online', () => 'offline'];
    for (const p of presences) {
      try {
        for (const d of h.registry.resolve(selector, p)) {
          found.set(d.device_id, d);
        }
      } catch {
        // the op itself says what is wrong with the selector
      }
    }
    return [...found.values()];
  }

  /** The capability of a device's instance as this hub knows its firmware, or null. */
  const capOf = (h: HubContext, dev: Device, instance: string): string | null => instanceNamed(instancesOf(h, dev), instance)?.cap ?? null;

  function checkCommand(client: Client, devices: readonly Device[], instance: string, command: string): void {
    const h = hub();
    for (const dev of devices) {
      need(client, lanCommand(capOf(h, dev, instance), command, CATALOG.capabilities), `command ${instance}.${command}`);
    }
  }

  function checkTopic(topic: string): void {
    if (!lanTopic(topic)) {
      throw forbidden(`MSG topic ${JSON.stringify(topic)} is the hub's own`);
    }
  }

  /** The ops that carry a command or a MSG: what they carry is checked as the op reads it. */
  function checkInput(client: Client, name: string, input: Record<string, unknown>, at: string | undefined): void {
    const text = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '');
    if (name === 'capture_take') {
      // Its entry is the client's own record: refused now, not after it has filmed for ten minutes.
      store.needWrite(client, feedKind(text('type') || text('take')));
      if (at !== undefined) {
        throw forbidden('capture_take is asked of the hub this client belongs to, for a board of any hub: the entry goes there');
      }
      return;
    }
    if (name === 'message_send') {
      checkTopic(text('topic'));
      return;
    }
    let to: { selector: string; instance: string; command: string } | null = null;
    try {
      if (name === 'command_send') {
        to = { selector: text('selector'), ...splitCommand(input.instance as string | undefined, text('command')) };
      } else if (name === 'binding_set') {
        const end = splitEnd(text('to').trim(), 'to');
        if (end.rest.kind === 'msg') {
          checkTopic(end.rest.topic);
        } else {
          to = { selector: end.device, instance: end.rest.instance, command: end.rest.member };
        }
      }
    } catch (e) {
      if (!(e instanceof FrError)) {
        throw e;
      }
      return; // not a command at all: the op says why
    }
    if (to) {
      checkCommand(client, candidates(hub(), to.selector), to.instance, to.command);
    }
  }

  function checkJob(client: Client, jobId: unknown): void {
    if (store.has(client, 'admin')) {
      return;
    }
    const id = typeof jobId === 'string' ? jobId : '';
    let owner = jobs.get(id);
    if (owner === undefined) {
      try {
        owner = hub().jobs.get(id).client;
      } catch {
        // no job of this hub
      }
    }
    if (owner !== client.id) {
      throw forbidden('a client without the admin scope reaches only the jobs it started', { scope: 'admin' });
    }
  }

  const isJob = (d: unknown): d is Job => typeof d === 'object' && d !== null && typeof (d as Job).job_id === 'string' && typeof (d as Job).status === 'string';

  // ---- operations ----

  async function op(client: Client, name: string, body: unknown, o: { at?: string; signal: AbortSignal }): Promise<Result> {
    const h = hub();
    const def = findOp(name);
    if (!def || !HANDLERS[def.name as keyof typeof HANDLERS]) {
      throw notFound(`unknown op ${name}`);
    }
    need(client, def.lan ?? null, `op ${name}`);
    const cursor = mintCursor(h); // before any side effect, as on the loopback API
    const parsed = def.input.safeParse(body ?? {});
    if (!parsed.success) {
      return errorResult(new FrError('INVALID_ARGS', z.prettifyError(parsed.error), { details: { issues: parsed.error.issues } }), cursor);
    }
    const input = parsed.data as Record<string, unknown>;
    if (JOB_OPS.has(name)) {
      checkJob(client, input.job_id);
    }
    checkInput(client, name, input, o.at);
    const t0 = performance.now();
    try {
      const out = await requestClientId.run(client.id, () => runOp(h, def, input, { client: 'app', ...(o.at ? { at: o.at } : {}), signal: o.signal, cursor }));
      if (out.ok && !JOB_OPS.has(name) && isJob(out.data)) {
        jobs.set(out.data.job_id, client.id);
        if (jobs.size > JOBS_KEPT) {
          jobs.delete(jobs.keys().next().value!);
        }
      }
      return out;
    } catch (e) {
      return errorResult(e, cursor);
    } finally {
      restStats(h).add(def.name, performance.now() - t0);
    }
  }

  // ---- an app that runs on a device ----

  let listening = false;
  async function apps(client: Client, q: Omit<AppsRequest, 'command'>): Promise<void> {
    const h = hub();
    const all = deviceAppsOf(h);
    if (!listening) {
      listening = true;
      all.events.on('change', () => store.events.emit('apps')); // what a held request waits on
    }
    const device = nodeOf(client);
    /**
     * A command of an app for a device, its own or another. The page's right to it is the app's: one whose manifest uses
     * devices, for as long as it runs there (routes.ts), and never more than a client with the scope `devices` has.
     */
    const command = async (input: Record<string, unknown>): Promise<Result> => {
      const text = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '');
      let to: { instance: string; command: string };
      try {
        to = splitCommand(typeof input.instance === 'string' ? input.instance : undefined, text('command'));
      } catch (e) {
        throw e instanceof FrError ? bad(e.message) : e;
      }
      const selector = text('device') || `id:${device}`;
      for (const dev of candidates(h, selector)) {
        if (lanCommand(capOf(h, dev, to.instance), to.command, CATALOG.capabilities) !== 'devices') {
          throw forbidden(`command ${to.instance}.${to.command} is not open to an app on a device`);
        }
      }
      const cursor = mintCursor(h);
      const def = findOp('command_send')!;
      const parsed = def.input.safeParse({ selector, ...to, ...(input.args === undefined ? {} : { args: input.args }) });
      if (!parsed.success) {
        throw bad(z.prettifyError(parsed.error));
      }
      try {
        return await requestClientId.run(client.id, () => runOp(h, def, parsed.data as Record<string, unknown>, { client: 'app', signal: AbortSignal.timeout(30_000), cursor }));
      } catch (e) {
        return errorResult(e, cursor);
      }
    };
    await appsRoute(h, { ...q, command }, device);
  }

  function nodeOf(client: Client): string {
    store.need(client, 'node');
    const device = store.nodeOf(client.id);
    if (device === null) {
      throw forbidden('this client is no device (PUT /v1/me/node)');
    }
    return device;
  }

  // ---- the app socket ----

  function socket(ws: WebSocket, raw: Socket): void {
    const who: { client: string | null } = { client: null };
    /** The client as the store has it now, for what a frame asks. */
    const now = (): Client => store.getClient(who.client ?? '')!;
    const why = (check: () => void): string | null => {
      try {
        check();
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    };
    const gate: SocketGate = {
      refuse(token) {
        const c = store.authenticate(token);
        if (!c) {
          return 'missing or invalid token';
        }
        if (!store.has(c, 'devices')) {
          return 'this client lacks the devices scope';
        }
        who.client = c.id;
        return null;
      },
      command: (dev, instance, command) => why(() => checkCommand(now(), [dev], instance, command)),
      topic: (topic) => why(() => checkTopic(topic)),
      may: () => ({ commands: lanCommands(store.has(now(), 'admin')) }),
      run: (fn) => (who.client ? requestClientId.run(who.client, fn) : fn()),
      gone: () => open.delete(s),
    };
    const s = hub().appServer.attach(ws, raw, gate);
    open.set(s, who);
  }

  // ---- a live stream ----

  function stream(ws: WebSocket, raw: Socket): void {
    const who: { client: string | null } = { client: null };
    /** The device of a client that may only be one (a paired browser, the page inside an app): it watches what its screen was told to show, no more. */
    let screen: string | null = null;
    let stopLooking: (() => void) | null = null;
    /** Whether the screen of `device` shows this instance now, or is about to. */
    const shows = (device: string, of: string, instance: string | undefined): boolean =>
      screensOf(hub()).views(device).some((v) => v.view!.by === 'live' && v.view!.device === of && v.view!.instance === instance);
    const gate: StreamGate = {
      refuse(token) {
        const whole = store.authenticate(token);
        const c = whole ?? store.authenticateScreen(token);
        if (!c) {
          return { code: 4401, reason: 'missing or invalid token' };
        }
        if (!whole || !store.has(c, 'devices')) {
          screen = store.has(c, 'node') ? store.nodeOf(c.id) : null;
          if (screen === null) {
            return { code: 4403, reason: 'this client lacks the devices scope' };
          }
        }
        who.client = c.id;
        return null;
      },
      instance(of, instance) {
        const device = screen;
        if (device === null) {
          return null;
        }
        if (!shows(device, of, instance)) {
          return 'this client watches only what its own screen was told to show';
        }
        // And only for as long as it is.
        stopLooking = screensOf(hub()).onChange((d) => {
          if (d === device && !shows(device, of, instance)) {
            s.close(1000, 'the screen shows something else');
          }
        });
        return null;
      },
      cap: (cap) => (LIVE_CAPS.has(cap) ? null : `${cap} streams are not open to clients on the LAN: cameras and microphones are`),
      run: (fn) => (who.client ? requestClientId.run(who.client, fn) : fn()),
      gone: () => {
        stopLooking?.();
        open.delete(s);
      },
    };
    const s = hub().appServer.attachStream(ws, raw, gate);
    open.set(s, who);
  }

  // ---- a page as a device ----

  /** The device a client is and may be, or why not. */
  function nodeWho(token: string): NodeWho | Refusal {
    const c = store.authenticate(token);
    if (!c) {
      return { code: 4401, reason: 'missing or invalid token' };
    }
    const device = store.has(c, 'node') ? store.nodeOf(c.id) : null;
    return device === null ? { code: 4403, reason: 'this client is no device (PUT /v1/me/node)' } : { client: c.id, device };
  }
  const web = createWebNodes({
    hub,
    run,
    who: nodeWho,
    opened: (sock, who) => open.set(sock, { client: who.client }),
    gone: (sock) => open.delete(sock),
  });

  const end = (clientId: string, code: number, reason: string): void => {
    for (const [s, who] of [...open]) {
      if (who.client === clientId) {
        s.close(code, reason);
      }
    }
  };
  // A revoked client is no device and has no socket from then on (4401: it does not come back). One whose rights changed
  // connects again under the new ones (1001), and is no device any more when `node` is not among them.
  store.events.on('revoked', (id: string) => {
    end(id, 4401, 'this client was revoked');
    nodes.release(id);
  });
  // One that went on from another address (createMove) is a device still; what is open here has a token that is over.
  store.events.on('moved', (id: string) => end(id, 4401, 'this client goes on somewhere else'));
  store.events.on('rights', (id: string) => {
    end(id, 1001, 'the rights of this client changed: connect again');
    const c = store.getClient(id);
    if (c && !store.has(c, 'node')) {
      nodes.release(id);
    }
  });

  return {
    ...nodes,
    enrol: async (client, block) => {
      store.need(client, 'node');
      return nodes.enrol(client, block);
    },
    block: checkNodeBlock,
    op,
    socket,
    stream,
    web,
    apps,
    nodeOf,
    sockets: () => open.size,
    close() {
      for (const s of [...open.keys()]) {
        s.close(1001, 'hub stopping');
      }
    },
  };
}
