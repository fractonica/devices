// Helpers of the record store's suites (records-*.test.ts): a store with its client port on a free loopback port in a
// temp folder, an API client, and a fake embedding worker. Ported from the journal hub's test/helpers.mjs.

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type BlobFiles, openBlobs } from '../src/records/blobs.ts';
import { type FxReader, loadFx } from '../src/records/fx.ts';
import { type ClientPort, startClientPort } from '../src/records/server.ts';
import { type Client, openStore, type RecordStore, type Scope, type StoreOptions } from '../src/records/store.ts';

export interface ApiResponse {
  status: number;
  /** The parsed JSON, or the bytes as a Buffer for any other content type. */
  body: any;
  headers: Headers;
}

export interface Api {
  token: string | undefined;
  get(path: string, headers?: Record<string, string>): Promise<ApiResponse>;
  put(path: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse>;
  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse>;
  patch(path: string, body?: unknown): Promise<ApiResponse>;
  del(path: string): Promise<ApiResponse>;
}

/** fetch wrapper: `await c.put('/v1/records/x', body)` → { status, body, headers }. */
export function api(base: string, token?: string): Api {
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResponse> => {
    const init: { method: string; headers: Record<string, string>; body?: string | Uint8Array } = { method, headers: { ...headers } };
    if (token) {
      init.headers.Authorization = `Bearer ${token}`;
    }
    if (body !== undefined) {
      if (body instanceof Uint8Array || typeof body === 'string') {
        init.body = body;
      } else {
        init.body = JSON.stringify(body);
        init.headers['Content-Type'] = 'application/json';
      }
    }
    const res = await fetch(base + path, init);
    const ct = res.headers.get('content-type') ?? '';
    const data: unknown = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data, headers: res.headers };
  };
  return {
    token,
    get: (p, h) => call('GET', p, undefined, h),
    put: (p, b, h) => call('PUT', p, b, h),
    post: (p, b, h) => call('POST', p, b, h),
    patch: (p, b) => call('PATCH', p, b),
    del: (p) => call('DELETE', p),
  };
}

let fx: Promise<FxReader> | null = null;
/** The temporal core's reader, loaded once per test file. */
export const testFx = (): Promise<FxReader> => (fx ??= loadFx());

export interface TestHub {
  dir: string;
  store: RecordStore;
  blobs: BlobFiles;
  port: ClientPort;
  url: string;
  /** `clock.shift` moves the store's time forward (leases, code expiry, grace periods). */
  clock: { shift: number; now(): number };
  /** An admin client's API. */
  admin: Api;
  adminClient: Client;
  api(token?: string): Api;
  gc(): void;
  close(): Promise<void>;
}

const open: TestHub[] = [];

