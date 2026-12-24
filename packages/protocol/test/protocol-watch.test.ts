// WATCH-1 (design watch-w1): capture_take and job_finish in the registry, what an app may capture, and sound as a medium.
// What they do is the hub's (packages/hub/test/watch-w1.test.ts).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CATALOG } from '../src/gen/index.ts';
import { CAP_MEDIA, CaptureSpecSchema, feedWords, findOp, OPS, REGISTRY_HASH, REGISTRY_INPUTS_HASH, type OpDef, SOUND_MAX_S, WATCH_OPS } from '../src/index.ts';

const said = (schema: z.ZodType, v: unknown): string => {
  const r = schema.safeParse(v);
  return r.success ? 'ok' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
};

describe('WATCH-1 ops', () => {
  it('are two after FLOW-1\'s, open to a client with the scope devices', () => {
    expect(OPS.slice(171, 173).map((o) => o.name)).toEqual(['capture_take', 'job_finish']);
    for (const o of WATCH_OPS as readonly OpDef[]) {
      expect(findOp(o.name)).toMatchObject({ target: 'hub', tier: 'mutate', lan: 'devices' });
      expect(o.summary.length, o.name).toBeLessThan(1000);
      expect(() => z.toJSONSchema(o.input, { io: 'input' })).not.toThrow();
    }
    expect(WATCH_OPS.map((o) => `fr ${o.cli.path.join(' ')}`)).toEqual(['fr capture take', 'fr jobs finish']);
    // With them REGISTRY_HASH was e16f6144d07e (inputs 0a6716097fe4); WEB-1 moved both (protocol-screen.test.ts).
    expect(REGISTRY_HASH).not.toBe('e16f6144d07e');
    expect(REGISTRY_INPUTS_HASH).not.toBe('0a6716097fe4');
  });

  it('capture_take needs no name and no length, and keeps no count', () => {
    const { input } = findOp('capture_take')!;
    expect(said(input, { device: 'cam', take: 'photo' })).toBe('ok');
    expect(said(input, { device: 'cam', take: 'video' })).toBe('ok');
    expect(said(input, { device: 'cam' })).toContain('take');
    expect(input.parse({ device: 'cam', take: 'photo', keep: 3 })).toEqual({ device: 'cam', take: 'photo' });
  });
});

describe('sound as a medium', () => {
  it('a microphone gives it, for ten minutes at most', () => {
    const c = (v: object) => said(CaptureSpecSchema, { device: 'mic', take: 'audio', ...v });
    expect(CAP_MEDIA['fr.audio_in']).toEqual(['audio']);
    expect(CATALOG.capabilities.map((x) => x.name)).toContain('fr.audio_in');
    expect(c({ length_s: 30, from: 'mic', emoji: 'random', keep: 5 })).toBe('ok');
    expect(c({})).toBe(`length_s: a recording needs length_s, at most ${SOUND_MAX_S}`);
    expect(c({ length_s: SOUND_MAX_S + 1 })).toContain('at most');
    expect(c({ length_s: 5, size: 'vga' })).toContain('size does not go with audio');
  });

  it('is said in words', () => {
    expect(feedWords({ kind: 'feed.audio', data: { medium: 'audio' } })).toBe('a recording');
  });
});
