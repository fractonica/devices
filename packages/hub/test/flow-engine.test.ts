// The engine of triggers and flows (design flow-f1; src/flow/engine.ts) on a rig whose boards are on paper (flow-rig.ts)
// and whose clock is the test's: every kind of trigger, conditions, the graph and its joins, what a flow does when it is
// set off again, what a restart loses and does not, and that nothing goes round for ever.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunView } from '@fractonica/protocol';
import { STATUS } from '@fractonica/protocol/gen';

import { STORM, withoutPaths } from '../src/flow/engine.ts';
import { nowUs } from '../src/ring.ts';
import { CAM, DESK, type FlowRig, flowRig, PAD } from './flow-rig.ts';

const CLICK = { event: 'pad.button.click' };
const beep = (count: number, after: string | string[], more = {}) => ({ command: 'desk.buzzer.beep', args: { count }, after, ...more });

let rig: FlowRig;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  rig = await flowRig();
});
afterEach(async () => {
  await rig.close();
  vi.useRealTimers();
});

const settle = (ms = 5) => vi.advanceTimersByTimeAsync(ms);
const set = (name: string, blocks: Record<string, unknown>, more = {}) => rig.op('flow_set', { name, blocks, ...more });
const runs = async (name: string): Promise<RunView[]> => (await rig.op('flow_runs', { name })).runs;
const last = async (name: string) => (await runs(name))[0];
const outs = (r: RunView) => Object.fromEntries(r.blocks.map((b) => [b.block, b.out]));
const beeps = () => rig.sent.map((s) => s.args.count);

