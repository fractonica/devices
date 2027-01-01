// The Feed page (src/pages/feed.tsx, feed/draw.tsx, state/feed-view.ts; designs feed-f1 F5, F6, flow-f1 D3): what the
// filters ask the hub, how pages of records and moments become Helions with four quadrants, the curve's geometry, a record's files and
// words; and the page rendered to a string: every medium drawn, a type it never heard of as its medium, nothing Earth in
// pure mode, Earth's translations after ⊕ in Earth mode.

import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { FeedMoment, RecordView } from '@fractonica/protocol/client';
import { loadCore } from '@fractonica/time';

import { curveAt, curveParts, curveScale, entryWords, feedFilterIsEmpty, feedQuery, levelStrokes, mediaOf, momentWords, NO_FEED_FILTER, typeWord } from '../src/state/feed-view.ts';
import { clustersOf, cyclesIn, entriesOf, heightAt, periodsOf, rulerOf, type Scale, timeAt, waveLine, xOf } from '../src/state/feed-wave.ts';
import { type FeedHelion, feedHelions, feedUs, waveY } from '../src/state/feed-helions.ts';

const h = vi.hoisted(() => ({ core: null as unknown, mode: 'pure' as 'pure' | 'earth' }));
vi.mock('../src/time/hooks.ts', () => ({ useFractonica: () => h.core, useCoreError: () => null, useNowFor: () => null, useReading: () => null }));
vi.mock('../src/shell/mode.ts', () => ({ useMode: () => ({ mode: h.mode, earth: h.mode === 'earth', setMode: () => {}, toggle: () => {} }) }));
vi.mock('@tanstack/react-router', async () => {
  const react = await import('react');
  return { Link: ({ children }: { children?: ReactNode }) => react.createElement('a', null, children) };
});
vi.mock('../src/pages/feed.css', () => ({}));

const T = 1_797_000_000;
const rec = (o: Partial<RecordView> & { id: string }): RecordView =>
  ({ kind: 'journal.entry', time: T, end: null, zone: null, data: {}, text: null, tags: [], blobs: [], created: T, updated: T, deleted: false, source: 'c_1', editor: 'c_1', rev: 1, fx: null, ...o }) as RecordView;
const curve = (id: string, alias: string, points: unknown[], time = T) =>
  rec({ id, kind: 'feed.curve', time, end: time + 18_189, data: { medium: 'curve', device: 'a0b1c2d3e4f5', alias, instance: 'batt', cap: 'fr.battery', member: 'mv', unit: 'mV', points } });
const moment = (o: Partial<FeedMoment> & { time: number }): FeedMoment => ({ symbol: 'η', unit: 'Helion', level: 6, quarter: 'begins', word: '', helion: { number: 35, name: 'David' }, stamp: '', ...o }) as FeedMoment;

describe('the filters', () => {
  it('ask for nothing more than what is chosen', () => {
    expect(feedFilterIsEmpty(NO_FEED_FILTER)).toBe(true);
    expect(feedQuery(NO_FEED_FILTER, null)).toEqual({});
    const f = { boards: new Set(['b0b1c2d3e4f5', 'a0b1c2d3e4f5']), types: new Set(['sky', 'journal']), caps: new Set(['fr.battery']), since: 'helion' as const, words: ' night  walk ' };
    expect(feedFilterIsEmpty(f)).toBe(false);
    expect(feedQuery(f, 1_797_000_000_500_000n)).toEqual({ device: ['id:a0b1c2d3e4f5', 'id:b0b1c2d3e4f5'], type: ['journal', 'sky'], cap: ['fr.battery'], since: 1_797_000_000.5, q: 'night  walk' });
    expect(feedFilterIsEmpty({ ...NO_FEED_FILTER, words: '  ' })).toBe(true);
  });

  it('name a type: the hub\'s own in the plural, one of the owner\'s as written', () => {
    expect(['journal', 'photo', 'timelapse', 'video', 'value', 'curve', 'note', 'moon-photo'].map(typeWord)).toEqual(['journal', 'photos', 'timelapses', 'videos', 'values', 'curves', 'notes', 'moon photo']);
  });
});

