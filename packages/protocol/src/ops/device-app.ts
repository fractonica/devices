// DEVICE-APPS-1 (designs device-apps-d1, d2): apps that run on a device whose screen is a page. Launch, close and shutdown are
// the three things any of them does; `set` is what somebody sets for one on the hub. Handlers in
// packages/hub/src/device-apps/. Spread into OPS at the end.

import { z } from 'zod';

import { APP_TITLE_MAX, DEVICE_APP_KINDS, type DeviceAppKindName } from '../device-apps.ts';
import { deviceSel, op } from './common.ts';

const KINDS = DEVICE_APP_KINDS.map((a) => a.kind) as [DeviceAppKindName, ...DeviceAppKindName[]];
const app = z.string().min(1).max(64).describe(`the app: ${KINDS.join(', ')}, or one that was made (device_app_list)`);
const instance = z.string().min(1).optional().describe("the fr.display instance (default: the device's only page)");

export const DeviceAppRunSchema = z.looseObject({
  device: z.string(),
  alias: z.string(),
  instance: z.string(),
  app: z.string(),
  /** front: on the screen; background: behind it; off: it does not run. */
  state: z.enum(['front', 'background', 'off']),
  /** Unix seconds: since when. */
  since: z.number().optional(),
  /** Whether its page is there now: a phone that put its page away has an app that goes on only when it is back. */
  there: z.boolean().optional(),
  /** In front because its wake schedule says so; `until` (Unix seconds), or until somebody closes it. */
  woken: z.boolean().optional(),
  until: z.number().optional(),
  /** In the background: when it comes to the front by itself, Unix seconds. */
  wakes: z.number().optional(),
  /** What the app says of itself: how much of what it needs it has on the device, and a word. */
  have: z.number().optional(),
  of: z.number().optional(),
  note: z.string().optional(),
  /** A Mixer: the same of the apps it shows. */
  parts: z.array(z.looseObject({ app: z.string(), have: z.number().optional(), of: z.number().optional(), note: z.string().optional() })).optional(),
});
export type DeviceAppRun = z.infer<typeof DeviceAppRunSchema>;

export const DeviceAppSchema = z.looseObject({
  app: z.string(),
  kind: z.string(),
  title: z.string(),
  about: z.string(),
  background: z.boolean(),
  /** Every setting as it stands, in its written form; `own` names those somebody set. */
  settings: z.record(z.string(), z.string()),
  own: z.array(z.string()),
  /** What it finds in its folder or file, if it has one. */
  content: z
    .looseObject({
      found: z.number(),
      /** Slide Show: so many there should be, and the numbers no picture has. */
      of: z.number().optional(),
      missing: z.array(z.number()).optional(),
      /** Files that are not shown: a picture without a number of its own, a file that cannot be read as texts. */
      ignored: z.number(),
      /** Reader: the first texts as they will be, and the fields a JSON or CSV file has. */
      sample: z.array(z.looseObject({ text: z.string(), by: z.string().optional() })).optional(),
      fields: z.array(z.string()).optional(),
      /** Why there are none. */
      why: z.string().optional(),
    })
    .optional(),
});
export type DeviceAppInfo = z.infer<typeof DeviceAppSchema>;

