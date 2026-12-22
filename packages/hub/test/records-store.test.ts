// The record store over its client port (design unify-u1 D1-D3, D16; spec 12): writes and the last-writer rule, the
// canonical form, ownership, batches, tombstones, lists, and `fx` from the temporal core. Ported from the journal hub's
// test/records.test.mjs, with what this hub adds: fx.helion, the clock rule on `updated`, the port's own 404.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { FX_SHAPE } from '../src/records/fx.ts';
import { canonicalRecord, contentHash, embeddingInput, normalizeRecord, searchable } from '../src/records/record.ts';
import { LOCAL_CLIENT_ID, openStore } from '../src/records/store.ts';
import { canonicalJSON } from '../src/records/util.ts';
import { closeTestHubs, pairClient, rec, sha, testFx, testHub } from './records-util.ts';

afterEach(closeTestHubs);

describe('records: writing', () => {
  it('PUT: create, idempotent retry, 409 on older, newer wins', async () => {
    const h = await testHub();
    const a = await pairClient(h, { name: 'iPhone' });
    const body = rec({ time: 1791460800.25, updated: 100, created: 100, zone: 'Europe/Kyiv', tags: ['walk'] });
    const r1 = await a.put('/v1/records/0b6c1d0e', body);
    expect(r1.status).toBe(201);
    expect(r1.body.source).toBe(a.client.id);
    expect(r1.body.editor).toBe(a.client.id);
    expect(r1.body.deleted).toBe(false);
    expect(r1.body.end).toBeNull();
    expect(r1.body.blobs).toEqual([]);
    expect(r1.body.rev).toBeGreaterThan(0);
    // SPEC 3 vector A (2026-10-08T12:00:00Z), a quarter of a second in: the core's own words.
    expect(r1.body.fx).toEqual({
      stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι',
      clock: '34η 29ι 8λ',
      pentad: { index: 1, name: 'Pentad II', short: '⬠II', helion: 2 },
      helion: { number: 34, name: 'Jesse' },
    });

    const again = await a.put('/v1/records/0b6c1d0e', { ...body, source: 'c_fake', rev: 5, unknown: 1 });
    expect(again.status).toBe(200);
    expect(again.body.rev).toBe(r1.body.rev); // an identical retry changes nothing
    expect(again.body.source).toBe(a.client.id); // the hub sets source

    const older = await a.put('/v1/records/0b6c1d0e', { ...body, updated: 99, data: { markdown: 'old' } });
    expect(older.status).toBe(409);
    expect(older.body.error.code).toBe('conflict');
    expect(older.body.error.details.current.data.markdown).toBe('Saw the moon rise');

    const newer = await a.put('/v1/records/0b6c1d0e', { ...body, updated: 101, data: { markdown: 'new' } });
    expect(newer.status).toBe(200);
    expect(newer.body.rev).toBeGreaterThan(r1.body.rev);
    expect((await a.get('/v1/records/0b6c1d0e')).body.data.markdown).toBe('new');

    // validation
    expect((await a.put('/v1/records/bad id', body)).status).toBe(400);
    expect((await a.put('/v1/records/x', { ...body, kind: 'Journal' })).status).toBe(400);
    expect((await a.put('/v1/records/x', { ...body, time: 'now' })).status).toBe(400);
    expect((await a.put('/v1/records/x', { ...body, data: { s: 'x'.repeat(1024 * 1024 + 1) } })).status).toBe(413);
    expect((await a.put('/v1/records/x', '{not json', { 'Content-Type': 'application/json' })).status).toBe(400);
  });

  it('PUT: an `updated` more than a day ahead of the hub is refused; a day is allowed', async () => {
    const h = await testHub();
    const now = h.clock.now();
    const ahead = await h.admin.put('/v1/records/future', rec({ updated: now + 2 * 86400 }));
    expect(ahead.status).toBe(400);
    expect(ahead.body.error.details.reason).toBe('updated_ahead');
    expect((await h.admin.get('/v1/records/future')).status).toBe(404);
    expect((await h.admin.put('/v1/records/soon', rec({ updated: now + 3600 }))).status).toBe(201);
    // `time` is when the thing happens: a plan for next year is fine.
    expect((await h.admin.put('/v1/records/plan', rec({ time: now + 365 * 86400, updated: now }))).status).toBe(201);
    // A delete of a record whose version is ahead still wins (the hub composes that tombstone itself).
    const del = await h.admin.del('/v1/records/soon');
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);
    expect(del.body.updated).toBeGreaterThan(now + 3600);
  });

  it('PUT: ties of updated go to the greater SHA-256 of the canonical JSON', async () => {
    const h = await testHub();
    const id = 'tie';
    const A = rec({ updated: 500, created: 500, data: { markdown: 'version A' } });
    const B = rec({ ...A, data: { markdown: 'version B' } });
    const hA = contentHash(normalizeRecord(id, A));
    const hB = contentHash(normalizeRecord(id, B));
    const [lo, hi] = hA < hB ? [A, B] : [B, A];
    expect((await h.admin.put(`/v1/records/${id}`, lo)).status).toBe(201);
    const up = await h.admin.put(`/v1/records/${id}`, hi);
    expect(up.status).toBe(200); // the greater hash replaces the smaller
    expect(up.body.data.markdown).toBe(hi.data.markdown);
    const down = await h.admin.put(`/v1/records/${id}`, lo);
    expect(down.status).toBe(409); // the smaller hash loses
    expect(down.body.error.details.current.data.markdown).toBe(hi.data.markdown);
  });

  it('the canonical form: key order and absent fields do not matter, and it is pinned byte for byte', () => {
    const x = { kind: 'a.b', time: 1, created: 1, updated: 1, data: { b: 1, a: [1, { d: 2, c: 3 }] } };
    const y = { updated: 1, created: 1, time: 1, kind: 'a.b', data: { a: [1, { c: 3, d: 2 }], b: 1 }, end: null, tags: [], blobs: [], deleted: false };
    expect(contentHash(normalizeRecord('k', x))).toBe(contentHash(normalizeRecord('k', y)));
    const text = '{"blobs":[],"created":1,"data":{"a":[1,{"c":3,"d":2}],"b":1},"deleted":false,"end":null,"id":"k","kind":"a.b","tags":[],"text":null,"time":1,"updated":1,"zone":null}';
    expect(canonicalRecord(normalizeRecord('k', x))).toBe(text);
    expect(contentHash(normalizeRecord('k', x))).toBe(sha(text));
    // Numbers as JSON.stringify writes them, keys by UTF-16 code units, undefined left out, non-ASCII as it is.
    expect(canonicalJSON({ b: 1.5, a: 1.0, é: 'ё', Z: undefined, A: [null, true, 1e21, -0] })).toBe('{"A":[null,true,1e+21,0],"a":1,"b":1.5,"é":"ё"}');
    // A tombstone carries nothing; a blob entry keeps only the fields the API names, in one order.
    const dead = normalizeRecord('k', { ...x, deleted: true, tags: ['t'], text: 'gone' });
    expect([dead.data, dead.text, dead.tags, dead.blobs]).toEqual([{}, null, [], []]);
    const withBlob = normalizeRecord('k', { ...x, blobs: [{ role: 'photo', extra: 1, size: 3, type: 'image/jpeg', hash: 'A'.repeat(64), width: 4 }] });
    expect(JSON.stringify(withBlob.blobs)).toBe(`[{"hash":"${'a'.repeat(64)}","type":"image/jpeg","size":3,"role":"photo","width":4}]`);
  });

  it('ownership: only the source edits, except journal.* which any writer may correct', async () => {
    const h = await testHub();
    const phone = await pairClient(h, { name: 'iPhone' });
    const mac = await pairClient(h, { name: 'Mac' });
    await phone.put('/v1/records/e1', rec({ updated: 1, created: 1 }));
    await phone.put('/v1/records/s1', { kind: 'sensor.temperature', time: 1, created: 1, updated: 1, data: { celsius: 20 } });
    const edit = await mac.put('/v1/records/e1', rec({ updated: 2, created: 1, data: { markdown: 'fixed on the Mac' } }));
    expect(edit.status).toBe(200);
    expect(edit.body.source).toBe(phone.client.id);
    expect(edit.body.editor).toBe(mac.client.id);
    expect((await mac.put('/v1/records/s1', { kind: 'sensor.temperature', time: 1, created: 1, updated: 2, data: { celsius: 0 } })).status).toBe(403);
    expect((await mac.del('/v1/records/s1')).status).toBe(403);
    // an admin may
    expect((await h.admin.put('/v1/records/s1', { kind: 'sensor.temperature', time: 1, created: 1, updated: 3, data: { celsius: 1 } })).status).toBe(200);
  });

  it('batch: each item decided as its own PUT', async () => {
    const h = await testHub();
    await h.admin.put('/v1/records/b2', rec({ updated: 10, created: 10 }));
    const r = await h.admin.post('/v1/records/batch', {
      records: [
        { id: 'b1', ...rec() },
        { id: 'b2', ...rec({ updated: 5, created: 5 }) },
        { id: 'b3', ...rec({ blobs: [{ hash: 'a'.repeat(64), type: 'image/jpeg', size: 3, role: 'photo' }] }) },
        { id: 'bad id!', ...rec() },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: { status: number }) => x.status)).toEqual([201, 409, 422, 400]);
    expect(r.body.results[0].record.id).toBe('b1');
    expect(r.body.results[1].error.code).toBe('conflict');
    expect(r.body.results[1].error.details.current.updated).toBe(10);
    expect(r.body.results[2].error.details.missing).toEqual(['a'.repeat(64)]);
    expect((await h.admin.post('/v1/records/batch', { records: Array.from({ length: 501 }, () => rec()) })).status).toBe(400);
  });

  it('422: a record naming missing blobs', async () => {
    const h = await testHub();
    const bytes = Buffer.from('photo bytes');
    const hash = sha(bytes);
    const missing = 'b'.repeat(64);
    const body = rec({
      blobs: [
        { hash, type: 'image/jpeg', size: bytes.length, role: 'photo' },
        { hash: missing, type: 'audio/mp4', size: 9, role: 'audio' },
      ],
    });
    await h.admin.put(`/v1/blobs/${hash}`, bytes, { 'Content-Type': 'image/jpeg' });
    const r = await h.admin.put('/v1/records/m1', body);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('unprocessable');
    expect(r.body.error.details.missing).toEqual([missing]);
    expect((await h.admin.get('/v1/records/m1')).status).toBe(404);
  });

  it('DELETE writes a tombstone: not listed, in the change feed', async () => {
    const h = await testHub();
    await h.admin.put('/v1/records/d1', rec({ tags: ['x'] }));
    const d = await h.admin.del('/v1/records/d1');
    expect(d.status).toBe(200);
    expect(d.body.deleted).toBe(true);
    expect(d.body.data).toEqual({});
    expect(d.body.blobs).toEqual([]);
    expect((await h.admin.get('/v1/records')).body.records).toHaveLength(0);
    expect((await h.admin.get('/v1/records/d1')).body.deleted).toBe(true);
    const ch = await h.admin.get('/v1/changes');
    expect(ch.body.changes.at(-1).deleted).toBe(true);
    expect((await h.admin.del('/v1/records/nope')).status).toBe(404);
  });

  it('tags are stored and answered as written (the apps\' sky:<event> tags are ordinary tags)', async () => {
    const h = await testHub();
    const tags = ['walk', 'sky:full-moon', 'sky:solar-eclipse'];
    expect((await h.admin.put('/v1/records/sky1', rec({ tags }))).status).toBe(201);
    expect((await h.admin.get('/v1/records/sky1')).body.tags).toEqual(tags);
  });
});