describe('the timeline', () => {
  let core: Awaited<ReturnType<typeof loadCore>>;
  let points: bigint[];
  let cycle: bigint;
  const level = 6;
  const s = (us: bigint) => Number(us) / 1e6;
  beforeAll(async () => {
    core = await loadCore();
    cycle = core.cat.cycleAt(feedUs(T), level).cycle;
    points = core.cat.cyclePoints(level, cycle) as bigint[];
  });
  const helions = (blocks: ReturnType<typeof feedHelions>) => blocks.filter((b): b is FeedHelion => b.sort === 'helion');
  const ids = (h: FeedHelion) => h.quadrants.map((q) => q.records.map((r) => r.record.id));

  it('puts an entry in the quadrant it came in; one at a boundary opens the quadrant after it', () => {
    const at = (id: string, us: bigint) => rec({ id, time: s(us) });
    const page = { records: [at('last', points[4]! - 1n), at('valley', points[3]!), at('node', points[2]!), at('before', points[2]! - 1n), at('peak2', points[1]! + 60_000_000n), at('peak', points[1]!), at('start', points[0]!)], moments: [] };
    const [h, ...rest] = helions(feedHelions(core, [page, page], null, false));
    expect(rest).toEqual([]);
    expect(ids(h!)).toEqual([['start'], ['peak', 'peak2', 'before'], ['node'], ['valley', 'last']]);
    expect(h!.count).toBe(7);
    expect(h!.quadrants[1]!.records.map((r) => r.onset)).toEqual([true, false, false]);
    expect(h!.quadrants.map((q) => q.word)).toEqual(['', 'Peak', 'Node', 'Valley']);
    expect(h).toMatchObject({ number: core.cat.dateAt(points[0]!).eta, start: points[0], end: points[4] });
    expect([0, 0.25, 0.5, 0.75].map((p) => Math.round(waveY(p)))).toEqual([50, 4, 50, 96]);
  });

  it('is newest first, counts the Helions left out and keeps the longer periods\u2019 moments', () => {
    const start = (n: bigint) => core.cat.cycleByIndex(level, n).start!;
    const records = [rec({ id: 'new', time: s(start(cycle + 3n)) }), rec({ id: 'old', time: s(start(cycle)) })];
    const moments = [moment({ time: s(start(cycle + 1n)), level: 4, unit: 'Nuclide' }), moment({ time: s(start(cycle)), level: 5, unit: null, symbol: 'ζ' }), moment({ time: s(start(cycle + 3n)) })];
    const blocks = feedHelions(core, [{ records, moments }], null, false);
    expect(blocks.map((b) => b.key)).toEqual([`h:${cycle + 3n}`, `g:${cycle}`, `h:${cycle}`]);
    expect(blocks[1]).toMatchObject({ helions: 2, notes: ['a new Nuclide begins'] });
    expect(helions(blocks).map((h) => h.quadrants[0]!.notes)).toEqual([[], ['a new ζ begins']]);
    // the oldest Helion of a page that goes on is not known whole: it waits
    expect(helions(feedHelions(core, [{ records, moments }], null, true)).map((h) => h.cycle)).toEqual([cycle + 3n]);
    expect(helions(feedHelions(core, [{ records: records.slice(1), moments }], null, true))).toHaveLength(1);
    // the running one is there with nothing in it
    expect(helions(feedHelions(core, [{ records, moments }], start(cycle + 4n), false)).map((h) => h.count)).toEqual([0, 1, 1]);
    expect(feedHelions(core, [], null, false)).toEqual([]);
  });

  it('runs a curve of a whole Helion under its wave, and keeps what the catalogue does not reach', () => {
    const c = { ...curve('c', 'desk', [], s(points[0]!)), end: s(points[4]!) };
    const blocks = feedHelions(core, [{ records: [c, rec({ id: 'far', time: -9e10 })], moments: [] }], null, false);
    expect(helions(blocks)[0]!.across).toMatchObject([{ from: 0, to: 1 }]);
    expect(blocks.at(-1)).toMatchObject({ sort: 'outside', records: [{ id: 'far' }] });
  });

  it('says a moment by its Helion or by the longer period it belongs to', () => {
    expect(momentWords(moment({ time: T }))).toBe('Helion 35 David begins');
    expect(momentWords(moment({ time: T, quarter: 'peak', word: 'Peak' }))).toBe('Peak of Helion 35 David');
    expect(momentWords(moment({ time: T, unit: 'Nuclide' }))).toBe('a new Nuclide begins');
    expect(momentWords(moment({ time: T, unit: null, symbol: 'ζ', quarter: 'node', word: 'Node' }))).toBe('Node of the ζ');
  });
});

