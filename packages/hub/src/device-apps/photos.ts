// Slide Show's photos and the folders to choose from (design device-apps-d1 S5, S7): a folder of the hub's machine whose pictures have their numbers in
// their names, and each of them as a file a browser shows. Nothing in the folder is ever changed.

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, normalize, parse } from 'node:path';
import { promisify } from 'node:util';

import { expandHome, paths } from '@fractonica/host';
import { FrError } from '@fractonica/protocol';

import { isText } from './texts.ts';

const run = promisify(execFile);

/** Sent as it is, when it is no larger than this. */
const PLAIN: Readonly<Record<string, string>> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const PLAIN_MAX = 1.5 * 1024 * 1024;
/** A picture, but not every browser's: it is always made a JPEG. */
const OTHERS = new Set(['.heic', '.heif', '.avif', '.tif', '.tiff', '.bmp']);
/** The long side of a photo that is made smaller, in pixels: a phone's screen has no more. */
const LONG_SIDE = 2560;

const isPicture = (name: string): boolean => !name.startsWith('.') && (extname(name).toLowerCase() in PLAIN || OTHERS.has(extname(name).toLowerCase()));

/** `holiday_12` and `12`; `12_holiday` and `_12_holiday`. */
const WAYS = [/(?:^|[_\-. (])(\d{1,4})\)?$/, /^[_\-. (]?(\d{1,4})(?:$|[_\-. )])/];

export interface Numbered {
  /** By the photo's number, from 1. */
  photos: Map<number, string>;
  missing: number[];
  /** Pictures without a number, past the last one, or a second with the same. */
  ignored: string[];
}

/** Which picture is which of `of` photos, by its name: the way most of the folder's names follow, counted from 0 where it begins there. */
export function numberPhotos(names: readonly string[], of: number): Numbered {
  const pictures = names.filter(isPicture).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const read = WAYS.map((way) => {
    const at = new Map<number, string>();
    for (const name of pictures) {
      const n = way.exec(parse(name).name)?.[1];
      if (n !== undefined && Number(n) <= of && !at.has(Number(n))) {
        at.set(Number(n), name);
      }
    }
    return at;
  });
  const best = read[1]!.size > read[0]!.size ? read[1]! : read[0]!;
  const from = best.has(0) ? 1 : 0;
  const photos = new Map([...best].map(([n, name]) => [n + from, name] as const).filter(([n]) => n >= 1 && n <= of));
  const used = new Set(photos.values());
  return {
    photos: new Map([...photos].sort(([a], [b]) => a - b)),
    missing: Array.from({ length: of }, (_, i) => i + 1).filter((n) => !photos.has(n)),
    ignored: pictures.filter((p) => !used.has(p)),
  };
}

export interface Photo {
  n: number;
  key: string;
  path: string;
  /** Its bytes in the folder. */
  size: number;
}
export interface Folder {
  photos: Photo[];
  missing: number[];
  ignored: number;
}

/** An app is gone, and what was made for it. */
export function dropMade(app: string): void {
  rmSync(cache(app), { recursive: true, force: true });
}

/** What a folder's refusal means, for whoever chose it. */
export function refused(path: string, e: unknown): FrError {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') {
    return new FrError('NOT_FOUND', `no folder ${path}`);
  }
  if (code === 'ENOTDIR') {
    return new FrError('INVALID_ARGS', `${path} is no folder`);
  }
  if ((code === 'EPERM' || code === 'EACCES') && process.platform === 'darwin') {
    return new FrError('INVALID_ARGS', `macOS does not let the hub read ${path}: allow it in System Settings, Privacy & Security, Files and Folders, or choose a folder outside Desktop, Documents and Downloads`);
  }
  if (code === 'EPERM' || code === 'EACCES') {
    return new FrError('INVALID_ARGS', `the hub may not read ${path}`);
  }
  return new FrError('INVALID_ARGS', `${path} cannot be read: ${(e as Error).message}`);
}

/** A folder of this machine as the hub calls it. */
export function folderPath(text: string): string {
  const path = expandHome(text.trim());
  if (!isAbsolute(path)) {
    throw new FrError('INVALID_ARGS', `the folder must be an absolute path, or begin with ~/, not ${JSON.stringify(text)}`);
  }
  const clean = normalize(path);
  return clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
}

/** Whether there is such a folder and the hub may read it; answers its path. */
export async function checkFolder(text: string): Promise<string> {
  const path = folderPath(text);
  await readdir(path).catch((e: unknown) => {
    throw refused(path, e);
  });
  return path;
}