describe('records: reading', () => {
  it('list: newest first, filters, paging, keyword q', async () => {
    const h = await testHub();
    for (let i = 0; i < 7; i++) {
      await h.admin.put(`/v1/records/l${i}`, rec({ time: 1000 + i, tags: i % 2 ? ['odd'] : [], data: { markdown: i === 3 ? 'Crème brûlée at the CAFÉ' : 'plain' } }));
    }
    await h.admin.put('/v1/records/s', { kind: 'sensor.temperature', time: 2000, created: 1, updated: 1, data: { celsius: 3 } });
    const ids = async (path: string) => (await h.admin.get(path)).body.records.map((r: { id: string }) => r.id);
    const all = await h.admin.get('/v1/records?limit=3');
    expect(all.body.records.map((r: { id: string }) => r.id)).toEqual(['s', 'l6', 'l5']);
    expect(all.body.more).toBe(true);
    expect(await ids(`/v1/records?limit=3&cursor=${all.body.cursor}`)).toEqual(['l4', 'l3', 'l2']);
    expect(await ids('/v1/records?kind=journal.*&limit=1')).toEqual(['l6']);
    expect(await ids('/v1/records?kind=sensor.temperature')).toEqual(['s']);
    expect(await ids('/v1/records?tag=odd')).toEqual(['l5', 'l3', 'l1']);
    expect(await ids('/v1/records?since=1002&until=1004')).toEqual(['l4', 'l3', 'l2']);
    expect(await ids('/v1/records?q=cafe%20creme')).toEqual(['l3']);
    expect(await ids(`/v1/records?source=${h.adminClient.id}`)).toHaveLength(8);
    expect(await ids('/v1/records?source=c_nobody')).toHaveLength(0);
    expect((await h.admin.get('/v1/records?cursor=garbage')).status).toBe(400);
    expect((await h.admin.get('/v1/records?kind=Bad%20Kind')).status).toBe(400);
  });

  it('searchable text and what the worker embeds, by kind', () => {
    expect(searchable({ kind: 'journal.entry', data: { emoji: '🌙', title: 'Walk', markdown: 'body', transcript: 'said' }, text: 'ignored' })).toEqual({ title: '🌙 Walk', body: 'body\n\nsaid' });
    expect(searchable({ kind: 'sensor.note', data: { title: 'T', text: 'from data', summary: 's' }, text: null })).toEqual({ title: 'T', body: 'from data' });
    expect(searchable({ kind: 'sensor.note', data: { summary: 's' }, text: 'own text' })).toEqual({ title: '', body: 'own text' });
    expect(embeddingInput({ kind: 'sensor.temperature', data: { celsius: 3 }, text: null, blobs: [] })).toBeNull();
    const withText = embeddingInput({ kind: 'journal.entry', data: { markdown: 'only a body' }, text: null, blobs: [] });
    expect(withText?.text).toBe('title: none | text: only a body');
    const media = embeddingInput({ kind: 'journal.entry', data: {}, text: null, blobs: [{ hash: 'c'.repeat(64), type: 'audio/mp4', size: 1, role: 'audio', duration: 2 }, { hash: 'd'.repeat(64), type: 'text/plain', size: 1, role: 'file' }] });
    expect(media?.text).toBe('');
    expect(media?.media).toEqual([{ hash: 'c'.repeat(64), type: 'audio/mp4', role: 'audio', url: `/v1/blobs/${'c'.repeat(64)}`, duration: 2 }]);
  });
});

