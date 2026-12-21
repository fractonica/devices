// The embedding worker's protocol, the vector feed and search (spec 12 §12.7, §12.8). Ported from the journal hub's
// test/worker.test.mjs: a fake worker stands in for the model.

import { afterEach, describe, expect, it } from 'vitest';

import { type TestHub, b64, closeTestHubs, fakeEmbed, fakeWorker, pairClient, rec, sha, testHub, unb64, until } from './records-util.ts';

const workers: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const w of workers.splice(0)) {
    await w.stop();
  }
  await closeTestHubs();
});

const workerOf = (h: TestHub) => pairClient(h, { name: 'GPU box', kind: 'worker', scopes: ['worker'] });

describe('records: the worker', () => {
  it('leases, requeue after 120 s, park after 3 failures, retry', async () => {
    const h = await testHub();
    const w = await workerOf(h);
    await h.admin.put('/v1/records/r1', rec({ data: { emoji: '🌙', title: 'Night walk', markdown: 'Saw the moon rise' } }));

    const j1 = await w.get('/v1/worker/jobs?max=8');
    expect(j1.body.jobs).toHaveLength(1);
    const job = j1.body.jobs[0];
    expect(job.type).toBe('embed.record');
    expect(job.record.id).toBe('r1');
    expect(job.text).toBe('title: 🌙 Night walk | text: Saw the moon rise');
    expect(job.media).toEqual([]);
    expect((await w.get('/v1/worker/jobs')).body.jobs).toEqual([]); // leased: not handed out twice

    // three expired leases park it
    for (let i = 1; i <= 2; i++) {
      h.clock.shift += 121;
      expect((await w.get('/v1/worker/jobs')).body.jobs[0]?.id).toBe(job.id);
    }
    h.clock.shift += 121;
    expect((await w.get('/v1/worker/jobs')).body.jobs).toEqual([]);
    let st = await h.admin.get('/v1/worker');
    expect(st.body.queue.parked).toBe(1);
    expect(st.body.parked[0].record).toBe('r1');
    expect(st.body.parked[0].error).toBe('lease expired');

    // retry parked; an error with retry requeues, retry: false parks at once
    expect((await h.admin.post('/v1/worker/retry', {})).body.requeued).toBe(1);
    const j2 = (await w.get('/v1/worker/jobs')).body.jobs[0];
    await w.post(`/v1/worker/jobs/${j2.id}`, { error: 'GPU busy', retry: true });
    const j3 = (await w.get('/v1/worker/jobs')).body.jobs[0];
    expect(j3.id).toBe(j2.id);
    await w.post(`/v1/worker/jobs/${j3.id}`, { error: 'cannot decode', retry: false });
    st = await h.admin.get('/v1/worker');
    expect(st.body.parked[0].error).toBe('cannot decode');
    expect((await w.post('/v1/worker/jobs/j_nope', { model: 'm', vectors: [] })).status).toBe(404);
    expect((await h.admin.get('/v1/worker/jobs')).status).toBe(403); // the worker scope is needed
    expect((await w.get('/v1/worker')).status).toBe(403); // and admin for its status
    // A parked job goes back by itself when its record changes.
    await h.admin.put('/v1/records/r1', rec({ updated: h.clock.now(), data: { markdown: 'rewritten' } }));
    expect((await h.admin.get('/v1/worker')).body.queue).toMatchObject({ parked: 0, queued: 1 });
  });

  it('query jobs come before record jobs; /v1/embed', async () => {
    const h = await testHub();
    const w = await workerOf(h);
    const r503 = await h.admin.post('/v1/embed', { inputs: ['moon'], dim: 256 });
    expect(r503.status).toBe(503);
    expect(r503.body.error.code).toBe('unavailable');
    expect(r503.headers.get('retry-after')).toBeTruthy();

    for (let i = 0; i < 3; i++) {
      await h.admin.put(`/v1/records/q${i}`, rec());
    }
    await w.post('/v1/worker/heartbeat', { model: 'test/fake', device: 'cpu', modalities: ['text'] });
    expect((await h.api().get('/v1')).body.embedding.worker).toBe(true);
    const pending = h.admin.post('/v1/embed', { inputs: ['the huge orange moon over the river', 'a walk'], task: 'query', dim: 128 });
    await until(async () => (await h.admin.get('/v1/worker')).body.queue.queries === 1);
    const jobs = (await w.get('/v1/worker/jobs?max=2')).body.jobs;
    expect(jobs[0].type).toBe('embed.query');
    expect(jobs[0].inputs).toEqual(['the huge orange moon over the river', 'a walk']);
    expect(jobs[0].task).toBe('query');
    expect(jobs[1].type).toBe('embed.record');
    const full = [fakeEmbed('the huge orange moon over the river'), fakeEmbed('a walk')];
    await w.post(`/v1/worker/jobs/${jobs[0].id}`, { model: 'test/fake', vectors: full.map((v, i) => ({ part: String(i), vector: b64(v) })) });
    const r = await pending;
    expect(r.status).toBe(200);
    expect(r.body.dim).toBe(128);
    expect(r.body.model).toBe('test/fake');
    const v0 = unb64(r.body.vectors[0]);
    expect(v0).toHaveLength(128);
    expect(Math.abs(Math.hypot(...v0) - 1)).toBeLessThan(1e-5);
    const k = Math.hypot(...full[0].slice(0, 128));
    expect(Math.abs(v0[5] - full[0][5] / k)).toBeLessThan(1e-6); // truncated, then normalised again
    expect((await h.admin.post('/v1/embed', { inputs: [] })).status).toBe(400);
    expect((await h.admin.post('/v1/embed', { inputs: ['x'], dim: 100 })).status).toBe(400);
  });

  it('vectors: feed, dim truncation, forget entries, a model change restarts vrev', async () => {
    const h = await testHub();
    const w = await workerOf(h);
    const photo = Buffer.from('a photo');
    const ph = sha(photo);
    await h.admin.put(`/v1/blobs/${ph}`, photo, { 'Content-Type': 'image/jpeg' });
    await h.admin.put('/v1/records/v1', rec({ updated: 1, created: 1, blobs: [{ hash: ph, type: 'image/jpeg', size: photo.length, role: 'photo' }] }));
    await h.admin.put('/v1/records/v2', rec({ updated: 1, created: 1 }));
    const seenJobs: any[] = [];
    let worker = fakeWorker(w, { model: 'test/a', onJob: (j) => seenJobs.push(j) });
    workers.push(worker);
    await until(async () => (await h.admin.get('/v1/vectors?dim=768')).body.vectors.length === 3);
    const media = seenJobs.find((j) => j.record?.id === 'v1').media;
    expect(media).toEqual([{ hash: ph, type: 'image/jpeg', role: 'photo', url: `/v1/blobs/${ph}` }]);
    // the worker may fetch the media it was handed
    expect((await w.get(media[0].url)).status).toBe(200);

    const feed = await h.admin.get('/v1/vectors?dim=256');
    expect(feed.body.model).toBe('test/a');
    expect(feed.body.dim).toBe(256);
    expect(feed.body.vectors.map((v: { record: string; part: string }) => `${v.record}/${v.part}`).sort()).toEqual([`v1/blob:${ph}`, 'v1/record', 'v2/record']);
    for (const v of feed.body.vectors) {
      const x = unb64(v.vector);
      expect(x).toHaveLength(256);
      expect(Math.abs(Math.hypot(...x) - 1)).toBeLessThan(1e-5);
    }
    expect((await h.admin.get('/v1/vectors?dim=300')).status).toBe(400);
    const page = await h.admin.get('/v1/vectors?after=0&limit=2');
    expect(page.body.vectors).toHaveLength(2);
    expect(page.body.more).toBe(true);
    const cursor = feed.body.cursor;

    // an edit drops the old vectors (one forget entry) and the new ones follow
    await h.admin.put('/v1/records/v2', rec({ updated: 2, created: 1, data: { markdown: 'a different text' } }));
    await until(async () => (await h.admin.get(`/v1/vectors?after=${cursor}`)).body.vectors.length === 2);
    const after = (await h.admin.get(`/v1/vectors?after=${cursor}`)).body.vectors;
    expect(after.map((v: { record: string; part: string | null; vector: string | null }) => [v.record, v.part, v.vector === null])).toEqual([
      ['v2', null, true],
      ['v2', 'record', false],
    ]);
    expect(after[0].vrev).toBeLessThan(after[1].vrev);

    // a change that leaves the embedded text alone keeps the vectors
    const c2 = (await h.admin.get('/v1/vectors')).body.cursor;
    await h.admin.put('/v1/records/v2', rec({ updated: 3, created: 1, tags: ['new tag'], data: { markdown: 'a different text' } }));
    expect((await h.admin.get(`/v1/vectors?after=${c2}`)).body.vectors).toEqual([]);

    // a delete leaves one forget entry
    await h.admin.del('/v1/records/v1');
    const del = (await h.admin.get(`/v1/vectors?after=${c2}`)).body.vectors;
    expect(del.map((v: { record: string; part: string | null; vector: string | null }) => [v.record, v.part, v.vector])).toEqual([['v1', null, null]]);

    // the worker comes back with another model: everything is embedded again and vrev restarts
    await worker.stop();
    const held = (await h.admin.get('/v1/vectors')).body;
    const before = held.cursor;
    const feedCursor = (await h.admin.get('/v1/changes')).body;
    expect(feedCursor.epoch).toBe(held.epoch);
    expect((await h.admin.get(`/v1/vectors?after=${before}&epoch=${held.epoch}`)).body.vectors).toEqual([]);
    worker = fakeWorker(w, { model: 'test/b' });
    workers.push(worker);
    await until(async () => (await h.api().get('/v1')).body.embedding.model === 'test/b');
    await until(async () => (await h.admin.get('/v1/vectors')).body.vectors.length === 1);
    const fresh = await h.admin.get('/v1/vectors');
    expect(fresh.body.model).toBe('test/b');
    expect(fresh.body.vectors.map((v: { record: string; part: string; vrev: number }) => [v.record, v.part, v.vrev])).toEqual([['v2', 'record', 1]]);
    expect(fresh.body.cursor).toBeLessThan(before);
    // A vector cursor sent with its epoch is refused after the restart of the numbers (spec 12 §12.8); the change
    // feed's cursor of the same epoch is not: no record changed.
    expect(fresh.body.epoch).not.toBe(held.epoch);
    const stale = await h.admin.get(`/v1/vectors?after=${before}&epoch=${held.epoch}`);
    expect(stale.status).toBe(410);
    expect(stale.body.error).toMatchObject({ code: 'gone', details: { epoch: fresh.body.epoch, vrev: fresh.body.cursor } });
    expect((await h.admin.get(`/v1/vectors?after=0&epoch=${held.epoch}`)).status).toBe(200);
    const feed2 = await h.admin.get(`/v1/changes?after=${feedCursor.cursor}&epoch=${feedCursor.epoch}`);
    expect(feed2.status).toBe(200);
    expect(feed2.body).toMatchObject({ changes: [], cursor: feedCursor.cursor, epoch: fresh.body.epoch });
  });

  it('vectors are kept across a restart of the store', async () => {
    const h = await testHub();
    const w = await workerOf(h);
    await h.admin.put('/v1/records/k1', rec({ data: { markdown: 'kept across a restart' } }));
    const worker = fakeWorker(w);
    workers.push(worker);
    await until(async () => (await h.admin.get('/v1/worker')).body.vectors === 1);
    const before = (await h.admin.get('/v1/vectors?dim=768')).body;
    await worker.stop();
    // Close the store only, and open the same folder again.
    const { openStore } = await import('../src/records/store.ts');
    const { testFx } = await import('./records-util.ts');
    await h.port.close();
    h.store.close();
    const again = openStore(h.dir, { fx: await testFx() });
    try {
      const feed = again.vectorsFeed(again.local(), { dim: 768 });
      expect(feed.vectors).toEqual(before.vectors);
      expect(feed.model).toBe('test/fake-embed');
      expect(again.workerStatus()).toMatchObject({ vectors: 1, records: 1, connected: false });
    } finally {
      again.close();
    }
  });

  it('search: keyword (accents and case ignored), auto, semantic with a fake worker', async () => {
    const h = await testHub();
    const entries = {
      moon: { emoji: '🌙', title: 'Night walk', markdown: 'The moon rose huge and orange over the river' },
      cafe: { emoji: '☕', title: 'Café Noir', markdown: 'Crème brûlée and an espresso with Ana' },
      code: { emoji: '💻', title: 'Refactor', markdown: 'Rewrote the sync engine; tests pass' },
    };
    for (const [id, data] of Object.entries(entries)) {
      await h.admin.put(`/v1/records/${id}`, rec({ data }));
    }
    await h.admin.put('/v1/records/usage1', { kind: 'computer.usage', time: 5, created: 5, updated: 5, text: 'Xcode — FractonicaKit.swift', data: { app: 'Xcode' } });

    const kw = await h.admin.post('/v1/search', { query: 'CAFE creme', mode: 'auto' });
    expect(kw.status).toBe(200);
    expect(kw.body.mode).toBe('keyword');
    expect(kw.body.results[0].record.id).toBe('cafe');
    expect(kw.body.results[0].score).toBeGreaterThan(0);
    expect(kw.body.results[0].score).toBeLessThanOrEqual(1);
    expect((await h.admin.post('/v1/search', { query: 'xcode' })).body.results.map((r: { record: { id: string } }) => r.record.id)).toEqual(['usage1']);
    expect((await h.admin.post('/v1/search', { query: 'xcode', kinds: ['journal.*'] })).body.results).toEqual([]);
    expect((await h.admin.post('/v1/search', { query: 'moon', mode: 'semantic' })).status).toBe(503);
    expect((await h.admin.post('/v1/search', {})).status).toBe(400);

    const w = await workerOf(h);
    workers.push(fakeWorker(w));
    await until(async () => (await h.admin.get('/v1/worker')).body.records === 4);
    const sem = await h.admin.post('/v1/search', { query: 'the huge orange moon', mode: 'auto', limit: 2 });
    expect(sem.status).toBe(200);
    expect(sem.body.mode).toBe('semantic');
    expect(sem.body.results).toHaveLength(2);
    expect(sem.body.results[0].record.id).toBe('moon');
    expect(sem.body.results[0].part).toBe('record');
    expect(sem.body.results[0].score).toBeGreaterThan(sem.body.results[1].score);
    const only = await h.admin.post('/v1/search', { query: 'espresso', kinds: ['computer.*'] });
    expect(only.body.results.map((r: { record: { kind: string } }) => r.record.kind)).toEqual(['computer.usage']);
    await h.admin.del('/v1/records/moon');
    const gone = await h.admin.post('/v1/search', { query: 'the huge orange moon' });
    expect(gone.body.results.some((r: { record: { id: string } }) => r.record.id === 'moon')).toBe(false); // tombstones are never searched
  });

  it('video posters follow their video; fewer parts than media are fine; heartbeat extras', async () => {
    const h = await testHub();
    const w = await workerOf(h);
    const hb = await w.post('/v1/worker/heartbeat', { model: 'test/m', device: 'mps', dtype: 'bf16', version: '0.3.0', modalities: ['text', 'image'] });
    expect(hb.body).toEqual({ ok: true });
    const st = await h.admin.get('/v1/worker');
    expect(st.body.dtype).toBe('bf16');
    expect(st.body.version).toBe('0.3.0');

    const vid = Buffer.from('video bytes');
    const pos = Buffer.from('poster bytes');
    const [vh, ph] = [sha(vid), sha(pos)];
    await h.admin.put(`/v1/blobs/${vh}`, vid, { 'Content-Type': 'video/quicktime' });
    await h.admin.put(`/v1/blobs/${ph}`, pos, { 'Content-Type': 'image/jpeg' });
    await h.admin.put(
      '/v1/records/vid',
      rec({
        blobs: [
          { hash: ph, type: 'image/jpeg', size: pos.length, role: 'poster' },
          { hash: vh, type: 'video/quicktime', size: vid.length, role: 'video', duration: 3, poster: ph },
        ],
      }),
    );
    const job = (await w.get('/v1/worker/jobs')).body.jobs[0];
    expect(job.media).toEqual([
      { hash: vh, type: 'video/quicktime', role: 'video', url: `/v1/blobs/${vh}`, duration: 3, poster: ph },
      { hash: ph, type: 'image/jpeg', role: 'poster', url: `/v1/blobs/${ph}`, video: vh },
    ]);
    expect((await w.get(`/v1/blobs/${ph}`)).status).toBe(200);
    // the video did not decode and the worker left it out: only the record part comes back
    const r = await w.post(`/v1/worker/jobs/${job.id}`, { model: 'test/m', vectors: [{ part: 'record', vector: b64(fakeEmbed(job.text)) }] });
    expect(r.body).toEqual({ ok: true });
    expect((await h.admin.get('/v1/vectors')).body.vectors.map((v: { part: string }) => v.part)).toEqual(['record']);
    expect((await h.admin.get('/v1/worker')).body.queue.queued).toBe(0);
  });
});
