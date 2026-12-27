// The client port (design unify-u1 D3, spec 13 §13.1): `/v1/...` for the hub's clients (apps, scripts, the embedding
// worker), each signed in with its own token. It is API v1 of the journal hub (fractonica/clock `lib/server.js`), route
// for route, without that hub's web pages; `GET /v1` also says which device network this hub is in.
//
// Plain node:http, not the API's Fastify: it binds the LAN interface, streams blobs both ways with Range, holds long
// polls and Server-Sent Events, and shares nothing with the loopback API (7420), which stays unauthenticated and local.
// Every route but `GET /v1` and `POST /v1/pair` needs a token; a client reads and writes only its own record kinds.
// The fleet (design unify-u1-stage3, spec 13 §13.9-13.10): `POST /v1/op/<name>`, the app socket `GET /v1/app`, a live
// stream `GET /v1/stream` (design watch-w1), `/v1/me/node` and a page as a device (`/v1/node…`, design web-device-w1), its apps among it (`/v1/node/apps`, design device-apps-d1), are
// fleet.ts's; this file routes to it. The one thing here that is no API is the page itself, `/device` (page.ts): it
// has to come from the port it then talks to.
//
// The same routes are served over https on a port of their own (`tls`; design web-device-w1 §2, cert.ts): a browser gives
// a page its camera and microphone only there. Plain http stays, for the clients there are and for the page's first visit.

import { once } from 'node:events';
import type { EventEmitter } from 'node:events';
import { createReadStream, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';

import { AT_HEADER } from '@fractonica/protocol';
import { WebSocketServer } from 'ws';

import type { BlobFiles } from './blobs.ts';
import type { Fleet } from './fleet.ts';
import type { DevicePage } from './page.ts';
import { HASH_RE } from './record.ts';
import type { Client, RecordStore } from './store.ts';
import { ApiError, bad, forbidden, isObj, matchesAny, notFound, tooLarge, unauthorized, unavailable } from './util.ts';

/** The headers every answer carries: a browser page on another origin may call the port with its token. */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range, If-None-Match, X-Fr-At',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'ETag, Content-Range, Content-Length, Retry-After',
  'Access-Control-Max-Age': '600',
} as const;

/** Body limits in bytes, by route. */
const SMALL = 64 * 1024;
const QUERY = 1024 * 1024;
/** What somebody answers in a widget, its files apart. */
const ANSWERS = 1024 * 1024;
const RECORD = 8 * 1024 * 1024;
const BATCH = 256 * 1024 * 1024;
const JOB_RESULT = 64 * 1024 * 1024;
/** An op's input, as on the loopback API. */
const OP = 1024 * 1024;

/** The app socket's options: the loopback API's (http.ts WS_OPTIONS). */
const APP_SOCKET = { maxPayload: 16 * 1024, perMessageDeflate: false } as const;
/** A page's own socket for a stream it sends: one block a message, a picture at most. */
const BLOCK_SOCKET = { maxPayload: 1024 * 1024 + 64, perMessageDeflate: false } as const;
const NODE_STREAM_RE = /^\/v1\/node\/stream\/(\d{1,10})$/;
/** How long closing the port waits for the app sockets' close frames. */
const SOCKETS_CLOSE_MS = 500;

export interface ClientPortOptions {
  host: string;
  /** 0 binds any free port (tests). */
  port: number;
  /** Seconds between passes that delete blobs no live record names (3600). */
  blobGcInterval?: number;
  /** The fleet for the port's clients; without it (a store on its own, in tests) the port has no such routes. */
  fleet?: Fleet;
  /** The page that makes a browser a device, at `/device` (page.ts); without it there is none. */
  page?: DevicePage;
  /** The same routes over https too; a port that cannot be bound leaves plain http as it is (`tlsError`). */
  tls?: { port: number; key: string; cert: string };
  /** An error no route expected (the answer is 500 `internal`). */
  onError?: (e: unknown) => void;
}