export async function readFolder(path: string, of: number): Promise<Folder> {
  const names = await readdir(path).catch((e: unknown) => {
    throw refused(path, e);
  });
  const { photos, missing, ignored } = numberPhotos(names, of);
  const out = await Promise.all(
    [...photos].map(async ([n, name]): Promise<Photo | null> => {
      const file = join(path, name);
      try {
        const s = await stat(file);
        return s.isFile() && s.size > 0 ? { n, path: file, size: s.size, key: createHash('sha256').update(`${file}\0${s.size}\0${s.mtimeMs}`).digest('hex').slice(0, 32) } : null;
      } catch {
        return null; // it went, or leads nowhere
      }
    }),
  );
  const good = out.filter((p): p is Photo => p !== null);
  const gone = [...photos.keys()].filter((n) => !good.some((p) => p.n === n));
  return { photos: good, missing: [...missing, ...gone].sort((a, b) => a - b), ignored: ignored.length };
}

/** The folders in a folder, to choose one. */
export async function listFolder(text: string | undefined): Promise<{ path: string; parent: string | null; folders: string[]; pictures: number; texts: string[] }> {
  const path = text === undefined || text.trim() === '' || text.trim() === '~' ? homedir() : folderPath(text);
  const all = await readdir(path, { withFileTypes: true }).catch((e: unknown) => {
    throw refused(path, e);
  });
  const folders = await Promise.all(
    all
      .filter((e) => !e.name.startsWith('.'))
      .map(async (e) => (e.isDirectory() || (e.isSymbolicLink() && (await stat(join(path, e.name)).then((s) => s.isDirectory(), () => false))) ? e.name : null)),
  );
  return {
    path,
    parent: dirname(path) === path ? null : dirname(path),
    folders: folders.filter((f): f is string => f !== null).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    pictures: all.filter((e) => !e.isDirectory() && isPicture(e.name)).length,
    texts: all.filter((e) => !e.isDirectory() && isText(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
  };
}

// ---- as a browser shows it ----

/** One folder an app: the first Slide Show's is called as it was. */
const cache = (app: string): string => join(paths.deviceApps(), app);
const made = (app: string, key: string): string => join(cache(app), `${key}.jpg`);
/** One is made at a time a photo, however many screens ask for it. */
const making = new Map<string, Promise<string>>();
/** And few at all: a hub has other things to do. */
let busy = 0;
const waiting: (() => void)[] = [];

async function shrink(from: string, to: string): Promise<void> {
  if (busy >= 2) {
    await new Promise<void>((go) => waiting.push(go));
  }
  busy++;
  const part = `${to}.${randomBytes(4).toString('hex')}.part.jpg`;
  try {
    mkdirSync(dirname(to), { recursive: true });
    const sips = async () => {
      if (process.platform !== 'darwin') {
        throw new Error('no sips');
      }
      // -Z makes a small picture larger too: only one that is larger is made smaller.
      const { stdout } = await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', from], { timeout: 30_000 });
      const long = Math.max(...[...stdout.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1])));
      await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', ...(long > LONG_SIDE ? ['-Z', String(LONG_SIDE)] : []), from, '--out', part], { timeout: 60_000 });
    };
    const ffmpeg = () => run('ffmpeg', ['-v', 'error', '-y', '-i', from, '-frames:v', '1', '-vf', `scale='min(${LONG_SIDE},iw)':'min(${LONG_SIDE},ih)':force_original_aspect_ratio=decrease`, '-q:v', '3', part], { timeout: 60_000 });
    await sips().catch(ffmpeg);
    if (!existsSync(part)) {
      throw new Error('nothing was made');
    }
    renameSync(part, to);
  } finally {
    rmSync(part, { force: true });
    busy--;
    waiting.shift()?.();
  }
}

/** A photo as a file any browser shows, and what it is served as; null when this machine cannot make one of it. */
export async function photoFile(app: string, p: Photo): Promise<{ path: string; type: string } | null> {
  const plain = PLAIN[extname(p.path).toLowerCase()];
  if (plain && p.size <= PLAIN_MAX) {
    return { path: p.path, type: plain };
  }
  const to = made(app, p.key);
  if (!existsSync(to)) {
    let m = making.get(to);
    if (!m) {
      m = shrink(p.path, to)
        .then(() => to)
        .finally(() => making.delete(to));
      making.set(to, m);
    }
    try {
      await m;
    } catch {
      return plain ? { path: p.path, type: plain } : null; // no tool here: as it is, if a browser knows it
    }
  }
  return { path: to, type: 'image/jpeg' };
}

/** The ones made of photos that are not in the folder any more go. */
export function tidy(app: string, keys: ReadonlySet<string>): void {
  let names: string[];
  try {
    names = readdirSync(cache(app));
  } catch {
    return;
  }
  for (const f of names) {
    if (!f.includes('.part.') && !keys.has(f.replace(/\.jpg$/, ''))) {
      rmSync(join(cache(app), f), { force: true });
    }
  }
}
