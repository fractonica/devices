// The parts of the views that hold no page (design phone-p1 stage A): a trace's lines, a sound's levels and a take's
// WAV, live sound scheduled without a seam, the wall's arrangements, and a window's place.

import { describe, expect, it } from 'vitest';

import { LEAD_S, MOST_S, type SoundContext, SoundPlayer } from '../src/api/sound-player.ts';
import { dbfsOf, levelsOf, SILENCE_DBFS, Take, TAKE_MAX_S } from '../src/state/sound.ts';
import { TraceBuffer, traceRange, traceRuns } from '../src/state/trace.ts';
import { firstSize, placeOf, PLACES_MAX, viewPath, windowFeatures, withPlace } from '../src/state/view-window.ts';
import { addViews, currentWall, dropWall, moveView, newWall, NO_WALLS, readWalls, removeView, renameWall, showWall, switchView, viewKey, WALL_MAX, wallNameError, type WallView, widen } from '../src/state/wall.ts';

describe('a trace', () => {
  it('keeps the newest values and draws them with the newest at the right edge', () => {
    const b = new TraceBuffer(4);
    expect(b.last).toBeNull();
    [0, 10, 20, 30, 40].forEach((t) => b.push(t, t));
    expect(b.size).toBe(4);
    expect(b.last).toBe(40);
    expect(b.since(0).map((p) => p.t)).toEqual([10, 20, 30, 40]);
    const runs = traceRuns(b.since(0), { width: 100, height: 44, spanMs: 40, low: 0, high: 40, gapMs: 15, pad: 2 });
    expect(runs).toEqual([[[25, 32], [50, 22], [75, 12], [100, 2]]]);
    b.clear();
    expect(traceRuns(b.since(0), { width: 100, height: 44, spanMs: 40, low: 0, high: 40, gapMs: 15 })).toEqual([]);
  });

  it('breaks the line where nothing came, leaves out what is older than it shows, and holds values to its range', () => {
    const pts = [0, 100, 110, 200, 210].map((t) => ({ t, v: t === 210 ? 99 : 1 }));
    const runs = traceRuns(pts, { width: 110, height: 10, spanMs: 110, low: 0, high: 1, gapMs: 20, pad: 0 });
    expect(runs.map((r) => r.map(([x]) => x))).toEqual([[0, 10], [100, 110]]);
    expect(runs[1]![1]![1]).toBe(0);
  });

  it('a range with room, and never a flat one', () => {
    expect(traceRange([])).toEqual({ low: 0, high: 1 });
    const same = traceRange([{ t: 0, v: 5 }]);
    expect(same.low).toBeLessThan(5);
    expect(same.high).toBeGreaterThan(5);
    const wide = traceRange([{ t: 0, v: 0 }, { t: 1, v: 1 }], 10);
    expect(wide.high - wide.low).toBe(10);
  });
});

const tone = (n: number, amp: number) => Int16Array.from({ length: n }, (_, i) => (i % 2 ? amp : -amp));

describe('sound', () => {
  it('levels in dBFS, one for each step of a block', () => {
    expect(dbfsOf(tone(100, 32767))).toBeCloseTo(0, 2);
    expect(dbfsOf(tone(100, 3277))).toBeCloseTo(-20, 1);
    expect(dbfsOf(new Int16Array(100))).toBe(SILENCE_DBFS);
    expect(dbfsOf(new Int16Array(0))).toBe(SILENCE_DBFS);
    const ls = levelsOf(Int16Array.from([...tone(640, 32767), ...tone(640, 3277), ...tone(100, 1)]), 16_000, 40);
    expect(ls.map((l) => [l.atMs, Math.round(l.dbfs) + 0])).toEqual([[40, 0], [80, -20]]);
  });

  it('a take is as long as it lasted: what never came is silence', () => {
    const t = new Take();
    expect(t.add({ firstSample: 1000, sampleHz: 8000, samples: tone(800, 100) })).toBe(true);
    expect(t.add({ firstSample: 2200, sampleHz: 8000, samples: tone(400, 100) })).toBe(true); // 400 lost
    expect([t.samples, t.lost, t.seconds]).toEqual([1600, 400, 0.2]);
    t.cut();
    t.silence(0.5);
    expect(t.add({ firstSample: 0, sampleHz: 8000, samples: tone(8, 100) })).toBe(true);
    expect(t.samples).toBe(1600 + 4000 + 8);
    expect(t.add({ firstSample: 8, sampleHz: 48_000, samples: tone(8, 100) })).toBe(false);
    const w = t.wav();
    const dv = new DataView(w.buffer);
    expect(new TextDecoder().decode(w.subarray(0, 4)) + new TextDecoder().decode(w.subarray(8, 16)) + new TextDecoder().decode(w.subarray(36, 40))).toBe('RIFFWAVEfmt data');
    expect([dv.getUint32(24, true), dv.getUint16(22, true), dv.getUint16(34, true), dv.getUint32(40, true), w.length]).toEqual([8000, 1, 16, 5608 * 2, 44 + 5608 * 2]);
    expect(dv.getInt16(44, true)).toBe(-100);
    expect(dv.getInt16(44 + 800 * 2, true)).toBe(0);
  });

  it('a take ends by itself at its longest', () => {
    const t = new Take();
    t.add({ firstSample: 0, sampleHz: 8000, samples: tone(8, 1) });
    t.cut();
    t.silence(TAKE_MAX_S * 2);
    expect(t.seconds).toBe(TAKE_MAX_S);
    expect(t.full).toBe(true);
    expect(t.add({ firstSample: 0, sampleHz: 8000, samples: tone(8, 1) })).toBe(false);
  });
});

