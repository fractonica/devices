// Triggers, captures and flows (design flow-f1; spec 14): what sets something off, what is then taken from a device and
// sent to the Feed, and the graph that joins them with conditions and with any command of any board. All are
// `target: 'hub'`: they belong to the hub they were made on, which runs them, on its own boards and on those of the
// other hubs of its network. Handlers in packages/hub/src/flow/ops.ts; the forms in flow-spec.ts. Spread into OPS.
//
// Open to the LAN: `trigger_fire` (a program that calls the hub is a trigger of its own), `capture_list` and
// `capture_run` (the owner's own captures, as buttons beside a board's picture; design watch-w1 D7), and nothing that
// makes or changes a capture, a trigger or a flow: that is this machine's, until the phone gets its pages (flow-f1 stage 4).

import { z } from 'zod';

import { BLOCK_KINDS, CAPTURE_FIELDS, CAPTURE_MEDIA, FLOW_BUSY, flowName, RUN_STATES, TRIGGER_FIELDS, TRIGGER_KINDS } from '../flow-spec.ts';
import { JobSchema } from '../types.ts';
import { deviceSel, op, waitS } from './common.ts';

const json = z.record(z.string(), z.unknown());
/** JSON given as a value (REST, MCP) or as JSON text (the CLI). */
const jsonOrText = z.union([json, z.string().min(2)]);
const iso = z.string();

export const TriggerViewSchema = z.looseObject({
  name: z.string(),
  kind: z.enum(TRIGGER_KINDS),
  /** The trigger as it was set, its devices by their names now. */
  spec: json,
  /** What it does, in words. */
  words: z.string(),
  on: z.boolean(),
  /** It was to fire once and has. */
  spent: z.boolean(),
  /** How often it has fired, and when last. */
  fired: z.number().int(),
  last: iso.nullable(),
  /** A schedule's next moment. */
  next: iso.nullable(),
  /** The flows that begin with it. */
  flows: z.array(z.string()),
  /** Why it cannot fire now: a board that is gone, an event its firmware does not have. */
  problem: z.string().optional(),
});
export type TriggerView = z.infer<typeof TriggerViewSchema>;

export const CaptureViewSchema = z.looseObject({
  /** `<device>/<name>`, as a flow names it. */
  capture: z.string(),
  device: z.string(),
  alias: z.string(),
  name: z.string(),
  take: z.enum(CAPTURE_MEDIA),
  spec: json,
  words: z.string(),
  /** Its entries in the store now. */
  entries: z.number().int(),
  flows: z.array(z.string()),
  problem: z.string().optional(),
});
export type CaptureView = z.infer<typeof CaptureViewSchema>;

/** One block of a run: what came out of it, how long it took, the values it gave to the blocks after it. */
export const RunBlockSchema = z.looseObject({
  block: z.string(),
  kind: z.enum(BLOCK_KINDS),
  out: z.string().nullable(),
  ms: z.number().nullable(),
  error: z.string().optional(),
  values: json.optional(),
});
export const RunViewSchema = z.looseObject({
  run: z.string(),
  flow: z.string(),
  /** The trigger block it began with, and what set that off: a trigger's own source, or a call. */
  from: z.string(),
  by: z.enum(['itself', 'call', 'flow']),
  state: z.enum(RUN_STATES),
  started: iso,
  ended: iso.nullable(),
  error: z.string().optional(),
  blocks: z.array(RunBlockSchema),
  /** The entries it sent to the Feed. */
  entries: z.array(z.string()),
});
export type RunView = z.infer<typeof RunViewSchema>;

export const FlowViewSchema = z.looseObject({
  name: z.string(),
  on: z.boolean(),
  busy: z.enum(FLOW_BUSY),
  min_gap_s: z.number().nullable(),
  note: z.string().nullable(),
  /** The blocks, their devices by their names now; only for a flow asked for by name. */
  blocks: json.optional(),
  /** What it does, a line for each block, in the order they run. */
  words: z.array(z.string()),
  running: z.number().int(),
  runs: z.number().int(),
  /** Times it was set off while it could not run (busy, or too soon after the last). */
  skipped: z.number().int(),
  last: RunViewSchema.nullable(),
  next: iso.nullable(),
  /** Why it is off by itself, or what in it cannot work now. */
  problem: z.string().optional(),
});
export type FlowView = z.infer<typeof FlowViewSchema>;

/** A dry run: every block in order, whether it would be reached, and what it would do. */
export const FlowTestSchema = z.looseObject({
  from: z.string(),
  blocks: z.array(z.looseObject({ block: z.string(), kind: z.enum(BLOCK_KINDS), reached: z.boolean(), out: z.string().nullable(), says: z.string(), problem: z.string().optional() })),
  ok: z.boolean(),
});
export type FlowTest = z.infer<typeof FlowTestSchema>;

