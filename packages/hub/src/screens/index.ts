// Screens that are pages (design web-device-w1 D4): a browser that is a device has an fr.display with the trait `page`,
// and the op screen_show puts anything on it. What is shown goes out as one command, fr.display `show`; a text, the clock
// and an address are in the command itself. A file, a page of one's own and a view of another board are kept here, one a
// screen, under a number made for it (`show_id`), and the page asks for them on the client port (records/fleet.ts):
// `GET /v1/node/shown/<show_id>` answers what it is and, for a file, a path only that page was told (the ticket), since
// neither <video> nor an iframe can carry a token.
//
// Kept on disk (FR_HOME/screens/<device>/): a page that is loaded again, or a hub that restarted, still has its picture.
// Only what is shown now is kept: the next `show` removes the file before it, and a device that leaves takes its own.

import { execFile } from 'node:child_process';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { paths } from '@fractonica/host';
import { channelWords, FrError, QUANTITIES, readingUnit, readingValue } from '@fractonica/protocol';
import { CATALOG } from '@fractonica/protocol/gen';

import type { Device, HubContext } from '../context.ts';
import { channelsOn, deviceOf, isNumberType, measureOf, readValue } from '../flow/refs.ts';
import type { PortCap } from '../router/caps.ts';
import { instancesOf } from '../router/ops.ts';

/** What fr.display `show` calls it. */
export type Showing = 'clock' | 'text' | 'image' | 'video' | 'sound' | 'view' | 'page' | 'drawing';

/** What is kept for a screen. */
export interface Shown {
  show_id: number;
  device: string;
  instance: string;
  what: Exclude<Showing, 'clock' | 'drawing'>;
  /** The words for it: the file's name, `<device>/<instance>`. */
  shown: string;
  /** Names the file on the client port without a token; as hard to guess as one. */
  ticket: string;
  /** A file: its name in the screen's folder, its media type and its size. */
  file?: { name: string; type: string; size: number };
  /** A view: which board, which instance, and how it is watched. */
  view?: View;
}

/** `live`: a stream of the client port (`/v1/stream`); `values`: what the hub sends over the node socket. */
export interface View {
  device: string;
  alias: string;
  instance: string;
  cap: string;
  by: 'live' | 'values';
}

/** One value of a view, as people read it. */
export interface ViewValue {
  name: string;
  /** What it measures, in words, when the capability says so. */
  measures: string | null;
  value: string;
  unit: string;
}

/** The file types a screen takes, by extension: what each is and what it is served as. */
const TYPES: Readonly<Record<string, readonly ['image' | 'video' | 'sound' | 'page', string]>> = {
  '.png': ['image', 'image/png'],
  '.jpg': ['image', 'image/jpeg'],
  '.jpeg': ['image', 'image/jpeg'],
  '.gif': ['image', 'image/gif'],
  '.webp': ['image', 'image/webp'],
  '.avif': ['image', 'image/avif'],
  '.svg': ['image', 'image/svg+xml'],
  '.mp4': ['video', 'video/mp4'],
  '.m4v': ['video', 'video/mp4'],
  '.mov': ['video', 'video/quicktime'],
  '.webm': ['video', 'video/webm'],
  '.wav': ['sound', 'audio/wav'],
  '.mp3': ['sound', 'audio/mpeg'],
  '.m4a': ['sound', 'audio/mp4'],
  '.aac': ['sound', 'audio/aac'],
  '.ogg': ['sound', 'audio/ogg'],
  '.flac': ['sound', 'audio/flac'],
  '.html': ['page', 'text/html; charset=utf-8'],
  '.htm': ['page', 'text/html; charset=utf-8'],
};
/** A file a screen shows is at most this large: a page that is reloaded reads it again. */
export const SCREEN_FILE_MAX = 4 * 1024 ** 3;

const LIVE = new Set(['fr.camera', 'fr.audio_in']);
const bad = (message: string): FrError => new FrError('INVALID_ARGS', message);
const extOf = (type: string): string => Object.keys(TYPES).find((e) => TYPES[e]![1].split(';')[0] === type.split(';')[0]) ?? '';