export interface ClientPortCounters {
  requests: number;
  /** 401 answers: a missing, wrong or revoked token. */
  unauthorized: number;
  /** Open Server-Sent Events streams. */
  streams: number;
  /** Operations called (`POST /v1/op/<name>`). */
  ops: number;
}

export interface ClientPort {
  readonly server: Server;
  /** The bound port. */
  readonly port: number;
  /** The bound https port, or null: none was asked for, or `tlsError` says why not. */
  readonly tlsPort: number | null;
  readonly tlsError: string | null;
  /** Another certificate from the next connection on. */
  useCert(c: { key: string; cert: string }): void;
  readonly counters: ClientPortCounters;
  /** One blob collection pass now (also run on the timer). */
  gc(): void;
  /** Ends the streams and the waits, then the listener. The store stays open: its owner closes it. */
  close(): Promise<void>;
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  const json = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(json);
}

async function readJSON(req: IncomingMessage, limit: number): Promise<unknown> {
  const len = Number(req.headers['content-length'] ?? 0);
  if (len > limit) {
    throw tooLarge(`the body is larger than ${limit} bytes`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) {
      throw tooLarge(`the body is larger than ${limit} bytes`);
    }
    chunks.push(c as Buffer);
  }
  if (!size) {
    return {};
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('the body is not valid JSON');
  }
}

