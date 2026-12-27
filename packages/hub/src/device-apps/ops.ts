// device_app_* and folder_list (packages/protocol/src/ops/device-app.ts, design device-apps-d1).

import { stat } from 'node:fs/promises';
import { basename } from 'node:path';

import { DEVICE_APP_KINDS, type DeviceAppInfo, type DeviceAppOpName, type ErrorCode, FrError, markCount, marksOf } from '@fractonica/protocol';

import type { Handler, HubContext, OpInput } from '../context.ts';
import { isOnline } from '../flow/refs.ts';
import { registryOf, resolveOne } from '../registry/hub.ts';
import { instancesOf } from '../router/ops.ts';
import { pageScreen } from '../screens/index.ts';
import { deviceAppsOf } from './index.ts';
import { checkFolder, folderPath, listFolder, readFolder, refused, tidy } from './photos.ts';
import { howOf, isText, readTexts } from './texts.ts';

const CODES: Readonly<Record<string, ErrorCode>> = { offline: 'DEVICE_OFFLINE', timeout: 'TIMEOUT', unsupported: 'CAPABILITY_UNSUPPORTED', busy: 'DEVICE_BUSY' };

/** So much of so many texts shows how a file was read. */
const SAMPLE = 3;
const SAMPLE_LETTERS = 160;

async function info(hub: HubContext, name: string): Promise<DeviceAppInfo> {
  const all = deviceAppsOf(hub);
  const { app, kind, title } = all.app(name);
  const { about, background } = all.manifest(name);
  const set = all.values(name);
  return { app, kind, title, about, background, settings: set, own: Object.keys(all.settings(name)), ...(await contentOf(name, kind, set)) };
}

async function contentOf(app: string, kind: string, set: Record<string, string>): Promise<Pick<DeviceAppInfo, 'content'>> {
  const none = (why: string) => ({ content: { found: 0, ignored: 0, why } });
  try {
    if (kind === 'slide-show') {
      if (!set.folder) {
        return none('no folder is chosen');
      }
      const of = markCount(marksOf(set.period));
      const f = await readFolder(set.folder, of);
      tidy(app, new Set(f.photos.map((p) => p.key)));
      return { content: { found: f.photos.length, of, missing: f.missing, ignored: f.ignored } };
    }
    if (kind === 'reader') {
      if (!set.source) {
        return none('no file or folder is chosen');
      }
      const t = await readTexts(set.source, howOf(set)).catch((e: NodeJS.ErrnoException) => {
        throw e.code ? refused(set.source!, e) : e;
      });
      const sample = t.texts.slice(0, SAMPLE).map((x) => ({ ...x, text: x.text.length > SAMPLE_LETTERS ? `${x.text.slice(0, SAMPLE_LETTERS)}…` : x.text }));
      return { content: { found: t.texts.length, ignored: t.ignored, sample, fields: t.fields.slice(0, 40), ...(t.texts.length ? {} : { why: 'no text was found in it' }) } };
    }
    return {};
  } catch (e) {
    return none((e as Error).message);
  }
}

/** What a Reader is pointed at: a folder, or a file it can read. */
async function checkSource(text: string): Promise<string> {
  const path = folderPath(text);
  const s = await stat(path).catch((e: unknown) => {
    throw refused(path, e);
  });
  if (s.isDirectory()) {
    return checkFolder(path);
  }
  if (!isText(basename(path))) {
    throw new FrError('INVALID_ARGS', `${basename(path)} is no JSON, CSV or text file`);
  }
  return path;
}

export const DEVICE_APP_HANDLERS: Record<DeviceAppOpName, Handler> = {
  device_app_list: async (i: OpInput<'device_app_list'>, hub) => {
    const all = deviceAppsOf(hub);
    const only = i.device === undefined ? null : resolveOne(hub, i.device).device_id;
    const screens = registryOf(hub)
      .list()
      .filter((d) => only === null || d.device_id === only)
      .flatMap((d) => (instancesOf(hub, d) ?? []).filter((c) => c.cap === 'fr.display' && c.traits?.page === true).map((c) => ({ device: d.device_id, alias: d.alias, instance: c.name, online: isOnline(hub, d.device_id) })));
    return {
      kinds: DEVICE_APP_KINDS.map(({ kind, title, about, settings }) => ({ kind, title, about, settings: settings.map((x) => ({ ...x })) })),
      apps: await Promise.all(all.apps().map((a) => info(hub, a.app))),
      running: all.runs().filter((r) => only === null || r.device === only).map((r) => all.view(r)),
      screens,
    };
  },
  device_app_launch: async (i: OpInput<'device_app_launch'>, hub) => {
    const dev = resolveOne(hub, i.device);
    const inst = pageScreen(hub, dev, i.instance);
    const all = deviceAppsOf(hub);
    const { o, run } = await all.launch(dev, inst.name, i.app);
    if (o.status !== 'ok') {
      const why = o.status === 'unsupported' || o.status === 'failed' ? `its page did not start ${all.app(i.app).title}: load it again, it may be older than the hub` : (o.error ?? o.status);
      throw new FrError(CODES[o.status] ?? 'DELIVERY_FAILED', `${dev.alias} ${inst.name}: ${why}`, { details: { status: o.status } });
    }
    return all.view(run ?? all.run(dev.device_id, i.app, inst.name) ?? { device: dev.device_id, alias: dev.alias, instance: inst.name, app: i.app });
  },
  device_app_close: (i: OpInput<'device_app_close'>, hub) => {
    const dev = resolveOne(hub, i.device);
    const all = deviceAppsOf(hub);
    const instance = all.run(dev.device_id, i.app, i.instance)?.instance ?? pageScreen(hub, dev, i.instance).name;
    return all.view(all.close(dev.device_id, i.app, instance) ?? { device: dev.device_id, alias: dev.alias, instance, app: i.app });
  },
  device_app_shutdown: (i: OpInput<'device_app_shutdown'>, hub) => {
    const dev = resolveOne(hub, i.device);
    const all = deviceAppsOf(hub);
    const instance = all.run(dev.device_id, i.app, i.instance)?.instance ?? pageScreen(hub, dev, i.instance).name;
    all.shutdown(dev.device_id, i.app, instance);
    return all.view({ device: dev.device_id, alias: dev.alias, instance, app: i.app });
  },
  device_app_make: (i: OpInput<'device_app_make'>, hub) => info(hub, deviceAppsOf(hub).make(i.kind, i.title).app),
  device_app_remove: (i: OpInput<'device_app_remove'>, hub) => ({ app: i.app, removed: deviceAppsOf(hub).remove(i.app) }),
  device_app_set: async (i: OpInput<'device_app_set'>, hub) => {
    const all = deviceAppsOf(hub);
    const s = all.manifest(i.app).settings.find((x) => x.name === i.name);
    const value = i.value === undefined || i.value.trim() === '' ? undefined : i.value;
    all.set(i.app, i.name, value === undefined || s?.kind !== 'path' ? value : s.of === 'folder' ? await checkFolder(value) : await checkSource(value));
    return info(hub, i.app);
  },
  folder_list: (i: OpInput<'folder_list'>) => listFolder(i.path),
};
