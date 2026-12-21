// Blobs of the record store (spec 12 §12.5): upload with the hash checked, Range, ETag, who may fetch, the grace
// period, the size limit, thumbnails. Ported from the journal hub's test/blobs.test.mjs.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { hashFile } from '../src/records/blobs.ts';
import { closeTestHubs, pairClient, rec, sha, testHub } from './records-util.ts';

afterEach(closeTestHubs);

let ffmpeg: string | null = null;
try {
  ffmpeg = execFileSync('/usr/bin/which', ['ffmpeg'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
} catch {
  // no ffmpeg: the thumbnail test is skipped
}

describe('records: blobs', () => {
  it('hash check, upload, Range, ETag, access, ?token=, and collection after the grace period', async () => {
    const h = await testHub();
    const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
    const hash = sha(bytes);
    const file = join(h.dir, 'blobs', hash.slice(0, 2), hash);

    expect((await h.admin.post('/v1/blobs/check', { hashes: [hash] })).body).toEqual({ missing: [hash] });
    const wrong = await h.admin.put(`/v1/blobs/${'0'.repeat(64)}`, bytes, { 'Content-Type': 'audio/mp4' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.details.actual).toBe(hash);
    expect((await h.admin.put('/v1/blobs/XYZ', bytes)).status).toBe(400);
    // A refused upload leaves nothing behind.
    expect(readdirSync(join(h.dir, 'blobs', 'tmp'))).toEqual([]);
    expect(existsSync(join(h.dir, 'blobs', '00'))).toBe(false);

    const up = await h.admin.put(`/v1/blobs/${hash}`, bytes, { 'Content-Type': 'audio/mp4' });
    expect(up.status).toBe(201);
    expect(up.body).toEqual({ hash, size: 1000, type: 'audio/mp4' });
    expect((await h.admin.put(`/v1/blobs/${hash}`, bytes, { 'Content-Type': 'audio/mp4' })).status).toBe(200);
    expect((await h.admin.post('/v1/blobs/check', { hashes: [hash] })).body).toEqual({ missing: [] });
    expect(existsSync(file)).toBe(true);
    expect(await hashFile(file)).toBe(hash);

    // Not named by any record yet: nobody reads it.
    expect((await h.admin.get(`/v1/blobs/${hash}`)).status).toBe(404);
    await h.admin.put('/v1/records/a1', rec({ blobs: [{ hash, type: 'audio/mp4', size: 1000, role: 'audio', duration: 1.5 }] }));

    const full = await h.admin.get(`/v1/blobs/${hash}`);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('audio/mp4');
    expect(full.headers.get('etag')).toBe(`"${hash}"`);
    expect(full.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.body).toEqual(bytes);

    const part = await h.admin.get(`/v1/blobs/${hash}`, { Range: 'bytes=10-19' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 10-19/1000');
    expect(part.body).toEqual(bytes.subarray(10, 20));
    expect((await h.admin.get(`/v1/blobs/${hash}`, { Range: 'bytes=-5' })).body).toEqual(bytes.subarray(995));
    expect((await h.admin.get(`/v1/blobs/${hash}`, { Range: 'bytes=990-' })).headers.get('content-range')).toBe('bytes 990-999/1000');
    expect((await h.admin.get(`/v1/blobs/${hash}`, { Range: 'bytes=2000-' })).status).toBe(416);
    expect((await h.admin.get(`/v1/blobs/${hash}`, { 'If-None-Match': `"${hash}"` })).status).toBe(304);
    const head = await fetch(`${h.url}/v1/blobs/${hash}`, { method: 'HEAD', headers: { Authorization: `Bearer ${h.admin.token}` } });
    expect([head.status, head.headers.get('content-length')]).toEqual([200, '1000']);

    // A reader of other kinds cannot fetch it; a browser's ?token= works for GET.
    const sensors = await pairClient(h, { scopes: ['read'], kinds: ['sensor.*'] });
    expect((await sensors.get(`/v1/blobs/${hash}`)).status).toBe(404);
    expect((await h.api().get(`/v1/blobs/${hash}?token=${encodeURIComponent(h.admin.token!)}`)).status).toBe(200);
    expect((await h.api().get(`/v1/records?token=${encodeURIComponent(h.admin.token!)}`)).status).toBe(401); // ?token= only for blobs and events
    // A writer without read uploads but does not fetch.
    const logger = await pairClient(h, { scopes: ['write'], kinds: ['journal.*'] });
    expect((await logger.get(`/v1/blobs/${hash}`)).status).toBe(404);
    expect((await sensors.put(`/v1/blobs/${hash}`, bytes)).status).toBe(403);

    // The record goes: the blob lives through the grace period, then is collected.
    await h.admin.del('/v1/records/a1');
    h.gc();
    expect(existsSync(file)).toBe(true);
    h.clock.shift += 24 * 3600 + 1;
    h.gc();
    expect(existsSync(file)).toBe(false);
    expect((await h.admin.post('/v1/blobs/check', { hashes: [hash] })).body).toEqual({ missing: [hash] });
  });

  it('the size limit is 413', async () => {
    const h = await testHub({ maxBlobSize: 100 });
    const bytes = Buffer.alloc(200, 1);
    expect((await h.admin.put(`/v1/blobs/${sha(bytes)}`, bytes)).status).toBe(413);
    expect(readdirSync(join(h.dir, 'blobs', 'tmp'))).toEqual([]);
  });

  it('adopt takes a file by clone or copy, and with verify refuses bytes that are not the hash', async () => {
    const h = await testHub();
    const bytes = Buffer.from('a file from another store');
    const src = join(h.dir, 'elsewhere.bin');
    writeFileSync(src, bytes);
    expect(await h.blobs.adopt(sha(bytes), src, { verify: true })).toBe(true);
    expect(await h.blobs.adopt(sha(bytes), src)).toBe(false); // here already
    expect(readFileSync(h.blobs.path(sha(bytes)))).toEqual(bytes);
    await expect(h.blobs.adopt('f'.repeat(64), src, { verify: true })).rejects.toMatchObject({ status: 422 });
    expect(h.blobs.exists('f'.repeat(64))).toBe(false);
    expect(readdirSync(join(h.dir, 'blobs', 'tmp'))).toEqual([]);
    expect(readFileSync(src)).toEqual(bytes); // the source is untouched
  });

  it.skipIf(!ffmpeg)('?thumb= makes a cached JPEG', async () => {
    const h = await testHub();
    const src = join(h.dir, 'src.png');
    execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=640x400', '-frames:v', '1', src]);
    const bytes = readFileSync(src);
    const hash = sha(bytes);
    await h.admin.put(`/v1/blobs/${hash}`, bytes, { 'Content-Type': 'image/png' });
    await h.admin.put('/v1/records/p1', rec({ blobs: [{ hash, type: 'image/png', size: bytes.length, role: 'photo', width: 640, height: 400 }] }));
    const th = await h.admin.get(`/v1/blobs/${hash}?thumb=128`);
    expect(th.status).toBe(200);
    expect(th.headers.get('content-type')).toBe('image/jpeg');
    expect([th.body[0], th.body[1]]).toEqual([0xff, 0xd8]);
    expect(existsSync(join(h.dir, 'thumbs', hash.slice(0, 2), `${hash}-128.jpg`))).toBe(true);
    const tiny = await h.admin.get(`/v1/blobs/${hash}?thumb=1`);
    expect(tiny.headers.get('etag')).toBe(`"${hash}-64"`); // clamped to 64
    // A blob no tool can picture has no thumbnail.
    const text = Buffer.from('plain text');
    await h.admin.put(`/v1/blobs/${sha(text)}`, text, { 'Content-Type': 'text/plain' });
    await h.admin.put('/v1/records/p2', rec({ blobs: [{ hash: sha(text), type: 'text/plain', size: text.length, role: 'file' }] }));
    expect((await h.admin.get(`/v1/blobs/${sha(text)}?thumb=128`)).status).toBe(404);
  });
});
