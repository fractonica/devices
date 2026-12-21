// The record store in a real hub process (design unify-u1 D2-D4): packages/hub/src/main.ts on ephemeral loopback
// ports with FR_HOME in a temp dir (real-hub.ts). The `listening` line names the client port, hub_status carries the
// store, the ops answer through POST /api/v1/op/<name> as the CLI and MCP reach them, a client pairs over the client
// port, and all of it is there again after a restart.

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { type RealHub, startRealHub } from './real-hub.ts';
import { api, rec } from './records-util.ts';

const hubs: RealHub[] = [];
afterEach(async () => {
  for (const h of hubs.splice(0)) {
    await h.stop();
  }
});

const clientPort = (h: RealHub) => Number(h.lines.findLast((l) => l.event === 'listening')!.client_port);

describe('the record store in a hub process', () => {
  it('listens on a client port, serves the ops and the port on one store, and keeps it across a restart', async () => {
    const h = await startRealHub();
    hubs.push(h);
    const port = clientPort(h);
    expect(port).toBeGreaterThan(0);
    expect(port).not.toBe(h.port);

    const status = await h.api.ok<any>('hub_status');
    expect(status.records).toMatchObject({ state: 'open', dir: join(h.home, 'records'), port, url: `http://127.0.0.1:${port}`, advert: { state: 'off' }, records: 0, clients: 0 });
    expect(status.warnings.filter((w: string) => /record store|client port/.test(w))).toEqual([]);
    expect(existsSync(join(h.home, 'records', 'records.db'))).toBe(true);

    // An op writes; a client that pairs over the port reads it, and writes back.
    const put = await h.api.ok<any>('record_put', { id: 'bench-1', kind: 'bench.note', text: 'written through the op API' });
    expect(put).toMatchObject({ created: true, record: { id: 'bench-1', source: 'c_local', rev: 1 } });
    const pairing = await h.api.ok<any>('pairing_make', { name: 'Phone' });
    expect(pairing.url).toBe(`http://127.0.0.1:${port}`);
    const anon = api(pairing.url);
    const info = (await anon.get('/v1')).body;
    expect(info).toMatchObject({ api: 1, hub: { id: status.records.store_id }, network: { hub: status.hub.id, name: status.hub.name, node_port: h.node.tcp, node_http_port: h.node.http } });
    const paired = await anon.post('/v1/pair', { code: pairing.code, device: 'DEV-1' });
    expect(paired.status).toBe(201);
    const phone = api(pairing.url, paired.body.token);
    expect((await phone.get('/v1/records/bench-1')).body).toMatchObject({ text: 'written through the op API', source: 'c_local' });
    expect((await phone.put('/v1/records/entry-1', rec({ time: 1791460800.25 }))).status).toBe(201);
    const got = await h.api.ok<any>('record_get', { id: 'entry-1' });
    expect(got).toMatchObject({ source: paired.body.client.id, fx: { stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι', helion: { number: 34, name: 'Jesse' } } });
    expect((await h.api.ok<any>('record_list', { kind: ['journal.*'] })).records.map((r: { id: string }) => r.id)).toEqual(['entry-1']);
    expect((await h.api.ok<any>('record_search', { query: 'moon rise' })).results.map((r: { record: { id: string } }) => r.record.id)).toEqual(['entry-1']);

    // Refusals come back in the Result envelope, with the store's reason.
    const missing = await h.api.call('record_get', { id: 'nope' });
    expect(missing).toMatchObject({ ok: false, error: { code: 'NOT_FOUND', details: { reason: 'not_found' } } });
    const badKind = await h.api.call('record_put', { kind: 'NotAKind' });
    expect(badKind).toMatchObject({ ok: false, error: { code: 'INVALID_ARGS' } });

    // A wait on the change feed, woken by a client's write over the other port.
    const waiting = h.api.ok<any>('record_changes', { after: 2, wait_s: 20 });
    await new Promise((r) => setTimeout(r, 150));
    await phone.put('/v1/records/entry-2', rec());
    const woken = await waiting;
    expect(woken.changes.map((c: { id: string }) => c.id)).toEqual(['entry-2']);
    // The client keeps the feed's epoch with its cursor (spec 12 §12.6); the op and the port name the same one.
    const kept = (await phone.get('/v1/changes')).body;
    expect(kept).toMatchObject({ cursor: 3, epoch: woken.epoch });
    expect(status.records.epoch).toBe(woken.epoch);

    // The API port answers nothing of /v1, and the client port nothing of the op API.
    expect((await fetch(`${h.url}/v1`)).status).toBe(404);
    expect((await fetch(`${pairing.url}/api/v1/op/hub_status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(404);

    // The same port, store and token after a restart.
    await h.restart();
    expect(clientPort(h)).toBeGreaterThan(0);
    const after = await h.api.ok<any>('hub_status');
    expect(after.records).toMatchObject({ state: 'open', records: 3, clients: 1, store_id: status.records.store_id, rev: 3 });
    const again = api(after.records.url, paired.body.token);
    expect((await again.get('/v1/me')).body.id).toBe(paired.body.client.id);
    expect((await again.get('/v1/changes?after=1')).body.changes.map((c: { id: string }) => c.id)).toEqual(['entry-1', 'entry-2']);
    expect((await h.api.ok<any>('client_list')).clients.map((c: { name: string }) => c.name).sort()).toEqual(['Phone', 'This hub']);

    // The restart began a new epoch, and the cursor the client held from before it is still good: the store went on.
    expect(after.records.epoch).not.toBe(kept.epoch);
    const on = await again.get(`/v1/changes?after=${kept.cursor}&epoch=${kept.epoch}`);
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ changes: [], cursor: 3, epoch: after.records.epoch });
    expect((await h.api.ok<any>('record_changes', { after: kept.cursor, epoch: kept.epoch })).epoch).toBe(after.records.epoch);
    // A cursor that is not from this store is refused on both sides.
    expect((await again.get('/v1/changes?after=3&epoch=e_00000000000000000000000000')).status).toBe(410);
    expect(await h.api.call('record_changes', { after: 3, epoch: 'e_00000000000000000000000000' })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGS', details: { reason: 'gone', rev: 3 } } });

    // The client leaves on its own: its token ends, and the hub lists it as revoked.
    expect((await again.del('/v1/me')).status).toBe(200);
    expect((await again.get('/v1/me')).status).toBe(401);
    expect((await h.api.ok<any>('record_status')).clients).toBe(0);
    expect((await h.api.ok<any>('client_list')).clients.find((c: { name: string }) => c.name === 'Phone').revoked).toBeTypeOf('number');
  }, 120_000);
});
