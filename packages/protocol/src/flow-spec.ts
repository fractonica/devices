// What a trigger, a capture and a flow are, as they are written (design flow-f1; spec 14). The ops take them
// (ops/flow.ts), the hub checks and runs them (packages/hub/src/flow). Every object is strict: a misspelled field is an
// error that names it, for these are written by people and agents.
//
// How things are named:
//   <device>.<instance>.<member>   an event, a value or a command of a board: big-button-one.button.click
//   <device>.online, <device>.offline   a board came or went
//   <device>/<capture>             a capture of a device: cam-esp32-2/photo
//   <block>.<output>               in a flow, what a block waits for: shot.done, there.yes, press (its own first output)

import { z } from 'zod';

import { CAMERA_FRAME_SIZES } from './ops/camera.ts';

/** The name of a trigger, a capture, a flow or a block. */
export const FLOW_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const flowName = z.string().regex(FLOW_NAME_RE, 'a name: lowercase letters, digits, - and _, at most 48');

/**
 * The four moments of a period, in the clock's words for a wave: it begins (ascent), lies highest (peak), crosses its
 * Node on the way down (descent) and lies lowest (valley).
 */
export const MOMENTS = ['ascent', 'peak', 'descent', 'valley'] as const;
export type MomentName = (typeof MOMENTS)[number];

const instant = z.union([z.number(), z.string().min(1)]);
const period = z.string().min(1).max(24);
const number = z.number().finite();

// ---- triggers ----

export const TRIGGER_KINDS = ['event', 'schedule', 'time', 'value', 'api'] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];
/** What to do about a moment that passed while the hub was off or asleep. */
export const MISSED = ['skip', 'once'] as const;

/** The fields of a trigger, for the op and for the spec: exactly one of `event`, `schedule`, `time`, `value`, `api`. */
export const TRIGGER_FIELDS = {
  event: z.string().min(3).optional().describe("a board's event: <device>.<instance>.<event> (big-button-one.button.click), or <device>.online, <device>.offline"),
  where: z.record(z.string(), z.unknown()).optional().describe('with event: field values it must carry, as a JSON object'),
  schedule: period.optional().describe('a period of the clock: Helion, Preon, … (a unit, a symbol or a depth); fires at its moments (`at`)'),
  at: z.array(z.enum(MOMENTS)).min(1).optional().describe('with schedule: ascent (where the period begins; the default), peak, descent (its Node), valley'),
  every: z.number().int().min(1).max(1000).optional().describe('with schedule: only each n-th period, counted by the clock'),
  offset: z.string().min(2).max(40).optional().describe('with schedule: so much before (-) or after the moment, in units of the clock or seconds: "-2 Flavon", "30 s"'),
  time: instant.optional().describe('one moment: Unix seconds, a Fractonica stamp or an ISO date; fires once'),
  missed: z.enum(MISSED).optional().describe('with schedule or time: a moment that passed while the hub was off: skip it (default), or fire once when the hub is back'),
  value: z.string().min(5).optional().describe("a board's value: <device>.<instance>.<property> (desk.battery.mv), with above, below or both"),
  above: number.optional().describe("with value: fires when it rises above this (in the property's own unit, as capability_list shows it)"),
  below: number.optional().describe('with value: fires when it falls below this; with above as well: when it leaves the range between them'),
  hold_s: z.number().min(0).max(86_400).optional().describe('with value: only when it stays there this long'),
  back: z.number().min(0).optional().describe('with value: how far it must come back past the limit before it can fire again (default 0)'),
  api: z.boolean().optional().describe('true: no source of its own; it fires when trigger_fire is called'),
  once: z.boolean().optional().describe('fire once, then be spent (trigger_set makes it ready again)'),
} as const;

const TRIGGER_KIND_FIELDS: Readonly<Record<TriggerKind, readonly string[]>> = {
  event: ['where'],
  schedule: ['at', 'every', 'offset', 'missed'],
  time: ['missed'],
  value: ['above', 'below', 'hold_s', 'back'],
  api: [],
};

