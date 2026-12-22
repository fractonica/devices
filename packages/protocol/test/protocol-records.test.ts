// UNIFY-1 stage 1 (design unify-u1 D2-D4, D10; ops/records.ts): the fourteen ops of the record store and the hub's
// clients, on `fr records …`; their input schemas; the 'records' job kind; hub_status `records`; and the REGISTRY_HASH
// they move.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CLIENT_KINDS,
  CLIENT_PORT,
  CLIENT_SCOPES,
  ClientSchema,
  findOp,
  HubStatusSchema,
  JOB_KINDS,
  MAX_WAIT_S,
  type OpDef,
  OPS,
  PAIRING_SCOPES,
  RECORD_OPS,
  RecordImportSchema,
  RecordSchema,
  RecordsStatusSchema,
  REGISTRY_HASH,
  REGISTRY_INPUTS_HASH,
  registryHashOf,
  registryInputsHashOf,
} from '../src/index.ts';
import { beforePhone } from './before-phone.ts';

const NAMES = ['record_status', 'record_list', 'record_get', 'record_put', 'record_delete', 'record_changes', 'record_kinds', 'record_search', 'record_retry', 'record_import', 'client_list', 'client_update', 'client_revoke', 'pairing_make'];
const input = (name: string) => findOp(name)!.input;