/** The media type a file is served as and what it is on a screen, by its name; INVALID_ARGS names the ones there are. */
export function fileType(name: string): { what: 'image' | 'video' | 'sound' | 'page'; type: string } {
  const t = TYPES[extname(name).toLowerCase()];
  if (!t) {
    throw bad(`${JSON.stringify(basename(name))} is no file a browser shows: ${Object.keys(TYPES).join(' ')}`);
  }
  return { what: t[0], type: t[1] };
}

/** The device's `name` fr.display that is a page, else its only one. */
export function pageScreen(hub: HubContext, dev: Device, name?: string): PortCap {
  const all = instancesOf(hub, dev);
  const displays = all?.filter((c) => c.cap === 'fr.display') ?? [];
  const pages = displays.filter((c) => c.traits?.page === true);
  if (name !== undefined) {
    const inst = all?.find((c) => c.name === name);
    if (!inst) {
      throw new FrError('NOT_FOUND', `${dev.alias} has no instance ${name}`);
    }
    if (!pages.includes(inst)) {
      throw new FrError('CAPABILITY_UNSUPPORTED', `${dev.alias} ${name} (${inst.cap}) is no page: screen_show is for a browser that is a device`);
    }
    return inst;
  }
  if (pages.length > 1) {
    throw bad(`${dev.alias} has several pages (${pages.map((c) => c.name).join(', ')}): name one`);
  }
  if (!pages.length) {
    throw new FrError(
      'CAPABILITY_UNSUPPORTED',
      all === null
        ? `what ${dev.alias} can do is not known: it has not been on this hub yet`
        : displays.length
          ? `${dev.alias}'s display is a panel, not a page: display_text, display_image and display_html draw on it`
          : `${dev.alias} has no screen`,
      { remediation: [{ tool: 'capability_list', args: { device: dev.alias }, cli: `fr caps ls --device ${dev.alias}` }] },
    );
  }
  return pages[0]!;
}

/** What `<device>/<instance>` shows live; what is wrong says what could be shown. */
export function viewOf(hub: HubContext, text: string): View {
  const at = text.lastIndexOf('/');
  if (at <= 0 || at === text.length - 1) {
    throw bad(`view ${JSON.stringify(text)}: expected <device>/<instance>, e.g. cam-esp32-2/cam`);
  }
  const dev = deviceOf(hub, text.slice(0, at));
  const name = text.slice(at + 1);
  const all = instancesOf(hub, dev) ?? [];
  const properties = (c: PortCap) => CATALOG.capabilities.find((x) => x.name === c.cap)?.properties ?? [];
  const inst = all.find((c) => c.name === name);
  if (!inst || (!LIVE.has(inst.cap) && !properties(inst).length)) {
    const some = all.filter((c) => LIVE.has(c.cap) || properties(c).length).map((c) => c.name);
    throw new FrError('NOT_FOUND', `${dev.alias} ${inst ? `${name} has nothing to watch` : `has no instance ${name}`} (there is ${some.join(', ') || 'nothing'})`);
  }
  return { device: dev.device_id, alias: dev.alias, instance: name, cap: inst.cap, by: LIVE.has(inst.cap) ? 'live' : 'values' };
}

/** The values of a view as the hub holds them now; empty while the board is away. */
export function viewValues(hub: HubContext, v: View): ViewValue[] {
  if (v.cap === 'fr.sensor') {
    return (channelsOn(hub, v.device, v.instance) ?? []).flatMap((c): ViewValue[] => {
      const now = readValue(hub, v.device, v.instance, c.name);
      const { unit, reads } = QUANTITIES[c.quantity];
      return typeof now === 'number' ? [{ name: c.name.replace(/_/g, ' '), measures: channelWords(v.instance, c.name), value: now.toFixed(reads), unit }] : [];
    });
  }
  const cap = CATALOG.capabilities.find((c) => c.name === v.cap);
  return (cap?.properties ?? []).flatMap((p): ViewValue[] => {
    const raw = readValue(hub, v.device, v.instance, p.name);
    if (raw === null || typeof raw === 'object') {
      return [];
    }
    const measured = typeof raw === 'number' && isNumberType(p.type);
    return [
      {
        name: p.name.replace(/_/g, ' '),
        measures: measureOf(v.cap, p.name),
        value: measured ? readingValue(raw, p.unit, true) : typeof raw === 'boolean' ? (raw ? 'yes' : 'no') : String(raw),
        unit: measured ? readingUnit(p.unit) : '',
      },
    ];
  });
}