/** The kind of a trigger by the field that makes it one. */
export function triggerKind(t: Readonly<Record<string, unknown>>): TriggerKind | null {
  const has = TRIGGER_KINDS.filter((k) => t[k] !== undefined && t[k] !== false);
  return has.length === 1 ? has[0] : null;
}

export const TriggerSpecSchema = z.strictObject(TRIGGER_FIELDS).superRefine((t, ctx) => {
  const say = (message: string, path: string[] = []) => ctx.addIssue({ code: 'custom', message, path });
  const kind = triggerKind(t);
  if (!kind) {
    say('a trigger has exactly one of event, schedule, time, value or api');
    return;
  }
  const own = ['once', ...TRIGGER_KIND_FIELDS[kind], kind];
  for (const [k, v] of Object.entries(t)) {
    if (v !== undefined && v !== false && !own.includes(k)) {
      say(`${k} does not go with ${kind}`, [k]);
    }
  }
  if (kind === 'value') {
    if (t.above === undefined && t.below === undefined) {
      say('a value trigger needs above, below or both');
    } else if (t.above !== undefined && t.below !== undefined && t.below >= t.above) {
      say('below must be less than above: it fires when the value leaves the range between them', ['below']);
    }
  }
});
export type TriggerSpec = z.infer<typeof TriggerSpecSchema>;

// ---- captures ----

/** What a capture takes: the medium of its entry, and the entry's type when it names none. */
export const CAPTURE_MEDIA = ['photo', 'timelapse', 'video', 'audio', 'value', 'curve'] as const;
export type CaptureMedium = (typeof CAPTURE_MEDIA)[number];

/** The media a capability can give besides `value` and `curve`, which any number property gives. */
export const CAP_MEDIA: Readonly<Record<string, readonly CaptureMedium[]>> = { 'fr.camera': ['photo', 'timelapse', 'video'], 'fr.audio_in': ['audio'] };

export const VIDEO_MAX_S = 600;
/** A recording of a microphone, as audio_record's. */
export const SOUND_MAX_S = 600;
export const TIMELAPSE_MAX_S = 200_000;
/** Pictures of a timelapse at most. */
export const TIMELAPSE_MAX_FRAMES = 7200;
/** Pictures closer than this come from one stream; the others are taken one by one, and one that fails is skipped. */
export const TIMELAPSE_STREAM_BELOW_S = 10;

/** How an entry looks and what it is called. */
export const ENTRY_FIELDS = {
  type: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, 'a type: lowercase letters, digits, - and _')
    .refine((t) => t !== 'journal', 'journal is what people write: choose another type')
    .optional()
    .describe("the entry's type, which decides how a page draws it (its record kind is feed.<type>); default: what was captured (photo, timelapse, video, audio, value, curve)"),
  emoji: z.string().min(1).max(32).optional().describe('one emoji, or random'),
  title: z.string().max(400).optional().describe('its title; {value}, {unit}, {reading}, {measures}, {device}, {helion}, {stamp}, {count} are filled in'),
  text: z.string().max(8000).optional().describe('its text, filled in the same way'),
  tags: z.array(z.string().regex(/^[^\s:,]{1,64}$/, 'a tag: no spaces, colons or commas')).max(16).optional().describe('tags to find it by'),
} as const;

