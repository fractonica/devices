// Design phone-p1 (stage A): fr.camera 1.1 added the sizes hd and fhd, so the `frame_size` of camera_snap,
// camera_stream and camera_set takes two more names, and view_open came at the end. The registry checkpoints from
// before hash the ops as they were then.
import { z } from 'zod';

import { beforeFeed } from './before-feed.ts';

const OLD_FRAME_SIZE = z.enum(['qvga', 'vga', 'svga', 'xga', 'sxga', 'uxga']).optional().describe("qvga | vga | svga | xga | sxga | uxga (default: the board's current setting)");

export function beforePhone<T extends { name: string; input: z.ZodType }>(ops: readonly T[]): T[] {
  return beforeFeed(ops).filter((o) => o.name !== 'view_open').map((o) => (/^camera_(snap|stream|set)$/.test(o.name) ? { ...o, input: (o.input as z.ZodObject).extend({ frame_size: OLD_FRAME_SIZE }) } : o));
}
