// screen_show (packages/protocol/src/ops/screen.ts, design web-device-w1 D4): anything on a screen that is a page. The
// hub keeps what the command itself cannot carry (index.ts), sends fr.display `show`, and what the screen refused is
// forgotten again: what it showed before is still there.

import { CLOCK_FACES, type ErrorCode, FrError } from '@fractonica/protocol';

import type { Device, Handler, HubContext, OpInput } from '../context.ts';
import { local } from '../records/ops.ts';
import type { StoredRecord } from '../records/record.ts';
import { resolveOne } from '../registry/hub.ts';
import type { CommandOutcome } from '../router/ops.ts';
import { checkFile, fileType, pageScreen, screensOf, type Shown, viewOf } from './index.ts';
import { sendShow } from './send.ts';

const TIMEOUT_MS = 5000;
/** With something to fetch first: the page answers once it can show it, or after 10 s that it cannot. */
const FETCH_TIMEOUT_MS = 12_000;
/** `shown` in the command: a name for people, cut where the property is. */
const NAME_MAX = 96;

const bad = (message: string): FrError => new FrError('INVALID_ARGS', message);

const CODES: Readonly<Record<string, ErrorCode>> = {
  offline: 'DEVICE_OFFLINE',
  timeout: 'TIMEOUT',
  unsupported: 'CAPABILITY_UNSUPPORTED',
  busy: 'DEVICE_BUSY',
  invalid_args: 'INVALID_ARGS',
  not_found: 'NOT_FOUND',
};

/** What goes on the screen: the command's own fields, and what the hub keeps for it. */
export interface Plan {
  what: string;
  /** The words for it in the answer. */
  shown: string;
  args: Record<string, unknown>;
  keep?: { what: Shown['what']; o: Parameters<ReturnType<typeof screensOf>['make']>[3] };
}

const file = (path: string, type: string, what: Shown['what'], name: string): Plan => ({ what, shown: name, args: {}, keep: { what, o: { from: { path, type } } } });

/** An address a page may be: http or https, with no credentials in it. */
function address(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw bad(`${JSON.stringify(text)} is no address: http://… or https://…`);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw bad('a page is an http or https address with no name or password in it');
  }
  return url.href;
}

/** A Feed entry (or any record) as something a screen shows: its picture, film or sound, else its words. */
export async function entry(hub: HubContext, id: string): Promise<Plan> {
  const r = (await local(hub, (store, me) => store.getRecord(me, id))) as StoredRecord & { deleted?: boolean };
  if (r.deleted) {
    throw new FrError('NOT_FOUND', `the entry ${id} is deleted`);
  }
  const blobs = hub.records!.blobs();
  const data = (r.data ?? {}) as Record<string, unknown>;
  const words = (k: string): string => (typeof data[k] === 'string' ? (data[k] as string).trim() : '');
  const title = words('title');
  // A Feed entry has its text beside its data, a journal's note in it (spec 12 §12.3).
  const said = (typeof r.text === 'string' ? r.text.trim() : '') || words('text');
  const name = (title || said || id).slice(0, NAME_MAX);
  for (const b of r.blobs ?? []) {
    const type = String(b.type ?? '').split(';')[0]!.trim();
    if (!blobs.exists(b.hash)) {
      continue;
    }
    if (/^image\/hei[cf]$/.test(type)) {
      const jpeg = await blobs.thumb(b.hash, 2048, type); // no browser but Safari draws a phone's HEIC
      if (jpeg) {
        return file(jpeg, 'image/jpeg', 'image', name);
      }
      continue;
    }
    const what = type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : type.startsWith('audio/') ? 'sound' : null;
    if (what) {
      return file(blobs.path(b.hash), type, what, name);
    }
  }
  const text = [title, said].filter(Boolean).join('\n').slice(0, 1000);
  const emoji = words('emoji');
  if (!text && !emoji) {
    throw bad(`the entry ${id} has no picture, film, sound or words to show`);
  }
  return { what: 'text', shown: text || emoji, args: { text, ...(emoji && Buffer.byteLength(emoji) <= 40 ? { emoji } : {}) } };
}

