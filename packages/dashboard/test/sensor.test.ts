// The parts of a sensor's view that hold no page (design device-app D9): its rows, scales and dials, the samples on the
// page's clock, the moment pointed at, and a page's recording, which is written as the hub writes its own.

import { describe, expect, it } from 'vitest';

import { encodeSampleBlock, parseSampleBlock } from '@fractonica/sdk/samples';

import { stillAfter } from '../src/state/kept.ts';
import { groupInstruments, traitWords } from '../src/state/instruments.ts';
import { channelsOf, dialsOf, gapMsAt, groupRanges, groupsOf, headlineOf, mirrorValues, readingText, RECORD_MAX, SensorTake, SensorTraces, spanMsAt, unrolled, valuesAt, viewRate } from '../src/state/sensor.ts';

const NONE = -2147483648;
const MOTION = channelsOf(null, { names: 'ax ay az roll pitch yaw', quantities: ['acceleration', 'acceleration', 'acceleration', 'angle', 'angle', 'angle'] });
const COMPASS = channelsOf(null, { names: 'heading mx', quantities: ['angle', 'magnetic_field'] });
const AIR = channelsOf(null, { names: 'pressure height', quantities: ['pressure', 'length'] });
const block = (firstIndex: number, samples: [number, number[]][]) => parseSampleBlock(encodeSampleBlock({ seq: 0, firstIndex }, samples.map(([tUs, values]) => ({ tUs, values }))));

describe('the rows', () => {
  it('channels from the stream that runs, else from the properties; nothing before either', () => {
    expect(channelsOf(null, {})).toEqual([]);
    expect(channelsOf({ channels: [{ name: 'ph', quantity: 'acidity', unit: 'pH', per: 100 }] } as never, { names: 'a', quantities: ['angle'] })).toEqual([{ name: 'ph', quantity: 'number', index: 0 }]);
    expect(mirrorValues(AIR, { values: [101_325_000, NONE] })).toEqual([1013.25, null]);
    expect(mirrorValues(AIR, {})).toEqual([null, null]);
  });

  it('one quantity together, with the dial its names ask for, and what a row of the Overview shows', () => {
    expect(groupsOf(MOTION).map((g) => [g.words, g.unit, g.rows.length])).toEqual([['acceleration', 'm/s²', 3], ['angle', '°', 3]]);
    expect(dialsOf(MOTION)).toEqual({ heading: null, attitude: { roll: 3, pitch: 4 } });
    expect(dialsOf(COMPASS)).toEqual({ heading: 0, attitude: null });
    expect([MOTION, COMPASS, AIR].map((c) => headlineOf(c).map((x) => x.name))).toEqual([['roll', 'pitch'], ['heading'], ['pressure', 'height']]);
  });

  it('sensors never fold into one row, and say no bare rate', () => {
    const rows = ['motion', 'compass', 'air', 'near', 'light'].map((name) => ({ inst: { name, cap: 'fr.sensor' } }));
    expect(groupInstruments(rows).map((i) => i.kind)).toEqual(['one', 'one', 'one', 'one', 'one']);
    expect([traitWords('fr.sensor', { max_hz: 100, quiet: false }), traitWords('fr.sensor', { max_hz: 1, quiet: true })]).toEqual([[], ['only when asked']]);
  });

  it('numbers as they are read: a minus sign, no minus nought, none', () => {
    expect([readingText(-9.8123, 'acceleration'), readingText(-0.001, 'acceleration'), readingText(1013.25, 'pressure'), readingText(null, 'angle'), readingText(1, 'near'), readingText(0, 'near')]).toEqual(['−9.81', '0.00', '1013.25', '–', 'yes', 'no']);
  });
});