class FakeContext implements SoundContext {
  currentTime = 0;
  state = 'running';
  destination = {};
  closed = false;
  readonly played: { at: number; n: number; first: number }[] = [];
  readonly hz: number;
  constructor(hz: number) {
    this.hz = hz;
  }
  createBuffer(_c: number, n: number) {
    const data = new Float32Array(n);
    return { getChannelData: () => data };
  }
  createBufferSource() {
    const played = this.played;
    return {
      buffer: null as unknown,
      connect: () => {},
      start(at: number) {
        const d = (this.buffer as { getChannelData(): Float32Array }).getChannelData();
        played.push({ at: +at.toFixed(6), n: d.length, first: d[0]! });
      },
    };
  }
  async resume() {
    this.state = 'running';
  }
  async close() {
    this.closed = true;
  }
}

describe('live sound', () => {
  const block = Int16Array.from({ length: 160 }, () => 16_384); // 20 ms at 8 kHz

  it('plays blocks one after another without a seam, a lead ahead', () => {
    const made: FakeContext[] = [];
    const p = new SoundPlayer((hz) => made[made.push(new FakeContext(hz)) - 1]!);
    p.resume(8000);
    p.push(block, 8000);
    made[0]!.currentTime = 0.02;
    p.push(block, 8000);
    expect(made).toHaveLength(1);
    expect(made[0]!.played).toEqual([{ at: LEAD_S, n: 160, first: 0.5 }, { at: +(LEAD_S + 0.02).toFixed(6), n: 160, first: 0.5 }]);
    // after a stall it leads again
    made[0]!.currentTime = 3;
    p.push(block, 8000);
    expect(made[0]!.played.at(-1)!.at).toBe(3 + LEAD_S);
    expect(p.counts).toEqual({ stalls: 1, skipped: 0 });
    // another rate: a context of its own
    p.push(block, 16_000);
    expect(made[0]!.closed).toBe(true);
    expect(made[1]!.hz).toBe(16_000);
    p.close();
    p.push(block, 16_000);
    expect(made[1]!.played).toHaveLength(1);
  });

  it('never lets the delay grow: a burst is left out until the lead is as it should be', () => {
    const ctx = new FakeContext(8000);
    const p = new SoundPlayer(() => ctx);
    for (let i = 0; i < 60; i++) {
      p.push(block, 8000);
    }
    expect(p.counts.skipped).toBeGreaterThan(30);
    const end = ctx.played.at(-1)!.at + 0.02;
    expect(end).toBeLessThanOrEqual(MOST_S + 0.021);
    ctx.currentTime = end - LEAD_S + 0.001;
    p.push(block, 8000);
    expect(ctx.played.at(-1)!.at).toBeCloseTo(end, 6);
  });

  it('keeps nothing for later while the browser waits for a press', () => {
    const ctx = new FakeContext(8000);
    ctx.state = 'suspended';
    const p = new SoundPlayer(() => ctx);
    p.push(block, 8000);
    expect(ctx.played).toEqual([]);
    expect(p.waiting).toBe(true);
    p.resume(8000);
    p.push(block, 8000);
    expect(ctx.played).toHaveLength(1);
  });
});

const v = (instance: string, device = 'd1'): WallView => ({ device, alias: device, instance });
const names = (w: typeof NO_WALLS) => currentWall(w).views.map((x) => `${x.instance}${x.wide ? '+' : ''}`);

