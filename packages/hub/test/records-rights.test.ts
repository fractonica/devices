// A client leaving on its own, and what a held request does when its client's rights change (design unify-u1
// round 2, spec 13 §13.4): DELETE /v1/me, a revocation that ends a held feed request and a worker's poll at once, and a
// change of scopes or kinds that ends the client's event streams.

import { afterEach, describe, expect, it } from 'vitest';

import { closeTestHubs, pairClient, rec, sleep, testHub } from './records-util.ts';

afterEach(closeTestHubs);

describe('the client port: a client revokes itself', () => {
  it('DELETE /v1/me ends the token of any client; it stays in the list, and its records stay', async () => {
    const h = await testHub();
    const phone = await pairClient(h, { name: 'Phone', scopes: ['read', 'write'], kinds: ['journal.*'] });
    await phone.put('/v1/records/p1', rec());
    const viewer = await pairClient(h, { name: 'Viewer', scopes: ['read'] });

    // No admin scope is needed, and no write scope either.
    const gone = await viewer.del('/v1/me');
    expect(gone.status).toBe(200);
    expect(gone.body).toMatchObject({ id: viewer.client.id, name: 'Viewer' });
    expect(gone.body.revoked).toBeTypeOf('number');
    expect((await viewer.get('/v1/me')).status).toBe(401);
    expect((await viewer.del('/v1/me')).status).toBe(401); // once
    expect((await h.api().del('/v1/me')).status).toBe(401); // no token, no one to revoke

    expect((await phone.del('/v1/me')).status).toBe(200);
    expect((await phone.get('/v1/changes')).status).toBe(401);
    const list = (await h.admin.get('/v1/clients')).body.clients as { id: string; revoked?: number }[];
    expect(list.find((c) => c.id === phone.client.id)?.revoked).toBeTypeOf('number');
    expect(list.find((c) => c.id === viewer.client.id)?.revoked).toBeTypeOf('number');
    // The record keeps its source, and the admin still reads it.
    expect((await h.admin.get('/v1/records/p1')).body).toMatchObject({ id: 'p1', source: phone.client.id });
    // Another client is untouched, and only /v1/me takes the method.
    expect((await h.admin.get('/v1/me')).status).toBe(200);
    expect((await h.admin.del('/v1/me/x')).status).toBe(404);
  });
});

describe('the client port: a held request ends with its client\'s rights', () => {
  it('a revocation answers a held feed request and a worker\'s poll with 401 at once', async () => {
    const h = await testHub();
    const phone = await pairClient(h, { name: 'Phone', scopes: ['read', 'write'] });
    const worker = await pairClient(h, { name: 'Worker', kind: 'worker', scopes: ['worker', 'read'] });
    const other = await pairClient(h, { name: 'Other', scopes: ['read'] });
    const { cursor, epoch } = (await phone.get('/v1/changes')).body;

    const t0 = Date.now();
    const feed = phone.get(`/v1/changes?after=${cursor}&epoch=${epoch}&wait=25`);
    const jobs = worker.get('/v1/worker/jobs?wait=25');
    const bystander = other.get(`/v1/changes?after=${cursor}&wait=2`);
    await sleep(150);
    await h.admin.del(`/v1/clients/${phone.client.id}`);
    const r = await feed;
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('unauthorized');
    expect(Date.now() - t0).toBeLessThan(3000);

    await h.admin.del(`/v1/clients/${worker.client.id}`);
    expect((await jobs).status).toBe(401);
    expect(Date.now() - t0).toBeLessThan(3000);
    // Another client's hold goes on to its own end.
    const b = await bystander;
    expect(b.status).toBe(200);
    expect(b.body.changes).toEqual([]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
  });

  it('a client that revokes itself ends its own held request', async () => {
    const h = await testHub();
    const phone = await pairClient(h, { name: 'Phone', scopes: ['read', 'write'] });
    const t0 = Date.now();
    const feed = phone.get('/v1/changes?after=0&wait=25');
    await sleep(100);
    expect((await phone.del('/v1/me')).status).toBe(200);
    expect((await feed).status).toBe(401);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('a change of scopes or kinds reaches a held request and ends the client\'s event streams', async () => {
    const h = await testHub();
    const dash = await pairClient(h, { name: 'Dash', scopes: ['read'] });
    const { cursor } = (await dash.get('/v1/changes')).body;

    // Narrowed to sensor.* while it waits: the journal entry written next is not answered to it.
    const held = dash.get(`/v1/changes?after=${cursor}&wait=3`);
    const res = await fetch(`${h.url}/v1/events?token=${encodeURIComponent(dash.token!)}`);
    const reader = res.body!.getReader();
    const ended = (async () => {
      for (;;) {
        if ((await reader.read()).done) {
          return Date.now();
        }
      }
    })();
    await sleep(150);
    const t0 = Date.now();
    expect((await h.admin.patch(`/v1/clients/${dash.client.id}`, { kinds: ['sensor.*'] })).status).toBe(200);
    expect((await ended) - t0).toBeLessThan(2000); // the stream ended; an EventSource connects again under the new kinds
    await h.admin.put('/v1/records/j1', rec());
    await h.admin.put('/v1/records/s1', { kind: 'sensor.temperature', time: 1, created: 1, updated: 1, data: { celsius: 1 } });
    const r = await held;
    expect(r.status).toBe(200);
    expect(r.body.changes.map((c: { id: string }) => c.id)).toEqual(['s1']);

    // A rename changes no right: a stream stays open through it.
    const res2 = await fetch(`${h.url}/v1/events?token=${encodeURIComponent(dash.token!)}`);
    const reader2 = res2.body!.getReader();
    let over = false;
    void (async () => {
      for (;;) {
        if ((await reader2.read()).done) {
          over = true;
          return;
        }
      }
    })().catch(() => undefined);
    await sleep(100);
    await h.admin.patch(`/v1/clients/${dash.client.id}`, { name: 'Dashboard' });
    await sleep(300);
    expect(over).toBe(false);

    // The read scope taken away while a request is held: it answers 403 at once.
    const t1 = Date.now();
    const held2 = dash.get(`/v1/changes?after=${r.body.cursor}&wait=25`);
    await sleep(100);
    await h.admin.patch(`/v1/clients/${dash.client.id}`, { scopes: ['search'] });
    expect((await held2).status).toBe(403);
    expect(Date.now() - t1).toBeLessThan(3000);
    await sleep(50);
    expect(over).toBe(true);
  });
});
