// The time_* handlers in the hub: the temporal core's answers (the same function `fr time` and `fr mcp` call), and
// INVALID_ARGS outside the catalogue.

import { describe, expect, it } from 'vitest';

import { FrError } from '@fractonica/protocol';

import type { HubContext } from '../src/context.ts';
import { HANDLERS } from '../src/ops.ts';

describe('time_* handlers', () => {
  it('answer from the core: vector A, its stamp, the Helion countdown and the quinary glyphs', async () => {
    const now = (await HANDLERS.time_now({ at: '2026-10-08T12:00:00Z', earth: false }, {} as HubContext)) as {
      stamp: string;
      countdowns: { glyph: number; next: { span: string } }[];
      sun: { glyphs: number[] };
    };
    expect(now.stamp).toBe('α#6 β#4 γ#4 δ#2 ε#7 34η 29ι 8λ 8ν');
    expect(now.countdowns[0].next.span).toBe('6ι 16λ');
    expect(now.countdowns.map((c) => c.glyph)).toEqual([39, 15]);
    expect(now.sun.glyphs).toEqual([17, 10]);
    const conv = (await HANDLERS.time_convert({ at: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι 8λ 8ν' }, {} as HubContext)) as { iso: string };
    expect(conv.iso).toBe('2026-10-08T11:59:59.855Z');
    const next = (await HANDLERS.time_next({ level: 'η', quarter: 'end', count: 2, at: '1791460800', earth: false }, {} as HubContext)) as { thresholds: unknown[] };
    expect(next.thresholds).toHaveLength(2);
    const ladder = (await HANDLERS.time_ladder({ to: 'δ', earth: false }, {} as HubContext)) as { rungs: unknown[] };
    expect(ladder.rungs).toHaveLength(4);
  });

  it('refuse an instant outside the catalogue with INVALID_ARGS and the reason', async () => {
    const e = await (async () => HANDLERS.time_now({ at: '1500-01-01T00:00:00Z', earth: false }, {} as HubContext))().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FrError);
    expect(e).toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'out_of_catalogue' } });
    expect((e as FrError).message).toMatch(/OUT OF CATALOGUE · α#1 – α#18/);
    // pure: no Gregorian date in the message, the bounds in details as Unix µs
    expect((e as FrError).message).not.toMatch(/\d{4}-\d\d-\d\d|⊕/);
    expect((e as FrError).details).toMatchObject({ at_us: expect.any(String), first_us: expect.any(String), last_us: expect.any(String) });
    // with earth: the Gregorian bounds, marked ⊕
    const earth = await (async () => HANDLERS.time_now({ at: '1500-01-01T00:00:00Z', earth: true }, {} as HubContext))().catch((x: unknown) => x);
    expect((earth as FrError).message).toMatch(/⊕ 1613-05-19T17:41:53\.032Z to 2857-06-13T09:33:55\.816Z/);
  });

  it('read the quarter by the core\'s word in any case, and refuse a word it does not have', async () => {
    const at = '2026-10-08T12:00:00Z';
    const lower = (await HANDLERS.time_next({ level: 'η', quarter: 'end', count: 2, at, earth: false }, {} as HubContext)) as { thresholds: unknown[] };
    const upper = (await HANDLERS.time_next({ level: 'η', quarter: 'End', count: 2, at, earth: false }, {} as HubContext)) as { thresholds: unknown[] };
    expect(upper).toEqual(lower);
    const e = await (async () => HANDLERS.time_next({ level: 'η', quarter: 'noon', count: 2, at, earth: false }, {} as HubContext))().catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'parse' } });
    expect((e as FrError).message).toMatch(/peak, node, valley, end/);
  });
});
