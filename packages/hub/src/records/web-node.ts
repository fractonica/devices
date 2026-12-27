// A browser as a device, on the client port (design web-device-w1 D3, D4, D6; spec 13 §13.11). A board opens TCP to
// the node port and speaks HTTP to :7422; a page can open neither, so the same traffic comes over the port that served
// the page, each part signed in with the client's token:
//
//   GET /v1/node                      WebSocket: the hub link. A text hello, then one envelope a binary message, both
//                                     ways (links/web.ts). The hub adds text frames of its own: `node.values`, what a
//                                     view of a board's values shows now.
//   GET /v1/node/stream/<stream_id>   WebSocket: a stream this device was told to send (a picture, sound). A text
//                                     hello, then one block a message, handed to the hub's own stream routes
//                                     (streams/route.ts, audio/streams.ts), which know no difference.
//   GET /v1/node/audio/<play_id>      what it was told to play (`play`), as GET /v1/audio/out/<play_id> gives a board
//   GET /v1/node/shown/<show_id>      what its screen was told to show (screens/index.ts)
//   GET /v1/node/shown/<show_id>/<ticket>   that file, without a token: <video> and an iframe carry none
//   …   /v1/node/widget/<n>[/…]       a widget on its screen: what it asks, and the answers (widgets/routes.ts)
//   …   /v1/node/apps[/…]             the apps that run on it (device-apps/routes.ts)
//
// Who the client is and that it may be a device is fleet.ts's to decide; it hands over the device's id.

import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect, type Socket } from 'node:net';

import { APP_PROTOCOL_V } from '@fractonica/sdk/wire';
import type { WebSocket } from 'ws';

import { streamsOf } from '../audio/common.ts';
import type { HubContext, HubRunOptions } from '../context.ts';
import { WebEndpoint } from '../links/web.ts';
import { parseRange } from '../ota/http.ts';
import { isOnline } from '../flow/refs.ts';
import { screensOf, type Shown, type View, viewValues } from '../screens/index.ts';
import { deviceAppsOf } from '../device-apps/index.ts';
import { widgetRoute, type WidgetRequest } from '../widgets/routes.ts';
import { ApiError, bad, notFound, unavailable } from './util.ts';

/** A socket says hello within this. */
const HELLO_MS = 5000;
/** How often the values of a view are looked at, and so sent at most. */
export const VALUES_MS = 250;
/** Bytes on their way to the hub's own stream route before the page's socket is made to wait. */
const STREAM_BEHIND = 4 * 1024 * 1024;

/** Whose socket it is: the client and the device it is. */
export interface NodeWho {
  client: string;
  device: string;
}
/** Why a token opens nothing here, with the socket's close code. */
export interface Refusal {
  code: 4401 | 4403;
  reason: string;
}

export interface WebNodeDeps {
  hub(): HubContext;
  run: HubRunOptions;
  /** Who a hello's token says it is. */
  who(token: string): NodeWho | Refusal;
  /** A socket is open for `who`, to be ended when its client is; `gone` when it closed. */
  opened(sock: { close(code: number, reason: string): void }, who: NodeWho): void;
  gone(sock: { close(code: number, reason: string): void }): void;
}

export interface WebNodes {
  link(ws: WebSocket, raw: Socket): void;
  stream(ws: WebSocket, raw: Socket, streamId: number): void;
  /** What a screen of the device was told to show under this number; 404 when it is not that any more. */
  shown(device: string, showId: number): Record<string, unknown>;
  file(req: IncomingMessage, res: ServerResponse, showId: number, ticket: string): void;
  audio(req: IncomingMessage, res: ServerResponse, device: string, playId: string): void;
  /** What a page asks and answers of a widget on the screen of `device`; null for its files, which name a ticket instead. */
  widget(q: WidgetRequest, device: string | null): Promise<void>;
}

const u32 = (n: number): boolean => Number.isInteger(n) && n > 0 && n <= 0xffffffff;
const textOf = (data: unknown): string => (Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data as Buffer[]) : Buffer.from(data as ArrayBuffer)).toString('utf8');
const bytesOf = (data: unknown): Buffer => (Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data as Buffer[]) : Buffer.from(data as ArrayBuffer));