/** The fields of a capture besides its device and name. */
export const CAPTURE_FIELDS = {
  take: z.enum(CAPTURE_MEDIA).describe('photo, timelapse or video (a camera); audio (a microphone); value (a property now) or curve (a property over a stretch of time)'),
  from: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe("value, curve: the property, <instance>.<property> (battery.mv); a camera's or a microphone's instance when the board has more than one"),
  size: z.enum(CAMERA_FRAME_SIZES).optional().describe("camera: the frame size (default: the board's current setting)"),
  quality: z.number().int().min(4).max(63).optional().describe('camera: JPEG quality 4..63, lower is better'),
  flash: z.boolean().optional().describe("photo: light the board's flash"),
  every_s: z.number().min(0.2).max(3600).optional().describe('timelapse: seconds between pictures'),
  length_s: z.number().min(1).max(TIMELAPSE_MAX_S).optional().describe(`timelapse, video and audio (these two at most ${VIDEO_MAX_S}): how long it films or records; curve: how far back it reaches`),
  fps: z.number().int().min(1).max(60).optional().describe('timelapse: pictures a second when it is played (default 12); video: pictures a second to ask the camera for (default: what it manages)'),
  over: period.optional().describe('curve: instead of length_s, the whole period that runs or has just ended: Helion, Nuclide, …'),
  ...ENTRY_FIELDS,
  keep: z.number().int().min(1).max(100_000).optional().describe('how many of its entries to keep: an older one is deleted when a new one comes (default: all)'),
} as const;

const CAPTURE_MEDIUM_FIELDS: Readonly<Record<CaptureMedium, readonly string[]>> = {
  photo: ['size', 'quality', 'flash'],
  timelapse: ['size', 'quality', 'every_s', 'length_s', 'fps'],
  video: ['size', 'quality', 'length_s', 'fps'],
  audio: ['length_s'],
  value: [],
  curve: ['length_s', 'over'],
};
const CAPTURE_COMMON = ['device', 'take', 'from', 'keep', ...Object.keys(ENTRY_FIELDS)];

type CaptureShape = { take: CaptureMedium; from?: string; every_s?: number; length_s?: number; over?: string };

function checkCapture(c: CaptureShape & Record<string, unknown>, ctx: z.RefinementCtx): void {
  const say = (message: string, path: string[] = []) => ctx.addIssue({ code: 'custom', message, path });
  for (const [k, v] of Object.entries(c)) {
    if (v !== undefined && !CAPTURE_COMMON.includes(k) && !CAPTURE_MEDIUM_FIELDS[c.take].includes(k)) {
      say(`${k} does not go with ${c.take}`, [k]);
    }
  }
  if ((c.take === 'value' || c.take === 'curve') && !/^[^.\s]+\.[^.\s]+$/.test(c.from ?? '')) {
    say(`${c.take} needs from: the property, <instance>.<property> (battery.mv)`, ['from']);
  }
  if (c.take === 'timelapse') {
    if (c.every_s === undefined || c.length_s === undefined) {
      say('a timelapse needs every_s and length_s');
    } else if (c.length_s < c.every_s) {
      say('length_s must be at least every_s', ['length_s']);
    } else if (c.length_s / c.every_s > TIMELAPSE_MAX_FRAMES) {
      say(`at most ${TIMELAPSE_MAX_FRAMES} pictures: take them less often, or for less long`, ['every_s']);
    } else if (c.every_s < TIMELAPSE_STREAM_BELOW_S && c.length_s > 3600) {
      say(`pictures less than ${TIMELAPSE_STREAM_BELOW_S} s apart: for an hour at most`, ['length_s']);
    }
  }
  if (c.take === 'video' && (c.length_s === undefined || c.length_s > VIDEO_MAX_S)) {
    say(`a video needs length_s, at most ${VIDEO_MAX_S}`, ['length_s']);
  }
  if (c.take === 'audio' && (c.length_s === undefined || c.length_s > SOUND_MAX_S)) {
    say(`a recording needs length_s, at most ${SOUND_MAX_S}`, ['length_s']);
  }
  if (c.take === 'curve' && (c.length_s === undefined) === (c.over === undefined)) {
    say('a curve needs length_s or over (one of them)');
  }
}

/** A capture as it is kept: what `capture_set` made, or written out in a flow's block (with its device). */
export const CaptureSpecSchema = z.strictObject({ device: z.string().min(1), ...CAPTURE_FIELDS }).superRefine((c, ctx) => checkCapture(c as never, ctx));
export type CaptureSpec = z.infer<typeof CaptureSpecSchema>;

export const EntrySpecSchema = z.strictObject(ENTRY_FIELDS);
export type EntrySpec = z.infer<typeof EntrySpecSchema>;