describe('a run', () => {
  it('goes from an event through a condition and an action to an entry, and is written down', async () => {
    await set('press', {
      press: { trigger: CLICK },
      there: { if: { device: 'desk', is: 'online' }, after: 'press' },
      good: beep(1, 'there.yes'),
      bad: beep(3, 'there.no'),
      note: { entry: { type: 'porch', emoji: '🔔', title: '{press.device} pressed {press.count} times', tags: ['door'] }, after: 'good' },
    });
    rig.press('click', { count: 2 });
    await settle();
    const r = await last('press');
    expect(r).toMatchObject({ flow: 'press', from: 'press', by: 'itself', state: 'done' });
    expect(outs(r)).toEqual({ press: 'fired', there: 'yes', good: 'done', note: 'done' });
    expect(rig.sent).toEqual([{ to: 'desk', command: 'buzzer.beep', args: expect.objectContaining({ count: 1 }) }]);
    expect(rig.entries()).toMatchObject([{ id: r.entries[0], kind: 'feed.porch', data: { medium: 'note', emoji: '🔔', title: 'pad pressed 2 times', flow: 'press', run: r.run }, tags: ['flow:press', 'capture:press/note', 'door'] }]);

    rig.goes(DESK);
    rig.press();
    await settle();
    // The other side was taken, and its action failed with nobody to deal with it: the run says so.
    expect(outs(await last('press'))).toEqual({ press: 'fired', there: 'no', bad: 'failed' });
    expect(await last('press')).toMatchObject({ state: 'failed', error: 'bad: desk is offline' });
  });

  it('takes only events with the asked fields, and none that comes late', async () => {
    await set('two', { press: { trigger: { ...CLICK, where: { count: 2 } } }, b: beep(1, 'press') });
    rig.press('click', { count: 1 });
    rig.press('long_press');
    rig.press('click', { count: 2 }, 60_000_000);
    await settle();
    expect(await runs('two')).toEqual([]);
    rig.press('click', { count: 2 });
    await settle();
    expect(beeps()).toEqual([1]);
  });

  it('a board coming and going is an event', async () => {
    await set('gone', { gone: { trigger: { event: 'cam.offline' } }, b: beep(2, 'gone') });
    await set('back', { back: { trigger: { event: 'cam.online' } }, b: beep(1, 'back') });
    rig.goes(CAM);
    await settle();
    rig.comes(CAM);
    await settle();
    expect(beeps()).toEqual([2, 1]);
  });

  it('a session that only recovers, moves to another hub or begins again with the hub is no coming or going', async () => {
    await set('gone', { gone: { trigger: { event: 'cam.offline' } }, b: beep(2, 'gone') });
    await set('back', { back: { trigger: { event: 'cam.online' } }, b: beep(1, 'back') });
    const says = (type: string, fields: Record<string, unknown>) => void rig.events.publish({ type, device: CAM, alias: 'cam', t_hub_us: nowUs(), fields });
    says('device.suspect', {});
    says('device.online', { recovered: true });
    says('device.offline', { at: 'attic' });
    says('device.online', {});
    await rig.restart(() => void rig.presence.set(CAM, 'unknown'));
    await settle(20_000);
    rig.comes(CAM);
    await settle(300_000);
    expect(beeps()).toEqual([]);
  });

  it('one that went while the hub was off has gone, once the others had time to come back', async () => {
    await set('gone', { gone: { trigger: { event: 'cam.offline' } }, b: beep(2, 'gone') });
    await set('back', { back: { trigger: { event: 'cam.online' } }, b: beep(1, 'back') });
    await rig.restart(() => void rig.presence.set(CAM, 'unknown'));
    await settle(60_000);
    expect(beeps()).toEqual([]);
    await settle(240_000);
    expect(beeps()).toEqual([2]);
    rig.comes(CAM);
    await settle();
    expect(beeps()).toEqual([2, 1]);
    // While its hub is away nobody knows where a board is: it has not gone.
    rig.presence.set(CAM, 'offline');
    Object.assign(rig.hub.peers!, { lastHolder: () => ({ id: 'h2', name: 'attic' }) });
    await settle(600_000);
    expect(beeps()).toEqual([2, 1]);
  });

  it('a failed action goes on where the flow deals with it', async () => {
    rig.answer.set('light.toggle', () => STATUS.BUSY);
    await set('f', { p: { trigger: CLICK }, on: { command: 'pad.light.toggle', after: 'p' }, bad: beep(3, 'on.failed'), good: beep(1, 'on.done') });
    rig.press();
    await settle();
    expect(await last('f')).toMatchObject({ state: 'done' });
    expect(rig.sent.map((c) => c.command)).toEqual(['light.toggle', 'buzzer.beep']);
    expect(beeps()[1]).toBe(3);
    expect((await last('f')).blocks.find((b) => b.block === 'on')).toMatchObject({ out: 'failed', error: 'pad light.toggle: busy' });
  });

  it('any of several comes once; all of several waits for each', async () => {
    await set('j', {
      p: { trigger: CLICK },
      a: { wait_s: 1, after: 'p' },
      b: { wait_s: 3, after: 'p' },
      any: beep(1, ['a', 'b']),
      all: beep(2, ['a', 'b'], { join: 'all' }),
    });
    rig.press();
    await settle(1500);
    expect(beeps()).toEqual([1]);
    await settle(1000);
    expect(beeps()).toEqual([1]);
    await settle(1000);
    expect(beeps()).toEqual([1, 2]);
    expect(await last('j')).toMatchObject({ state: 'done' });
  });

  it('what a block gave fills the arguments after it, with its type', async () => {
    await set('v', { p: { trigger: CLICK }, b: { command: 'desk.buzzer.beep', args: { count: '{p.count}' }, after: 'p' } });
    rig.press('click', { count: 4 });
    await settle();
    expect(beeps()).toEqual([4]);
    // A value that does not fit is this run's failure, not the hub's.
    rig.press('click', { count: 'many' });
    await settle();
    expect(await last('v')).toMatchObject({ state: 'failed', error: expect.stringContaining('b: ') });
  });

  it('a value not known is neither yes nor no', async () => {
    const low = { value: 'desk.cell.mv', below: 3500 };
    await set('c', { p: { trigger: CLICK }, i: { if: low, after: 'p' }, n: { if: { not: low }, after: 'p' }, o: { if: { any: [low, { device: 'desk', is: 'online' }] }, after: 'p' }, b: beep(1, ['i', 'n']) });
    rig.press();
    await settle();
    expect(outs(await last('c'))).toMatchObject({ i: 'no', n: 'no', o: 'yes' });
    expect((await last('c')).blocks.find((b) => b.block === 'i')!.values).toEqual({ says: 'desk cell.mv is not known yet' });
    rig.say(DESK, 'cell', 'mv', 3400);
    rig.press();
    await settle();
    expect(outs(await last('c'))).toMatchObject({ i: 'yes', n: 'no', o: 'yes', b: 'done' });
  });

  it('a value is taken into an entry, the oldest beyond `keep` go', async () => {
    await rig.op('capture_set', { device: 'desk', name: 'volts', take: 'value', from: 'cell.mv', title: '{measures} {reading}', keep: 2 });
    await set('log', { p: { trigger: CLICK }, v: { capture: 'desk/volts', after: 'p' }, say: { entry: { title: 'It is {v.raw}' }, after: 'v' } });
    for (const mv of [3990, 3980, 3970]) {
      rig.say(DESK, 'cell', 'mv', mv);
      rig.press();
      await settle();
    }
    const kept = rig.entries().filter((e) => e.kind === 'feed.value');
    expect(kept.map((e) => [e.data!.title, e.data!.value, e.tags])).toEqual([
      ['battery voltage 3.97 V', 3970, [`board:${DESK}`, 'cap:fr.battery', 'flow:log', `capture:${DESK}/volts`]],
      ['battery voltage 3.98 V', 3980, [`board:${DESK}`, 'cap:fr.battery', 'flow:log', `capture:${DESK}/volts`]],
    ]);
    expect(rig.entries().filter((e) => e.kind === 'feed.note').map((e) => e.data!.title)).toEqual(['It is 3970', 'It is 3980', 'It is 3990']);
    expect(await rig.op('capture_list')).toMatchObject({ captures: [{ capture: 'desk/volts', entries: 2, flows: ['log'] }] });
  });

  it('`keep` goes by when an entry was made, and leaves those of an earlier capture of the name', async () => {
    const curve = (more = {}) => rig.op('capture_set', { device: 'desk', name: 'day', take: 'curve', from: 'cell.mv', over: 'Helion', ...more });
    const take = async () => {
      rig.say(DESK, 'cell', 'mv', 3900);
      const job = await rig.op('capture_run', { device: 'desk', name: 'day' });
      const done = rig.hub.jobs.wait(job.job_id, 20);
      await settle(3000);
      return ((await done).result as { entry: string }).entry;
    };
    const ids = () => rig.entries().map((e) => e.id).sort();
    await curve({ keep: 1 });
    // Every curve of one Helion begins with it: they all have one time.
    let newest = '';
    for (let i = 0; i < 6; i++) {
      newest = await take();
      expect(ids()).toEqual([newest]);
    }
    await rig.op('capture_remove', { device: 'desk', name: 'day' });
    await curve({ keep: 1 });
    await take();
    const second = await take();
    expect(ids()).toEqual([newest, second].sort());
  });

  it('a curve finds what was said after the wall clock was set', async () => {
    vi.setSystemTime(Date.now() + 26 * 3_600_000);
    await rig.op('capture_set', { device: 'desk', name: 'hour', take: 'curve', from: 'cell.mv', length_s: 3600 });
    rig.say(DESK, 'cell', 'mv', 3700);
    await settle(1000);
    const job = await rig.op('capture_run', { device: 'desk', name: 'hour' });
    const done = rig.hub.jobs.wait(job.job_id, 20);
    await settle();
    expect(await done).toMatchObject({ status: 'completed', result: { n: 1, mean: 3700 } });
    await set('at', { p: { trigger: CLICK }, say: { entry: { title: '{p.at}' }, after: 'p' } });
    rig.press();
    await settle();
    expect(Math.abs(Number(rig.entries().find((e) => e.kind === 'feed.note')!.data!.title) - Date.now() / 1000)).toBeLessThan(2);
  });

  it('two captures of one camera wait for each other, named or not', async () => {
    const start = vi.spyOn(rig.hub.jobs, 'start');
    for (const [name, more] of [['a', {}], ['b', { from: 'cam' }]] as const) {
      await rig.op('capture_set', { device: 'cam', name, take: 'photo', ...more });
      await rig.op('capture_run', { device: 'cam', name });
    }
    const [a, b] = start.mock.calls.filter((c) => c[0] === 'capture').map((c) => c[2]);
    expect(a).toEqual([`capture:${CAM}:cam`]);
    expect(b).toEqual(a);
    await settle(60_000);
  });
});