/** A file a screen shows, to the page that shows it: ranges, for a film. */
export function serveShown(req: IncomingMessage, res: ServerResponse, f: { path: string; type: string }): void {
  let size: number;
  try {
    size = statSync(f.path).size;
  } catch {
    throw notFound('no such file');
  }
  const headers: Record<string, string> = {
    'Content-Type': f.type,
    'Cache-Control': 'private, max-age=86400, immutable',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    // A page of one's own (and an SVG opened by itself) runs as nobody: it has no origin, so it cannot reach the
    // token of the page around it. It may load what it likes from elsewhere.
    'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-pointer-lock allow-presentation',
  };
  const range = parseRange(req.headers.range, size);
  if (range === 'unsatisfiable') {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
    res.end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': String(end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(f.path, { start, end })
    .on('error', () => res.destroy())
    .pipe(res);
}

export function createWebNodes(d: WebNodeDeps): WebNodes {
  /** The hub link each device has now: a page opened a second time takes over from the first. */
  const links = new Map<string, { close(code: number, reason: string): void }>();

  /** The first frame of a socket: JSON text `{ t, v, token, … }`. Whatever is wrong with it closes the socket. */
  function hello(ws: WebSocket, t: string, then: (who: NodeWho, f: Record<string, unknown>) => void): void {
    const timer = setTimeout(() => ws.close(4400, `no ${t} within ${HELLO_MS / 1000} s`), HELLO_MS);
    ws.once('close', () => clearTimeout(timer));
    ws.on('error', () => ws.terminate());
    ws.once('message', (data, binary) => {
      clearTimeout(timer);
      let f: Record<string, unknown> | null = null;
      try {
        f = binary ? null : (JSON.parse(textOf(data)) as Record<string, unknown>);
      } catch {
        // not JSON: said below
      }
      if (typeof f !== 'object' || f === null || f.t !== t || typeof f.token !== 'string') {
        ws.close(4400, `the first frame must be a ${t} with a token`);
        return;
      }
      if (f.v !== APP_PROTOCOL_V) {
        ws.close(4409, `this hub speaks version ${APP_PROTOCOL_V}, not ${String(f.v)}`);
        return;
      }
      const who = d.who(f.token);
      if ('code' in who) {
        ws.close(who.code, who.reason);
        return;
      }
      then(who, f);
    });
  }

  function link(ws: WebSocket, raw: Socket): void {
    hello(ws, 'node.hello', (who) => {
      const h = d.hub();
      const sink = h.router.sink;
      if (!sink) {
        ws.close(1011, 'this hub has no node links');
        return;
      }
      links.get(who.device)?.close(4409, 'this device was opened somewhere else');
      const ep = new WebEndpoint(ws, raw, who.device, sink);
      const sock = { close: (code: number, reason: string) => ep.close(code, reason) };
      links.set(who.device, sock);
      d.opened(sock, who);
      ws.send(JSON.stringify({ t: 'node.welcome', v: APP_PROTOCOL_V, device: who.device }));

      const screens = screensOf(h);
      let said = '';
      const values = () => {
        const s = screens.views(who.device).find((x) => x.view!.by === 'values');
        if (!s) {
          said = '';
          return;
        }
        const text = JSON.stringify({ t: 'node.values', show_id: s.show_id, online: isOnline(d.hub(), s.view!.device), values: viewValues(d.hub(), s.view!) });
        if (text !== said && ws.readyState === ws.OPEN) {
          said = text;
          ws.send(text);
        }
      };
      const timer = setInterval(values, VALUES_MS);
      ws.on('message', (data, binary) => {
        if (binary) {
          ep.receive(bytesOf(data));
        }
        // A text frame after the hello: a later version's, ignored.
      });
      ws.once('close', () => {
        clearInterval(timer);
        if (links.get(who.device) === sock) {
          links.delete(who.device);
        }
        d.gone(sock);
        ep.gone('link closed');
      });
    });
  }

  /** The hub's own listener for nodes, from this machine. */
  function nodeHttp(): { host: string; port: number } {
    const port = d.hub().ota?.httpPort?.() ?? null;
    if (port === null) {
      throw unavailable("the hub's listener for streams is not running");
    }
    return { host: d.run.nodeHost === '0.0.0.0' ? '127.0.0.1' : d.run.nodeHost, port };
  }

  function stream(ws: WebSocket, raw: Socket, streamId: number): void {
    raw.setNoDelay(true);
    hello(ws, 'node.stream', (who, f) => {
      const kind = typeof f.kind === 'string' ? f.kind : '';
      const format = typeof f.format === 'string' ? f.format : '';
      if (!/^[a-z]{2,16}$/.test(kind) || !/^[a-z0-9=;. ]{2,64}$/i.test(format)) {
        ws.close(4400, 'node.stream names its kind (jpeg, audio) and its format (mjpg1, s16le;rate=16000;ch=1)');
        return;
      }
      let at: { host: string; port: number };
      try {
        at = nodeHttp();
      } catch (e) {
        ws.close(1011, (e as Error).message);
        return;
      }
      const sock = { close: (code: number, reason: string) => ws.close(code, reason) };
      d.opened(sock, who);
      const up = connect({ host: at.host, port: at.port });
      up.setNoDelay(true);
      const path = kind === 'audio' ? `/v1/audio/in/${streamId}` : `/v1/stream/in/${streamId}`;
      up.write(
        `POST ${path} HTTP/1.1\r\nHost: hub\r\nX-Fr-Device: ${who.device}\r\n${kind === 'audio' ? '' : `X-Fr-Kind: ${kind}\r\n`}X-Fr-Format: ${format}\r\nTransfer-Encoding: chunked\r\n\r\n`,
      );
      let over = false;
      let answer = '';
      const status = () => Number(/^HTTP\/1\.1 (\d{3})/.exec(answer)?.[1] ?? 0);
      /** The route answered or closed: the page hears how it went, then the socket closes. */
      const done = () => {
        if (over) {
          return;
        }
        over = true;
        up.destroy();
        const s = status();
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ t: 'node.stream_done', status: s }));
          ws.close(s === 200 ? 1000 : s === 404 ? 4404 : 1011, s === 200 ? 'done' : s === 404 ? 'no such stream' : 'the hub ended this stream');
        }
      };
      up.on('data', (b: Buffer) => {
        answer += b.toString('latin1');
        if (answer.includes('\r\n\r\n')) {
          done(); // it answers once, at the end or when it refuses
        }
      });
      up.on('error', done);
      up.on('close', done);
      up.on('drain', () => ws.resume());
      ws.on('message', (data, binary) => {
        if (over) {
          return;
        }
        if (!binary) {
          let t: unknown;
          try {
            t = (JSON.parse(textOf(data)) as { t?: unknown }).t;
          } catch {
            t = undefined;
          }
          if (t === 'node.stream_end') {
            up.write('0\r\n\r\n');
          }
          return;
        }
        const b = bytesOf(data);
        if (!b.length) {
          return; // an empty chunk would be the end
        }
        up.cork();
        up.write(`${b.length.toString(16)}\r\n`);
        up.write(b);
        up.write('\r\n');
        up.uncork();
        if (up.writableLength > STREAM_BEHIND) {
          ws.pause();
        }
      });
      ws.once('close', () => {
        d.gone(sock);
        over = true;
        up.destroy(); // without the zero chunk the stream ended as a lost connection does
      });
    });
  }

  function find(device: string, showId: number): Shown {
    const s = u32(showId) ? screensOf(d.hub()).byId(device, showId) : null;
    if (!s) {
      throw notFound('the screen of this device does not show that any more');
    }
    return s;
  }

  return {
    link,
    stream,
    shown(device, showId) {
      const app = deviceAppsOf(d.hub()).shown(device, showId);
      if (app) {
        return app;
      }
      const s = find(device, showId);
      const view = (v: View) => ({ device: v.device, alias: v.alias, instance: v.instance, cap: v.cap, by: v.by });
      return {
        show_id: s.show_id,
        what: s.what,
        name: s.shown,
        ...(s.file ? { type: s.file.type, size: s.file.size, url: `/v1/node/shown/${s.show_id}/${s.ticket}` } : {}),
        // `now`: for the page inside an app, which has no link of its own to be told on: it asks again while it shows it.
        ...(s.view ? { view: view(s.view), ...(s.view.by === 'values' ? { now: { online: isOnline(d.hub(), s.view.device), values: viewValues(d.hub(), s.view) } } : {}) } : {}),
      };
    },
    file(req, res, showId, ticket) {
      const screens = screensOf(d.hub());
      const s = u32(showId) ? screens.byTicket(showId, ticket) : null;
      if (!s?.file) {
        throw notFound('no such file');
      }
      serveShown(req, res, { path: screens.path(s), type: s.file.type });
    },
    widget: (q, device) => widgetRoute(d.hub(), q, device),
    audio(req, res, device, playId) {
      let streams: ReturnType<typeof streamsOf>;
      try {
        streams = streamsOf(d.hub());
      } catch (e) {
        throw unavailable((e as Error).message.split(':')[0]!);
      }
      req.headers['x-fr-device'] = device; // the token said so, whatever the request claims
      if (!/^\d{1,10}$/.test(playId)) {
        throw bad('a play is named by its number');
      }
      if (!streams.serveOut(req, res, playId, '')) {
        throw new ApiError('not_found', 'no such play: it was fetched already, or its time is over');
      }
    },
  };
}