// ---- conditions ----

export type Condition =
  | { device: string; is: 'online' | 'offline' }
  | { period: string; from?: MomentName; to?: MomentName; numbers?: number[] }
  | { value: string; above?: number; below?: number; equals?: unknown }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export const CONDITION_KINDS = ['device', 'period', 'value', 'all', 'any', 'not'] as const;

const conditionForms: Readonly<Record<(typeof CONDITION_KINDS)[number], z.ZodType>> = {
  device: z.strictObject({ device: z.string().min(1), is: z.enum(['online', 'offline']) }),
  period: z
    .strictObject({ period, from: z.enum(MOMENTS).optional(), to: z.enum(MOMENTS).optional(), numbers: z.array(z.number().int().min(0)).min(1).max(100).optional() })
    .refine((c) => (c.from === undefined) === (c.to === undefined), 'from and to go together: from one moment of the period to another')
    .refine((c) => c.from !== undefined || c.numbers !== undefined, 'give from and to, or numbers, or both')
    .refine((c) => c.from === undefined || c.from !== c.to, 'from and to are the same moment'),
  value: z
    .strictObject({ value: z.string().min(5), above: number.optional(), below: number.optional(), equals: z.union([z.string(), z.number(), z.boolean()]).optional() })
    .refine((c) => c.above !== undefined || c.below !== undefined || c.equals !== undefined, 'give above, below or equals'),
  all: z.strictObject({ all: z.array(z.lazy(() => ConditionSchema)).min(1).max(16) }),
  any: z.strictObject({ any: z.array(z.lazy(() => ConditionSchema)).min(1).max(16) }),
  not: z.strictObject({ not: z.lazy(() => ConditionSchema) }),
};

/** A condition, told apart by its first word, so a mistake is named where it is and not once for every form. */
export const ConditionSchema: z.ZodType<Condition> = z.unknown().transform((v, ctx): Condition => {
  const keys = typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.keys(v) : [];
  const kind = CONDITION_KINDS.find((k) => keys.includes(k));
  if (!kind) {
    ctx.addIssue({ code: 'custom', message: `a condition is one of ${CONDITION_KINDS.join(', ')}: {"device": "cam", "is": "online"}` });
    return z.NEVER;
  }
  const r = conditionForms[kind].safeParse(v);
  if (!r.success) {
    for (const i of r.error.issues) {
      ctx.addIssue({ code: 'custom', message: i.message, path: [...i.path] });
    }
    return z.NEVER;
  }
  return r.data as Condition;
});

// ---- flows ----

