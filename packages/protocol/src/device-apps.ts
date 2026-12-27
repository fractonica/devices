// The apps that run on a device (designs device-apps-d1 and d2; spec 13 §13.15): in the hub's page, which is the screen
// of a browser, of Fractonica Device and of Fractonica on a phone. A KIND is a program: what it is called, what it may do
// and what may be set for it stands here, what it does is its module of the page (packages/device-page/src/apps/). An APP
// is one of a kind with a name and settings of its own: there may be five Readers with a text each. Every kind has one
// from the start, called as the kind is. Without a check and without zod: the page, the hub and the dashboard read it.
//
// A setting is always a text, in one written form (`1λ`, `#ffcc00`, `ring,sky`), so a terminal, a page and a file say it
// the same way; checkSetting() reads it. A new option for an app is one line in its `settings` here: the hub checks it,
// the APPS page draws a field for it, `fr device-app set` sets it, and the module reads it with `host.set.<name>`.
//
// The programs that run on a hub (`fr app`, design apps-a2) are others.

import { PERIOD_DEFAULT, parseMarks, formatMarks, wakeProblem } from './device-apps-marks.ts';
import { MIX_DEFAULT, programProblem } from './device-apps-mix.ts';
import { formatSpan, parseSpan } from './device-apps-span.ts';

export * from './device-apps-marks.ts';
export * from './device-apps-mix.ts';
export * from './device-apps-span.ts';

export type Setting = { name: string; title: string; about?: string } & (
  | { kind: 'path'; of: 'folder' | 'text' }
  /** A time in the units of time: `5μ`. `zero`: none is one too. */
  | { kind: 'span'; default: string; zero?: true }
  | { kind: 'number'; default: string; min: number; max: number }
  | { kind: 'choice'; default: string; options: readonly { value: string; title: string }[] }
  /** Some of them, at least one: `a,b`. */
  | { kind: 'many'; default: string; options: readonly { value: string; title: string }[] }
  /** `#rrggbb`; empty: the design's own. */
  | { kind: 'color'; default: '' }
  | { kind: 'text'; default: ''; max: number }
  /** What a Mixer shows (device-apps-mix.ts). */
  | { kind: 'program'; default: string }
  /** The moments it changes at (device-apps-marks.ts): `helion peak valley`. */
  | { kind: 'marks'; default: string }
  /** The moments at which it comes to the front by itself, and for how long: `helion peak for 5λ; nuclide valley`. */
  | { kind: 'wake'; default: '' }
);

export interface DeviceAppKind {
  /** Its name in an address and in the CLI: letters, digits, "-". */
  kind: string;
  title: string;
  /** One sentence for whoever chooses it. */
  about: string;
  /** Closed, it goes on behind whatever is shown; else closing it ends it. */
  background: boolean;
  uses: {
    /** It sends commands to devices, its own among them, and speaks with itself on others. */
    devices: boolean;
    /** The events it hears, from any device: patterns as events_read takes them (`button.click`). */
    events: readonly string[];
  };
  /** What somebody sets for one of them, for every device it runs on. */
  settings: readonly Setting[];
}

const NOTHING = { devices: false, events: [] } as const;
const FADE = { name: 'fade', title: 'Fade', about: 'How long one goes over into the next.', kind: 'span', default: '2ν', zero: true } as const;

const PERIOD = { name: 'period', title: 'A new one at', about: 'Which moments of which unit; how many there are in a round is how many it needs.', kind: 'marks', default: PERIOD_DEFAULT } as const;
/** Every app that goes on in the background has it; the hub sees to it (packages/hub/src/device-apps/wake.ts). */
const WAKE = { name: 'wake', title: 'Wake schedule', about: 'While it is in the background it comes to the front at these moments, for a time or until it is closed.', kind: 'wake', default: '' } as const;

export const CLOCK_APP_FACES = [
  { value: 'ring', title: 'Instrument' },
  { value: 'reading', title: 'Reading' },
  { value: 'earths', title: 'Mirrored Earths' },
  { value: 'flower', title: 'Nuclide flower' },
  { value: 'sky', title: 'Earth from the Moon' },
  { value: 'glyphs', title: 'Octant glyphs' },
] as const;

