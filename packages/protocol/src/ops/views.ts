// Views (design phone-p1 D9-D11, spec 08 §8.14): view_open. A view is one instrument of one device on a page of its
// own in the dashboard, `/#/view/<device>/<instance>`; the wall (`/#/wall`) holds many. Spread into OPS
// (packages/protocol/src/ops.ts); the handler is in packages/hub/src/apps/views.ts, and `fr view` (packages/cli/src/
// view.ts) opens the addresses it answers in windows on this computer.

import { z } from 'zod';

import { deviceSel, op } from './common.ts';

/** The most views one call opens. */
export const VIEWS_MAX = 16;

/** One instrument's view. */
export const ViewSchema = z.looseObject({
  device: z.string(),
  alias: z.string(),
  instance: z.string(),
  cap: z.string(),
  /** Its page, without the dashboard's frame: made for a window of its own. */
  url: z.string(),
});
export type View = z.infer<typeof ViewSchema>;

export const ViewOpenSchema = z.looseObject({
  views: z.array(ViewSchema),
  /** The dashboards on this hub whose wall is open and heard of it; 0 when `wall` is false. */
  walls: z.number().int(),
});
export type ViewOpen = z.infer<typeof ViewOpenSchema>;

/** The path of a view in the dashboard, after its origin. */
export function viewPath(alias: string, instance: string): string {
  return `/#/view/${encodeURIComponent(alias)}/${encodeURIComponent(instance)}`;
}

export const VIEW_OPS = [
  op({
    name: 'view_open',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    summary:
      "Show a device's instruments live: each camera, microphone or other instance named becomes a view on every wall open in this hub's dashboard (/#/wall), and the answer has each view's own address (/#/view/<device>/<instance>). It starts nothing on the device by itself: a page that shows a view does. `fr view iphone back` opens the addresses in windows on this computer instead. Example: device iphone, instances [\"back\", \"mic\"].",
    input: z.object({
      device: deviceSel,
      instances: z
        .array(z.string().min(1).max(64))
        .min(1)
        .max(VIEWS_MAX)
        .optional()
        .describe("the device's instances to show, e.g. back, mic, imu (default: its cameras)"),
      wall: z.boolean().default(true).describe('also put them on the walls that are open; false: only answer their addresses'),
    }),
    output: ViewOpenSchema,
    cli: { path: ['view'], positional: ['device'] },
  }),
] as const;

export type ViewOpName = (typeof VIEW_OPS)[number]['name'];