describe('a disk that takes nothing for a while', () => {
  /** Every write of the flows fails until the answer is called. */
  const full = (): (() => void) => {
    const real = rig.db.prepare.bind(rig.db);
    const spy = vi.spyOn(rig.db, 'prepare').mockImplementation(((sql: string) => {
      if (/^\s*(INSERT INTO|UPDATE|DELETE FROM) flow/i.test(sql)) {
        throw new Error('database or disk is full');
      }
      return real(sql);
    }) as never);
    return () => spy.mockRestore();
  };

  it('stops no schedule, and leaves no flow running', async () => {
    await set('t', { t: { trigger: { schedule: 'Preon' } }, b: beep(1, 't') });
    await set('s', { p: { trigger: CLICK }, b: beep(2, 'p') });
    const free = full();
    await settle(506_000);
    rig.press();
    await settle();
    expect(beeps()).toEqual([1, 2]);
    free();
    rig.press();
    await settle(506_000);
    expect(beeps()).toEqual([1, 2, 2, 1]);
    expect(await last('s')).toMatchObject({ state: 'done' });
    expect((await rig.op('flow_list', { name: 's' })).flows[0].running).toBe(0);
  });
});

it('an event tells no folder of this machine', () => {
  expect(withoutPaths(`shot: Error: ENOENT: no such file or directory, open '${process.env.HOME}/.fractonica/captures/.flow/j_1/000000.jpg'`)).toBe("shot: Error: ENOENT: no such file or directory, open '000000.jpg'");
  expect(withoutPaths('cam is offline: see http://hub/a/b and on/off, 3.5 V/s')).toBe('cam is offline: see http://hub/a/b and on/off, 3.5 V/s');
});

