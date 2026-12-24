// record_*, client_* and pairing_make (packages/protocol/src/ops/records.ts), spread into HANDLERS
// (packages/hub/src/ops.ts). The loopback side of the record store: each call acts as the hub's own client
// (LOCAL_CLIENT_ID, every scope), the same store the client port serves to signed-in clients (server.ts). An instant in
// an input (`time`, `since`) is read by the temporal core; a refusal of the store becomes the Result envelope's error.

import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';

import { type ErrorCode, FrError, type HttpsOpName, MAX_WAIT_S, PAIRING_SCOPES, type RecordOpName } from '@fractonica/protocol';
import { loadCore, TimeError, toInstant } from '@fractonica/time';

import type { Handler, HubContext, OpInput } from '../context.ts';
import { importJournal } from './import.ts';
import type { Records } from './index.ts';
import type { Client, RecordStore } from './store.ts';
import { ApiError } from './util.ts';

/** The one lock of record_import: two imports never run at once. */
const IMPORT_LOCK = 'records:import';

function part(hub: HubContext): Records {
  if (!hub.records) {
    throw new FrError('ENV_MISSING', 'this hub runs without a record store');
  }
  return hub.records;
}

/** The store's own refusal as an op error (spec 12 §12.11): the API's code is `details.reason`. */
export function opError(e: ApiError): FrError {
  const code: ErrorCode = e.status === 404 ? 'NOT_FOUND' : e.status === 503 ? 'ENV_MISSING' : e.status === 429 ? 'LOCKED' : 'INVALID_ARGS';
  return new FrError(code, e.message, {
    details: { reason: e.code, ...e.details },
    ...(e.status === 503 ? { hint: 'record_status says whether an embedding worker is connected; mode keyword needs none' } : {}),
    ...(e.status === 409 ? { hint: 'the stored record is in details.current: change that one and write it back' } : {}),
    ...(e.status === 410 ? { hint: 'read the feed again from the beginning: after 0, without epoch' } : {}),
  });
}

/** Runs a store call as the hub's own client. */
export async function local<T>(hub: HubContext, fn: (store: RecordStore, me: Client) => T | Promise<T>): Promise<T> {
  const store = part(hub).store();
  try {
    return await fn(store, store.local());
  } catch (e) {
    if (e instanceof ApiError) {
      throw opError(e);
    }
    throw e;
  }
}

/** An instant of an input as Unix seconds: a number is seconds; text is read by the temporal core. */
export async function seconds(v: number | string | undefined, name: string): Promise<number | undefined> {
  if (v === undefined) {
    return undefined;
  }
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) {
      throw new FrError('INVALID_ARGS', `${name} must be a finite number of Unix seconds`);
    }
    return v;
  }
  try {
    return Number(toInstant(await loadCore(), v).t) / 1e6;
  } catch (e) {
    if (e instanceof TimeError) {
      throw new FrError('INVALID_ARGS', `${name}: ${e.message}`, { details: { reason: e.reason, ...e.details } });
    }
    throw e;
  }
}

/** JSON given as a value (REST, MCP) or as JSON text (the CLI). */
function json(v: unknown, name: string): unknown {
  if (typeof v !== 'string') {
    return v;
  }
  try {
    return JSON.parse(v) as unknown;
  } catch (e) {
    throw new FrError('INVALID_ARGS', `${name} is not valid JSON: ${(e as Error).message}`);
  }
}

/** Resolves at the first of `names` or after `ms`. */
function eventOrTimeout(emitter: EventEmitter, names: string[], ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      for (const n of names) {
        emitter.off(n, done);
      }
      resolve();
    };
    const timer = setTimeout(done, ms);
    for (const n of names) {
      emitter.once(n, done);
    }
  });
}

/** The base URL of a pairing link given by hand: http or https, no path, query or credentials. */
function checkHubUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new FrError('INVALID_ARGS', 'hub_url is not a URL (http://192.0.2.10:7424)');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new FrError('INVALID_ARGS', 'hub_url must be http://<host>:<port> or https://<host>:<port>, with nothing after it');
  }
  return url.origin;
}