const field = z.looseObject({ name: z.string(), type: z.string(), unit: z.string().optional(), doc: z.string().optional() });
export const FlowBlocksSchema = z.looseObject({
  /** The clock's own: which periods a schedule takes, and the moments of one. */
  schedule: z.looseObject({ periods: z.array(z.string()), moments: z.array(z.string()) }),
  devices: z.array(
    z.looseObject({
      device: z.string(),
      alias: z.string(),
      online: z.boolean(),
      /** Events a trigger can wait for. */
      events: z.array(z.looseObject({ event: z.string(), says: z.string().optional(), fields: z.array(field).optional() })),
      /** Numbers a trigger, a condition or a capture can read; `measures` on those that are readings of the world. */
      values: z.array(z.looseObject({ value: z.string(), unit: z.string().optional(), measures: z.string().optional(), now: z.unknown().optional() })),
      /** What a capture can take from it. */
      captures: z.array(z.looseObject({ take: z.enum(CAPTURE_MEDIA), from: z.string().optional() })),
      /** Commands a flow may send. */
      commands: z.array(z.looseObject({ command: z.string(), says: z.string().optional(), args: z.array(field).optional() })),
    }),
  ),
  triggers: z.array(z.string()),
  named_captures: z.array(z.string()),
  /** Examples of whole flows, ready for flow_set. */
  examples: z.array(json).optional(),
});
export type FlowBlocks = z.infer<typeof FlowBlocksSchema>;

const triggerName = flowName.describe('the trigger');
const flow = flowName.describe('the flow');
const captureName = flowName.describe('the name of the capture among those of its device');

