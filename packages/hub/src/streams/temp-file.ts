// A file that is whole or not there: written into `<path>.<pid>-<random>.tmp` beside `path`, flushed to disk (fsync)
// and renamed when it is finished, so a reader never sees half of it, nor (after a power cut) a renamed one whose bytes
// never reached the disk. A hub killed meanwhile leaves the temp, which sweepTemps() removes at the next start.

import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export class TempFile {
  readonly path: string;
  readonly tempPath: string;
  #fd: number | null;
  bytes = 0;

  constructor(path: string) {
    this.path = path;
    this.tempPath = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    this.#fd = openSync(this.tempPath, 'wx', 0o644);
  }

  /** Writes at the end, synchronously. */
  put(b: Uint8Array): void {
    let off = 0;
    while (off < b.length) {
      off += writeSync(this.#fd!, b, off, b.length - off);
    }
    this.bytes += b.length;
  }

  /** Flushes the temp to disk, closes it and renames it into place (the rename must never land before the bytes). */
  finish(): void {
    if (this.#fd !== null) {
      const fd = this.#fd;
      this.#fd = null;
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(this.tempPath, this.path);
    }
  }

  abort(): void {
    if (this.#fd !== null) {
      try {
        closeSync(this.#fd);
      } catch {
        // already gone
      }
      this.#fd = null;
    }
    rmSync(this.tempPath, { force: true });
  }
}

/** Removes the temps whose name `temp` matches (regular files only, symlinks not followed) under `root`. */
export function sweepTemps(root: string, temp: RegExp, maxDepth = 8): string[] {
  const removed: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < maxDepth) {
        walk(p, depth + 1);
      } else if (e.isFile() && temp.test(e.name)) {
        try {
          rmSync(p);
          removed.push(p);
        } catch {
          // gone meanwhile
        }
      }
    }
  };
  walk(root, 0);
  return removed;
}
