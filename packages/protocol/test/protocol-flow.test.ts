// FLOW-1 (design flow-f1): the ops of captures, triggers and flows in the registry, and the forms they take
// (flow-spec.ts): what is refused, and that the words say which field is wrong. What they do is the hub's
// (packages/hub/test/flow-*.test.ts).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CATALOG } from '../src/gen/index.ts';
import {
  BLOCK_KINDS, BLOCK_OUTPUTS, CAP_MEDIA, CaptureSpecSchema, ConditionSchema, FEED_MEDIA, findOp, FLOW_OPS, FlowSpecSchema, HUB_EVENT_FIELDS, HUB_EVENT_TYPES, JOB_KINDS, OPS, registryHashOf, registryInputsHashOf, triggerKind, TriggerSpecSchema,
} from '../src/index.ts';

const said = (schema: z.ZodType, v: unknown): string => {
  const r = schema.safeParse(v);
  return r.success ? 'ok' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
};

describe('FLOW-1 ops', () => {
  it('are fifteen, this hub\'s own; a client with the scope devices may fire a trigger and take the captures there are', () => {
    // WATCH-1 adds two after them (protocol-watch.test.ts); it also gave capture_set the medium audio. WEB-1 adds one
    // (protocol-screen.test.ts), and gave flow_set the block show.
    const ops = OPS.filter((o) => o.name !== 'capture_take' && o.name !== 'job_finish' && o.name !== 'screen_show' && o.name !== 'client_cert' && !o.name.startsWith('sensor_') && !o.name.startsWith('widget_') && !o.name.startsWith('device_app_') && o.name !== 'folder_list');
    expect(ops).toHaveLength(171);
    expect(FLOW_OPS.map((o) => `${o.kind} ${o.tier} fr ${o.cli.path.join(' ')}`)).toEqual([
      'command mutate fr capture set', 'query read fr capture ls', 'command mutate fr capture rm', 'job mutate fr capture run',
      'command mutate fr trigger set', 'query read fr trigger ls', 'command mutate fr trigger rm', 'command mutate fr trigger fire',
      'command mutate fr flow set', 'query read fr flow ls', 'command mutate fr flow rm', 'command mutate fr flow run', 'query read fr flow test', 'query read fr flow runs', 'query read fr flow blocks',
    ]);
    for (const o of FLOW_OPS) {
      expect(findOp(o.name)).toMatchObject({ target: 'hub' });
      expect(o.summary.length, o.name).toBeLessThan(1000);
      expect(() => z.toJSONSchema(o.input, { io: 'input' })).not.toThrow();
      expect(() => z.toJSONSchema(o.output!, { io: 'output' })).not.toThrow();
    }
    expect(FLOW_OPS.filter((o) => 'lan' in o).map((o) => o.name)).toEqual(['capture_list', 'capture_run', 'trigger_fire']);
    expect(registryInputsHashOf(ops)).toBe('2145dc331b42');
    expect(registryHashOf(ops)).toBe('6b8c13543160');
  });

  it('announce themselves with two events, and a capture is a job', () => {
    expect(HUB_EVENT_TYPES.slice(-3, -1)).toEqual(['trigger.fired', 'flow.run']);
    expect(HUB_EVENT_FIELDS['trigger.fired'].safeParse({ trigger: 'turn', by: 'itself', flows: ['a'] }).success).toBe(true);
    expect(HUB_EVENT_FIELDS['flow.run'].safeParse({ flow: 'a', run: 'r_1', from: 't', state: 'done', entries: [] }).success).toBe(true);
    expect(HUB_EVENT_FIELDS['flow.run'].safeParse({ flow: 'a', run: 'r_1', from: 't', state: 'lost', entries: [] }).success).toBe(false);
    expect(JOB_KINDS).toContain('capture');
  });
});