describe('set off again while it runs', () => {
  const slow = { p: { trigger: CLICK }, one: beep(1, 'p'), w: { wait_s: 10, after: 'one' }, two: beep(2, 'w') };

  it('skips, and counts it', async () => {
    await set('s', slow);
    rig.press();
    await settle(1000);
    rig.press();
    await settle(20_000);
    expect(beeps()).toEqual([1, 2]);
    expect((await rig.op('flow_list', { name: 's' })).flows[0]).toMatchObject({ runs: 1, skipped: 1 });
  });

  it('waits its turn', async () => {
    await set('s', slow, { busy: 'wait' });
    rig.press();
    rig.press();
    rig.press();
    await settle(35_000);
    expect(beeps()).toEqual([1, 2, 1, 2, 1, 2]);
  });

  it('starts over', async () => {
    await set('s', slow, { busy: 'restart' });
    rig.press();
    await settle(5000);
    rig.press();
    await settle(20_000);
    expect(beeps()).toEqual([1, 1, 2]);
    expect((await runs('s')).map((r) => r.state)).toEqual(['done', 'cancelled']);
  });

  it('keeps its shortest time between runs, through a restart too', async () => {
    await set('s', { p: { trigger: CLICK }, one: beep(1, 'p') }, { min_gap_s: 60 });
    rig.press();
    await settle(30_000);
    await rig.restart();
    rig.press();
    await settle(31_000);
    expect(beeps()).toEqual([1]);
    rig.press();
    await settle();
    expect(beeps()).toEqual([1, 1]);
  });

  it('those that wait keep the shortest time too', async () => {
    await set('s', { p: { trigger: CLICK }, one: beep(1, 'p'), w: { if: { device: 'cam', is: 'online' }, after: 'one' }, long: { wait_s: 30, after: 'w.yes' } }, { busy: 'wait', min_gap_s: 10 });
    rig.press();
    await settle(12_000);
    rig.press();
    await settle(12_000);
    rig.press();
    rig.goes(CAM); // the next runs are short
    await settle(6050);
    expect(beeps()).toEqual([1, 1]);
    await settle(9900);
    expect(beeps()).toEqual([1, 1]);
    await settle(100);
    expect(beeps()).toEqual([1, 1, 1]);
  });

  it('switched off or removed, it stops at once', async () => {
    await set('s', slow);
    rig.press();
    await settle(1000);
    await rig.op('flow_set', { name: 's', turn: 'off' });
    rig.press();
    await settle(20_000);
    expect(beeps()).toEqual([1]);
    expect(await last('s')).toMatchObject({ state: 'cancelled' });
    await rig.op('flow_set', { name: 's', turn: 'on' });
    rig.press();
    await settle(1000);
    expect(await rig.op('flow_remove', { name: 's' })).toEqual({ removed: true });
    await settle(20_000);
    expect(beeps()).toEqual([1, 1]);
    await expect(rig.op('flow_runs', { name: 's' })).rejects.toThrow('there is no flow s');
  });
});

describe('a value', () => {
  const low = (more = {}) => set('low', { low: { trigger: { value: 'desk.cell.mv', below: 3500, back: 100, ...more } }, say: { entry: { title: '{low.device} {low.reading}' }, after: 'low' } });
  const mv = async (...list: number[]) => {
    for (const v of list) {
      rig.say(DESK, 'cell', 'mv', v);
      await settle();
    }
  };
  const said = () => rig.entries().map((e) => e.data!.title).reverse();

  it('fires where it crosses, and again only after it came back', async () => {
    await low();
    await mv(3400); // where it stands when the hub first hears it
    expect(said()).toEqual([]);
    await mv(3550, 3490, 3700, 3499, 3480, 3590, 3450, 3600, 3400);
    // 3550 is not back by 100; 3700 is; 3590 is not; 3600 is.
    expect(said()).toEqual(['desk 3.50 V', 'desk 3.40 V']);
  });

  it('knows on which side it was through a restart', async () => {
    await mv(3700);
    await low();
    await rig.restart(() => mv(3450)); // nobody was there to see it cross
    await mv(3440);
    expect(said()).toEqual(['desk 3.44 V']);
    await rig.restart();
    await mv(3430);
    expect(said()).toHaveLength(1);
  });

  it('has to hold, and a board that goes away holds nothing', async () => {
    await mv(3700);
    await low({ hold_s: 60 });
    await mv(3400);
    await settle(50_000);
    await mv(3700, 3410);
    await settle(50_000);
    expect(said()).toEqual([]);
    await mv(3390);
    await settle(15_000);
    expect(said()).toEqual(['desk 3.39 V']);
    await mv(3700, 3400);
    rig.goes(DESK);
    await settle(120_000);
    expect(said()).toHaveLength(1);
  });

  it('of a board at another hub is caught up with when the way there was broken', async () => {
    await low({ hold_s: 60 });
    await mv(3700);
    // The board is the other hub's: what it said meanwhile comes as its state, and no event.
    let held: unknown = { id: 'h2', name: 'attic' };
    let mvs: number | null = 3400;
    rig.presence.set(DESK, 'offline');
    Object.assign(rig.hub.peers!, { holder: () => held, lastHolder: () => null, events: { properties: () => (mvs === null ? null : { 'cell.mv': mvs }) } });
    await settle(60_000);
    held = mvs = null;
    await settle(120_000);
    expect(said()).toEqual([]); // it was past the limit when the way broke: whether it stayed nobody knows
    [held, mvs] = [{ id: 'h2', name: 'attic' }, 3390];
    await settle(121_000);
    expect(said()).toEqual(['desk 3.39 V']);
  });

  it('leaves a range', async () => {
    await set('r', { t: { trigger: { value: 'desk.cell.mv', above: 4100, below: 3500 } }, say: { entry: { title: '{t.raw}' }, after: 't' } });
    await mv(3800, 4200, 4000, 3400, 3300);
    expect(said()).toEqual(['4200', '3400']);
  });
});

