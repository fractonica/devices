// The client port's sign-in (design unify-u1 D3, D16; spec 13): pairing codes, tokens, scopes, kinds, delegated pairing,
// and what the port answers to a caller without a token. Ported from the journal hub's test/pairing.test.mjs.

import { afterEach, describe, expect, it } from 'vitest';

import { sha256 } from '../src/records/util.ts';
import { closeTestHubs, pairClient, rec, testHub } from './records-util.ts';

afterEach(closeTestHubs);

const CODE_RE = /^[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/;

describe('the client port: pairing', () => {
  it('codes: single use, expiry, the same device pairing again, the rate limit', async () => {
    const h = await testHub();

    const info = await h.api().get('/v1');
    expect(info.status).toBe(200);
    expect(info.body.api).toBe(1);
    expect(info.body.hub.id).toMatch(/^h_[0-9A-Z]{26}$/);
    expect(info.body.embedding.dims).toEqual([768, 512, 256, 128]);
    expect(info.body.embedding.worker).toBe(false);
    expect((await h.api().get('/v1/me')).status).toBe(401);

    const p = await h.admin.post('/v1/pairings', { name: 'A phone' });
    expect(p.status).toBe(201);
    expect(p.body.code).toMatch(CODE_RE);
    expect(p.body.link).toBe(`fractonica://pair?hub=${encodeURIComponent('http://hub.test:7424')}&code=${p.body.code}`);

    // case-insensitive, dashes and spaces ignored
    const code = p.body.code.toLowerCase().replace('-', ' ');
    const r = await h.api().post('/v1/pair', { code, name: 'iPhone 17 Pro', kind: 'device', platform: 'iOS 26.1', device: 'DEV-1' });
    expect(r.status).toBe(201);
    expect(r.body.token).toMatch(/^fxh_/);
    expect(r.body.client.scopes).toEqual(['read', 'write', 'search']);
    expect(r.body.client.kinds).toEqual(['*']);
    expect(r.body.client.name).toBe('iPhone 17 Pro');
    expect(r.body.hub.id).toBe(info.body.hub.id);
    // Only the hash of the token is stored.
    const row = h.store.db.prepare('SELECT token_hash FROM clients WHERE id = ?').get(r.body.client.id) as { token_hash: string };
    expect(row.token_hash).toBe(sha256(r.body.token));
    expect(JSON.stringify(h.store.db.prepare('SELECT * FROM clients').all())).not.toContain(r.body.token);
    expect(JSON.stringify(h.store.listClients())).not.toContain('token');

    expect((await h.api(r.body.token).get('/v1/me')).body.id).toBe(r.body.client.id);
    const paired = h.store.getClient(r.body.client.id)!;
    expect(paired.paired).toBe(paired.created);

    // single use
    expect((await h.api().post('/v1/pair', { code: p.body.code })).status).toBe(404);

    // the same device pairs again: the same client, a new token, the old one dead
    h.clock.shift += 100;
    const p2 = await h.admin.post('/v1/pairings', {});
    const r2 = await h.api().post('/v1/pair', { code: p2.body.code, name: 'iPhone 17 Pro', device: 'DEV-1' });
    expect(r2.body.client.id).toBe(r.body.client.id);
    expect((await h.api(r.body.token).get('/v1/me')).status).toBe(401);
    expect((await h.api(r2.body.token).get('/v1/me')).status).toBe(200);
    // and says so: when it paired, not only that it is known
    const again = h.store.getClient(r.body.client.id)!;
    expect(again.created).toBe(paired.created);
    expect(again.paired).toBeGreaterThanOrEqual(paired.paired! + 100);

    // expiry
    const p3 = await h.admin.post('/v1/pairings', { ttl: 60 });
    h.clock.shift += 61;
    expect((await h.api().post('/v1/pair', { code: p3.body.code })).status).toBe(404);
    h.clock.shift -= 61;
    expect((await h.admin.post('/v1/pairings', { ttl: 5 })).status).toBe(400);

    // more than 10 wrong codes a minute from one address
    for (let i = 0; i < 9; i++) {
      expect((await h.api().post('/v1/pair', { code: 'ZZZZ-ZZZZ' })).status).toBe(404);
    }
    expect((await h.api().post('/v1/pair', { code: 'ZZZZ-ZZZZ' })).status).toBe(429);
    const p4 = await h.admin.post('/v1/pairings', {});
    expect((await h.api().post('/v1/pair', { code: p4.body.code })).status).toBe(429); // even a right code waits out the minute
    h.clock.shift += 61;
    expect((await h.api().post('/v1/pair', { code: p4.body.code })).status).toBe(201);
  });

  it('a link may carry another base URL; a client ignores what it does not know in it', async () => {
    const h = await testHub();
    const p = h.store.createPairing({ name: 'Elsewhere' }, 'https://hub.example:8443');
    expect(p.link).toBe(`fractonica://pair?hub=${encodeURIComponent('https://hub.example:8443')}&code=${p.code}`);
    const url = new URL(p.link);
    expect([url.protocol, url.host, url.searchParams.get('hub'), url.searchParams.get('code')]).toEqual(['fractonica:', 'pair', 'https://hub.example:8443', p.code]);
  });

  it('delegated pairing: a device pairs its dispatch, a service limited to dispatch.* records', async () => {
    const h = await testHub();
    const phone = await pairClient(h, { name: 'iPhone' });
    const p = await phone.post('/v1/pairings', { name: 'Fractonica Dispatch' });
    expect(p.status).toBe(201);
    expect(p.body.code).toMatch(CODE_RE);
    expect(p.body.expires - h.clock.now()).toBeLessThanOrEqual(1801);
    // what a client without admin may not hand out
    expect((await phone.post('/v1/pairings', { kinds: ['journal.*'] })).status).toBe(403);
    expect((await phone.post('/v1/pairings', { kinds: ['dispatch.*', 'journal.entry'] })).status).toBe(403);
    expect((await phone.post('/v1/pairings', { scopes: ['read', 'search'] })).status).toBe(403);
    expect((await phone.post('/v1/pairings', { scopes: ['admin'] })).status).toBe(403);
    expect((await phone.post('/v1/pairings', { kind: 'worker' })).status).toBe(403);
    expect((await phone.post('/v1/pairings', { ttl: 7200 })).status).toBe(400);
    // a read-only client pairs nothing
    const reader = await pairClient(h, { name: 'Dashboard', scopes: ['read'] });
    expect((await reader.post('/v1/pairings', {})).status).toBe(403);

    const r = await h.api().post('/v1/pair', { code: p.body.code, name: 'studio' });
    expect(r.status).toBe(201);
    expect(r.body.client.kind).toBe('service');
    expect(r.body.client.scopes).toEqual(['read', 'write']);
    expect(r.body.client.kinds).toEqual(['dispatch.*']);
    const dispatch = h.api(r.body.token);
    // it reads and writes dispatch.* only
    const calls = { kind: 'dispatch.calls', time: 1, created: 1, updated: 1, data: { enabled: true, calls: [] } };
    expect((await phone.put('/v1/records/dispatch.calls.a', calls)).status).toBe(201);
    await phone.put('/v1/records/j1', rec());
    const seen = await dispatch.get('/v1/changes?after=0');
    expect(seen.body.changes.map((c: { id: string }) => c.id)).toEqual(['dispatch.calls.a']);
    expect((await dispatch.put('/v1/records/dispatch.status.x', { ...calls, kind: 'dispatch.status' })).status).toBe(201);
    expect((await dispatch.put('/v1/records/j2', rec())).status).toBe(403);
    // and not the phone's record (not journal.*: only its writer edits it)
    expect((await dispatch.put('/v1/records/dispatch.calls.a', { ...calls, updated: 2 })).status).toBe(403);
    // the phone sees the dispatch's status
    expect((await phone.get('/v1/changes?after=0')).body.changes.some((c: { id: string }) => c.id === 'dispatch.status.x')).toBe(true);
  });
});

describe('the client port: clients, scopes and kinds', () => {
  it('clients: admin only; list with counts, rename, narrow, revoke', async () => {
    const h = await testHub();
    const dev = await pairClient(h, { name: 'Mac' });
    expect((await dev.get('/v1/clients')).status).toBe(403);
    // without admin, only a dispatch service can be paired, nothing else
    expect((await dev.post('/v1/pairings', { kinds: ['*'] })).status).toBe(403);
    expect((await dev.post('/v1/pairings', { kind: 'device' })).status).toBe(403);
    await dev.put('/v1/records/a', rec());
    await dev.put('/v1/records/b', rec());
    const list = await h.admin.get('/v1/clients');
    const mac = list.body.clients.find((c: { id: string }) => c.id === dev.client.id);
    expect(mac.records).toBe(2);
    expect(mac.lastSeen).toBeGreaterThan(0);
    const renamed = await h.admin.patch(`/v1/clients/${dev.client.id}`, { name: 'Studio Mac', scopes: ['read'] });
    expect(renamed.body.name).toBe('Studio Mac');
    expect(renamed.body.scopes).toEqual(['read']);
    expect((await dev.put('/v1/records/c', rec())).status).toBe(403);
    expect((await h.admin.patch(`/v1/clients/${dev.client.id}`, { scopes: ['root'] })).status).toBe(400);
    expect((await h.admin.patch('/v1/clients/c_nobody', { name: 'x' })).status).toBe(404);
    const gone = await h.admin.del(`/v1/clients/${dev.client.id}`);
    expect(gone.status).toBe(200);
    expect(gone.body.revoked).toBeGreaterThan(0);
    expect((await dev.get('/v1/me')).status).toBe(401);
    expect((await h.admin.del(`/v1/clients/${dev.client.id}`)).status).toBe(404); // revoked already
    expect((await h.admin.get('/v1/records')).body.records).toHaveLength(2); // its records stay
    // and it stays in the list, so they keep a name
    expect((await h.admin.get('/v1/clients')).body.clients.find((c: { id: string }) => c.id === dev.client.id).name).toBe('Studio Mac');
  });

  it('writes outside a client\'s kinds are 403, reads leave them out', async () => {
    const h = await testHub();
    const sensor = await pairClient(h, { name: 'Thermo', kind: 'service', scopes: ['write'], kinds: ['sensor.*'] });
    const reader = await pairClient(h, { name: 'Dash', scopes: ['read'], kinds: ['sensor.*'] });
    const t0 = 1791460800;
    const s = await sensor.put(`/v1/records/temp:studio:${t0}`, { kind: 'sensor.temperature', time: t0, created: t0, updated: t0, data: { celsius: 21.5, where: 'studio' } });
    expect(s.status).toBe(201);
    expect(s.body.source).toBe(sensor.client.id);
    const j = await sensor.put('/v1/records/j1', rec());
    expect(j.status).toBe(403);
    expect(j.body.error.code).toBe('forbidden');
    expect((await sensor.get('/v1/records')).status).toBe(403); // no read scope
    await h.admin.put('/v1/records/j2', rec());
    const seen = await reader.get('/v1/records');
    expect(seen.body.records.map((r: { kind: string }) => r.kind)).toEqual(['sensor.temperature']);
    expect((await reader.get('/v1/records/j2')).status).toBe(404);
    const ch = await reader.get('/v1/changes');
    expect(ch.body.changes.map((r: { id: string }) => r.id)).toEqual([`temp:studio:${t0}`]);
    expect((await reader.put('/v1/records/x', rec({ kind: 'sensor.temperature' }))).status).toBe(403); // no write scope
    expect((await reader.post('/v1/search', { query: 'x' })).status).toBe(403); // no search scope
    const kinds = await h.admin.get('/v1/kinds');
    const k = kinds.body.kinds.find((x: { kind: string }) => x.kind === 'sensor.temperature');
    expect(k.count).toBe(1);
    expect(k.sources).toEqual([{ id: sensor.client.id, name: 'Thermo', count: 1 }]);
    expect((await reader.get('/v1/kinds')).body.kinds.map((x: { kind: string }) => x.kind)).toEqual(['sensor.temperature']);
  });
});

describe('the client port: what it answers without a token', () => {
  it('only GET /v1 and POST /v1/pair; everything else is 401, and nothing outside /v1 exists', async () => {
    const h = await testHub();
    await h.admin.put('/v1/records/r1', rec());
    const anon = h.api();
    const paths: [string, 'get' | 'post' | 'put' | 'del' | 'patch'][] = [
      ['/v1/me', 'get'],
      ['/v1/records', 'get'],
      ['/v1/records/r1', 'get'],
      ['/v1/records/r1', 'put'],
      ['/v1/records/r1', 'del'],
      ['/v1/records/batch', 'post'],
      ['/v1/changes', 'get'],
      ['/v1/kinds', 'get'],
      ['/v1/clients', 'get'],
      ['/v1/clients/c_local', 'patch'],
      ['/v1/pairings', 'post'],
      ['/v1/blobs/check', 'post'],
      [`/v1/blobs/${'a'.repeat(64)}`, 'get'],
      ['/v1/search', 'post'],
      ['/v1/embed', 'post'],
      ['/v1/vectors', 'get'],
      ['/v1/worker', 'get'],
      ['/v1/worker/jobs', 'get'],
      ['/v1/worker/heartbeat', 'post'],
      ['/v1/events', 'get'],
    ];
    for (const [path, method] of paths) {
      const r = await anon[method](path, method === 'get' || method === 'del' ? undefined : {});
      expect([path, method, r.status]).toEqual([path, method, 401]);
      expect(r.body.error.code).toBe('unauthorized');
    }
    expect(h.port.counters.unauthorized).toBe(paths.length);
    for (const bad of ['fxh_wrong', 'c_local', '']) {
      expect((await h.api(bad).get('/v1/me')).status).toBe(401);
    }
    // The hub's own client has no token to present.
    expect(h.store.authenticate(null)).toBeNull();
    expect(h.store.authenticate('c_local')).toBeNull();
    // Nothing but /v1: no web pages, no file of this machine.
    for (const path of ['/', '/index.html', '/v2', '/v1x', '/api/v1/op/hub_status', '/../etc/passwd']) {
      const r = await h.admin.get(path);
      expect([path, r.status]).toEqual([path, 404]);
    }
    expect((await h.admin.get('/v1/nope')).status).toBe(404);
    // A browser page may ask first (CORS preflight).
    const pre = await fetch(`${h.url}/v1/records`, { method: 'OPTIONS' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
    // GET /v1 says nothing of a network when the store is given none (the hub part gives it one).
    expect(Object.keys((await anon.get('/v1')).body).sort()).toEqual(['api', 'embedding', 'hub']);
  });

  it('an unexpected error answers 500 without its message', async () => {
    const h = await testHub();
    const seen: unknown[] = [];
    await h.port.close();
    const { startClientPort } = await import('../src/records/server.ts');
    const broken = Object.create(h.store) as typeof h.store;
    broken.kinds = () => {
      throw new Error('secret path /srv/someone/hub-data');
    };
    const port = await startClientPort(broken, h.blobs, { host: '127.0.0.1', port: 0, onError: (e) => seen.push(e) });
    try {
      const res = await fetch(`http://127.0.0.1:${port.port}/v1/kinds`, { headers: { Authorization: `Bearer ${h.admin.token}` } });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: { code: 'internal', message: 'the hub failed to answer this request' } });
      expect(text).not.toContain('someone');
      expect(seen).toHaveLength(1);
    } finally {
      await port.close();
    }
  });
});