describe('the forms', () => {
  it('a trigger has one source, and only the fields that go with it', () => {
    const t = (v: unknown) => said(TriggerSpecSchema, v);
    for (const ok of [
      { event: 'pad.button.click', where: { count: 2 } },
      { event: 'cam.offline', once: true },
      { schedule: 'Helion', at: ['ascent', 'descent'], every: 2, offset: '-2 Flavon', missed: 'once' },
      { time: 1791460800 },
      { time: '35η' },
      { value: 'desk.cell.mv', below: 3500, hold_s: 30, back: 100 },
      { value: 'mic.mic.db', above: -20, once: true },
      { api: true },
    ]) {
      expect(t(ok), JSON.stringify(ok)).toBe('ok');
    }
    expect(t({})).toContain('exactly one of event, schedule, time, value or api');
    expect(t({ event: 'a.online', api: true })).toContain('exactly one of');
    expect(t({ schedule: 'Helion', where: {} })).toBe('where: where does not go with schedule');
    expect(t({ schedule: 'Helion', at: ['noon'] })).toContain('at.0: Invalid option');
    expect(t({ value: 'desk.cell.mv' })).toContain('needs above, below or both');
    expect(t({ value: 'desk.cell.mv', above: 1, below: 2 })).toContain('below must be less than above');
    expect(t({ event: 'a.online', evry: 2 })).toContain('evry');
    expect([triggerKind({ api: false, event: 'x' }), triggerKind({ api: true }), triggerKind({})]).toEqual(['event', 'api', null]);
  });

  it('a capture says what it takes, and what it lacks', () => {
    const c = (v: object) => said(CaptureSpecSchema, { device: 'cam', ...v });
    for (const ok of [
      { take: 'photo', size: 'uxga', quality: 10, flash: true, type: 'moon', emoji: 'random', title: '{stamp}', tags: ['sky'], keep: 100 },
      { take: 'timelapse', every_s: 60, length_s: 18_000, fps: 24 },
      { take: 'video', length_s: 30, size: 'svga' },
      { take: 'value', from: 'cell.mv' },
      { take: 'curve', from: 'cell.mv', over: 'Helion' },
      { take: 'curve', from: 'cell.mv', length_s: 3600 },
    ]) {
      expect(c(ok), JSON.stringify(ok)).toBe('ok');
    }
    expect(c({ take: 'photo', length_s: 3 })).toBe('length_s: length_s does not go with photo');
    expect(c({ take: 'video' })).toBe('length_s: a video needs length_s, at most 600');
    expect(c({ take: 'video', length_s: 601 })).toContain('at most 600');
    expect(c({ take: 'timelapse', every_s: 1 })).toContain('needs every_s and length_s');
    expect(c({ take: 'timelapse', every_s: 20, length_s: 10 })).toContain('at least every_s');
    expect(c({ take: 'timelapse', every_s: 10, length_s: 100_000 })).toContain('at most 7200 pictures');
    expect(c({ take: 'timelapse', every_s: 1, length_s: 4000 })).toContain('for an hour at most');
    expect(c({ take: 'value' })).toContain('needs from');
    expect(c({ take: 'curve', from: 'cell.mv' })).toContain('length_s or over');
    expect(c({ take: 'photo', type: 'journal' })).toContain('journal is what people write');
    expect(c({ take: 'photo', tags: ['a,b'] })).toContain('no spaces, colons or commas');
    // Every medium can be drawn, and those of a camera belong to a capability that exists.
    for (const [cap, media] of Object.entries(CAP_MEDIA)) {
      expect(CATALOG.capabilities.map((x) => x.name)).toContain(cap);
      expect(FEED_MEDIA).toEqual(expect.arrayContaining([...media]));
    }
  });

  it('a condition is named by its first word, and nests', () => {
    const c = (v: unknown) => said(ConditionSchema, v);
    expect(c({ all: [{ device: 'cam', is: 'online' }, { any: [{ period: 'Helion', from: 'peak', to: 'descent' }, { not: { value: 'desk.cell.mv', below: 3500 } }] }] })).toBe('ok');
    expect(c({ period: 'Helion', numbers: [1, 34] })).toBe('ok');
    expect(c({ device: 'cam' })).toContain('is: ');
    expect(c({ all: [{ device: 'cam', is: 'here' }] })).toMatch(/^all\.0\.is: Invalid option/);
    expect(c({ period: 'Helion' })).toContain('give from and to, or numbers');
    expect(c({ period: 'Helion', from: 'peak', to: 'peak' })).toContain('the same moment');
    expect(c({ value: 'a.b.c' })).toContain('give above, below or equals');
    expect(c('online')).toContain('a condition is one of device, period');
  });

  it('a flow is named blocks, each doing one thing after another', () => {
    const f = (blocks: unknown, more = {}) => said(FlowSpecSchema, { blocks, ...more });
    const p = { trigger: { event: 'pad.button.click' } };
    expect(f({ p, a: { capture: 'cam/photo', after: 'p' }, b: { wait_s: 2, after: ['a.done', 'a.failed'] }, c: { fire: 'x', after: 'b' } }, { busy: 'wait', min_gap_s: 60 })).toBe('ok');
    expect(f({ p, 'a b': { wait_s: 1, after: 'p' } })).toBe('blocks.a b: Invalid key in record');
    expect(f({ p, a: { wait_s: 1 } })).toContain('a.after: say what it comes after');
    expect(f({ p: { ...p, after: 'x' } })).toContain('blocks.p');
    expect(f({ p, a: { wait_s: 1, after: 'p', capture: 'x/y' } })).toContain('a block has exactly one of');
    expect(f({ p, a: { wait_s: 1, after: 'p', args: {} } })).toContain('blocks.a');
    for (const k of BLOCK_KINDS) {
      expect(BLOCK_OUTPUTS[k].length).toBeGreaterThan(0);
    }
  });
});