describe('the clock', () => {
  /** The next firing the flow says it has, in ms from now. */
  const due = async (name: string) => Date.parse((await rig.op('flow_list', { name })).flows[0].next) - Date.now();

  it('fires at the moments of a period, each once', async () => {
    await set('t', { t: { trigger: { schedule: 'Preon', at: ['peak', 'valley'] } }, say: { entry: { title: '{t.moment} of the {t.period}' }, after: 't' } });
    const first = await due('t');
    await settle(first - 50);
    expect(rig.entries()).toEqual([]);
    await settle(100);
    expect(rig.entries()).toHaveLength(1);
    await settle(3 * 506_000); // a Preon is 505.25 s
    expect(rig.entries()).toHaveLength(7);
    expect(new Set(rig.entries().map((e) => e.data!.title))).toEqual(new Set(['peak of the Preon', 'valley of the Preon']));
  });

  it('a restart over the moment does not lose it, and does not repeat it', async () => {
    await set('t', { t: { trigger: { schedule: 'Preon' } }, b: beep(1, 't') });
    await settle((await due('t')) - 1000);
    await rig.restart(async () => void (await settle(20_000)));
    await settle(10);
    expect(beeps()).toEqual([1]);
    await rig.restart();
    await settle(10_000);
    expect(beeps()).toEqual([1]);
  });

  it('a moment missed is skipped, or made up for once', async () => {
    await set('skip', { t: { trigger: { schedule: 'Preon' } }, b: beep(1, 't') });
    await set('once', { t: { trigger: { schedule: 'Preon', missed: 'once' } }, b: beep(2, 't') });
    // Off until a while after the fifth moment: one of the last minute would still count as in time.
    const off = (await due('skip')) + 4 * 505_250 + 200_000;
    await rig.restart(async () => void (await settle(off)));
    await settle(10);
    expect(beeps()).toEqual([2]);
    expect(await due('skip')).toBeGreaterThan(0);
    // Switched off over a moment, it has missed nothing.
    await rig.op('flow_set', { name: 'once', turn: 'off' });
    await settle(2 * 506_000);
    rig.sent.length = 0;
    await rig.op('flow_set', { name: 'once', turn: 'on' });
    await settle(10);
    expect(beeps()).toEqual([]);
  });

  it('one moment, or a schedule fired once, is spent', async () => {
    const at = Date.now() / 1000 + 90;
    await set('o', { t: { trigger: { time: at } }, b: beep(1, 't') });
    await rig.op('trigger_set', { name: 'next', schedule: 'Preon', once: true });
    await set('n', { t: { trigger: 'next' }, b: beep(2, 't') });
    await settle(89_000);
    await rig.restart();
    expect(beeps().filter((c) => c === 1)).toEqual([]);
    await settle(3 * 506_000);
    await rig.restart();
    await settle(506_000);
    expect(beeps().sort()).toEqual([1, 2]);
    expect((await rig.op('trigger_list')).triggers).toMatchObject([{ name: 'next', spent: true, fired: 1, next: null }]);
    await expect(rig.op('trigger_fire', { name: 'next' })).rejects.toThrow('was to fire once, and has');
    await expect(set('p', { t: { trigger: { time: 1000 } }, b: beep(1, 't') })).rejects.toThrow('block t: time: ');
    // Set again, it is ready again.
    expect(await rig.op('trigger_set', { name: 'next', turn: 'on' })).toMatchObject({ spent: false, next: expect.any(String) });
  });

  it('a moment that passed does not come back when its flow is switched on', async () => {
    const at = Date.now() / 1000 + 20;
    await set('o', { t: { trigger: { time: at, missed: 'once' } }, p: { trigger: CLICK }, b: beep(1, ['t', 'p']) });
    await settle(25_000);
    expect(beeps()).toEqual([1]);
    await rig.op('flow_set', { name: 'o', turn: 'on' });
    await rig.op('flow_set', { name: 'o', turn: 'off' });
    await rig.op('flow_set', { name: 'o', turn: 'on' });
    await settle(1000);
    await rig.restart();
    await settle(1000);
    expect(beeps()).toEqual([1]);
    rig.press();
    await settle();
    expect(beeps()).toEqual([1, 1]);
  });

  it('a moment fired by hand before it comes, still comes', async () => {
    await rig.op('trigger_set', { name: 'tea', time: Date.now() / 1000 + 60 });
    await set('o', { t: { trigger: 'tea' }, b: beep(1, 't') });
    await rig.op('trigger_fire', { name: 'tea' });
    await settle(1000);
    expect(beeps()).toEqual([1]);
    await settle(60_000);
    expect(beeps()).toEqual([1, 1]);
  });

  it('a condition asks what period runs', async () => {
    const part = (from: string, to: string) => ({ if: { period: 'Preon', from, to }, after: 't' });
    await set('c', { t: { trigger: { schedule: 'Preon', at: ['peak'], offset: '10 s' } }, a: part('peak', 'descent'), b: part('descent', 'peak'), c: part('valley', 'descent') });
    await settle((await due('c')) + 50);
    expect(outs(await last('c'))).toEqual({ t: 'fired', a: 'yes', b: 'no', c: 'yes' });
  });
});

