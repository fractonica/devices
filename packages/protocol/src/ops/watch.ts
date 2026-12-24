// Watching a board and capturing from it (design watch-w1 D3): something taken now without a capture of its own, and a
// film or a recording ended when the person who watches says so. Both are for an app on the LAN as much as for this
// machine. Handlers in packages/hub/src/flow/ops.ts and ops.ts. Spread into OPS at the end.

import { z } from 'zod';

import { CAPTURE_FIELDS } from '../flow-spec.ts';
import { JobSchema } from '../types.ts';
import { deviceSel, op, waitS } from './common.ts';

export const WATCH_OPS = [
  op({
    name: 'capture_take',
    target: 'hub',
    kind: 'job',
    tier: 'mutate',
    lan: 'devices',
    summary:
      "Take something from a device now and send it to the Feed, without a capture of its own: a photo, a video or a timelapse of a camera, a recording of a microphone, a value or a curve. A video or a recording without length_s runs until job_finish ends it (at most 10 minutes); job_cancel throws it away. A camera or a microphone that is being watched is recorded from what runs: leave size and quality out. Without emoji the entry gets a random one. A job: its result is the entry's record id, type and what was taken. The entry belongs to who asks: an app's own client may change and delete it.",
    input: z.object({ device: deviceSel, ...CAPTURE_FIELDS, wait_s: waitS }).omit({ keep: true }),
    output: JobSchema,
    cli: { path: ['capture', 'take'], positional: ['device', 'take'], commas: ['tags'] },
  }),
  op({
    name: 'job_finish',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    mcp: { idempotent: true },
    lan: 'devices',
    summary:
      'End a recording now and keep it: a video, a timelapse or sound (capture_take, capture_run, audio_record, camera_stream) ends as if its time were up, and its result is what came until now. job_cancel throws that away. One that is still queued has nothing to keep and is cancelled; a job of another kind is refused. With wait_s it answers the ended job.',
    input: z.object({ job_id: z.string(), wait_s: waitS }),
    output: JobSchema,
    cli: { path: ['jobs', 'finish'], positional: ['job_id'] },
  }),
] as const;
