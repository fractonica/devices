// The change feed and live updates of the record store (spec 12 §12.6, §12.9): paging by change number, long polls,
// Server-Sent Events. Ported from the journal hub's test/changes.test.mjs.

import { afterEach, describe, expect, it } from 'vitest';

import { closeTestHubs, pairClient, rec, sleep, testHub } from './records-util.ts';

afterEach(closeTestHubs);

describe('records: the change feed', () => {
  it('pages by rev, includes tombstones, filters kinds, and its cursor covers the changes a filter left out', async () => {
    const h = await testHub();
    for (let i = 0; i < 5; i++) {
      await h.admin.put(`/v1/records/c${i}`, rec());
    }
    await h.admin.put('/v1/records/s1', { kind: 'sensor.temperature', time: 1, created: 1, updated: 1, data: { celsius: 1 } });
    await h.admin.del('/v1/records/c1');

    const p1 = await h.admin.get('/v1/changes?after=0&limit=3');
    expect(p1.body.changes.map((r: { id: string }) => r.id)).toEqual(['c0', 'c2', 'c3']); // a record appears once, at its latest change
    expect(p1.body.more).toBe(true);
    const p2 = await h.admin.get(`/v1/changes?after=${p1.body.cursor}&limit=2`);
    expect(p2.body.changes.map((r: { id: string }) => r.id)).toEqual(['c4', 's1']);
    expect(p2.body.more).toBe(true);
    const p3 = await h.admin.get(`/v1/changes?after=${p2.body.cursor}&limit=3`);
    expect(p3.body.changes.map((r: { id: string; deleted: boolean }) => [r.id, r.deleted])).toEqual([['c1', true]]); // the tombstone is in the feed
    expect(p3.body.more).toBe(false);
    const revs = [...p1.body.changes, ...p2.body.changes, ...p3.body.changes].map((r: { rev: number }) => r.rev);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));

    const sensors = await h.admin.get('/v1/changes?kind=sensor.*');
    expect(sensors.body.changes.map((r: { id: string }) => r.id)).toEqual(['s1']);
    expect(sensors.body.cursor).toBe(p3.body.cursor);
    const none = await h.admin.get(`/v1/changes?after=${p3.body.cursor}`);
    expect(none.body).toEqual({ changes: [], cursor: p3.body.cursor, more: false, epoch: p1.body.epoch });
    expect((await h.admin.get('/v1/changes?after=x')).status).toBe(400);
  });

  it('wait holds the request until something changes', async () => {
    const h = await testHub();
    await h.admin.put('/v1/records/w0', rec());
    const { cursor } = (await h.admin.get('/v1/changes')).body;

    const t0 = Date.now();
    const pending = h.admin.get(`/v1/changes?after=${cursor}&wait=10`);
    await sleep(200);
    await h.admin.put('/v1/records/w1', rec());
    const r = await pending;
    expect(r.body.changes.map((x: { id: string }) => x.id)).toEqual(['w1']);
    expect(Date.now() - t0).toBeLessThan(5000);

    const t1 = Date.now();
    const empty = await h.admin.get(`/v1/changes?after=${r.body.cursor}&wait=1`);
    expect(empty.body.changes).toEqual([]);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(900); // held for the wait time
  });

  it('a wait ends at once when the port closes', async () => {
    const h = await testHub();
    const t0 = Date.now();
    const pending = h.admin.get('/v1/changes?wait=20').catch((e: unknown) => e);
    await sleep(150);
    await h.close();
    await pending;
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

describe('records: Server-Sent Events', () => {
  async function stream(url: string, signal: AbortSignal) {
    const res = await fetch(url, { signal });
    const reader = res.body!.getReader();
    let text = '';
    return {
      res,
      text: () => text,
      readUntil: async (re: RegExp, ms = 5000) => {
        const end = Date.now() + ms;
        while (!re.test(text)) {
          if (Date.now() > end) {
            throw new Error(`no ${String(re)} in:\n${text}`);
          }
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          text += Buffer.from(value).toString();
        }
        return re.test(text);
      },
    };
  }

  it('change and worker events; only the kinds the client reads; the stream ends when the client is revoked', async () => {
    const h = await testHub();
    const ac = new AbortController();
    try {
      const s = await stream(`${h.url}/v1/events?token=${encodeURIComponent(h.admin.token!)}`, ac.signal);
      expect(s.res.headers.get('content-type')).toBe('text/event-stream');
      await s.readUntil(/event: worker\ndata: \{"connected":false\}/);
      await h.admin.put('/v1/records/e1', rec());
      expect(await s.readUntil(/event: change\ndata: \{"rev":\d+,"id":"e1","kind":"journal.entry","deleted":false\}/)).toBe(true);

      const sensors = await pairClient(h, { name: 'Dash', scopes: ['read'], kinds: ['sensor.*'] });
      const s2 = await stream(`${h.url}/v1/events?token=${encodeURIComponent(sensors.token!)}`, ac.signal);
      await s2.readUntil(/event: worker/);
      await h.admin.put('/v1/records/e2', rec());
      await h.admin.put('/v1/records/t1', { kind: 'sensor.temperature', time: 1, created: 1, updated: 1, data: { celsius: 1 } });
      await s2.readUntil(/"id":"t1"/);
      expect(s2.text()).not.toContain('"id":"e2"');
      expect(s2.text()).not.toContain('event: clients'); // an admin's event
      expect(h.port.counters.streams).toBe(2);

      // Revoked: the stream ends with the token.
      await h.admin.del(`/v1/clients/${sensors.client.id}`);
      expect(await s2.readUntil(/never/, 3000)).toBe(false);
      // No token, no stream.
      expect((await fetch(`${h.url}/v1/events`)).status).toBe(401);
    } finally {
      ac.abort();
    }
  });
});