describe('a named trigger', () => {
  beforeEach(async () => {
    await rig.op('trigger_set', { name: 'go', api: true });
    await set('a', { t: { trigger: 'go' }, b: beep(1, 't') });
    await set('b', { t: { trigger: 'go' }, say: { entry: { title: '{t.what}' }, after: 't' } });
  });

  it('serves every flow that begins with it, and is announced', async () => {
    const heard: string[] = [];
    rig.events.subscribe((e) => /^(trigger|flow)\./.test(e.type) && heard.push(`${e.type} ${String(e.fields!.trigger ?? `${String(e.fields!.flow)} ${String(e.fields!.state)}`)}`));
    const r = await rig.op('trigger_fire', { name: 'go', data: '{"what": "tea"}' });
    expect(r).toMatchObject({ trigger: 'go', runs: [expect.any(String), expect.any(String)], skipped: [] });
    await settle();
    expect(beeps()).toEqual([1]);
    expect(rig.entries()[0].data).toMatchObject({ title: 'tea' });
    expect(heard).toEqual(['trigger.fired go', 'flow.run a running', 'flow.run b running', 'flow.run b done', 'flow.run a done'].sort((x, y) => heard.indexOf(x) - heard.indexOf(y)));
    expect((await rig.op('trigger_list')).triggers[0]).toMatchObject({ fired: 1, flows: ['a', 'b'] });
  });

  it('off, it is refused; used, it is not removed', async () => {
    await rig.op('trigger_set', { name: 'go', turn: 'off' });
    await expect(rig.op('trigger_fire', { name: 'go' })).rejects.toThrow('the trigger go is off');
    await expect(rig.op('trigger_remove', { name: 'go' })).rejects.toThrow('the trigger go is used by the flows a, b');
    await expect(rig.op('trigger_fire', { name: 'no' })).rejects.toThrow('there is no trigger no');
  });

  it('flows that set one another off stop', async () => {
    await rig.op('trigger_set', { name: 'x', api: true });
    await rig.op('trigger_set', { name: 'y', api: true });
    await set('ping', { t: { trigger: 'x' }, w: { wait_s: 1, after: 't' }, f: { fire: 'y', after: 'w' } });
    await set('pong', { t: { trigger: 'y' }, w: { wait_s: 1, after: 't' }, f: { fire: 'x', after: 'w' } });
    await rig.op('trigger_fire', { name: 'x' });
    await settle(60_000);
    const all = [...(await runs('ping')), ...(await runs('pong'))];
    expect(all).toHaveLength(9);
    expect(all.filter((r) => r.state === 'failed')).toMatchObject([{ error: expect.stringContaining('they go in a circle') }]);
  });
});

it('a flow set off far too often switches itself off and says so', async () => {
  await set('s', { p: { trigger: CLICK }, b: beep(1, 'p') });
  for (let i = 0; i <= STORM; i++) {
    rig.press();
    await settle(1);
  }
  const f = (await rig.op('flow_list', { name: 's' })).flows[0];
  expect(f).toMatchObject({ on: false, problem: expect.stringContaining('switched itself off') });
  expect(rig.flows.warnings!()).toEqual([expect.stringContaining('flow s: it switched itself off')]);
  const n = rig.sent.length;
  rig.press();
  await settle();
  expect(rig.sent).toHaveLength(n);
  expect((await rig.op('flow_set', { name: 's', turn: 'on' })).problem).toBeUndefined();
});