describe('records: fx', () => {
  it('reads through the temporal core; nothing is said outside the catalogue', async () => {
    const fx = await testFx();
    // The shape, then the SPEC version the vendored core answers (packages/time pins which one that is).
    expect(fx.version).toMatch(new RegExp(`^${FX_SHAPE}:3\\.\\d+\\.\\d+$`));
    const none = { stamp: null, clock: null, pentad: null, helion: null };
    expect(fx(-12e9)).toEqual(none);
    expect(fx(NaN)).toEqual(none);
    // Vector A is in the 2nd Helion of Pentad II: ten and a half Helions on is the Hypopentad, whose short form is its square alone.
    const hypo = fx(1791460800 + 10.5 * 18187.6);
    expect(hypo.pentad).toEqual({ index: 3, name: 'Hypopentad', short: '◻', helion: 3 });
    expect(hypo.helion).toEqual({ number: 45, name: 'Levi I' });
    expect(hypo.clock).toMatch(/^45η \d+ι \d+λ$/);
  });

  it('records stored with an older reading gain the new one when the store opens, without a change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fr-records-fx-'));
    try {
      const fx = await testFx();
      let store = openStore(dir, { fx });
      const me = store.local();
      store.putRecord(me, 'old', rec({ time: 1791460800.25 }));
      // As the journal hub stored it (shape 2, the old ladder): no `helion`, another stamp.
      store.db.prepare('UPDATE records SET fx = ?').run(JSON.stringify({ stamp: 'α#6 β#4 γ#9 δ#3 ε#5 34η 29ι', clock: '34η 29ι 21λ', pentad: null }));
      store.setMeta('fx_version', '2');
      const rev = store.getRecord(me, 'old').rev;
      store.close();
      store = openStore(dir, { fx });
      const r = store.getRecord(store.local(), 'old');
      expect(r.fx).toEqual({ stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι', clock: '34η 29ι 8λ', pentad: { index: 1, name: 'Pentad II', short: '⬠II', helion: 2 }, helion: { number: 34, name: 'Jesse' } });
      expect(r.rev).toBe(rev); // a derived field is not a change
      expect(store.getMeta('fx_version')).toBe(fx.version);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the hub\'s own client', () => {
  it('exists in every store, has every scope and no token, and cannot be revoked', async () => {
    const h = await testHub();
    const me = h.store.local();
    expect(me.id).toBe(LOCAL_CLIENT_ID);
    expect(me.scopes).toEqual(['read', 'write', 'search', 'worker', 'admin', 'devices', 'node']);
    const row = h.store.db.prepare('SELECT token_hash FROM clients WHERE id = ?').get(LOCAL_CLIENT_ID) as { token_hash: string | null };
    expect(row.token_hash).toBeNull();
    expect((await h.admin.del(`/v1/clients/${LOCAL_CLIENT_ID}`)).status).toBe(403);
    // A write of the hub's own is an ordinary record with the hub as its source.
    const { status, record } = h.store.putRecord(me, 'own', rec());
    expect(status).toBe(201);
    expect(record.source).toBe(LOCAL_CLIENT_ID);
    expect(h.store.counts()).toMatchObject({ records: 1, tombstones: 0, clients: 1 });
  });
});