describe('the scale', () => {
  const pts = (...v: number[]) => v.map((x, i) => ({ t: i, v: x }));
  it('one for a quantity, each row around its own middle, and rest is a flat line', () => {
    const [ax, az, none] = groupRanges('acceleration', [pts(-5, 5), pts(-9.9, -9.7), []]);
    expect(ax!.high - ax!.low).toBeCloseTo(11.2);
    expect(az!.high - az!.low).toBeCloseTo(11.2);
    expect((az!.high + az!.low) / 2).toBeCloseTo(-9.8);
    expect((none!.high + none!.low) / 2).toBe(0);
    const [still] = groupRanges('acceleration', [pts(0.01, 0.02)]);
    expect(still!.high - still!.low).toBeCloseTo(2);
    // near has nothing to scale: at rest it is at the bottom, not in the middle
    expect(groupRanges('near', [pts(0, 0)])).toEqual([{ low: -0.1, high: 1.1 }]);
  });
  it('an angle that goes over the end of its circle goes on, either way and more than once', () => {
    expect(unrolled(pts(170, 179, -179, -10, 100, -160)).map((p) => p.v)).toEqual([170, 179, 181, 350, 460, 560]);
    expect(unrolled(pts(5, 355, 350, 2)).map((p) => p.v)).toEqual([5, -5, -10, 2]);
    expect(unrolled([])).toEqual([]);
  });
  it('how much of the past, and how long without a sample is a hole, go by the rate', () => {
    expect([100, 10, 1].map((hz) => [spanMsAt(hz), gapMsAt(hz)])).toEqual([[10_000, 250], [30_000, 250], [120_000, 2500]]);
    expect([viewRate({ max_hz: 100 }), viewRate({ max_hz: 1 }), viewRate(null)]).toEqual([50, 1, 50]);
    expect([stillAfter({ rate_hz: 50 } as never), stillAfter({ rate_hz: 1 } as never)]).toEqual([1500, 2500]);
  });
});

describe('the samples on this page', () => {
  it('follow the device\'s clock over its turn, and a burst after a stall is drawn as it was', () => {
    const t = new SensorTraces();
    expect(t.block(block(0, [[0, [1, 1]]]), 100)).toBe(false); // nobody said what they are
    t.use(AIR);
    expect(t.block(block(0, [[2 ** 32 - 20_000, [100_000, 1000]], [0, [200_000, NONE]]]), 1000)).toBe(true);
    expect(t.block(block(2, [[20_000, [300_000, 3000]]]), 1300)).toBe(true); // came late, was taken 20 ms after
    const [pressure, height] = t.points(10_000);
    expect(pressure!.map((p) => [Math.round(p.t), p.v])).toEqual([[980, 1], [1000, 2], [1020, 3]]);
    expect(height!.map((p) => p.v)).toEqual([1, 3]);
    expect([t.last, t.now]).toEqual([1020, [3, 3]]);
    // far behind now (another hub's pause): put at now again, never back in time
    t.block(block(3, [[40_000, [400_000, 0]]]), 9000);
    expect(t.last).toBe(9000);
    t.cut();
    t.block(block(0, [[5, [0, 0]]]), 8990);
    expect(t.last).toBe(9000);
    t.use(AIR.map((c) => ({ ...c })));
    expect(t.last).toBe(9000);
    t.use(COMPASS);
    expect([t.last, t.points(1e6)]).toEqual([null, [[], []]]);
  });

  it('the moment pointed at: the value then, and none in a hole', () => {
    const rows = [[{ t: 0, v: 1 }, { t: 10, v: 2 }, { t: 500, v: 3 }], []];
    expect([5, 10, 400, 501, -1].map((t) => valuesAt(rows, t, 100))).toEqual([[1, null], [2, null], [null, null], [3, null], [null, null]]);
  });
});

describe('a page\'s recording', () => {
  it('is the CSV the hub writes: units in the head, holes and lost samples counted, a stream that began again at its time', () => {
    const t = new SensorTake(AIR);
    expect(t.add(block(10, [[0, [101_325_000, NONE]], [500_000, [101_330_000, -3400]]]), 2_000_500)).toBe(true);
    expect(t.add(block(14, [[1_000_000, [101_325_000, 0]]]), 2_001_000)).toBe(true);
    t.cut();
    expect(t.add(block(0, [[77, [101_300_000, 0]]]), 2_010_000)).toBe(true);
    expect([t.samples, t.lost, t.seconds]).toEqual([4, 2, 10]);
    expect(t.csv().split('\n')).toEqual([
      'time,seconds,pressure (hPa),height (m)',
      '2000.000,0.000000,1013.25,',
      '2000.500,0.500000,1013.3,-3.4',
      '2001.000,1.000000,1013.25,0',
      '2010.000,10.000000,1013,0',
      '',
    ]);
    expect(t.add(block(1, [[0, [1, 2, 3]]]), 0)).toBe(false); // other channels
    expect(RECORD_MAX).toBeGreaterThan(100 * 60 * 30);
  });
});
