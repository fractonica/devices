// What a page asks and answers of a widget on its screen (spec 13 §13.14), under /v1/node/widget/<n> of the client port:
//   GET  …                      what it draws: the parts, the answers so far, how a quiz went so far
//   PUT  …/answers              answers so far { name: answer | null }
//   POST …/check  { part }      a quiz that says so after each question: right or wrong, and why
//   POST …/files?for=&name=     a photo, film, recording or file (the body); answers how an answer names it
//   POST …/end    { how, answers? }   answered or declined
//   POST …/say    { value, last? }    a page of one's own: something on the way, or (last) its answer
//   GET  …/shown/<file>/<ticket>      a file it shows, without a token
// The token (a page's own, or the key of the page inside an app) says which device it is.

import type { IncomingMessage, ServerResponse } from 'node:http';

import type { HubContext } from '../context.ts';
import { bad, isObj, notFound } from '../records/util.ts';
import { serveShown } from '../records/web-node.ts';
import { widgetsOf } from './index.ts';

export interface WidgetRequest {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  /** The path after /v1/node/widget. */
  seg: string[];
  query: URLSearchParams;
  json(): Promise<unknown>;
  send(status: number, body?: unknown): void;
}

export async function widgetRoute(hub: HubContext, q: WidgetRequest, device: string | null): Promise<void> {
  const { req, res, method, seg } = q;
  const all = widgetsOf(hub);
  const n = Number(seg[0]);
  if (!Number.isInteger(n) || n <= 0) {
    throw notFound('no such widget');
  }
  if (device === null) {
    if (seg.length !== 4) {
      throw notFound('no such file');
    }
    serveShown(req, res, all.file(n, seg[2]!, seg[3]!));
    return;
  }
  const what = seg.length === 1 ? '' : seg.length === 2 ? seg[1]! : '?';
  const body = async (): Promise<Record<string, unknown>> => {
    const b = await q.json();
    if (!isObj(b)) {
      throw bad('the body is an object');
    }
    return b;
  };
  if (method === 'GET' && what === '') {
    q.send(200, all.told(device, n));
  } else if (method === 'PUT' && what === 'answers') {
    all.answer(device, n, await body());
    q.send(200, { ok: true });
  } else if (method === 'POST' && what === 'check') {
    q.send(200, all.check(device, n, (await body()).part));
  } else if (method === 'POST' && what === 'files') {
    const length = req.headers['content-length'] !== undefined ? Number(req.headers['content-length']) : undefined;
    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
    try {
      const f = await all.give(device, n, { for: q.query.get('for') ?? '', name: q.query.get('name') ?? '', type, ...(length !== undefined ? { length } : {}) }, req);
      q.send(201, f);
    } catch (e) {
      res.setHeader('Connection', 'close'); // the rest of what is refused is not read
      throw e;
    }
  } else if (method === 'POST' && what === 'end') {
    const b = await body();
    q.send(200, await all.finish(device, n, b.how, b.answers));
  } else if (method === 'POST' && what === 'say') {
    const b = await body();
    await all.say(device, n, b.value, b.last === true);
    q.send(200, { ok: true });
  } else {
    throw notFound(`no route for ${method} /v1/node/widget/${seg.join('/')}`);
  }
}