describe('the continuous wave', () => {
  let core: Awaited<ReturnType<typeof loadCore>>;
  const t = feedUs(T);
  beforeAll(async () => {
    core = await loadCore();
  });

  it('knows the periods, and each cycle joins the next', () => {
    expect(periodsOf(core).map((p) => p.name)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta', 'Nuclide', 'ζ', 'Helion']);
    for (const { level } of periodsOf(core)) {
      const [c] = cyclesIn(core, level, t, t);
      const run = cyclesIn(core, level, c!.points[0]! - 1n, c!.points[4]!);
      expect(run.length, String(level)).toBe(3);
      expect(run[0]!.points[4]).toBe(run[1]!.points[0]);
      // up at the Peak, through the middle at the Node, down in the Valley
      expect(c!.points.slice(0, 4).map((p) => Math.round(heightAt(run, p) * 1e6) / 1e6 + 0)).toEqual([0, 1, 0, -1]);
    }
    const date = core.cat.dateAt(t);
    const number = (level: number) => cyclesIn(core, level, t, t)[0]!.number;
    expect([number(4), number(3), number(2)]).toEqual([date.epsilon, date.delta, date.gamma]);
    expect(cyclesIn(core, 6, t, t)[0]).toMatchObject({ number: date.eta, name: core.frc.formatHelionName(date.eta) });
  });

  it('names a quarter by both its ends, a narrow cycle by its number, and leaves the finest unsaid', () => {
    const nuclide = periodsOf(core)[4]!;
    const cycles = cyclesIn(core, 4, t, t);
    const c = cycles[0]!;
    const scale = (px: number): Scale => ({ t0: c.points[0]!, usPerPx: Number(c.points[4]! - c.points[0]!) / px });
    const words = (px: number) => rulerOf(core, nuclide, cycles, scale(px)).map((r) => r.text);
    const quarters = ['begins → Peak', 'Peak → Node', 'Node → Valley', 'Valley → End'];
    expect(words(1000)).toEqual(quarters.map((q) => `Nuclide ${c.number}, ${q}`));
    expect(words(500)).toEqual(quarters);
    expect([words(200), words(50), words(12)]).toEqual([[`Nuclide ${c.number}`], [`${c.number}`], ['']]);
    expect(rulerOf(core, nuclide, cycles, scale(1000)).map((r) => Math.round(r.x))).toEqual([0, 250, 500, 750]);
  });

  it('draws only what is in sight, from edge to edge', () => {
    const cycles = cyclesIn(core, 3, t, t);
    const s: Scale = { t0: t, usPerPx: 5e7 }; // a Delta is some 360 000 px here
    const xs = [...waveLine(cycles, s, 0, 1000, 100, 50).matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(xs[0]![0]).toBe(0);
    expect(xs.at(-1)![0]).toBe(1000);
    expect(xs.every(([, y]) => y! >= 50 && y! <= 150)).toBe(true);
    expect(timeAt(s, xOf(s, t + 5_000_000_000n))).toBe(t + 5_000_000_000n);
  });

  it('gathers entries that would lie on each other, and loses none', () => {
    const whole = { ...curve('c', 'desk', []), time: Number(cyclesIn(core, 6, t, t)[0]!.points[0]!) / 1e6 };
    const records = [rec({ id: 'c3', time: T + 900 }), rec({ id: 'c2', time: T + 10 }), rec({ id: 'c1', time: T }), whole];
    const entries = entriesOf(feedHelions(core, [{ records, moments: [] }], null, false));
    expect(entries.map((r) => r.id)).toEqual(['c', 'c1', 'c2', 'c3']);
    const s: Scale = { t0: t, usPerPx: 1e6 };
    expect(clustersOf(entries.slice(1), s, 26).map((c) => c.records.map((r) => r.id))).toEqual([['c1', 'c2'], ['c3']]);
    expect(clustersOf(entries.slice(1), s, 1)).toHaveLength(3);
  });
});

describe('a curve', () => {
  const p = (v: number, r = 0) => [v - r, v, v + r, 1];
  it('joins parts that follow each other, leaves a gap where nothing was heard, and shows one alone', () => {
    const r = curve('c', 'desk', [p(10), p(20, 5), null, p(0), null, null]);
    expect(curveScale(r)).toEqual({ min: 0, max: 25 });
    const { line, span } = curveParts(r, 60, 44, 2);
    expect(line).toMatch(/^M5\.0 [\d.]+L15\.0 [\d.]+M30\.0 42\.0h10\.0$/);
    expect(span).toMatch(/^M15\.0 [\d.]+V2\.0$/); // only where the least and the most differ
    expect(curveAt(r, 0)).toMatchObject({ index: 0, value: 10 });
    expect(curveAt(r, 1)).toMatchObject({ index: 3, value: 0 });
  });

  it('a flat one runs through the middle; a broken or empty one is no curve', () => {
    expect(curveParts(curve('c', 'desk', [p(5), p(5)]), 20, 40, 2).line).toBe('M5.0 20.0L15.0 20.0');
    for (const points of [[], [null, 'x', [1, 2], [1, Number.NaN, 3, 1]], undefined as never]) {
      expect(curveParts(curve('c', 'desk', points), 20, 40, 2)).toEqual({ line: '', span: '' });
      expect(curveAt(curve('c', 'desk', points), 0.5)).toBeNull();
    }
  });
});

describe('a record', () => {
  it('shows a video by its poster, a photo, a sound, and any other file by its name', () => {
    const b = (hash: string, type: string, role: string, more = {}) => ({ hash, type, size: 1, role, ...more });
    const media = mediaOf(rec({ id: 'e', blobs: [b('v', 'video/mp4', 'video', { poster: 'p', name: 'story' }), b('p', 'image/jpeg', 'poster'), b('i', 'image/heic', 'photo'), b('s', 'audio/mp4', 'audio'), b('x', 'image/svg+xml', 'file', { name: 'plan.svg' })] }));
    expect(media).toEqual([
      { still: 'p', play: { hash: 'v', what: 'video' }, photo: null, name: 'story' },
      { still: 'i', play: null, photo: 'i', name: 'photo' },
      { still: null, play: { hash: 's', what: 'audio' }, photo: null, name: 'audio' },
      { still: null, play: null, photo: null, name: 'plan.svg' },
    ]);
  });

  it('of a sound is as loud as it was: a stroke for each part, none for what is no number', () => {
    const at = (levels: unknown) => levelStrokes(rec({ id: 's', kind: 'feed.audio', data: { levels } }), 30, 20);
    expect(at([0, 50, 100])).toBe('M5.0 9.5v1.0M15.0 5.0v10.0M25.0 0.0v20.0');
    expect(at([300, null, -4])).toBe('M7.5 0.0v20.0M22.5 9.5v1.0');
    expect(at(undefined)).toBe('');
  });

  it('is said in its own words', () => {
    expect(entryWords(rec({ id: 'e', data: { emoji: '🌙', title: 'Night walk', markdown: 'Cold.' } }))).toEqual({ title: '🌙 Night walk', text: 'Cold.' });
    expect(entryWords(rec({ id: 'e', text: 'plain' }))).toEqual({ title: '', text: 'plain' });
  });
});

describe('the page', () => {
  let runtime: typeof import('../src/runtime.ts');
  let page: typeof import('../src/pages/feed.tsx');
  beforeAll(async () => {
    (globalThis as { location?: unknown }).location ??= { protocol: 'http:', host: '127.0.0.1:7420', search: '' };
    h.core = await loadCore();
    runtime = await import('../src/runtime.ts');
    page = await import('../src/pages/feed.tsx');
  });
  const sources = { boards: [{ device: 'a0b1c2d3e4f5', alias: 'desk', board: null }], types: [{ type: 'journal', entries: 1 }, { type: 'moon-photo', entries: 1 }], caps: ['fr.battery'] };
  const render = (records: RecordView[], from: object = sources) => {
    runtime.queryClient.clear();
    runtime.queryClient.setQueryData(['feed_sources', {}], from);
    runtime.queryClient.setQueryData(['feed_list', {}], { pages: [{ records, moments: [moment({ time: T })], cursor: null, more: false }], pageParams: [null] });
    return renderToString(createElement(QueryClientProvider, { client: runtime.queryClient }, createElement(page.FeedPage)));
  };
  const sent = (id: string, type: string, medium: string, data: object = {}, more: object = {}) => rec({ id, kind: `feed.${type}`, time: T + 60, data: { medium, device: 'a0b1c2d3e4f5', alias: 'desk', ...data }, ...more });
  const jpeg = (c: string, role = 'photo') => ({ hash: c.repeat(64), type: 'image/jpeg', size: 9, role });
  const all = () => [
    rec({ id: 'e1', time: T + 90, data: { emoji: '🌙', title: 'Night walk', markdown: 'Cold.' }, blobs: [jpeg('f')] as never }),
    sent('p1', 'photo', 'photo', { emoji: '🛸', title: 'Porch', width: 800, height: 600 }, { blobs: [jpeg('a')] }),
    sent('p2', 'moon-photo', 'photo', {}, { blobs: [jpeg('b')] }),
    sent('v1', 'video', 'video', { width: 800, height: 600 }, { end: T + 90, blobs: [{ hash: 'c'.repeat(64), type: 'video/mp4', size: 9, role: 'video', poster: 'd'.repeat(64) }, jpeg('d', 'poster')] }),
    sent('l1', 'timelapse', 'timelapse', { frames: 12 }, { end: T + 660, blobs: [{ hash: '1'.repeat(64), type: 'video/mp4', size: 9, role: 'video', poster: '2'.repeat(64) }, jpeg('2', 'poster')] }),
    sent('w1', 'value', 'value', { instance: 'batt', cap: 'fr.battery', member: 'mv', unit: 'mV', measures: 'battery voltage', value: 3900, title: 'Now 3.90 V' }),
    sent('n1', 'alarm', 'note', { device: undefined, alias: undefined, flow: 'low', title: 'Too low' }, { text: 'It fell at 34η.' }),
    curve('c1', 'desk', [[3900, 3950, 4000, 3]]),
    sent('s1', 'audio', 'audio', { sample_hz: 16000, levels: [0, 50, 100] }, { end: T + 90, blobs: [{ hash: '3'.repeat(64), type: 'audio/mp4', size: 9, role: 'audio' }] }),
  ];

  it('draws every medium, and a type it never heard of as its medium', () => {
    h.mode = 'pure';
    const html = render(all());
    const thumb = (c: string) => `/records/blobs/${c.repeat(64)}?thumb=320`;
    for (const w of ['Night walk', 'Cold.', thumb('f'), 'Porch', thumb('a'), thumb('b'), 'MOON PHOTO', 'a video, 800×600', thumb('d'), 'a timelapse of 12 pictures', thumb('2'), 'a recording', 'feed-levels', `/records/blobs/${'3'.repeat(64)}`, 'battery voltage', 'ALARM', 'Too low', 'It fell at 34η.', 'voltage', 'data-helion=', 'PEAK', 'NODE', 'VALLEY', 'BATTERY']) {
      expect(html, w).toContain(w);
    }
    expect(html.match(/filmed for/g)).toHaveLength(2);
    // A type that only repeats what is seen is not said beside it, and a note of a flow is the flow's.
    expect(html).not.toContain('>PHOTO<');
    expect(html).toContain('>low');
  });

  it('lays the same entries on the wave when that is chosen, in the core’s units only', () => {
    h.mode = 'pure';
    vi.stubGlobal('localStorage', { getItem: () => 'wave', setItem: () => {} });
    const html = render(all());
    vi.unstubAllGlobals();
    for (const w of ['feed-strip', 'Nuclide', '→', 'data-level="4"', 'data-level="6"', 'feed-card-rest', 'BY HELION']) {
      expect(html, w).toContain(w);
    }
    expect(html.match(/class="feed-card"/g)!.length).toBeGreaterThan(0);
    expect(html).not.toContain('class="feed-helion"');
    expect(html.replace(/ (style|d|viewBox)="[^"]*"/g, '')).not.toMatch(/⊕|\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}|%/);
  });

  it('is in the core’s units only', () => {
    h.mode = 'pure';
    expect(render(all()).replace(/ (style|d|viewBox)="[^"]*"/g, '')).not.toMatch(/⊕|\d{1,2}:\d{2}:\d{2}|\d{4}-\d{2}-\d{2}T|\b\d+\s?(h|min|s|ms|V|mV)\b|%/);
  });

  it('adds Earth’s after ⊕ in Earth mode', () => {
    h.mode = 'earth';
    const html = render(all());
    expect(html).toContain('⊕');
    expect(html).toMatch(/3\s?900 mV/);
    h.mode = 'pure';
  });

  it('empty: says what would be here, and switches nothing on', () => {
    const html = render([], { boards: [], types: [], caps: [] });
    expect(html).toContain('NOTHING IN THE FEED YET');
    expect(html).not.toContain('data-variant="primary"');
  });
});
