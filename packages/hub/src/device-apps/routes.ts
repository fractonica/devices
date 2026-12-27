// What the page of a device asks of its apps (spec 13 §13.15), under /v1/node/apps of the client port:
//   GET  …?rev=&seen=&wait=        what should run here, and words and events for it; held until that is another answer
//   POST …/<app>/state   { state, show_id }   the person here closed it (background), or it is over (off)
//   PUT  …/<app>/report  { have?, of?, note? }
//   GET  …/<app>/photos            a Slide Show's: { photos: [{ n, key }] }
//   GET  …/<app>/photos/<key>      one of them
//   GET  …/<app>/texts             a Reader's: { texts: [{ text, by? }] }
// and, for an app that uses devices:
//   POST …/<app>/say      { value, to? }
//   POST …/<app>/command  { device, instance?, command, args? }   fleet.ts decides
// The token (a page's own, or the key of the page inside an app) says which device it is.

import type { IncomingMessage, ServerResponse } from 'node:http';

import { FrError, markCount, marksOf, type Result } from '@fractonica/protocol';

import type { HubContext } from '../context.ts';
import { bad, forbidden, isObj, notFound } from '../records/util.ts';
import { serveShown } from '../records/web-node.ts';
import { deviceAppsOf } from './index.ts';
import { photoFile, readFolder, tidy } from './photos.ts';
import { howOf, readTexts } from './texts.ts';

/** What an app says to itself elsewhere, as JSON. */
const SAY_MAX = 16 * 1024;

export interface AppsRequest {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  /** The path after /v1/node/apps. */
  seg: string[];
  query: URLSearchParams;
  json(): Promise<unknown>;
  send(status: number, body?: unknown): void;
  /** Holds the request until `ready`, for at most so many seconds; throws when its client may not ask any more. */
  wait(ready: () => boolean, seconds: number): Promise<void>;
  /** A command for a device, by the rules of the LAN. */
  command(input: Record<string, unknown>): Promise<Result>;
}

export async function appsRoute(hub: HubContext, q: AppsRequest, device: string): Promise<void> {
  const { method, seg } = q;
  const all = deviceAppsOf(hub);
  const num = (k: string): number => Math.max(0, Number(q.query.get(k) ?? 0) || 0);

  if (seg.length === 0 && method === 'GET') {
    const seen = num('seen');
    const rev = q.query.get('rev') ?? '';
    let out = all.now(device, seen);
    await q.wait(() => (out = all.now(device, seen)).rev !== rev || out.inbox.length > 0, Math.min(30, num('wait')));
    q.send(200, out);
    return;
  }
  const app = seg[0] ?? '';
  const body = async (): Promise<Record<string, unknown>> => {
    const b = await q.json();
    if (!isObj(b)) {
      throw bad('the body is an object');
    }
    return b;
  };
  if (method === 'POST' && seg[1] === 'state' && seg.length === 2) {
    const b = await body();
    if (b.state !== 'background' && b.state !== 'off') {
      throw bad('state is background or off');
    }
    all.said(device, app, Number(b.show_id), b.state);
    q.send(200, { ok: true });
    return;
  }
  if (!all.on(device).includes(app)) {
    throw forbidden(`no app ${JSON.stringify(app)} runs on this device`);
  }
  if (method === 'PUT' && seg[1] === 'report' && seg.length === 2) {
    const b = await body();
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
    const [have, of] = [n(b.have), n(b.of)];
    all.report(device, app, { ...(have !== undefined ? { have } : {}), ...(of !== undefined ? { of } : {}), ...(typeof b.note === 'string' && b.note ? { note: b.note.slice(0, 200) } : {}) });
    q.send(200, { ok: true });
    return;
  }
  const { kind } = all.app(app);
  if (kind === 'reader' && seg[1] === 'texts' && seg.length === 2 && method === 'GET') {
    const set = all.values(app);
    try {
      q.send(200, { texts: set.source ? (await readTexts(set.source, howOf(set))).texts : [] });
    } catch {
      throw notFound('the texts cannot be read now: the hub says why'); // no path of this machine goes out
    }
    return;
  }
  if (kind === 'slide-show' && seg[1] === 'photos' && seg.length <= 3 && method === 'GET') {
    const folder = all.settings(app).folder;
    let photos;
    try {
      photos = folder === undefined ? [] : (await readFolder(folder, markCount(marksOf(all.values(app).period)))).photos;
    } catch (e) {
      throw e instanceof FrError ? notFound('the photos cannot be read now: the hub says why') : e; // no path of this machine goes out
    }
    if (seg.length === 2) {
      tidy(app, new Set(photos.map((p) => p.key)));
      q.send(200, { photos: photos.map(({ n, key }) => ({ n, key })) });
      return;
    }
    const p = photos.find((x) => x.key === seg[2]);
    if (!p) {
      throw notFound('no such photo');
    }
    const file = await photoFile(app, p);
    if (!file) {
      throw notFound('this hub cannot make a picture of that file');
    }
    serveShown(q.req, q.res, file);
    return;
  }
  if (method === 'POST' && (seg[1] === 'say' || seg[1] === 'command') && seg.length === 2) {
    if (!all.manifest(app).uses.devices) {
      throw forbidden(`${app} uses no other devices`);
    }
    const b = await body();
    if (seg[1] === 'command') {
      q.send(200, await q.command(b));
      return;
    }
    if (b.value === undefined || JSON.stringify(b.value).length > SAY_MAX) {
      throw bad(`say needs a value of at most ${SAY_MAX} bytes`);
    }
    q.send(200, { heard: all.say(device, app, b.value, typeof b.to === 'string' ? b.to : undefined) });
    return;
  }
  throw notFound(`no route for ${method} /v1/node/apps/${seg.join('/')}`);
}