const DEVICE_ID = /^[0-9a-f]{12}$/;
/** The device names its own instances, and a screen's name names its files here. */
const INSTANCE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$/;

export class Screens {
  #shown = new Map<string, Shown | null>();
  /** Made for a `show` that is on its way: the page may ask for it before its RESULT is here. */
  #coming = new Set<Shown>();
  #instances = new Map<string, Set<string>>();
  #listeners = new Set<(device: string) => void>();

  #dir(device: string): string {
    if (!DEVICE_ID.test(device)) {
      throw bad(`${JSON.stringify(device)} is no device id`);
    }
    return join(paths.screens(), device);
  }

  #meta(device: string, instance: string): string {
    if (!INSTANCE.test(instance)) {
      throw bad(`${JSON.stringify(instance)} is no name for a screen: letters, digits, "_" and "-"`);
    }
    return join(this.#dir(device), `${instance}.json`);
  }

  /** What is kept for a screen now, or null. */
  now(device: string, instance: string): Shown | null {
    const meta = this.#meta(device, instance);
    const key = `${device}/${instance}`;
    let s = this.#shown.get(key);
    if (s === undefined) {
      try {
        s = JSON.parse(readFileSync(meta, 'utf8')) as Shown;
      } catch {
        s = null; // nothing was kept, or it cannot be read: the page shows its clock
      }
      this.#shown.set(key, s);
    }
    return s;
  }

  /** What a device's screens show, by the hub's number for it. */
  byId(device: string, showId: number): Shown | null {
    const coming = [...this.#coming].find((s) => s.device === device && s.show_id === showId);
    return coming ?? this.instances(device).map((i) => this.now(device, i)).find((s) => s?.show_id === showId) ?? null;
  }

  /** Every view a device's screens have, or are about to: what a page may watch. */
  views(device: string): Shown[] {
    return [...this.#coming, ...this.instances(device).map((i) => this.now(device, i))].filter((s): s is Shown => s !== null && s.device === device && s.view !== undefined);
  }

  /** A shown file by the hub's number for it and its ticket, whoever asks. */
  byTicket(showId: number, ticket: string): Shown | null {
    const s = [...this.#coming, ...this.#shown.values()].find((x) => x?.show_id === showId && x.file !== undefined);
    const [a, b] = [Buffer.from(s?.ticket ?? ''), Buffer.from(ticket)];
    return s && a.length === b.length && timingSafeEqual(a, b) ? s : null;
  }

  /** The screens of a device something is or was kept for. */
  instances(device: string): string[] {
    let known = this.#instances.get(device);
    if (!known) {
      try {
        known = new Set(readdirSync(this.#dir(device)).flatMap((f) => (f.endsWith('.json') ? [f.slice(0, -5)] : [])));
      } catch {
        known = new Set();
      }
      this.#instances.set(device, known);
    }
    return [...known];
  }

  /** Called when a screen shows something else; answers how to stop. */
  onChange(fn: (device: string) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** The path of a shown file. */
  path(s: Shown): string {
    return join(this.#dir(s.device), s.file!.name);
  }

  /**
   * Makes what a screen is about to show, beside what it shows now; settle() says how it went.
   * `from`: a file to copy (a clone where the file system can), or the bytes of one.
   */
  async make(at: { device: string; instance: string }, what: Shown['what'], shown: string, o: { from?: { path: string; type: string } | { bytes: string; type: string }; view?: View }): Promise<Shown> {
    this.#meta(at.device, at.instance); // the names are good before anything is written
    const dir = this.#dir(at.device);
    const show_id = randomInt(1, 0xffffffff);
    mkdirSync(dir, { recursive: true });
    let file: Shown['file'];
    if (o.from) {
      const name = `${at.instance}-${show_id.toString(16).padStart(8, '0')}${extOf(o.from.type)}`;
      const to = join(dir, name);
      try {
        if ('bytes' in o.from) {
          writeFileSync(to, o.from.bytes);
        } else {
          await copyFile(o.from.path, to);
        }
        file = { name, type: o.from.type, size: statSync(to).size };
      } catch (e) {
        rmSync(to, { force: true });
        throw e;
      }
    }
    const next: Shown = { show_id, ...at, what, shown, ticket: randomBytes(16).toString('hex'), ...(file ? { file } : {}), ...(o.view ? { view: o.view } : {}) };
    this.#coming.add(next);
    return next;
  }

  /** The screen took it (it replaces what was there), or did not (what was there stays). */
  settle(s: Shown, taken: boolean): void {
    this.#coming.delete(s);
    if (taken) {
      this.#put(s.device, s.instance, s);
    } else if (s.file) {
      rmSync(this.path(s), { force: true });
    }
  }

  /** The screen shows nothing the hub keeps (a text, the clock, an address). */
  clear(device: string, instance: string): void {
    this.#put(device, instance, null);
  }

  /** The device is none any more: its files go. */
  forget(device: string): void {
    for (const key of [...this.#shown.keys()]) {
      if (key.startsWith(`${device}/`)) {
        this.#shown.delete(key);
      }
    }
    this.#instances.delete(device);
    rmSync(this.#dir(device), { recursive: true, force: true });
  }

  #put(device: string, instance: string, next: Shown | null): void {
    const before = this.now(device, instance);
    const meta = this.#meta(device, instance);
    if (next) {
      writeFileSync(`${meta}.tmp`, JSON.stringify(next));
      renameSync(`${meta}.tmp`, meta);
    } else if (before) {
      rmSync(meta, { force: true });
    }
    this.#shown.set(`${device}/${instance}`, next);
    this.instances(device);
    this.#instances.get(device)!.add(instance);
    if (before?.file) {
      rmSync(join(this.#dir(device), before.file.name), { force: true });
    }
    for (const fn of this.#listeners) {
      fn(device);
    }
  }
}

/** Node's copyFile does not clone on macOS (records/blobs.ts); cp -c does, and copies where it cannot. */
export async function copyFile(src: string, to: string): Promise<void> {
  if (process.platform === 'darwin' && existsSync('/bin/cp')) {
    await promisify(execFile)('/bin/cp', ['-c', src, to]).catch(() => copyFileSync(src, to));
    return;
  }
  copyFileSync(src, to, constants.COPYFILE_FICLONE);
}

const all = new WeakMap<object, Screens>();

/** The hub's screens. */
export function screensOf(hub: Pick<HubContext, 'db'>): Screens {
  let s = all.get(hub.db);
  if (!s) {
    all.set(hub.db, (s = new Screens()));
  }
  return s;
}

/** A file of this machine to show, checked: absolute, there, a kind a browser shows. */
export function checkFile(path: string): { path: string; type: string; what: 'image' | 'video' | 'sound' | 'page'; name: string } {
  if (!isAbsolute(path)) {
    throw bad(`file must be an absolute path, not ${JSON.stringify(path)}`);
  }
  const t = fileType(path);
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new FrError('NOT_FOUND', `no file ${path}`);
  }
  if (!st.isFile() || st.size === 0) {
    throw bad(`${path} is ${st.isFile() ? 'empty' : 'no file'}`);
  }
  if (st.size > SCREEN_FILE_MAX) {
    throw bad(`${path} is larger than ${SCREEN_FILE_MAX / 1024 ** 3} GB`);
  }
  return { path, ...t, name: basename(path) };
}