export const DEVICE_APP_KINDS = [
  {
    kind: 'slide-show',
    title: 'Slide Show',
    about: 'Photos that change with time: one for each phase of the Nuclide, 308, or for the moments you choose.',
    background: true,
    uses: NOTHING,
    settings: [
      { name: 'folder', title: 'Photos', about: 'A folder of photos with their numbers in their names (holiday_1.jpg).', kind: 'path', of: 'folder' },
      PERIOD,
      { name: 'fit', title: 'Fit', kind: 'choice', default: 'whole', options: [{ value: 'whole', title: 'All of the photo' }, { value: 'fill', title: 'Fill the screen' }] },
      FADE,
      WAKE,
    ],
  },
  {
    kind: 'reader',
    title: 'Reader',
    about: 'Texts that change with time, from a file or a folder of files: one for each phase of the Nuclide, or for the moments you choose.',
    background: true,
    uses: NOTHING,
    settings: [
      { name: 'source', title: 'Texts', about: 'A JSON, CSV or text file, or a folder with such files.', kind: 'path', of: 'text' },
      PERIOD,
      { name: 'fields', title: 'Fields', about: 'JSON and CSV: which fields to show, the text first (quote,author). Empty: found by themselves.', kind: 'text', default: '', max: 200 },
      {
        name: 'divide', title: 'Divide text files', about: 'What one text is in a text file.', kind: 'choice', default: 'auto',
        options: [{ value: 'auto', title: 'As it seems right' }, { value: 'file', title: 'The whole file' }, { value: 'paragraph', title: 'Each paragraph' }, { value: 'line', title: 'Each line' }],
      },
      { name: 'length', title: 'Longest', about: 'Letters on one screen: a longer text becomes several.', kind: 'number', default: '400', min: 40, max: 4000 },
      { name: 'change', title: 'Each is there for', about: 'When there are more texts than moments, so that one has several. In a Mixer each turn brings the next.', kind: 'span', default: '1ι' },
      {
        name: 'font', title: 'Font', kind: 'choice', default: 'reading',
        options: [{ value: 'reading', title: 'Reading' }, { value: 'caps', title: 'Engraved' }, { value: 'serif', title: 'Serif' }, { value: 'mono', title: 'Typewriter' }, { value: 'hand', title: 'Handwriting' }],
      },
      { name: 'typeface', title: 'Own font', about: 'The name of a font the device has, instead (Palatino).', kind: 'text', default: '', max: 60 },
      { name: 'weight', title: 'Weight', kind: 'choice', default: 'light', options: [{ value: 'light', title: 'Light' }, { value: 'regular', title: 'Regular' }, { value: 'bold', title: 'Bold' }] },
      { name: 'style', title: 'Style', kind: 'choice', default: 'upright', options: [{ value: 'upright', title: 'Upright' }, { value: 'italic', title: 'Italic' }] },
      { name: 'size', title: 'Size', about: 'A text that has no room is smaller.', kind: 'choice', default: 'fit', options: [{ value: 'fit', title: 'As large as it fits' }, { value: 'large', title: 'Large' }, { value: 'medium', title: 'Medium' }, { value: 'small', title: 'Small' }] },
      { name: 'align', title: 'Lines', kind: 'choice', default: 'centre', options: [{ value: 'centre', title: 'In the middle' }, { value: 'left', title: 'At the left' }] },
      { name: 'color', title: 'Colour', kind: 'color', default: '' },
      { name: 'background', title: 'Background', kind: 'color', default: '' },
      FADE,
      WAKE,
    ],
  },
  {
    kind: 'clock',
    title: 'Clock',
    about: 'The clock faces of the standby mode, one after another.',
    background: true,
    uses: NOTHING,
    settings: [
      { name: 'faces', title: 'Faces', kind: 'many', default: CLOCK_APP_FACES.map((f) => f.value).join(','), options: CLOCK_APP_FACES },
      { name: 'change', title: 'Each is there for', about: 'In a Mixer each turn brings the next.', kind: 'span', default: '1λ' },
      FADE,
      WAKE,
    ],
  },
  {
    kind: 'mixer',
    title: 'Mixer',
    about: 'Shows other apps in turn, each for its time, in the Helions and phases chosen for it.',
    background: true,
    uses: NOTHING,
    settings: [{ name: 'program', title: 'Program', kind: 'program', default: MIX_DEFAULT }, FADE, WAKE],
  },
] as const satisfies readonly DeviceAppKind[];

