// WEB-1 (design web-device-w1 D4): fr.display 1.4 (the trait page, show, showing, shown), the op screen_show, and a
// flow's block `show`. What they do is the hub's (packages/hub/test/web-w1.test.ts).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CATALOG, encodeMember } from '../src/gen/index.ts';
import { findOp, FlowSpecSchema, LAN_COMMANDS, OPS, REGISTRY_HASH, REGISTRY_INPUTS_HASH, type OpDef, SCREEN_FOR_MAX_S, SCREEN_WHAT } from '../src/index.ts';

const said = (schema: z.ZodType, v: unknown): string => {
  const r = schema.safeParse(v);
  return r.success ? 'ok' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
};
const display = CATALOG.capabilities.find((c) => c.name === 'fr.display')!;

describe('screen_show', () => {
  it('is a device\'s, with a file, and this machine\'s own', () => {
    const o = OPS[173] as OpDef;
    expect(o).toMatchObject({ name: 'screen_show', target: 'device', tier: 'mutate', files: { in: ['file'] } });
    expect(o.lan).toBeUndefined(); // it reads a file of the hub's machine; an app sends fr.display show itself
    expect(o.summary.length).toBeLessThan(1000);
    expect(() => z.toJSONSchema(o.input, { io: 'input' })).not.toThrow();
    // With it REGISTRY_HASH was a5c58d088181 (inputs d35462fc6659); stage B moved both (protocol-https.test.ts).
    expect(REGISTRY_HASH).not.toBe('a5c58d088181');
    expect(REGISTRY_INPUTS_HASH).not.toBe('d35462fc6659');
  });

  it('takes what there is to show, for a day at most', () => {
    const { input } = findOp('screen_show')!;
    expect(SCREEN_WHAT).toEqual(['text', 'image', 'video', 'sound', 'view', 'page', 'entry', 'clock']);
    expect(input.parse({ device: 'kitchen', what: 'clock' })).toEqual({ device: 'kitchen', what: 'clock', for_s: 0 });
    expect(said(input, { device: 'kitchen', what: 'text', value: 'Dinner', color: '#FFD000', emoji: '🍲', for_s: 60 })).toBe('ok');
    expect(said(input, { device: 'kitchen', what: 'text', value: 'Dinner', color: 'yellow' })).toBe('color: six hex digits: FFD000');
    expect(said(input, { device: 'kitchen', what: 'clock', for_s: SCREEN_FOR_MAX_S + 1 })).toContain('for_s');
    expect(said(input, { device: 'kitchen', what: 'drawing' })).toContain('what');
  });
});

describe('fr.display show', () => {
  it('is bulk, its properties belong to a page, and an app may send it', () => {
    const show = display.commands.find((c) => c.name === 'show')!;
    expect(show).toMatchObject({ id: 12, bulk: true });
    expect(show.fields.map((f) => [f.name, f.type])).toEqual([['what', 'Show'], ['text', 'string'], ['color', 'rgb'], ['emoji', 'string'], ['for_ms', 'u32'], ['show_id', 'u32'], ['ref', 'u32']]);
    expect(Object.keys(display.types.Show!)).toEqual(['clock', 'text', 'image', 'video', 'sound', 'view', 'page', 'drawing', 'widget']);
    for (const name of ['showing', 'shown']) {
      expect(display.properties.find((p) => p.name === name)!.requires, name).toEqual({ trait: 'page' });
    }
    expect(LAN_COMMANDS['fr.display']!.devices).toContain('show');
    const long = encodeMember('fr.display', 'args', 'show', { what: 'text', text: 'я'.repeat(500) });
    expect(long.ok).toBe(true);
    expect(encodeMember('fr.display', 'args', 'show', { what: 'text', text: 'x'.repeat(1001) }).ok).toBe(false);
  });
});

describe('a flow\'s block show', () => {
  const flow = (show: object) => said(FlowSpecSchema, { blocks: { t: { trigger: { event: 'desk.button.click' } }, s: { show, after: 't' } } });

  it('puts one thing on one screen', () => {
    expect(flow({ on: 'kitchen', text: 'Dinner', emoji: '🍲', color: 'FFD000', for_s: 60 })).toBe('ok');
    expect(flow({ on: 'kitchen', entry: '{shot.entry}' })).toBe('ok');
    expect(flow({ on: 'kitchen' })).toContain('show has exactly one of text, entry, view, page, clock');
    expect(flow({ on: 'kitchen', view: 'cam/cam', clock: true })).toContain('exactly one of');
    expect(flow({ on: 'kitchen', view: 'cam/cam', emoji: '🍲' })).toContain('emoji goes with text');
  });
});