/** Starts the client port over an open store. Rejects when the port cannot be bound. */
export async function startClientPort(store: RecordStore, blobs: BlobFiles, opts: ClientPortOptions): Promise<ClientPort> {
  const counters: ClientPortCounters = { requests: 0, unauthorized: 0, streams: 0, ops: 0 };
  const sse = new Set<{ client: Client; res: ServerResponse }>();
  const fleet = opts.fleet;
  let closing = false;

  /** Waits until `ready()` is true, one of the events fires, the time runs out or the client goes away. */
  async function waitUntil(ready: () => boolean, seconds: number, emitter: EventEmitter, names: string[], req: IncomingMessage): Promise<void> {
    const deadline = Date.now() + seconds * 1000;
    const all = [...names, 'closing'];
    while (!closing && !ready() && Date.now() < deadline && !req.destroyed) {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), deadline - Date.now());
      const onClose = () => ac.abort();
      req.once('close', onClose);
      try {
        await Promise.race(all.map((n) => once(emitter, n, { signal: ac.signal })));
      } catch {
        // the time ran out or the client closed
      } finally {
        clearTimeout(t);
        req.off('close', onClose);
        ac.abort();
      }
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://hub');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (opts.page && (path === '/device' || path.startsWith('/device/')) && (method === 'GET' || method === 'HEAD')) {
      return opts.page.serve(req, res, path);
    }
    if (path !== '/v1' && !path.startsWith('/v1/')) {
      throw notFound(`no route for ${method} ${path}: this port serves /v1`);
    }
    if (closing) {
      throw unavailable('the hub is shutting down', 5);
    }
    if (method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    const p = url.searchParams;
    const query = (k: string): string | undefined => p.get(k) ?? undefined;
    const all = (k: string): string[] => p.getAll(k);
    let seg: string[];
    try {
      // after "v1"
      seg = path.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
    } catch {
      throw bad('the path is not valid percent-encoding');
    }

    if (seg.length === 0 && method === 'GET') {
      return send(res, 200, { ...store.info(), ...(opts.page && fleet ? { screens: true } : {}) });
    }
    if (seg[0] === 'pair' && seg.length === 1 && method === 'POST') {
      const body = await readJSON(req, SMALL);
      const wants = isObj(body) && body.node !== undefined && body.node !== null;
      // A malformed block is refused before the code is used up; from then on the client has its token whatever comes
      // of the device, and asks again with PUT /v1/me/node.
      const block = wants && fleet ? fleet.block((body as { node: unknown }).node) : null;
      const paired = store.redeem(body, req.socket.remoteAddress ?? '?');
      if (!wants) {
        return send(res, 201, paired);
      }
      try {
        if (!block) {
          throw unavailable('this hub has no fleet');
        }
        return send(res, 201, { ...paired, node: await fleet!.enrol(store.getClient(paired.client.id)!, block) });
      } catch (e) {
        if (!(e instanceof ApiError)) {
          opts.onError?.(e);
        }
        const why = e instanceof ApiError ? { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } : { code: 'internal', message: 'the hub failed to make this client a device' };
        return send(res, 201, { ...paired, node: null, node_error: why });
      }
    }
    if ((seg[0] === 'app' || seg[0] === 'stream') && seg.length === 1 && method === 'GET' && fleet) {
      throw bad(`/v1/${seg[0]} is a WebSocket (fr-app/1): connect with an upgrade`);
    }

    if (seg[0] === 'node' && fleet && (method === 'GET' || method === 'HEAD')) {
      if (seg.length === 1 || (seg[1] === 'stream' && seg.length === 3)) {
        throw bad(`/v1/${seg.join('/')} is a WebSocket: connect with an upgrade`);
      }
      // A file a screen shows: the path itself is what the page was told and nobody else.
      if (seg[1] === 'shown' && seg.length === 4) {
        return fleet.web.file(req, res, Number(seg[2]), seg[3]);
      }
      if (seg[1] === 'widget' && seg[3] === 'shown') {
        return fleet.web.widget({ req, res, method, seg: seg.slice(2), query: p, json: () => readJSON(req, SMALL), send: (status, body) => send(res, status, body) }, null);
      }
    }

    // Everything else needs a token. EventSource, <img> and <video> cannot set headers, so those two take ?token=.
    const auth = req.headers.authorization ?? '';
    let token = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
    if (!token && (method === 'GET' || method === 'HEAD') && (seg[0] === 'events' || seg[0] === 'blobs')) {
      token = query('token');
    }
    let client = store.authenticate(token);
    if (!client) {
      // The page inside an app has a key instead of the app's token (spec 13 §13.13): what a screen shows and asks.
      client = store.authenticateScreen(token);
      if (client && !(seg[0] === 'node' && (seg[1] === 'widget' || seg[1] === 'apps' || (seg[1] === 'shown' && method === 'GET')))) {
        throw forbidden('a screen\'s key opens only what that screen shows');
      }
    }
    if (!client) {
      counters.unauthorized += 1;
      throw unauthorized();
    }
    const admin = () => store.need(client, 'admin');
    /**
     * The client as the store has it now. A held request asks again each time it wakes, so it outlives neither a
     * revocation (401 at once) nor a change of its client's scopes or kinds.
     */
    const current = (): Client => {
      const c = store.getClient(client.id);
      if (!c || c.revoked !== undefined) {
        counters.unauthorized += 1;
        throw unauthorized('this client was revoked');
      }
      return c;
    };
    /** What ends a wait early, beside the event waited for. */
    const RIGHTS = ['revoked', 'rights'];

    switch (seg[0]) {
      case 'me':
        if (method === 'GET' && seg.length === 1) {
          return send(res, 200, client);
        }
        // A client leaves on its own (unpair): its token stops working, whatever its scopes (spec 13 §13.4).
        if (method === 'DELETE' && seg.length === 1) {
          return send(res, 200, store.revokeClient(client.id));
        }
        // A code for this very client, to go on from another address: a page keeps its token apart for http and https.
        if (seg[1] === 'move' && seg.length === 2 && method === 'POST') {
          return send(res, 201, store.createMove(client));
        }
        // The hub's page as this client's own screen (spec 13 §13.13).
        if (opts.page && fleet && seg[1] === 'screen' && seg.length === 2 && method === 'POST') {
          return send(res, 201, { key: store.screenKey(client), page: '/device' });
        }
        // The client as a device of the fleet (spec 13 §13.10).
        if (fleet && seg[1] === 'node' && seg.length === 2) {
          if (method === 'PUT') {
            store.need(client, 'node');
            return send(res, 200, await fleet.enrol(client, fleet.block(await readJSON(req, SMALL))));
          }
          if (method === 'DELETE') {
            fleet.release(client.id);
            return send(res, 200, store.getClient(client.id));
          }
        }
        break;
      case 'node':
        // A page that is a device (spec 13 §13.11): what it was told to show and to play.
        if (fleet && seg[1] === 'shown' && seg.length === 3 && method === 'GET') {
          return send(res, 200, fleet.web.shown(fleet.nodeOf(client), Number(seg[2])));
        }
        if (fleet && seg[1] === 'widget' && seg.length >= 3) {
          return fleet.web.widget({ req, res, method, seg: seg.slice(2), query: p, json: () => readJSON(req, ANSWERS), send: (status, body) => send(res, status, body) }, fleet.nodeOf(client));
        }
        // The apps that run on it (spec 13 §13.15).
        if (fleet && seg[1] === 'apps') {
          return fleet.apps(client, {
            req,
            res,
            method,
            seg: seg.slice(2),
            query: p,
            json: () => readJSON(req, SMALL),
            send: (status, body) => void (res.destroyed || send(res, status, body)),
            wait: (ready, seconds) => waitUntil(() => current() !== null && ready(), seconds, store.events, ['apps', ...RIGHTS], req),
          });
        }
        if (fleet && seg[1] === 'audio' && seg.length === 3 && method === 'GET') {
          for (const [k, v] of Object.entries(CORS)) {
            res.setHeader(k, v);
          }
          return fleet.web.audio(req, res, fleet.nodeOf(client), seg[2]);
        }
        break;
      case 'op':
        if (fleet && seg.length === 2 && method === 'POST') {
          return op(req, res, client, seg[1]);
        }
        break;
      case 'clients':
        admin();
        if (seg.length === 1 && method === 'GET') {
          return send(res, 200, { clients: store.listClients() });
        }
        if (seg.length === 2 && method === 'PATCH') {
          return send(res, 200, store.patchClient(seg[1], await readJSON(req, SMALL)));
        }
        if (seg.length === 2 && method === 'DELETE') {
          return send(res, 200, store.revokeClient(seg[1]));
        }
        break;
      case 'pairings':
        if (seg.length === 1 && method === 'POST') {
          const body = (await readJSON(req, SMALL)) as Record<string, unknown>;
          // An admin pairs anything; another client only a service of its own scopes on dispatch.* (spec 13 §13.3).
          return send(res, 201, store.has(client, 'admin') ? store.createPairing(body) : store.createDelegatedPairing(client, body));
        }
        break;
      case 'records':
        if (seg.length === 1 && method === 'GET') {
          return send(
            res,
            200,
            store.listRecords(client, {
              kind: all('kind'),
              source: all('source'),
              tag: all('tag'),
              since: query('since'),
              until: query('until'),
              q: query('q'),
              limit: query('limit'),
              cursor: query('cursor'),
            }),
          );
        }
        if (seg.length === 2 && seg[1] === 'batch' && method === 'POST') {
          return send(res, 200, store.batch(client, await readJSON(req, BATCH)));
        }
        if (seg.length === 2 && method === 'GET') {
          return send(res, 200, store.getRecord(client, seg[1]));
        }
        if (seg.length === 2 && method === 'PUT') {
          const { status, record } = store.putRecord(client, seg[1], await readJSON(req, RECORD));
          return send(res, status, record);
        }
        if (seg.length === 2 && method === 'DELETE') {
          const { status, record } = store.deleteRecord(client, seg[1]);
          return send(res, status, record);
        }
        break;
      case 'changes':
        if (seg.length === 1 && method === 'GET') {
          const args = { after: query('after'), epoch: query('epoch'), kind: all('kind'), limit: query('limit') };
          const wait = Math.max(0, Math.min(30, Number(query('wait') ?? 0) || 0));
          let out = store.changes(client, args);
          if (!out.changes.length && wait > 0) {
            await waitUntil(() => (out = store.changes(current(), args)).changes.length > 0, wait, store.events, ['change', ...RIGHTS], req);
            if (closing) {
              out = { ...out, changes: [] };
            }
          }
          return send(res, 200, out);
        }
        break;
      case 'kinds':
        if (seg.length === 1 && method === 'GET') {
          return send(res, 200, store.kinds(client));
        }
        break;
      case 'blobs':
        if (seg.length === 2 && seg[1] === 'check' && method === 'POST') {
          return send(res, 200, store.missingBlobs(client, await readJSON(req, 4 * 1024 * 1024)));
        }
        if (seg.length === 2 && HASH_RE.test(seg[1])) {
          if (method === 'PUT') {
            return putBlob(req, res, client, seg[1]);
          }
          if (method === 'GET' || method === 'HEAD') {
            return getBlob(req, res, client, seg[1], query('thumb'));
          }
        }
        if (seg.length === 2 && method !== 'POST') {
          throw bad('a blob is named by its lowercase hex SHA-256');
        }
        break;
      case 'search':
        if (seg.length === 1 && method === 'POST') {
          return send(res, 200, await store.search(client, await readJSON(req, QUERY)));
        }
        break;
      case 'embed':
        if (seg.length === 1 && method === 'POST') {
          return send(res, 200, await store.embed(client, await readJSON(req, QUERY)));
        }
        break;
      case 'vectors':
        if (seg.length === 1 && method === 'GET') {
          return send(res, 200, store.vectorsFeed(client, { after: query('after'), epoch: query('epoch'), dim: query('dim'), kind: all('kind'), limit: query('limit') }));
        }
        break;
      case 'worker':
        if (seg.length === 1 && method === 'GET') {
          admin();
          return send(res, 200, store.workerStatus());
        }
        if (seg[1] === 'retry' && seg.length === 2 && method === 'POST') {
          admin();
          return send(res, 200, store.retryParked());
        }
        if (seg[1] === 'heartbeat' && seg.length === 2 && method === 'POST') {
          return send(res, 200, store.heartbeat(client, await readJSON(req, SMALL)));
        }
        if (seg[1] === 'jobs' && seg.length === 2 && method === 'GET') {
          const max = Math.max(1, Math.min(64, Number(query('max') ?? 8) || 8));
          const wait = Math.max(0, Math.min(30, Number(query('wait') ?? 0) || 0));
          let out = store.takeJobs(client, max);
          if (!out.jobs.length && wait > 0) {
            await waitUntil(() => current() !== null && store.hasQueuedJobs(), wait, store.events, ['job', ...RIGHTS], req);
            if (!req.destroyed && !closing) {
              out = store.takeJobs(current(), max);
            }
          }
          if (req.destroyed) {
            // A job leased to a poll that went away goes back to the queue when its lease ends.
            return;
          }
          return send(res, 200, out);
        }
        if (seg[1] === 'jobs' && seg.length === 3 && method === 'POST') {
          return send(res, 200, store.finishJob(client, seg[2], await readJSON(req, JOB_RESULT)));
        }
        break;
      case 'events':
        if (seg.length === 1 && method === 'GET') {
          return events(req, res, client);
        }
        break;
      default:
        break;
    }
    throw notFound(`no route for ${method} ${path}`);
  }

  /** One operation of the hub, for this client (spec 13 §13.9): the Result envelope the loopback API answers. */
  async function op(req: IncomingMessage, res: ServerResponse, client: Client, name: string): Promise<void> {
    const body = await readJSON(req, OP);
    const at = req.headers[AT_HEADER];
    // A client that goes away ends its wait, as on the loopback API (http.ts).
    const gone = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) {
        gone.abort();
      }
    });
    counters.ops += 1;
    const out = await fleet!.op(client, name, body, { ...(typeof at === 'string' && at.trim() ? { at: at.trim().toLowerCase() } : {}), signal: gone.signal });
    if (!res.destroyed) {
      send(res, 200, out);
    }
  }

  async function putBlob(req: IncomingMessage, res: ServerResponse, client: Client, hash: string): Promise<void> {
    store.need(client, 'write');
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim() || 'application/octet-stream';
    const length = req.headers['content-length'] !== undefined ? Number(req.headers['content-length']) : undefined;
    let r: { created: boolean; size: number };
    try {
      r = await blobs.put(hash, req, { length });
    } catch (e) {
      if (e instanceof ApiError) {
        // The rest of the refused upload is not read: the connection ends with the answer.
        res.setHeader('Connection', 'close');
      }
      throw e;
    }
    const created = store.blobAdded(hash, type, r.size);
    send(res, created ? 201 : 200, { hash, size: r.size, type });
  }

  async function getBlob(req: IncomingMessage, res: ServerResponse, client: Client, hash: string, thumb: string | undefined): Promise<void> {
    const a = store.blobAccess(client, hash);
    if (!a || !blobs.exists(hash)) {
      throw notFound('no such blob');
    }
    let file = blobs.path(hash);
    let type = a.type;
    let etag = `"${hash}"`;
    if (thumb !== undefined) {
      const px = Math.max(64, Math.min(2048, Math.round(Number(thumb)) || 0));
      const t = await blobs.thumb(hash, px, a.type);
      if (!t) {
        throw notFound('cannot make a thumbnail of this blob');
      }
      file = t;
      type = 'image/jpeg';
      etag = `"${hash}-${px}"`;
    }
    const size = statSync(file).size;
    const headers: Record<string, string> = {
      ...CORS,
      'Content-Type': type,
      ETag: etag,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Accept-Ranges': 'bytes',
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (m && (m[1] !== '' || m[2] !== '')) {
        if (m[1] === '') {
          start = Math.max(0, size - Number(m[2]));
        } else {
          start = Number(m[1]);
          end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
        }
        if (start > end || start >= size) {
          res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
          res.end();
          return;
        }
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
    }
    headers['Content-Length'] = String(size ? end - start + 1 : 0);
    res.writeHead(status, headers);
    if (method(req) === 'HEAD' || size === 0) {
      res.end();
      return;
    }
    createReadStream(file, { start, end })
      .on('error', () => res.destroy())
      .pipe(res);
  }

  /** Server-Sent Events: change, vector, worker, model, and for an admin `clients` (spec 12 §12.9). */
  function events(req: IncomingMessage, res: ServerResponse, client: Client): void {
    store.need(client, 'read');
    res.writeHead(200, { ...CORS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    const emit = (name: string, data: unknown) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    const on: Record<string, (d: any) => void> = {
      change: (d: { kind: string }) => {
        if (matchesAny(d.kind, client.kinds)) {
          emit('change', d);
        }
      },
      vector: (d) => emit('vector', d),
      worker: (d) => emit('worker', d),
      model: (d) => emit('model', d),
      clients: () => {
        if (client.scopes.includes('admin')) {
          emit('clients', {});
        }
      },
      // A revoked client's stream ends with its token.
      revoked: (id: string) => {
        if (id === client.id) {
          res.end();
        }
      },
      // So does the stream of a client whose scopes or kinds changed: it connects again under the new ones.
      rights: (id: string) => {
        if (id === client.id) {
          res.end();
        }
      },
    };
    for (const [k, fn] of Object.entries(on)) {
      store.events.on(k, fn);
    }
    emit('worker', { connected: store.workerConnected() });
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    const entry = { client, res };
    sse.add(entry);
    counters.streams = sse.size;
    req.on('close', () => {
      clearInterval(ping);
      for (const [k, fn] of Object.entries(on)) {
        store.events.off(k, fn);
      }
      sse.delete(entry);
      counters.streams = sse.size;
    });
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    counters.requests += 1;
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (e instanceof ApiError) {
        const headers: Record<string, string> = e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
        send(res, e.status, { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } }, headers);
        return;
      }
      opts.onError?.(e);
      // The message of an unexpected error may name a path of this machine: the client gets none of it.
      send(res, 500, { error: { code: 'internal', message: 'the hub failed to answer this request' } });
    });
  };
  const wss = new WebSocketServer({ noServer: true, ...APP_SOCKET });
  const blocks = new WebSocketServer({ noServer: true, ...BLOCK_SOCKET });
  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    socket.on('error', () => socket.destroy());
    const path = (req.url ?? '').split('?')[0];
    const stream = NODE_STREAM_RE.exec(path)?.[1];
    if (closing || !fleet || (path !== '/v1/app' && path !== '/v1/stream' && path !== '/v1/node' && stream === undefined)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    counters.requests += 1;
    const raw = socket as Socket;
    if (stream !== undefined) {
      blocks.handleUpgrade(req, socket, head, (ws) => fleet.web.stream(ws, raw, Number(stream)));
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => (path === '/v1/app' ? fleet.socket(ws, raw) : path === '/v1/node' ? fleet.web.link(ws, raw) : fleet.stream(ws, raw)));
  };
  const listen = async (s: Server | TlsServer, on: number): Promise<number> => {
    s.on('request', onRequest);
    s.on('upgrade', onUpgrade);
    // Big uploads over Wi-Fi take as long as they take.
    s.requestTimeout = 0;
    s.keepAliveTimeout = 65_000;
    await new Promise<void>((resolve, reject) => {
      s.once('error', reject);
      s.listen(on, opts.host, () => {
        s.off('error', reject);
        resolve();
      });
    });
    return (s.address() as AddressInfo).port;
  };
  const server = createServer();
  const port = await listen(server, opts.port);
  let secure: TlsServer | null = null;
  let tlsPort: number | null = null;
  let tlsError: string | null = null;
  if (opts.tls) {
    try {
      secure = createTlsServer({ key: opts.tls.key, cert: opts.tls.cert, minVersion: 'TLSv1.2' });
      // A browser that shows its warning first drops the connection, and so does plain http sent here: nobody's error.
      secure.on('tlsClientError', (_e, socket) => socket.destroy());
      tlsPort = await listen(secure, opts.tls.port);
    } catch (e) {
      secure = null;
      tlsError = (e as Error).message;
    }
  }

  const gc = (): void => {
    for (const h of store.collectBlobs()) {
      blobs.remove(h);
    }
  };
  const gcTimer = setInterval(() => {
    try {
      gc();
    } catch (e) {
      opts.onError?.(e);
    }
  }, (opts.blobGcInterval ?? 3600) * 1000);
  gcTimer.unref();
  gc();

  async function close(): Promise<void> {
    if (closing) {
      return;
    }
    closing = true;
    store.events.emit('closing');
    clearInterval(gcTimer);
    for (const s of sse) {
      s.res.end();
    }
    const closed = Promise.all(
      [server, secure].map((s) => {
        const done = new Promise<void>((r) => (s ? s.close(() => r()) : r()));
        s?.closeAllConnections();
        return done;
      }),
    );
    // The app sockets are the port's too: 1001, then cut whoever does not answer it.
    fleet?.close();
    const cut = setTimeout(() => {
      for (const ws of [...wss.clients, ...blocks.clients]) {
        ws.terminate();
      }
    }, SOCKETS_CLOSE_MS);
    await closed;
    clearTimeout(cut);
  }

  return { server, port, tlsPort, tlsError, useCert: (c) => secure?.setSecureContext({ key: c.key, cert: c.cert, minVersion: 'TLSv1.2' }), counters, gc, close };
}

const method = (req: IncomingMessage): string => req.method ?? 'GET';