export const FLOW_OPS = [
  op({
    name: 'capture_set',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary:
      "Make or replace a capture: a named template of what to take from one device and how its Feed entry looks. take: photo, timelapse or video (a camera), audio (a microphone), value (a property now) or curve (a property over a stretch of time). The entry's type decides how a page draws it. A device can have many; capture_run takes one now, and a flow's block names it as <device>/<name>. The whole capture is replaced: give every field it should have.",
    input: z.object({ device: deviceSel, name: captureName, ...CAPTURE_FIELDS }),
    output: CaptureViewSchema,
    cli: { path: ['capture', 'set'], positional: ['device', 'name'], commas: ['tags'] },
  }),
  op({
    name: 'capture_list',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    lan: 'devices',
    summary: 'The captures made on this hub, by device: what each takes, how its entry looks, how many entries it has, the flows that use it.',
    input: z.object({ device: z.string().min(1).optional().describe('only the captures of these boards: an alias or another selector') }),
    output: z.looseObject({ captures: z.array(CaptureViewSchema) }),
    cli: { path: ['capture', 'ls'], positional: ['device'] },
  }),
  op({
    name: 'capture_remove',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary: 'Remove a capture. Its entries stay in the Feed. Refused while a flow uses it, naming the flows.',
    input: z.object({ device: deviceSel, name: captureName }),
    output: z.looseObject({ removed: z.boolean() }),
    cli: { path: ['capture', 'rm'], positional: ['device', 'name'] },
  }),
  op({
    name: 'capture_run',
    target: 'hub',
    kind: 'job',
    tier: 'mutate',
    lan: 'devices',
    summary:
      "Take a capture now and send its entry to the Feed. A job: its result is the entry's record id, type and what was taken. A timelapse, a video or a recording takes as long as it runs; job_finish ends it early and keeps it.",
    input: z.object({ device: deviceSel, name: captureName, wait_s: waitS }),
    output: JobSchema,
    cli: { path: ['capture', 'run'], positional: ['device', 'name'] },
  }),
  op({
    name: 'trigger_set',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary:
      "Make or replace a named trigger, which several flows can begin with. Exactly one source: event (a board's, or that it came or went), schedule (the moments of a period of the clock), time (one moment), value (a property rises above, falls below or leaves a range), api (only when trigger_fire is called). Setting it makes a spent one ready again. With only a name and `turn`, it is switched on or off.",
    input: z.object({ name: triggerName, ...TRIGGER_FIELDS, turn: z.enum(['on', 'off']).optional().describe('switch it on (the default for a new one) or off') }),
    output: TriggerViewSchema,
    cli: { path: ['trigger', 'set'], positional: ['name'], commas: ['at'] },
  }),
  op({
    name: 'trigger_list',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    summary: "The named triggers of this hub: what sets each off, how often it has fired, a schedule's next moment, the flows that begin with it, and why one cannot fire.",
    input: z.object({}),
    output: z.looseObject({ triggers: z.array(TriggerViewSchema) }),
    cli: { path: ['trigger', 'ls'] },
  }),
  op({
    name: 'trigger_remove',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary: 'Remove a named trigger. Refused while a flow begins with it, naming the flows.',
    input: z.object({ name: triggerName }),
    output: z.looseObject({ removed: z.boolean() }),
    cli: { path: ['trigger', 'rm'], positional: ['name'] },
  }),
  op({
    name: 'trigger_fire',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    lan: 'devices',
    summary:
      'Fire a named trigger now, whatever its source: every flow that begins with it is set off. `data` is what the blocks of those flows can use ({<block>.<field>}). A trigger that is off or spent is refused. Answers the runs it began.',
    input: z.object({ name: triggerName, data: jsonOrText.optional().describe('values for the flows, as a JSON object') }),
    output: z.looseObject({ trigger: z.string(), runs: z.array(z.string()), skipped: z.array(z.string()) }),
    cli: { path: ['trigger', 'fire'], positional: ['name', 'data'] },
  }),
  op({
    name: 'flow_set',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary:
      'Make or replace a flow: `blocks` is an object of named blocks, each with one of trigger, if, capture, command, message, entry, wait_s, fire, and `after`: the block it follows, or one output of it (shot.done, shot.failed, there.yes, there.no). It is checked against the boards before it is kept, and an error names the block. flow_blocks lists what can be used, with examples; flow_test tries a flow without doing anything. With only a name and `turn`, it is switched on or off.',
    input: z.object({
      name: flow,
      blocks: jsonOrText.optional().describe('the blocks, as a JSON object: {"press": {"trigger": {"event": "pad.button.click"}}, "shot": {"capture": "cam/photo", "after": "press"}}'),
      busy: z.enum(FLOW_BUSY).optional().describe('set off while it still runs: skip (default), wait for its turn, or restart'),
      min_gap_s: z.number().min(0).max(1_000_000).optional().describe('at least this long between two runs'),
      note: z.string().max(1000).optional().describe('what it is for'),
      turn: z.enum(['on', 'off']).optional().describe('switch it on (the default for a new one) or off'),
    }),
    output: FlowViewSchema,
    cli: { path: ['flow', 'set'], positional: ['name', 'blocks'] },
  }),
  op({
    name: 'flow_list',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    summary: 'The flows of this hub: what each does in words, whether it is on, its last run, its next moment, and what in it cannot work now. With a name: that one, with its blocks.',
    input: z.object({ name: flowName.optional().describe('only this flow, with its blocks') }),
    output: z.looseObject({ flows: z.array(FlowViewSchema) }),
    cli: { path: ['flow', 'ls'], positional: ['name'] },
  }),
  op({
    name: 'flow_remove',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary: 'Remove a flow and its runs. A run of it is cancelled; its entries stay in the Feed.',
    input: z.object({ name: flow }),
    output: z.looseObject({ removed: z.boolean() }),
    cli: { path: ['flow', 'rm'], positional: ['name'] },
  }),
  op({
    name: 'flow_run',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    summary: "Set a flow off now, as if its trigger had fired; wait_s waits for its end. Conditions are asked and commands are sent as ever: flow_test tries it without doing anything. Works for a flow that is off.",
    input: z.object({
      name: flow,
      from: flowName.optional().describe('the trigger block to begin with (default: its only one, or the first)'),
      data: jsonOrText.optional().describe('the values its trigger would have given, as a JSON object'),
      wait_s: waitS,
    }),
    output: RunViewSchema,
    cli: { path: ['flow', 'run'], positional: ['name'] },
  }),
  op({
    name: 'flow_test',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    summary: 'What a flow would do now, block by block, without doing it: conditions are asked, commands and captures only checked (a board that is offline, an argument out of range). `name` tests a flow that is kept, `blocks` one that is not.',
    input: z.object({
      name: flowName.optional().describe('a flow that is kept'),
      blocks: jsonOrText.optional().describe('or the blocks of one to try, as a JSON object'),
      from: flowName.optional().describe('the trigger block to begin with (default: its only one, or the first)'),
      data: jsonOrText.optional().describe('the values its trigger would give, as a JSON object'),
    }),
    output: FlowTestSchema,
    cli: { path: ['flow', 'test'], positional: ['name'] },
  }),
  op({
    name: 'flow_runs',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    summary: 'The last runs of a flow (or of all), newest first: what set each off, every block with its outcome, time and error, and the entries it sent to the Feed.',
    input: z.object({ name: flowName.optional().describe('only this flow'), limit: z.number().int().min(1).max(200).default(20) }),
    output: z.looseObject({ runs: z.array(RunViewSchema) }),
    cli: { path: ['flow', 'runs'], positional: ['name'] },
  }),
  op({
    name: 'flow_blocks',
    target: 'hub',
    kind: 'query',
    tier: 'read',
    summary:
      "Everything a flow can be made of right now: for each board its events, its values (with what they are now, and which are measurements), what a capture can take and the commands a flow may send with their arguments; the clock's periods and moments; the named triggers and captures; examples. Made from the capability catalog, so a new board or capability is in it by itself. Give device for one board: all of them is long.",
    input: z.object({ device: z.string().min(1).optional().describe('only these boards: an alias or another selector') }),
    output: FlowBlocksSchema,
    cli: { path: ['flow', 'blocks'], positional: ['device'] },
  }),
] as const;

export type FlowOpName = (typeof FLOW_OPS)[number]['name'];
