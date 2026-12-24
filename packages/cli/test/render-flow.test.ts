// `fr capture`, `fr trigger` and `fr flow` in words (design flow-f1).

import { describe, expect, it } from 'vitest';

import { flowRenderer } from '../src/render-flow.ts';

const out = (op: string, data: Record<string, unknown>) => flowRenderer(op)!(data).split('\n');
const AT = '2026-12-22T18:03:41.123Z';
const run = (o = {}) => ({
  run: 'r_1', flow: 'press', from: 'press', by: 'itself', state: 'failed', started: AT, ended: '2026-12-22T18:03:42.623Z', error: 'shot: cam is offline', entries: ['feed:r_1.say'],
  blocks: [{ block: 'press', kind: 'trigger', out: 'fired', ms: null, values: { count: 1 } }, { block: 'there', kind: 'if', out: 'yes', ms: 0, values: { says: 'cam is online' } }, { block: 'shot', kind: 'capture', out: 'failed', ms: 1400, error: 'cam is offline' }],
  ...o,
});
const flow = (o = {}) => ({ name: 'press', on: true, busy: 'skip', min_gap_s: null, note: null, words: ['press: when pad says button.click'], running: 0, runs: 1, skipped: 2, last: run(), next: null, ...o });

describe('fr capture, trigger, flow', () => {
  it('captures and triggers as tables, with what is wrong under them', () => {
    expect(out('capture_list', { captures: [{ capture: 'cam/photo', entries: 4, flows: ['press', 'turns'], words: 'a photo from cam', problem: 'cam is gone' }] })).toEqual([
      'CAPTURE    ENTRIES  USED BY       TAKES',
      'cam/photo  4        press, turns  a photo from cam',
      '! cam/photo: cam is gone',
    ]);
    expect(out('trigger_list', { triggers: [{ name: 'turn', on: true, spent: false, fired: 3, last: AT, next: null, flows: [], words: 'at the peak of each Helion' }, { name: 'one', on: true, spent: true, fired: 1, last: null, next: null, flows: ['a'], words: 'once' }] })).toEqual([
      'TRIGGER         FIRED  LAST (UTC)            NEXT (UTC)  USED BY  FIRES',
      'turn     on     3      2026-12-22 18:03:41Z  -           -        at the peak of each Helion',
      'one      spent  1      -                     -           a        once',
    ]);
    expect(out('capture_list', { captures: [] })[0]).toContain('no captures yet');
    expect(out('trigger_list', { triggers: [] })[0]).toContain('no named triggers yet');
    expect(out('trigger_fire', { trigger: 'go', runs: ['r_1'], skipped: ['slow'] })).toEqual(['go fired: runs r_1; busy, so skipped: slow']);
    expect(out('trigger_fire', { trigger: 'go', runs: [], skipped: [] })).toEqual(['go fired: no flow begins with it']);
  });

  it('a flow in words, and its blocks ready to be set again', () => {
    expect(out('flow_list', { flows: [flow()] })).toEqual(['press  on, 1 run, 2 skipped, last 2026-12-22 18:03:41Z failed (shot: cam is offline)', '  press: when pad says button.click']);
    const blocks = { press: { trigger: { event: 'pad.button.click' } }, say: { entry: { title: 'x' }, after: 'press' } };
    const text = out('flow_set', flow({ on: false, last: null, runs: 0, skipped: 0, busy: 'wait', min_gap_s: 60, note: 'why', problem: 'it is off', blocks })).join('\n');
    expect(text).toContain('press  off, 0 runs, when busy: wait, at least 60 s apart\n  why\n  ! it is off\n');
    expect(JSON.parse(/'(\{[\s\S]*\})'/.exec(text)![1]!)).toEqual(blocks);
    expect(out('flow_list', { flows: [] })[0]).toContain('no flows yet');
  });

  it('a run: what every block did', () => {
    expect(out('flow_runs', { runs: [run()] })).toEqual([
      '2026-12-22 18:03:41Z  press  failed (shot: cam is offline), 1.5 s  r_1',
      '  press  fired',
      '  there  yes            cam is online',
      '  shot   failed  1.4 s  cam is offline',
      '  entry feed:r_1.say',
    ]);
    expect(out('flow_run', run({ by: 'call', state: 'running', ended: null, error: undefined, entries: [] }))[0]).toBe('2026-12-22 18:03:41Z  press  running, called  r_1');
    expect(out('flow_runs', { runs: [] })).toEqual(['no runs yet']);
  });

  it('a dry run, and what a flow can be made of', () => {
    expect(out('flow_test', { from: 'p', ok: false, blocks: [{ block: 'p', reached: true, out: 'fired', says: 'when pressed' }, { block: 'a', reached: true, out: 'failed', says: 'beep', problem: 'desk is offline' }, { block: 'b', reached: false, out: null, says: 'wait' }] })).toEqual([
      'WOULD   BLOCK',
      'fired   p      when pressed',
      'failed  a      beep  ! desk is offline',
      '·       b      wait',
      'nothing was done; something in it would fail now',
    ]);
    const text = out('flow_blocks', {
      schedule: { periods: ['Helion', 'Preon'], moments: ['ascent', 'peak'] },
      triggers: ['go'],
      named_captures: [],
      devices: [{ alias: 'desk', online: false, events: [{ event: 'desk.b.click', fields: [{ name: 'count' }] }], values: [{ value: 'desk.c.mv', unit: 'mV', measures: 'voltage', now: 1 }], captures: [{ take: 'value', from: 'c.mv' }], commands: [{ command: 'desk.z.beep', args: [{ name: 'count', optional: true }] }] }],
      examples: [{ name: 'x', blocks: { a: { trigger: 'go' } } }],
    });
    expect(text).toEqual([
      'desk (offline)', '  events', '    desk.b.click {count}', '  values', '    desk.c.mv in mV (voltage), now 1', '  captures', '    value from c.mv', '  commands', '    desk.z.beep {count?}', '',
      'clock     Helion, Preon; at ascent, peak', 'triggers  go', 'captures  -', '', 'examples', `  fr flow set x '{"a":{"trigger":"go"}}'`,
    ]);
  });
});
