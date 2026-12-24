// WEB-1 (design web-device-w1 D4): screen_show, anything on a screen that is a page (fr.display trait `page`: a browser
// that is a device, @fractonica/node). The command it sends is fr.display `show`; what needs a file or another board
// is kept by the hub for that screen (packages/hub/src/screens/) and fetched by the page under a number only the hub
// gives. A text, the clock and an address need none of that: an app sends them as the command itself. Spread into OPS.

import { z } from 'zod';

import { deviceSel, op } from './common.ts';

/** What screen_show puts up. entry: a record of the hub (a Feed entry), whatever it is made of. */
export const SCREEN_WHAT = ['text', 'image', 'video', 'sound', 'view', 'page', 'entry', 'clock'] as const;
export type ScreenWhat = (typeof SCREEN_WHAT)[number];

/** The ones that take a file of the machine the call is made at (a page takes one, or an address). */
export const SCREEN_FILES = ['image', 'video', 'sound'] as const satisfies readonly ScreenWhat[];

/** A text's bounds, as the command's. */
export const SCREEN_TEXT_MAX = 1000;
/** A page given as text. */
export const SCREEN_HTML_MAX = 900_000;
/** `for_s` at most: a day. */
export const SCREEN_FOR_MAX_S = 86_400;

export const ScreenShowSchema = z.looseObject({
  device: z.string(),
  alias: z.string(),
  instance: z.string(),
  /** What the screen shows now, in fr.display's words (an entry became an image, a video, a sound or a text). */
  what: z.string(),
  /** The words for it: the text, the file's name, `<device>/<instance>`, the address. */
  shown: z.string(),
  /** The hub's number for the file, view or page; absent when it keeps none. */
  show_id: z.number().int().optional(),
});
export type ScreenShow = z.infer<typeof ScreenShowSchema>;

export const SCREEN_OPS = [
  op({
    name: 'screen_show',
    target: 'device',
    files: { in: ['file'] },
    kind: 'command',
    tier: 'mutate',
    summary:
      "Show something on a screen that is a page (fr.display trait page: a browser or a phone that is a device), instead of what is there: a text, a picture, a film, a sound, a camera, microphone or the values of another board live (view), a page (an address, or HTML of your own), a Feed entry, or the clock again (with a face as value). For `for_s` seconds, or until the next. What it shows is its property `showing`, with `shown`. CAPABILITY_UNSUPPORTED for a board's panel (display_text, display_image and display_html draw on those).",
    input: z.object({
      device: deviceSel,
      what: z.enum(SCREEN_WHAT).describe('text, image, video, sound, view, page, entry, or clock'),
      value: z
        .string()
        .max(2000)
        .optional()
        .describe('text: the words; view: <device>/<instance> (cam-esp32-2/cam, desk/battery); page: an address (http or https); entry: the record id; clock: its face, instrument, reading or earth-phase (default: the last one)'),
      file: z.string().min(1).optional().describe('image, video, sound, page: an absolute path (PNG, JPEG, GIF, WebP, SVG; MP4, WebM; WAV, MP3, M4A, OGG; HTML)'),
      html: z.string().min(1).max(SCREEN_HTML_MAX).optional().describe('page: the page itself, instead of file or an address'),
      instance: z.string().min(1).optional().describe("the fr.display instance (default: the device's only page)"),
      color: z
        .string()
        .regex(/^#?[0-9a-fA-F]{6}$/, 'six hex digits: FFD000')
        .optional()
        .describe('text: its colour, six hex digits (default FFFFFF)'),
      emoji: z.string().min(1).max(32).optional().describe('text: one emoji above it, or alone'),
      for_s: z.number().min(0).max(SCREEN_FOR_MAX_S).default(0).describe('seconds, then the clock comes back; 0: until the next'),
    }),
    output: ScreenShowSchema,
    cli: { path: ['screen'], positional: ['device', 'what', 'value'] },
  }),
] as const;

export type ScreenOpName = (typeof SCREEN_OPS)[number]['name'];