export type DeviceAppKindName = (typeof DEVICE_APP_KINDS)[number]['kind'];

/** One app: a kind with a name and settings of its own. */
export interface DeviceApp {
  /** Its name in an address and in the CLI; the first of a kind is called as the kind is. */
  app: string;
  kind: string;
  title: string;
}
export const APP_TITLE_MAX = 40;
/** So many apps are enough for a hub. */
export const APPS_MAX = 60;

/** Reads what somebody set: in its written form, or why it is none. An empty text is always "as from the start". */
export function checkSetting(s: Setting, text: string): { value: string } | { problem: string } {
  const t = text.trim();
  switch (s.kind) {
    case 'path':
      return { value: t };
    case 'text':
      return t.length <= s.max ? { value: t } : { problem: `at most ${s.max} letters` };
    case 'color': {
      const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(t)?.[1]?.toLowerCase();
      return m ? { value: `#${m.length === 3 ? [...m].map((c) => c + c).join('') : m}` } : { problem: 'a colour is written #rrggbb' };
    }
    case 'number': {
      const n = Number(t);
      return Number.isInteger(n) && n >= s.min && n <= s.max ? { value: String(n) } : { problem: `a whole number from ${s.min} to ${s.max}` };
    }
    case 'choice':
      return s.options.some((o) => o.value === t) ? { value: t } : { problem: `one of ${s.options.map((o) => o.value).join(', ')}` };
    case 'many': {
      const all = [...new Set(t.split(/[\s,]+/).filter(Boolean))];
      const wrong = all.find((v) => !s.options.some((o) => o.value === v));
      return wrong === undefined && all.length ? { value: all.join(',') } : { problem: `some of ${s.options.map((o) => o.value).join(', ')}` };
    }
    case 'span': {
      const p = parseSpan(t);
      return p && (p.n > 0 || s.zero) ? { value: formatSpan(p) } : { problem: `a time is a whole number and its unit: 5μ, 1λ (Flavon), 2ι (Preon), 1η (Helion)${s.zero ? ', or 0ν' : ''}` };
    }
    case 'program':
      return programProblem(t);
    case 'marks': {
      const p = parseMarks(t);
      return 'problem' in p ? p : { value: formatMarks(p.marks) };
    }
    case 'wake':
      return wakeProblem(t);
  }
}

/** What stands for each setting of a kind: what is set, else as from the start. A path that is not set is empty. */
export function settingsOf(kind: Pick<DeviceAppKind, 'settings'>, set: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(kind.settings.map((s) => [s.name, set[s.name] ?? ('default' in s ? s.default : '')]));
}

/** An app as a page is told of it. */
export interface AppNow extends DeviceApp {
  /** Every setting as it stands; a path only as whether there is one ("set"), never where. */
  set: Record<string, string>;
  /** Another one as soon as anything set is. */
  settings: string;
}
/** What a page asks of its apps (`GET /v1/node/apps`): those that should run on this screen, and what is for them. */
export interface AppsNow {
  /** Names this answer: asked again with `rev=`, the hub answers once another is due. */
  rev: string;
  apps: (AppNow & { state: 'coming' | 'front' | 'background'; show_id: number })[];
  /** The apps those that are Mixers show. */
  parts: AppNow[];
  /** Every app there is on the hub: the files of any other may go. */
  known: string[];
  /** Words and events for them, oldest first; `seen=` with the last `n` lets the hub forget them. */
  inbox: AppMail[];
}
export interface AppMail {
  n: number;
  app: string;
  /** Words from the same app on another device, or an event the app hears. */
  from?: string;
  said?: unknown;
  event?: { type: string; device?: string; alias?: string; fields?: Record<string, unknown> };
}

/** A photo as Slide Show's page is told of it (`GET /v1/node/apps/{app}/photos`). */
export interface SlidePhoto {
  /** From 1: which of its period's moments it belongs to. */
  n: number;
  /** Names its bytes: another picture has another. */
  key: string;
}
/** A text as Reader's page is told of it (`GET /v1/node/apps/{app}/texts`). */
export interface ReaderText {
  text: string;
  /** Who said it, where it is from. */
  by?: string;
}