const RECORD = {
  id: 'entry-1',
  kind: 'journal.entry',
  time: 1791460800.25,
  end: null,
  zone: 'Europe/Kyiv',
  data: { emoji: '🌙', title: 'Night walk' },
  text: null,
  tags: ['walk'],
  blobs: [{ hash: 'a'.repeat(64), type: 'image/jpeg', size: 3, role: 'photo', width: 4, height: 3 }],
  created: 1791460800,
  updated: 1791460801,
  deleted: false,
  source: 'c_01JZ',
  editor: 'c_local',
  rev: 7,
  fx: { stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι', clock: '34η 29ι 8λ', pentad: { index: 1, name: 'Pentad II', short: '⬠II', helion: 2 }, helion: { number: 34, name: 'Jesse' } },
};

describe('UNIFY-1 ops: records and clients (design unify-u1)', () => {
  it('adds fourteen ops at the end, on `fr records …`, every one on the hub that is asked, and moves REGISTRY_HASH', () => {
    const ops = beforePhone(OPS) as readonly OpDef[]; // PHONE-1 came after (protocol-phone.test.ts pins the current ones)
    expect(ops).toHaveLength(153);
    expect(ops.slice(-14).map((o) => o.name)).toEqual(NAMES);
    expect(RECORD_OPS.map((o) => o.name)).toEqual(NAMES);
    expect(RECORD_OPS.every((o) => o.target === 'hub')).toBe(true);
    expect(Object.fromEntries(RECORD_OPS.map((o) => [o.name, [o.cli.path.join(' '), ...((o.cli as { positional?: string[] }).positional ?? [])].join(' ')]))).toEqual({
      record_status: 'records status',
      record_list: 'records ls',
      record_get: 'records get id',
      record_put: 'records put id',
      record_delete: 'records rm id',
      record_changes: 'records changes',
      record_kinds: 'records kinds',
      record_search: 'records search query',
      record_retry: 'records retry',
      record_import: 'records import from',
      client_list: 'records clients',
      client_update: 'records client set id',
      client_revoke: 'records client revoke id',
      pairing_make: 'records pair',
    });
    expect(Object.fromEntries(RECORD_OPS.map((o) => [o.name, `${o.kind} ${o.tier}`]))).toEqual({
      record_status: 'query read',
      record_list: 'query read',
      record_get: 'query read',
      record_put: 'command mutate',
      record_delete: 'command mutate',
      record_changes: 'wait read',
      record_kinds: 'query read',
      record_search: 'query read',
      record_retry: 'command mutate',
      record_import: 'job mutate',
      client_list: 'query read',
      client_update: 'command mutate',
      client_revoke: 'command mutate',
      pairing_make: 'command mutate',
    });
    expect(RECORD_OPS.filter((o) => (o as OpDef).destructive).map((o) => o.name)).toEqual(['record_delete', 'client_revoke']);
    expect(RECORD_OPS.filter((o) => (o as OpDef).mcp?.idempotent).map((o) => o.name)).toEqual(['record_retry', 'client_update']);
    // No op names boards, and none moves a file between hubs: the journal folder of an import is read where it is.
    for (const o of RECORD_OPS as readonly OpDef[]) {
      expect(o.summary.length, o.name).toBeLessThan(1000);
      expect(o.boards, o.name).toBeUndefined();
      expect(o.files, o.name).toBeUndefined();
      expect(o.across, o.name).toBeUndefined();
    }
    expect(JOB_KINDS).toContain('records');
    expect(CLIENT_PORT).toBe(7424);
    expect(MAX_WAIT_S).toBe(110);

    // The ops before them keep their inputs and where they run: without the fourteen the registry is SPEC 3.0.0's.
    const before = ops.slice(0, -14);
    expect(registryInputsHashOf(before)).toBe('03204e7864ae');
    expect(registryHashOf(before)).toBe('e2741a9b831f');
    // Stage 3 (design unify-u1-stage3 D1) added the scopes `devices` and `node` to pairing_make and client_update.
    expect(registryInputsHashOf(ops)).toBe('caa5d41eb0b6');
    expect(registryHashOf(ops)).toBe('0ff812bfa7ef');
    expect(REGISTRY_INPUTS_HASH).not.toBe('caa5d41eb0b6');
    expect(REGISTRY_HASH).not.toBe('0ff812bfa7ef');
  });

  it('no op takes or answers a token, and no input names a file of a record', () => {
    const shapes = JSON.stringify(RECORD_OPS.map((o) => [z.toJSONSchema(o.input), o.output ? z.toJSONSchema(o.output) : null]));
    expect(shapes).not.toMatch(/"token"|token_hash|"secret"|"password"/);
    expect(findOp('pairing_make')!.summary).toContain('never by an op');
    expect(findOp('client_list')!.summary).toContain('Never a token');
  });

  it('record_put: an id and a kind are checked; data and blobs are JSON or JSON text; an instant is a number or text', () => {
    const put = input('record_put');
    expect(put.parse({ kind: 'journal.entry' })).toEqual({ kind: 'journal.entry' });
    expect(put.parse({ id: 'temp:studio:1791460800', kind: 'sensor.temperature', data: { celsius: 21.5 }, time: 1791460800, tags: ['studio'] })).toMatchObject({ data: { celsius: 21.5 }, time: 1791460800 });
    expect(put.parse({ kind: 'bench.note', data: '{"a":1}', blobs: '[]', time: 'now', end: 'α#6 β#4 γ#4 δ#2 ε#7 34η' })).toMatchObject({ data: '{"a":1}', blobs: '[]', time: 'now' });
    for (const bad of [{}, { kind: 'Journal' }, { kind: 'journal' }, { kind: 'a.b', id: 'bad id' }, { kind: 'a.b', id: 'x'.repeat(129) }, { kind: 'a.b', data: [1] }, { kind: 'a.b', tags: 'one' }, { kind: 'a.b', time: '' }, { kind: 'a.b', updated: 'now' }]) {
      expect(put.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(input('record_get').safeParse({ id: 'ok.id_1:2-3' }).success).toBe(true);
    expect(input('record_get').safeParse({}).success).toBe(false);
    expect(input('record_delete').safeParse({ id: 'a/b' }).success).toBe(false);
  });

  it('record_list, record_changes and record_search: defaults and bounds', () => {
    expect(input('record_list').parse({})).toEqual({ limit: 50 });
    expect(input('record_list').parse({ kind: ['journal.*', 'sensor.temperature'], source: ['c_local'], tag: ['walk'], since: 1791460800, until: '2026-10-09', q: 'moon', limit: 500, cursor: 'abc' })).toMatchObject({ limit: 500 });
    expect(input('record_list').safeParse({ limit: 501 }).success).toBe(false);
    expect(input('record_list').safeParse({ kind: ['Bad Kind'] }).success).toBe(false);
    expect(input('record_changes').parse({})).toEqual({ after: 0, limit: 200, wait_s: 0 });
    expect(input('record_changes').parse({ after: 12, wait_s: 110, limit: 1000 })).toEqual({ after: 12, limit: 1000, wait_s: 110 });
    // The epoch that came with a cursor goes back with it (spec 12 §12.6); it is left out from 0.
    expect(input('record_changes').parse({ after: 12, epoch: 'e_01KD0000000000000000000000' })).toEqual({ after: 12, epoch: 'e_01KD0000000000000000000000', limit: 200, wait_s: 0 });
    expect(input('record_changes').safeParse({ after: 12, epoch: 7 }).success).toBe(false);
    for (const bad of [{ after: -1 }, { after: 1.5 }, { wait_s: 111 }, { limit: 1001 }]) {
      expect(input('record_changes').safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(input('record_search').parse({ query: 'the moon' })).toEqual({ query: 'the moon', mode: 'auto', limit: 20 });
    expect(input('record_search').safeParse({ query: '' }).success).toBe(false);
    expect(input('record_search').safeParse({ query: 'x', mode: 'fuzzy' }).success).toBe(false);
    expect(input('record_search').safeParse({ query: 'x', limit: 201 }).success).toBe(false);
  });

  it('record_import: a folder, off by default for a store with records, dry_run and verify', () => {
    expect(input('record_import').parse({ from: '/data/journal' })).toEqual({ from: '/data/journal', merge: false, dry_run: false, verify: false });
    expect(input('record_import').parse({ from: '/data/journal', merge: true, dry_run: true, verify: true, wait_s: 60 })).toMatchObject({ merge: true, dry_run: true, verify: true, wait_s: 60 });
    expect(input('record_import').safeParse({}).success).toBe(false);
    const report = { from: '/data/journal', mode: 'identity', dry_run: false, records: { read: 6, written: 6, kept: 0 }, blobs: { read: 4, copied: 3, present: 0, missing: 1, bytes: 81 }, clients: { read: 3, written: 3 }, vectors: 3, rev: 9, warnings: [] };
    expect(RecordImportSchema.safeParse(report).success).toBe(true);
    expect(RecordImportSchema.safeParse({ ...report, mode: 'copy' }).success).toBe(false);
  });

  it('clients and pairing: scopes and kinds are checked, a code lasts 30 s to 30 days', () => {
    expect(CLIENT_SCOPES).toEqual(['read', 'write', 'search', 'worker', 'admin', 'devices', 'node']);
    expect(PAIRING_SCOPES).toEqual(['read', 'write', 'search', 'devices', 'node']);
    expect(CLIENT_KINDS).toEqual(['device', 'service', 'worker', 'browser']);
    expect(input('pairing_make').parse({})).toEqual({ ttl_s: 600 });
    expect(input('pairing_make').parse({ name: 'GPU box', kind: 'worker', scopes: ['worker'], kinds: ['*'], ttl_s: 30, hub_url: 'http://192.0.2.10:7424' })).toMatchObject({ kind: 'worker', scopes: ['worker'], ttl_s: 30 });
    for (const bad of [{ scopes: ['root'] }, { kind: 'robot' }, { kinds: [] }, { kinds: ['Bad Kind'] }, { ttl_s: 29 }, { ttl_s: 30 * 86400 + 1 }, { name: '' }, { hub_url: '' }]) {
      expect(input('pairing_make').safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(input('client_update').parse({ id: 'c_01JZ8Q4T5V6W7X8Y9Z0A1B2C3D', name: 'Studio Mac', scopes: ['read'], kinds: ['journal.*'] })).toMatchObject({ scopes: ['read'] });
    for (const bad of [{}, { id: 'local' }, { id: 'c_x', scopes: ['root'] }, { id: 'c_x', kinds: [] }, { id: 'c_x', name: '' }]) {
      expect(input('client_update').safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(input('client_revoke').safeParse({ id: 'c_local' }).success).toBe(true); // the store refuses it, with its reason
    expect(input('client_revoke').safeParse({ id: 'h_x' }).success).toBe(false);
  });

  it('what the ops answer: a record with its fx, a client without a token, the status hub_status carries', () => {
    expect(RecordSchema.safeParse(RECORD).success).toBe(true);
    expect(RecordSchema.safeParse({ ...RECORD, fx: { stamp: null, clock: null, pentad: null, helion: null } }).success).toBe(true); // outside the catalogue
    expect(RecordSchema.safeParse({ ...RECORD, deleted: true, data: {}, blobs: [], tags: [], fx: null }).success).toBe(true);
    expect(RecordSchema.safeParse({ ...RECORD, rev: undefined }).success).toBe(false);
    expect(findOp('record_put')!.output!.safeParse({ created: true, changed: true, record: RECORD }).success).toBe(true);
    expect(findOp('record_changes')!.output!.safeParse({ changes: [RECORD], cursor: 7, more: false, epoch: 'e_01KD0000000000000000000000' }).success).toBe(true);
    expect(findOp('record_changes')!.output!.safeParse({ changes: [RECORD], cursor: 7, more: false }).success).toBe(false);
    expect(findOp('record_search')!.output!.safeParse({ mode: 'keyword', results: [{ record: RECORD, score: 0.8, part: null }] }).success).toBe(true);
    const client = { id: 'c_local', name: 'This hub', kind: 'service', platform: null, scopes: ['read', 'write', 'search', 'worker', 'admin'], kinds: ['*'], created: 1, lastSeen: null, records: 2 };
    expect(ClientSchema.safeParse(client).success).toBe(true);
    expect(ClientSchema.safeParse({ ...client, revoked: 5 }).success).toBe(true);
    expect(ClientSchema.safeParse({ ...client, scopes: ['devices', 'node'], node: { device_id: '02a0b1c2d3e4', alias: 'iphone', addr: 7 } }).success).toBe(true);
    expect(ClientSchema.safeParse({ ...client, scopes: ['root'] }).success).toBe(false);
    const status = { state: 'open', dir: '/h/records', port: 7424, url: 'http://192.0.2.10:7424', advert: { state: 'registered', name: 'Fractonica bench' }, store_id: 'h_01JZ', records: 2, tombstones: 0, rev: 2, clients: 1, blobs: 0, blob_bytes: 0, worker: { connected: false, model: 'm', queued: 0, parked: 0 } };
    expect(RecordsStatusSchema.safeParse(status).success).toBe(true);
    expect(RecordsStatusSchema.safeParse({ state: 'failed', error: 'file is not a database', dir: '/h/records', port: null, url: null }).success).toBe(true);
    expect(RecordsStatusSchema.safeParse({ ...status, state: 'broken' }).success).toBe(false);
    // hub_status carries it, and a hub from before UNIFY-1 has none.
    expect(HubStatusSchema.shape.records.safeParse(status).success).toBe(true);
    expect(HubStatusSchema.shape.records.safeParse(undefined).success).toBe(true);
  });
});

describe('list options that take commas (cli.commas)', () => {
  const bare = (s: z.ZodType): z.ZodType => (s instanceof z.ZodOptional || s instanceof z.ZodDefault ? bare(s.unwrap() as z.ZodType) : s);
  const items = (o: OpDef): [string, z.ZodType][] =>
    Object.entries(o.input.shape as Record<string, z.ZodType>).flatMap(([k, v]) => {
      const a = bare(v);
      return a instanceof z.ZodArray ? [[k, bare(a.element as z.ZodType)] as [string, z.ZodType]] : [];
    });

  it('are lists whose items never hold a comma, and every list of fixed words is one', () => {
    for (const o of OPS as unknown as readonly OpDef[]) {
      const lists = new Map(items(o));
      for (const f of o.cli.commas ?? []) {
        const item = lists.get(f);
        expect(item, `${o.name}.${f}`).toBeDefined();
        for (const text of [',', 'a,b', 'read,write', 'journal.*,sensor.*', 'K=a,b']) {
          expect(item!.safeParse(text).success, `${o.name}.${f} takes ${text}`).toBe(false);
        }
      }
      for (const [f, item] of lists) {
        if (item instanceof z.ZodEnum) {
          expect(o.cli.commas ?? [], `${o.name}.${f}`).toContain(f);
        }
      }
    }
    expect(findOp('client_update')!.cli.commas).toEqual(['scopes', 'kinds']);
  });
});
