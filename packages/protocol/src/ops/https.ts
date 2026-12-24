// The certificate of the client port's https (design web-device-w1 §2): what a browser that lends its camera or its
// microphone trusts this hub by. The hub makes it by itself; the op shows it and makes another. Spread into OPS.

import { z } from 'zod';

import { op } from './common.ts';
import { HttpsStatusSchema } from './records.ts';

export const HTTPS_OPS = [
  op({
    name: 'client_cert',
    target: 'hub',
    kind: 'command',
    tier: 'mutate',
    summary:
      "The certificate this hub made for the https side of its client port (a browser gives a page its camera and microphone only over https): the address, the names it is good for, when it ends and the root's SHA-256 fingerprint, to compare with what a device shows. A device gets the root itself from http://<hub>:7424/device/hub.crt. The hub makes one at its first start and again when its time is over. `renew` makes another now: every device that installed the old one has to install the new one, so only when its key may be in other hands or the hub's address must be in it.",
    input: z.object({ renew: z.boolean().default(false).describe('make another certificate now; the old one is over at once') }),
    output: HttpsStatusSchema,
    cli: { path: ['records', 'cert'] },
  }),
] as const;

export type HttpsOpName = (typeof HTTPS_OPS)[number]['name'];
