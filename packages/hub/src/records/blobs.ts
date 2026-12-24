// Blob bytes on disk (spec 12 §12.5): `<dir>/blobs/aa/<sha256>`, streamed in with the hash checked as the bytes pass,
// and JPEG thumbnails made on demand (sips on macOS for images, ffmpeg for video and elsewhere), cached under
// `<dir>/thumbs/aa/<hash>-<px>.jpg`. A hub with neither tool makes no thumbnail, and the API answers 404 for one.
// The store's bookkeeping (which record names which blob, the grace period) is in store.ts; this file holds bytes.

import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync, statSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { ApiError, tooLarge, unprocessable } from './util.ts';

/** The largest blob a hub takes unless told otherwise: 4 GiB. */
export const DEFAULT_MAX_BLOB_BYTES = 4 * 1024 ** 3;

function which(cmd: string): string | null {
  try {
    return execFileSync('/usr/bin/which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** The lowercase hex SHA-256 of a file's bytes, read as a stream. */
export async function hashFile(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    h.update(chunk as Buffer);
  }
  return h.digest('hex');
}

export interface BlobFiles {
  /** Where the bytes of `hash` are (whether or not they exist). */
  path(hash: string): string;
  exists(hash: string): boolean;
  /**
   * Streams `body` to disk as blob `hash`. Resolves `created` (false when the blob was there already; the bytes sent
   * are then read and dropped) and the size; rejects 422 when the bytes do not hash to `hash` and 413 above the size
   * limit. Nothing is left behind by a failed upload.
   */
  put(hash: string, body: NodeJS.ReadableStream, opts?: { length?: number }): Promise<{ created: boolean; size: number }>;
  /**
   * Takes the file at `src` as blob `hash` without reading it through this process: a clone where the file system
   * makes one (APFS), else a copy. The caller vouches for the hash unless `verify`. Resolves false when it was there.
   */
  adopt(hash: string, src: string, opts?: { verify?: boolean }): Promise<boolean>;
  /** Whether `adopt` can clone the file at `src` (no bytes move, no space is used); false: it would copy it. */
  clones(src: string): boolean;
  /** The free bytes of the disk the blobs are on. */
  free(): number;
  /** Removes the bytes and every thumbnail of `hash`. */
  remove(hash: string): void;
  /** A cached JPEG whose long side is at most `px`, or null when none can be made. */
  thumb(hash: string, px: number, type?: string): Promise<string | null>;
  readonly tools: { sips: string | null; ffmpeg: string | null };
  readonly maxSize: number;
}

export function openBlobs(dir: string, opts: { maxSize?: number } = {}): BlobFiles {
  const maxSize = opts.maxSize ?? DEFAULT_MAX_BLOB_BYTES;
  const root = join(dir, 'blobs');
  const tmp = join(root, 'tmp');
  const thumbs = join(dir, 'thumbs');
  mkdirSync(tmp, { recursive: true });
  mkdirSync(thumbs, { recursive: true });
  // Partial uploads of a run that was killed.
  for (const f of readdirSync(tmp)) {
    rmSync(join(tmp, f), { force: true });
  }

  const path = (hash: string) => join(root, hash.slice(0, 2), hash);
  const exists = (hash: string) => existsSync(path(hash));
  const tools = { sips: process.platform === 'darwin' ? which('sips') : null, ffmpeg: which('ffmpeg') };
  const tmpFile = (hash: string) => join(tmp, `${hash}.${randomBytes(6).toString('hex')}`);

  /** Moves a finished temp file into place; false (and the temp file gone) when the blob was there already. */
  function settle(hash: string, file: string): boolean {
    if (exists(hash)) {
      rmSync(file, { force: true });
      return false;
    }
    mkdirSync(join(root, hash.slice(0, 2)), { recursive: true });
    renameSync(file, path(hash));
    return true;
  }

  async function put(hash: string, body: NodeJS.ReadableStream, o: { length?: number } = {}): Promise<{ created: boolean; size: number }> {
    if (o.length !== undefined && o.length > maxSize) {
      throw tooLarge(`blobs are limited to ${maxSize} bytes`);
    }
    const file = tmpFile(hash);
    const h = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxSize) {
          cb(tooLarge(`blobs are limited to ${maxSize} bytes`));
          return;
        }
        h.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(body, meter, createWriteStream(file));
    } catch (e) {
      rmSync(file, { force: true });
      throw e;
    }
    const got = h.digest('hex');
    if (got !== hash) {
      rmSync(file, { force: true });
      throw unprocessable('the bytes do not match the hash', { expected: hash, actual: got });
    }
    return { created: settle(hash, file), size };
  }

  async function adopt(hash: string, src: string, o: { verify?: boolean } = {}): Promise<boolean> {
    if (exists(hash)) {
      return false;
    }
    const file = tmpFile(hash);
    try {
      if (process.platform === 'darwin' && clones(src)) {
        // Node's copyFile does not clone on macOS (measured on 24.22: COPYFILE_FICLONE copies every byte, _FORCE is
        // ENOSYS); cp -c does (clonefile(2)).
        await new Promise<void>((done, fail) => execFile('/bin/cp', ['-c', src, file], (e) => (e ? fail(e) : done())));
      } else {
        // A copy-on-write clone where the file system has one (btrfs, XFS), an ordinary copy otherwise.
        await copyFile(src, file, constants.COPYFILE_FICLONE);
      }
      if (o.verify) {
        const got = await hashFile(file);
        if (got !== hash) {
          throw unprocessable('the bytes do not match the hash', { expected: hash, actual: got });
        }
      }
    } catch (e) {
      rmSync(file, { force: true });
      throw e;
    }
    return settle(hash, file);
  }

  function clones(src: string): boolean {
    if (process.platform === 'darwin') {
      // clonefile(2) works within one APFS volume; the system's own volume is always APFS.
      return existsSync('/bin/cp') && statSync(src).dev === statSync(root).dev && statfsSync(root).type === statfsSync('/').type;
    }
    const file = tmpFile('clone-test');
    try {
      copyFileSync(src, file, constants.COPYFILE_FICLONE_FORCE);
      return true;
    } catch {
      return false;
    } finally {
      rmSync(file, { force: true });
    }
  }

  function free(): number {
    const s = statfsSync(root);
    return s.bavail * s.bsize;
  }

  function remove(hash: string): void {
    rmSync(path(hash), { force: true });
    const d = join(thumbs, hash.slice(0, 2));
    if (existsSync(d)) {
      for (const f of readdirSync(d)) {
        if (f.startsWith(hash)) {
          rmSync(join(d, f), { force: true });
        }
      }
    }
  }

  const run = (cmd: string, args: string[]) => new Promise<boolean>((resolve) => execFile(cmd, args, { timeout: 60_000 }, (err) => resolve(!err)));
  const making = new Map<string, Promise<string | null>>();

  async function thumb(hash: string, px: number, type = ''): Promise<string | null> {
    const out = join(thumbs, hash.slice(0, 2), `${hash}-${px}.jpg`);
    if (existsSync(out)) {
      return out;
    }
    const key = `${hash}-${px}`;
    const running = making.get(key);
    if (running) {
      return running;
    }
    const job = (async () => {
      mkdirSync(join(thumbs, hash.slice(0, 2)), { recursive: true });
      const src = path(hash);
      const part = `${out}.${randomBytes(4).toString('hex')}.jpg`;
      let ok = false;
      if (type.startsWith('image/') && tools.sips) {
        ok = await run(tools.sips, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', String(px), src, '--out', part]);
      }
      if (!ok && tools.ffmpeg && (type.startsWith('image/') || type.startsWith('video/'))) {
        const scale = `scale='if(gt(iw,ih),min(${px},iw),-2)':'if(gt(iw,ih),-2,min(${px},ih))'`;
        ok = await run(tools.ffmpeg, ['-v', 'error', '-y', '-i', src, '-frames:v', '1', '-vf', scale, '-q:v', '3', '-f', 'image2', part]);
      }
      if (ok && existsSync(part) && statSync(part).size > 0) {
        renameSync(part, out);
        return out;
      }
      rmSync(part, { force: true });
      return null;
    })().finally(() => making.delete(key));
    making.set(key, job);
    return job;
  }

  return { path, exists, put, adopt, clones, free, remove, thumb, tools, maxSize };
}

/** True for the errors `put` rejects with on purpose (the upload was refused, the connection may be reused or closed). */
export const isUploadRefusal = (e: unknown): e is ApiError => e instanceof ApiError;