export const DEVICE_APP_OPS = [
  op({
    name: 'device_app_list',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    summary:
      'The apps that run on devices whose screen is a page (a browser or a phone that is a device): the kinds there are with what may be set for each, the apps with how each is set and what it found in its files, the screens there are for them, and where which runs: in front or in the background, and how much of what it needs is on the device. Not the programs that run on a hub (app_list).',
    input: z.object({ device: deviceSel.optional() }),
    output: z.looseObject({
      kinds: z.array(z.looseObject({ kind: z.string(), title: z.string(), about: z.string(), settings: z.array(z.looseObject({ name: z.string(), title: z.string(), kind: z.string() })) })),
      apps: z.array(DeviceAppSchema),
      running: z.array(DeviceAppRunSchema),
      screens: z.array(z.looseObject({ device: z.string(), alias: z.string(), instance: z.string(), online: z.boolean() })),
    }),
    cli: { path: ['device-app', 'ls'], positional: ['device'] },
  }),
  op({
    name: 'device_app_launch',
    target: 'device',
    lan: 'devices',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary:
      'Launch an app on a device whose screen is a page: it comes to the front, started if it was not running. The app that was there is closed. It stays over a restart of the hub or of the page. DEVICE_OFFLINE when the device is away.',
    input: z.object({ device: deviceSel, app, instance }),
    output: DeviceAppRunSchema,
    cli: { path: ['device-app', 'launch'], positional: ['device', 'app'] },
  }),
  op({
    name: 'device_app_close',
    target: 'device',
    lan: 'devices',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary:
      'Take an app off the screen, which shows its clock again. An app that can goes on in the background (Slide Show does); another one ends. A device that is away learns it when it is back.',
    input: z.object({ device: deviceSel, app, instance }),
    output: DeviceAppRunSchema,
    cli: { path: ['device-app', 'close'], positional: ['device', 'app'] },
  }),
  op({
    name: 'device_app_shutdown',
    target: 'device',
    lan: 'devices',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary: 'End an app on a device, in front or in the background. The files it keeps on the device stay for the next time. A device that is away learns it when it is back.',
    input: z.object({ device: deviceSel, app, instance }),
    output: DeviceAppRunSchema,
    cli: { path: ['device-app', 'shutdown'], positional: ['device', 'app'] },
  }),
  op({
    name: 'device_app_make',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    summary: 'Make another app of a kind, with settings of its own: a second Reader with other texts. Answers its name. Every kind has one from the start.',
    input: z.object({ kind: z.enum(KINDS).describe(KINDS.join(', ')), title: z.string().min(1).max(APP_TITLE_MAX).describe('what it is called; its name for the other ops is made of it') }),
    output: DeviceAppSchema,
    cli: { path: ['device-app', 'make'], positional: ['kind', 'title'] },
  }),
  op({
    name: 'device_app_remove',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary: 'Remove an app that was made: it ends wherever it runs. Refused for the first of a kind, and for one a Mixer shows. Its files on the hub are never touched.',
    input: z.object({ app }),
    output: z.looseObject({ app: z.string(), removed: z.boolean() }),
    cli: { path: ['device-app', 'rm'], positional: ['app'] },
  }),
  op({
    name: 'device_app_set',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary:
      "Set something of an app; the devices it runs on follow at once. What a kind has is in device_app_list (kinds). Every value is a text: a time `5μ` or `1 Flavon`, a colour `#ffcc00`, a choice by its name, several `ring,sky`, a path absolute on the hub's machine; `title` renames the app. Without a value it is as from the start. A Mixer's program: `slide-show 1λ; clock 1μ; quotes 2ι once peak valley every 3 from 2` (app, its time, once = one time at the start of a phase instead of in turns, the phases ascent peak descent valley, each N-th Helion, the first of them). `period`: `helion peak valley`, which moments change a photo or a text. `wake`: `helion peak for 5λ; helion valley at 35`, when an app in the background comes to the front.",
    input: z.object({ app, name: z.string().min(1).describe('the setting, or title'), value: z.string().max(8192).optional() }),
    output: DeviceAppSchema,
    cli: { path: ['device-app', 'set'], positional: ['app', 'name', 'value'] },
  }),
  op({
    name: 'folder_list',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    summary: "The folders in a folder of the hub's machine, how many pictures lie in it, and its files a Reader reads (JSON, CSV, text): to choose one for an app. Without a path, the home folder.",
    input: z.object({ path: z.string().max(4096).optional().describe('an absolute path, or one that begins with ~/') }),
    output: z.looseObject({ path: z.string(), parent: z.string().nullable(), folders: z.array(z.string()), pictures: z.number(), texts: z.array(z.string()) }),
    cli: { path: ['device-app', 'folders'], positional: ['path'] },
  }),
] as const;

export type DeviceAppOpName = (typeof DEVICE_APP_OPS)[number]['name'];
