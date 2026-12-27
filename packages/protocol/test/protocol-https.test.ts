// WEB-1 stage B (design web-device-w1 §2): client_cert, and what the hub says of its https.
// What they do is the hub's (packages/hub/test/https.test.ts).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CLIENT_PORT, CLIENT_TLS_PORT, findOp, OPS, type OpDef, RecordsStatusSchema } from '../src/index.ts';

describe('client_cert', () => {
  it('came after screen_show, the hub\'s own and closed to clients', () => {
    const ops = OPS.filter((o) => !/^(sensor|widget|device_app)_|^folder_list$/.test(o.name)); // they came after it (protocol-sensor.test.ts, protocol-widget.test.ts, protocol-device-app.test.ts)
    expect(ops).toHaveLength(175);
    const o = ops.at(-1) as OpDef;
    expect(o).toMatchObject({ name: 'client_cert', target: 'hub', tier: 'mutate' });
    expect(o.lan).toBeUndefined();
    expect(o.summary.length).toBeLessThan(1000);
    expect(() => z.toJSONSchema(o.input, { io: 'input' })).not.toThrow();
    expect(findOp('client_cert')!.input.parse({})).toEqual({ renew: false });
    // With it REGISTRY_HASH was 0028ba8ff086 (inputs 08df63df1a25).
  });

  it('the https port is the one beside the client port, and an older hub\'s status has none', () => {
    expect(CLIENT_TLS_PORT).toBe(CLIENT_PORT + 1);
    const status = { state: 'open', dir: '/x', port: 7424, url: 'http://desk.local:7424' };
    expect(RecordsStatusSchema.safeParse(status).success).toBe(true);
    expect(RecordsStatusSchema.safeParse({ ...status, https: { port: null, url: null, error: 'taken' } }).success).toBe(true);
  });
});