it('one that a sensor sets off all the time runs at its shortest time and stays on', async () => {
  await set('s', { p: { trigger: CLICK }, b: beep(1, 'p') }, { min_gap_s: 1 });
  for (let i = 0; i < 2 * STORM; i++) {
    rig.press();
    await settle(5);
  }
  expect((await rig.op('flow_list', { name: 's' })).flows[0]).toMatchObject({ on: true });
  expect(beeps()).toHaveLength(3);
});

it('a run cut off by the hub stopping is marked so and not repeated', async () => {
  await set('s', { p: { trigger: CLICK }, one: beep(1, 'p'), w: { wait_s: 100, after: 'one' }, two: beep(2, 'w'), bad: beep(3, ['one.failed']) });
  rig.press();
  await settle(1000);
  await rig.restart();
  await settle(200_000);
  expect(beeps()).toEqual([1]);
  expect(await last('s')).toMatchObject({ state: 'interrupted', error: 'the hub stopped while it ran' });
});

it('a renamed board stays connected; one that is gone is said', async () => {
  await set('s', { p: { trigger: CLICK }, b: beep(1, 'p') });
  const desk = rig.devices.find((d) => d.device_id === DESK)!;
  desk.alias = 'table';
  rig.press();
  await settle();
  expect(beeps()).toEqual([1]);
  expect((await rig.op('flow_list', { name: 's' })).flows[0].words).toEqual(['p: when pad says button.click', 'b, after p: table buzzer.beep {"count":1}']);
  rig.devices.splice(rig.devices.indexOf(desk), 1);
  expect((await rig.op('flow_list', { name: 's' })).flows[0].problem).toBe(`block b: the board ${DESK} is gone from the registry`);
  rig.press();
  await settle();
  expect(await last('s')).toMatchObject({ state: 'failed', error: `b: the board ${DESK} is gone from the registry` });
  rig.devices.push(desk);
  expect((await rig.op('flow_list', { name: 's' })).flows[0].problem).toBeUndefined();
});

describe('what is refused when it is set', () => {
  const p = { trigger: CLICK };
  it.each<[string, Record<string, unknown>, string]>([
    ['no trigger', { a: { wait_s: 1, after: 'a' } }, 'the blocks go in a circle: a after a'],
    ['a circle', { p, a: { wait_s: 1, after: ['p', 'b'] }, b: { wait_s: 1, after: 'a' } }, 'the blocks go in a circle: a after b after a'],
    ['two in one', { p, a: { wait_s: 1, fire: 'x', after: 'p' } }, 'blocks.a: a block has exactly one of trigger, if'],
    ['a name with a space', { p, 'a b': { wait_s: 1, after: 'p' } }, 'blocks.a b: a name: lowercase letters'],
    ['a misspelled field', { p, a: { wait_s: 1, afterr: 'p' } }, 'Unrecognized key: "afterr"'],
    ['nothing before it', { p, a: { wait_s: 1 } }, 'blocks.a.after: say what it comes after'],
    ['a block that is not there', { p, a: { wait_s: 1, after: 'q' } }, 'block a: after "q": there is no block "q"'],
    ['an output that is not there', { p, a: { wait_s: 1, after: 'p.done' } }, 'block a: after "p.done": p (trigger) gives fired'],
    ['a board that is not there', { p: { trigger: { event: 'door.button.click' } } }, 'block p: no device named door'],
    ['an event that is not there', { p: { trigger: { event: 'pad.button.klick' } } }, "block p: pad's button (fr.button) has no event klick: "],
    ['a field it does not carry', { p: { trigger: { ...CLICK, where: { colour: 1 } } } }, 'block p: where: id:'],
    ['a moment that is not there', { p: { trigger: { schedule: 'Helion', at: ['noon'] } } }, 'blocks.p.trigger.at.0: Invalid option'],
    ['a period that is not there', { p: { trigger: { schedule: 'Helium' } } }, 'block p: '],
    ['a value that is no number', { p: { trigger: { value: 'desk.cell.charging', above: 1 } } }, 'block p: '],
    ['a limit it lacks', { p: { trigger: { value: 'desk.cell.mv' } } }, 'blocks.p.trigger: a value trigger needs above, below or both'],
    ['a command that is not there', { p, a: { command: 'desk.buzzer.sing', after: 'p' } }, "block a: desk's buzzer (fr.buzzer) has no command sing"],
    ['an argument out of range', { p, a: { command: 'desk.buzzer.beep', args: { count: -1 }, after: 'p' } }, 'block a: '],
    ['an unknown argument beside a place', { p, a: { command: 'desk.buzzer.beep', args: { cnt: '{p.count}' }, after: 'p' } }, 'block a: beep takes '],
    ['a restart', { p, a: { command: 'desk.node.reboot', after: 'p' } }, 'block a: a flow may not send fr.node reboot'],
    ['a stream begun by hand', { p, a: { command: 'cam.cam.stream_start', args: {}, after: 'p' } }, 'block a: a flow may not send fr.camera stream_start'],
    ['a capture that is not there', { p, a: { capture: 'cam/photo', after: 'p' } }, 'block a: cam has no capture photo (it has none: make one with capture_set)'],
    ['a photo of a button', { p, a: { capture: { device: 'pad', take: 'photo' }, after: 'p' } }, 'block a: pad has no fr.camera instance'],
    ['a video without a length', { p, a: { capture: { device: 'cam', take: 'video' }, after: 'p' } }, 'blocks.a.capture.length_s: a video needs length_s'],
    ['a place of a later block', { p, a: { entry: { title: '{b.x}' }, after: 'p' }, b: { wait_s: 1, after: 'a' } }, 'block a: {b.x}: '],
    ['a value a block does not give', { p, a: { entry: { title: '{p.colour}' }, after: 'p' } }, 'block a: {p.colour}: p gives '],
    ['both sides of a condition at once', { p, c: { if: { device: 'cam', is: 'online' }, after: 'p' }, a: beep(1, ['c.yes', 'c.no'], { join: 'all' }) }, 'join all over two outputs of c never comes'],
    ['a condition of no kind', { p, c: { if: { devise: 'cam' }, after: 'p' } }, 'blocks.c.if: a condition is one of device, period'],
    ['half a part of a period', { p, c: { if: { period: 'Helion', from: 'peak' }, after: 'p' } }, 'blocks.c.if: from and to go together'],
    ['a trigger that is not there', { p: { trigger: 'nope' } }, 'block p: there is no trigger nope'],
  ])('%s', async (_what, blocks, message) => {
    await expect(set('x', blocks)).rejects.toThrow(message);
    expect((await rig.op('flow_list')).flows).toEqual([]);
  });

  it('a capture cannot name the blocks of a flow it does not know, nor go while one uses it', async () => {
    await expect(rig.op('capture_set', { device: 'desk', name: 'v', take: 'value', from: 'cell.mv', title: '{p.count}' })).rejects.toThrow('{p.count}: a capture can fill in {device}');
    await expect(rig.op('capture_set', { device: 'desk', name: 'v', take: 'value', from: 'cell.mv', size: 'svga' })).rejects.toThrow('size does not go with value');
    await rig.op('capture_set', { device: 'desk', name: 'v', take: 'value', from: 'cell.mv' });
    await set('u', { p, a: { capture: 'desk/v', after: 'p' } });
    await expect(rig.op('capture_remove', { device: 'desk', name: 'v' })).rejects.toThrow('desk/v is used by the flow u');
  });
});