async function plan(hub: HubContext, i: OpInput<'screen_show'>): Promise<Plan> {
  const need = (v: string | undefined, what: string): string => {
    if (v === undefined || v.trim() === '') {
      throw bad(`${i.what} needs ${what}`);
    }
    return v;
  };
  if (i.file !== undefined && !['image', 'video', 'sound', 'page'].includes(i.what)) {
    throw bad(`${i.what} takes no file`);
  }
  if (i.html !== undefined && i.what !== 'page') {
    throw bad('html is for a page');
  }
  if (i.what !== 'text' && (i.color !== undefined || i.emoji !== undefined)) {
    throw bad('color and emoji go with a text');
  }
  switch (i.what) {
    case 'clock': {
      const face = (i.value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
      if (face && !(CLOCK_FACES as readonly string[]).includes(face)) {
        throw bad(`no clock face ${JSON.stringify(i.value)}: there is ${CLOCK_FACES.join(', ')}`);
      }
      return { what: 'clock', shown: face || 'clock', args: face ? { text: face } : {} };
    }
    case 'text': {
      if ((i.value ?? '') === '' && i.emoji === undefined) {
        throw bad('text needs value (the words) or emoji');
      }
      const text = i.value ?? '';
      if (Buffer.byteLength(text) > 1000) {
        throw bad('a text is at most 1000 bytes');
      }
      return { what: 'text', shown: text || i.emoji!, args: { text, ...(i.color !== undefined ? { color: parseInt(i.color.replace('#', ''), 16) } : {}), ...(i.emoji !== undefined ? { emoji: i.emoji } : {}) } };
    }
    case 'view': {
      const view = viewOf(hub, need(i.value, 'value: <device>/<instance>'));
      return { what: 'view', shown: `${view.alias}/${view.instance}`, args: {}, keep: { what: 'view', o: { view } } };
    }
    case 'entry':
      return entry(hub, need(i.value, 'value: the record id'));
    case 'page': {
      if ([i.value, i.file, i.html].filter((x) => x !== undefined).length !== 1) {
        throw bad('page needs one of value (an address), file and html');
      }
      if (i.value !== undefined) {
        const url = address(i.value);
        return { what: 'page', shown: url, args: { text: url } };
      }
      if (i.html !== undefined) {
        return { what: 'page', shown: 'page', args: {}, keep: { what: 'page', o: { from: { bytes: i.html, type: fileType('page.html').type } } } };
      }
      break;
    }
  }
  const f = checkFile(need(i.file, 'file: an absolute path'));
  if (f.what !== i.what) {
    throw bad(`${f.name} is ${f.what === 'image' ? 'an image' : `a ${f.what}`}, not ${i.what === 'image' ? 'an image' : `a ${i.what}`}`);
  }
  return file(f.path, f.type, f.what, f.name);
}

/** The first `n` characters that fit in `max` bytes. */
function cut(text: string, max: number): string {
  let out = '';
  for (const c of text) {
    if (Buffer.byteLength(out + c) > max) {
      break;
    }
    out += c;
  }
  return out;
}

async function show(hub: HubContext, dev: Device, instance: string, p: Plan, forMs: number): Promise<{ o: CommandOutcome; kept: Shown | null }> {
  const screens = screensOf(hub);
  const kept = p.keep ? await screens.make({ device: dev.device_id, instance }, p.keep.what, p.shown, p.keep.o) : null;
  const args = { what: p.what, ...p.args, ...(kept ? { text: cut(p.shown, NAME_MAX), show_id: kept.show_id } : {}), ...(forMs ? { for_ms: forMs } : {}) };
  let o: CommandOutcome;
  try {
    o = await sendShow(hub, dev, instance, args, kept ? FETCH_TIMEOUT_MS : TIMEOUT_MS);
  } catch (e) {
    if (kept) {
      screens.settle(kept, false);
    }
    throw e;
  }
  // After a timeout nobody knows: the page may show it, so what it asks for has to be there.
  const taken = o.status === 'ok' || o.status === 'timeout';
  if (kept) {
    screens.settle(kept, taken);
  } else if (taken) {
    screens.clear(dev.device_id, instance);
  }
  return { o, kept };
}

export const SCREEN_HANDLERS: Record<'screen_show', Handler> = {
  screen_show: async (input: OpInput<'screen_show'>, hub) => {
    const dev = resolveOne(hub, input.device);
    const inst = pageScreen(hub, dev, input.instance);
    const p = await plan(hub, input);
    const { o, kept } = await show(hub, dev, inst.name, p, Math.round(input.for_s * 1000));
    if (o.status !== 'ok') {
      const file = p.what === 'image' || p.what === 'video' || p.what === 'sound';
      let why = `${inst.name}.show: ${o.error ?? o.status}`;
      if (o.details?.access !== undefined) {
        why = `${inst.name}: ${o.error}`;
      } else if (o.status === 'unsupported' && file) {
        why = `cannot show ${p.shown}: its browser does not know such a file, or it is broken`;
      } else if (o.status === 'busy' && p.what === 'sound') {
        why = 'has no sound yet: a browser gives none until somebody has pressed the page (START)';
      } else if (o.status === 'unsupported' && p.what === 'page') {
        why = `cannot show ${p.shown}: it is on the hub's secure page (https), and a browser puts no plain http page into one`;
      }
      throw new FrError(CODES[o.status] ?? 'DELIVERY_FAILED', `${dev.alias} ${why}`, { details: { status: o.status } });
    }
    return { device: dev.device_id, alias: dev.alias, instance: inst.name, what: p.what, shown: p.shown, ...(kept ? { show_id: kept.show_id } : {}) };
  },
};
