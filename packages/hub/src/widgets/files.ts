// The files a widget shows. They are copied beside it, so it stays whole when the original is moved, and the page never
// learns where one was. Each is of the kind its part shows: a picture where a picture goes.

import { statSync } from 'node:fs';
import { extname, join } from 'node:path';

import { FrError, partsOf, type WidgetPart, type WidgetSpec } from '@fractonica/protocol';

import type { HubContext } from '../context.ts';
import { checkFile, copyFile } from '../screens/index.ts';
import { entry } from '../screens/ops.ts';

export interface ShownFile {
  file: string;
  type: string;
  size: number;
}

type Kind = 'image' | 'video' | 'sound';
const A: Record<Kind, string> = { image: 'a picture', video: 'a film', sound: 'a sound' };

/** Every file a description names, with what it has to be. */
function named(w: WidgetSpec): Map<string, Kind> {
  const out = new Map<string, Kind>();
  const add = (v: unknown, kind: Kind) => {
    if (typeof v !== 'string') {
      return;
    }
    const other = out.get(v);
    if (other !== undefined && other !== kind) {
      throw new FrError('INVALID_ARGS', `${v} is used as ${A[other]} and as ${A[kind]}`);
    }
    out.set(v, kind);
  };
  for (const p of (w.pages ?? []).flatMap(partsOf) as WidgetPart[]) {
    add(p.image, 'image');
    add(p.video, 'video');
    add(p.sound, 'sound');
    for (const o of Array.isArray(p.options) ? (p.options as unknown[]) : []) {
      add(typeof o === 'object' && o !== null ? (o as { image?: unknown }).image : undefined, 'image');
    }
  }
  return out;
}

/** Copies them into `dir`; answers them by what the description called them. */
export async function takeFiles(hub: HubContext, w: WidgetSpec, dir: string): Promise<Record<string, ShownFile>> {
  const out: Record<string, ShownFile> = {};
  let n = 0;
  for (const [said, kind] of named(w)) {
    let from: { path: string; type: string; what: string };
    if (said.startsWith('entry:')) {
      const plan = await entry(hub, said.slice('entry:'.length));
      const file = plan.keep?.o.from;
      if (!file || !('path' in file)) {
        throw new FrError('INVALID_ARGS', `the entry ${said.slice('entry:'.length)} has no file to show`);
      }
      from = { path: file.path, type: file.type, what: plan.keep!.what };
    } else {
      from = checkFile(said);
    }
    if (from.what !== kind) {
      throw new FrError('INVALID_ARGS', `${said} is ${A[from.what as Kind] ?? 'a page'}, and stands where ${A[kind]} goes`);
    }
    n += 1;
    const file = `show-${n}${said.startsWith('entry:') ? '' : extname(said).toLowerCase()}`;
    await copyFile(from.path, join(dir, file));
    out[said] = { file, type: from.type, size: statSync(join(dir, file)).size };
  }
  return out;
}