describe('the wall', () => {
  it('adds, moves, widens and removes views', () => {
    let w = addViews(NO_WALLS, [v('back'), v('front'), v('back')]);
    w = addViews(w, [v('mic'), v('front')]);
    expect(names(w)).toEqual(['back', 'front', 'mic']);
    expect(addViews(w, [v('mic')])).toBe(w);
    w = moveView(w, viewKey(v('mic')), -1);
    w = moveView(w, viewKey(v('back')), -1); // it is the first already
    w = widen(w, viewKey(v('back')));
    expect(names(w)).toEqual(['back+', 'mic', 'front']);
    expect(names(widen(w, viewKey(v('back'))))).toEqual(['back', 'mic', 'front']);
    expect(names(removeView(w, viewKey(v('mic'))))).toEqual(['back+', 'front']);
    expect(currentWall(addViews(NO_WALLS, Array.from({ length: 40 }, (_, i) => v(`i${i}`)))).views).toHaveLength(WALL_MAX);
  });

  it('switches a view to its device’s other camera; when both show, they change places', () => {
    const w = addViews(NO_WALLS, [v('back'), v('mic')]);
    expect(names(switchView(w, viewKey(v('back')), 'front'))).toEqual(['front', 'mic']);
    const both = addViews(w, [v('front')]);
    expect(names(switchView(both, viewKey(v('back')), 'front'))).toEqual(['front', 'mic', 'back']);
  });

  it('keeps arrangements by name', () => {
    let w = newWall(addViews(NO_WALLS, [v('back')]), ' garden ');
    expect([w.at, currentWall(w).name, currentWall(w).views]).toEqual([1, 'garden', []]);
    expect(wallNameError(w, 'garden')).toBe('there is one of this name');
    expect(wallNameError(w, '  ')).toBe('a name is needed');
    expect(newWall(w, 'garden')).toBe(w);
    w = renameWall(w, 'yard');
    expect(w.walls.map((x) => x.name)).toEqual(['wall', 'yard']);
    expect(names(showWall(w, 0))).toEqual(['back']);
    expect(showWall(w, 9)).toBe(w);
    w = dropWall(w);
    expect([w.at, w.walls.length, names(w)]).toEqual([0, 1, ['back']]);
    expect(dropWall(w)).toEqual(NO_WALLS); // the last one is emptied
  });

  it('reads back what it wrote, and never fails on what is broken', () => {
    const w = widen(addViews(newWall(NO_WALLS, 'garden'), [v('back'), v('mic')]), viewKey(v('mic')));
    expect(readWalls(JSON.stringify(w))).toEqual(w);
    for (const bad of [null, '', '{', '[]', '{"walls":[]}', '{"walls":[{"name":3}]}']) {
      expect(readWalls(bad)).toEqual(NO_WALLS);
    }
    const half = readWalls(JSON.stringify({ at: 7, walls: [{ name: 'a', views: [null, { device: 'd1' }, v('back'), v('back')] }] }));
    expect([half.at, names(half)]).toEqual([0, ['back']]);
  });
});

describe('a view’s window', () => {
  it('has its address, a first size by what it shows, and the place it had last', () => {
    expect(viewPath('my phone', 'back')).toBe('/view/my%20phone/back');
    expect(windowFeatures(null, 'fr.camera')).toBe('popup,width=720,height=500');
    expect(firstSize('fr.scale')).toEqual({ width: 460, height: 520 });
    let kept = withPlace(null, 'd1', 'back', { width: 800.4, height: 600, left: -900, top: 20 });
    kept = withPlace(kept, 'd1', 'mic', { width: 100, height: 90, left: 0, top: 0 });
    expect(placeOf(kept, 'd1', 'back')).toEqual({ width: 800, height: 600, left: -900, top: 20 });
    expect(windowFeatures(placeOf(kept, 'd1', 'back'), 'fr.camera')).toBe('popup,width=800,height=600,left=-900,top=20');
    expect(windowFeatures(placeOf(kept, 'd1', 'mic'), 'fr.audio_in')).toBe('popup,width=260,height=180,left=0,top=0');
    expect(placeOf('{"nonsense":1}', 'd1', 'back')).toBeNull();
    for (let i = 0; i < PLACES_MAX + 5; i++) {
      kept = withPlace(kept, 'd2', `i${i}`, { width: 300, height: 300, left: 0, top: 0 });
    }
    expect(placeOf(kept, 'd1', 'back')).toBeNull();
    expect(JSON.parse(kept)).toHaveLength(PLACES_MAX);
  });
});