/** What a block does; exactly one of them. */
export const BLOCK_KINDS = ['trigger', 'if', 'capture', 'command', 'message', 'entry', 'show', 'wait_s', 'fire'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/** The outputs of each kind of block; the first is what a bare block name in `after` means. */
export const BLOCK_OUTPUTS: Readonly<Record<BlockKind, readonly string[]>> = {
  trigger: ['fired'],
  if: ['yes', 'no'],
  capture: ['done', 'failed'],
  command: ['done', 'failed'],
  message: ['done', 'failed'],
  entry: ['done', 'failed'],
  show: ['done', 'failed'],
  wait_s: ['done'],
  fire: ['done', 'failed'],
};

export const FLOW_BLOCKS_MAX = 64;
export const FLOW_WAIT_MAX_S = 86_400;

export const blockKind = (b: Readonly<Record<string, unknown>>): BlockKind | null => {
  const has = BLOCK_KINDS.filter((k) => b[k] !== undefined);
  return has.length === 1 ? has[0] : null;
};

/** What a flow can put on a screen that is a page (design web-device-w1 D4): the op screen_show, less what needs a file by its path. */
export const SHOW_KINDS = ['text', 'entry', 'view', 'page', 'clock'] as const;
export const ShowSpecSchema = z
  .strictObject({
    on: z.string().min(1).describe('the device with the screen'),
    text: z.string().max(1000).optional().describe('words, filled in as an entry\'s are; "" with an emoji shows the emoji alone'),
    entry: z.string().min(1).max(200).optional().describe('an entry: "{shot.entry}" is what the capture `shot` took'),
    view: z.string().min(3).max(100).optional().describe('<device>/<instance>, live'),
    page: z.string().min(8).max(1000).optional().describe('an address'),
    clock: z.literal(true).optional().describe('the clock again'),
    color: z.string().regex(/^#?[0-9a-fA-F]{6}$/, 'six hex digits: FFD000').optional(),
    emoji: z.string().min(1).max(32).optional(),
    for_s: z.number().min(0).max(86_400).optional().describe('seconds, then the clock comes back; without it until the next'),
  })
  .superRefine((s, ctx) => {
    if (SHOW_KINDS.filter((k) => s[k] !== undefined).length !== 1) {
      ctx.addIssue({ code: 'custom', message: `show has exactly one of ${SHOW_KINDS.join(', ')}` });
    }
    for (const k of ['color', 'emoji'] as const) {
      if (s[k] !== undefined && s.text === undefined) {
        ctx.addIssue({ code: 'custom', path: [k], message: `${k} goes with text` });
      }
    }
  });
export type ShowSpec = z.infer<typeof ShowSpecSchema>;

export const FlowBlockSchema = z
  .strictObject({
    trigger: z.union([flowName, TriggerSpecSchema]).optional(),
    if: ConditionSchema.optional(),
    capture: z.union([z.string().regex(/^[^/\s]+\/[a-z0-9][a-z0-9_-]{0,47}$/, 'a capture: <device>/<name>'), CaptureSpecSchema]).optional(),
    command: z.string().min(5).optional(),
    args: z.record(z.string(), z.unknown()).optional(),
    message: z.strictObject({ to: z.string().min(1), topic: z.string().min(1).max(64), data: z.unknown().optional() }).optional(),
    entry: EntrySpecSchema.optional(),
    show: ShowSpecSchema.optional(),
    wait_s: z.number().min(0.1).max(FLOW_WAIT_MAX_S).optional(),
    fire: flowName.optional(),
    after: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(16)]).optional(),
    join: z.enum(['any', 'all']).optional(),
  })
  .superRefine((b, ctx) => {
    const kind = blockKind(b);
    if (!kind) {
      ctx.addIssue({ code: 'custom', message: `a block has exactly one of ${BLOCK_KINDS.join(', ')}` });
      return;
    }
    if (b.args !== undefined && kind !== 'command') {
      ctx.addIssue({ code: 'custom', path: ['args'], message: 'args go with command' });
    }
    if (kind === 'trigger' && (b.after !== undefined || b.join !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['after'], message: 'a trigger begins the flow: it comes after nothing' });
    }
    if (kind !== 'trigger' && b.after === undefined) {
      ctx.addIssue({ code: 'custom', path: ['after'], message: 'say what it comes after: a block, or one of its outputs (shot.done)' });
    }
  });
export type FlowBlock = z.infer<typeof FlowBlockSchema>;

/** What a flow does when it is set off while it still runs. */
export const FLOW_BUSY = ['skip', 'wait', 'restart'] as const;

export const FlowSpecSchema = z.strictObject({
  blocks: z
    .record(flowName, FlowBlockSchema)
    .refine((b) => Object.keys(b).length > 0 && Object.keys(b).length <= FLOW_BLOCKS_MAX, `1 to ${FLOW_BLOCKS_MAX} blocks`),
  busy: z.enum(FLOW_BUSY).default('skip'),
  min_gap_s: z.number().min(0).max(1_000_000).optional(),
  note: z.string().max(1000).optional(),
});
export type FlowSpec = z.infer<typeof FlowSpecSchema>;

// ---- runs ----

/** How a run stands. `interrupted`: the hub stopped while it ran; it is never repeated by itself. */
export const RUN_STATES = ['running', 'done', 'failed', 'cancelled', 'interrupted'] as const;
export type RunState = (typeof RUN_STATES)[number];