it('a dry run says what would happen and does none of it', async () => {
  await rig.op('capture_set', { device: 'cam', name: 'photo', take: 'photo' });
  const blocks = { p: { trigger: CLICK }, there: { if: { device: 'cam', is: 'online' }, after: 'p' }, shot: { capture: 'cam/photo', after: 'there.yes' }, good: beep(1, 'shot'), bad: beep(3, ['there.no', 'shot.failed']) };
  rig.goes(CAM);
  const t = await rig.op('flow_test', { blocks });
  expect(t).toMatchObject({ from: 'p', ok: true });
  expect(t.blocks.map((b: { block: string; reached: boolean; out: string | null }) => [b.block, b.reached, b.out])).toEqual([['p', true, 'fired'], ['there', true, 'no'], ['shot', false, null], ['good', false, null], ['bad', true, 'done']]);
  rig.goes(DESK);
  expect(await rig.op('flow_test', { blocks })).toMatchObject({ ok: false });
  await settle();
  expect([rig.sent, rig.entries(), (await rig.op('flow_list')).flows]).toEqual([[], [], []]);
});

it('says what a flow can be made of, from the catalog', async () => {
  const b = await rig.op('flow_blocks', { device: 'desk' });
  const desk = b.devices[0];
  expect(desk.values.find((v: { value: string }) => v.value === 'desk.cell.mv')).toMatchObject({ unit: 'mV', measures: 'battery voltage' });
  expect(desk.captures).toContainEqual({ take: 'curve', from: 'cell.mv' });
  expect(desk.commands.map((c: { command: string }) => c.command)).toContain('desk.buzzer.beep');
  expect(b.schedule).toMatchObject({ moments: ['ascent', 'peak', 'descent', 'valley'] });
  expect(b.schedule.periods).toContain('Helion');
  // Its own examples can be set as they are.
  for (const e of (await rig.op('flow_blocks')).examples) {
    await rig.op('flow_set', e);
  }
  expect((await rig.op('flow_list')).flows.map((f: { name: string; problem?: string }) => [f.name, f.problem])).toEqual([['helion-turns', undefined], ['photo-on-press', undefined], ['too-low', undefined]]);
  rig.goes(PAD);
});