export const RECORD_HANDLERS: Record<RecordOpName, Handler> = {
  record_status: (_input, hub) => {
    const records = part(hub);
    const status = records.status();
    if (status.state !== 'open') {
      return status;
    }
    return { ...status, worker: records.store().workerStatus() };
  },

  record_list: async (input: OpInput<'record_list'>, hub) => {
    const since = await seconds(input.since, 'since');
    const until = await seconds(input.until, 'until');
    return local(hub, (store, me) => store.listRecords(me, { kind: input.kind, source: input.source, tag: input.tag, since, until, q: input.q, limit: input.limit, cursor: input.cursor }));
  },

  record_get: (input: OpInput<'record_get'>, hub) => local(hub, (store, me) => store.getRecord(me, input.id)),

  record_put: async (input: OpInput<'record_put'>, hub) => {
    const time = await seconds(input.time, 'time');
    const end = await seconds(input.end, 'end');
    const data = json(input.data, 'data') ?? {};
    const blobs = json(input.blobs, 'blobs');
    return local(hub, (store, me) => {
      const id = input.id ?? randomUUID();
      const now = store.clock();
      let cur: ReturnType<RecordStore['getRecord']> | null = null;
      try {
        cur = store.getRecord(me, id);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 404) {
          throw e;
        }
      }
      const { status, record, changed } = store.putRecord(me, id, {
        kind: input.kind,
        time: time ?? cur?.time ?? now,
        end,
        zone: input.zone,
        data,
        text: input.text,
        tags: input.tags,
        blobs,
        created: input.created ?? cur?.created ?? now,
        // A write of the hub's own wins over the stored version, also when that one's clock ran ahead.
        updated: input.updated ?? Math.max(now, cur ? cur.updated + 0.001 : 0),
      });
      return { created: status === 201, changed, record };
    });
  },

  record_delete: (input: OpInput<'record_delete'>, hub) => local(hub, (store, me) => ({ record: store.deleteRecord(me, input.id).record })),

  record_changes: (input: OpInput<'record_changes'>, hub) =>
    local(hub, async (store, me) => {
      const args = { after: input.after, epoch: input.epoch, kind: input.kind, limit: input.limit };
      const deadline = Date.now() + Math.min(input.wait_s, MAX_WAIT_S) * 1000;
      let out = store.changes(me, args);
      // A change of a kind the filter leaves out wakes the wait without an answer: it goes on to the deadline.
      while (!out.changes.length && Date.now() < deadline && !store.closing) {
        await eventOrTimeout(store.events, ['change', 'closing'], deadline - Date.now());
        if (store.closing) {
          break;
        }
        out = store.changes(me, args);
      }
      return out;
    }),

  record_kinds: (_input, hub) => local(hub, (store, me) => store.kinds(me)),

  record_search: async (input: OpInput<'record_search'>, hub) => {
    const since = await seconds(input.since, 'since');
    const until = await seconds(input.until, 'until');
    return local(hub, (store, me) => store.search(me, { query: input.query, mode: input.mode, kinds: input.kind, since, until, limit: input.limit }));
  },

  record_retry: (_input, hub) => local(hub, (store) => store.retryParked()),

  record_import: async (input: OpInput<'record_import'>, hub) => {
    const records = part(hub);
    const store = records.store();
    const blobs = records.blobs();
    const job = hub.jobs.start('records', [], [IMPORT_LOCK], async (ctx) => {
      ctx.log(`import ${input.from}${input.dry_run ? ' (dry run)' : ''}`);
      const report = await importJournal(store, blobs, input, { stage: ctx.stage, progress: ctx.progress, signal: ctx.signal });
      ctx.log(`${report.mode}: ${report.records.written} records written, ${report.records.kept} kept, ${report.blobs.copied} files (${report.blobs.bytes} B), ${report.blobs.missing} missing, ${report.clients.written} clients, ${report.vectors} vectors`);
      for (const w of report.warnings) {
        ctx.log(`warning: ${w}`, 'err');
      }
      return report;
    });
    return hub.jobs.wait(job.job_id, Math.min(input.wait_s ?? 0, MAX_WAIT_S));
  },

  client_list: (_input, hub) => local(hub, (store) => ({ clients: store.listClients() })),

  client_update: (input: OpInput<'client_update'>, hub) =>
    local(hub, (store) => {
      if (input.name === undefined && input.scopes === undefined && input.kinds === undefined) {
        throw new FrError('INVALID_ARGS', 'give what to change: name, scopes or kinds');
      }
      return store.patchClient(input.id, { name: input.name, scopes: input.scopes, kinds: input.kinds });
    }),

  client_revoke: (input: OpInput<'client_revoke'>, hub) => local(hub, (store) => store.revokeClient(input.id)),

  pairing_make: (input: OpInput<'pairing_make'>, hub) => {
    const url = input.hub_url !== undefined ? checkHubUrl(input.hub_url) : part(hub).url();
    if (!url) {
      throw new FrError('ENV_MISSING', 'the client port is not listening, so no client could redeem a code', { hint: 'fr hub status says why; or give hub_url' });
    }
    // A browser is a screen, a button, a speaker: something anybody may pick up. It is a device and nothing more.
    const browser = input.kind === 'browser';
    return local(hub, (store) => {
      const made = store.createPairing({ name: input.name, kind: input.kind, scopes: input.scopes ?? (browser ? ['node'] : PAIRING_SCOPES), kinds: input.kinds, ttl: input.ttl_s }, url);
      if (!browser) {
        return { ...made, url };
      }
      const page = (at: string) => `${at}/device#code=${made.code}${input.name ? `&name=${encodeURIComponent(input.name)}` : ''}`;
      const byName = input.hub_url === undefined ? part(hub).nameUrl() : null;
      return { ...made, url, page: page(byName ?? url), ...(byName && byName !== url ? { page_addr: page(url) } : {}) };
    });
  },
};

export const HTTPS_HANDLERS: Record<HttpsOpName, Handler> = {
  client_cert: (input: OpInput<'client_cert'>, hub) => part(hub).https(input.renew),
};