/** A store and its client port; closed by `closeTestHubs` (call it in afterEach). */
export async function testHub(opts: Partial<StoreOptions> & { maxBlobSize?: number; dir?: string } = {}): Promise<TestHub> {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'fr-records-'));
  const clock = { shift: 0, now: () => Date.now() / 1000 + clock.shift };
  const { maxBlobSize, dir: _dir, ...storeOpts } = opts;
  const store = openStore(dir, { fx: await testFx(), clock: clock.now, publicUrl: () => 'http://hub.test:7424', ...storeOpts });
  const blobs = openBlobs(dir, { maxSize: maxBlobSize });
  const port = await startClientPort(store, blobs, { host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${port.port}`;
  const admin = store.createClient({ name: 'Admin', kind: 'browser', scopes: ['read', 'write', 'search', 'admin'] });
  let closed = false;
  const h: TestHub = {
    dir,
    store,
    blobs,
    port,
    url,
    clock,
    admin: api(url, admin.token),
    adminClient: admin.client,
    api: (token) => api(url, token),
    gc: () => port.gc(),
    close: async () => {
      if (closed) {
        return;
      }
      closed = true;
      await port.close();
      store.close();
      if (!opts.dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
  open.push(h);
  return h;
}

export async function closeTestHubs(): Promise<void> {
  for (const h of open.splice(0)) {
    await h.close();
  }
}

/** Makes a client with the given scopes and kinds through the admin API (a pairing code), and its API. */
export async function pairClient(
  t: TestHub,
  o: { name?: string; scopes?: Scope[]; kinds?: string[]; kind?: string; device?: string } = {},
): Promise<Api & { client: { id: string; name: string; kind: string; scopes: string[]; kinds: string[] } }> {
  const name = o.name ?? 'Device';
  const p = await t.admin.post('/v1/pairings', { name, scopes: o.scopes, kinds: o.kinds });
  const r = await t.api().post('/v1/pair', { code: p.body.code, name, kind: o.kind ?? 'device', device: o.device });
  if (r.status !== 201) {
    throw new Error(`pairing failed: ${JSON.stringify(r.body)}`);
  }
  return Object.assign(t.api(r.body.token), { client: r.body.client });
}

let n = 0;
/** A record body with sensible defaults: a journal entry at vector A's moment, a second later each call. */
export function rec(over: Record<string, unknown> = {}): Record<string, any> {
  const t = (over.time as number | undefined) ?? 1791460800 + n++;
  return { kind: 'journal.entry', time: t, created: t, updated: t, data: { emoji: '🌙', title: 'Night walk', markdown: 'Saw the moon rise' }, ...over };
}

export const sha = (buf: string | Uint8Array): string => createHash('sha256').update(buf).digest('hex');

/** A deterministic "embedding": a hashed bag of words in 768 dimensions, L2-normalised; like words, like vectors. */
export function fakeEmbed(text: string, dim = 768): Float32Array {
  const v = new Float32Array(dim);
  const words = String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2);
  for (const w of words) {
    const h = createHash('sha256').update(w).digest();
    for (let k = 0; k < 4; k++) {
      v[h.readUInt16LE(k * 2) % dim] += 1;
    }
  }
  if (!words.length) {
    v[0] = 1;
  }
  let s = 0;
  for (const x of v) {
    s += x * x;
  }
  for (let i = 0; i < dim; i++) {
    v[i] /= Math.sqrt(s);
  }
  return v;
}

export const b64 = (f32: Float32Array): string => {
  const buf = Buffer.alloc(f32.length * 4);
  f32.forEach((x, i) => buf.writeFloatLE(x, i * 4));
  return buf.toString('base64');
};
export const unb64 = (s: string): number[] => {
  const buf = Buffer.from(s, 'base64');
  return Array.from({ length: buf.length / 4 }, (_, i) => buf.readFloatLE(i * 4));
};

/** A worker that polls the port and answers every job with fakeEmbed vectors until stopped. */
export function fakeWorker(w: Api, o: { model?: string; onJob?: (job: any) => void } = {}): { stop(): Promise<void> } {
  const model = o.model ?? 'test/fake-embed';
  let running = true;
  async function step(): Promise<void> {
    const r = await w.get('/v1/worker/jobs?wait=1&max=8');
    for (const job of r.body.jobs ?? []) {
      o.onJob?.(job);
      const vectors =
        job.type === 'embed.query'
          ? job.inputs.map((s: string, i: number) => ({ part: String(i), vector: b64(fakeEmbed(s)) }))
          : [{ part: 'record', vector: b64(fakeEmbed(job.text)) }, ...job.media.map((m: { hash: string; role: string }) => ({ part: `blob:${m.hash}`, vector: b64(fakeEmbed(`${m.role} ${m.hash}`)) }))];
      await w.post(`/v1/worker/jobs/${job.id}`, { model, vectors });
    }
  }
  const loop = (async () => {
    await w.post('/v1/worker/heartbeat', { model, device: 'cpu', modalities: ['text'] });
    while (running) {
      try {
        await step();
      } catch (e) {
        if (running) {
          throw e;
        }
      }
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop.catch(() => undefined);
    },
  };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls `fn` until it answers something truthy; throws after `ms`. */
export async function until<T>(fn: () => T | Promise<T>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error('timed out');
    }
    await sleep(25);
  }
}
