// The Feed page's own logic (designs feed-f1 F5, F6, flow-f1 D3): what the filters ask the hub for, and the timeline the
// answers make: records newest first, the clock's moments between them. Pure, so the tests run in node; the page
// (pages/feed.tsx) and its entries (pages/feed/draw.tsx) render what these return.

import type { FeedMoment, RecordView } from '@fractonica/protocol/client';

import type { OpInput } from '../api/types.ts';

/** How far back: everything, or since the running cycle of a unit began. */
export type FeedSince = 'all' | 'helion' | 'nuclide' | 'delta';

export interface FeedFilter {
  boards: ReadonlySet<string>;
  types: ReadonlySet<string>;
  caps: ReadonlySet<string>;
  since: FeedSince;
  words: string;
}

export const NO_FEED_FILTER: FeedFilter = { boards: new Set(), types: new Set(), caps: new Set(), since: 'all', words: '' };

export const feedFilterIsEmpty = (f: FeedFilter): boolean => !f.boards.size && !f.types.size && !f.caps.size && f.since === 'all' && !f.words.trim();

const TYPE_WORDS: Readonly<Record<string, string>> = { photo: 'photos', timelapse: 'timelapses', video: 'videos', audio: 'sound', value: 'values', curve: 'curves', note: 'notes' };

/** A type as a chip says it: the hub's own in the plural, one of the owner's as it is written. */
export const typeWord = (type: string): string => TYPE_WORDS[type] ?? type.replaceAll('-', ' ');

/** What the filters ask for (feed_list's input). `sinceUs`: when the chosen cycle began. */
export function feedQuery(f: FeedFilter, sinceUs: bigint | null): OpInput<'feed_list'> {
  return {
    ...(f.boards.size ? { device: [...f.boards].sort().map((id) => `id:${id}`) } : {}),
    ...(f.types.size ? { type: [...f.types].sort() } : {}),
    ...(f.caps.size ? { cap: [...f.caps].sort() } : {}),
    ...(f.since !== 'all' && sinceUs !== null ? { since: Number(sinceUs) / 1e6 } : {}),
    ...(f.words.trim() ? { q: f.words.trim() } : {}),
  };
}

/** A capability as a chip says it: "battery", "analog in". */
export const capWord = (cap: string): string => cap.replace(/^fr\./, '').replaceAll('_', ' ');

export type FeedItem =
  | { key: string; sort: 'moment'; time: number; moment: FeedMoment }
  | { key: string; sort: 'record'; time: number; record: RecordView };

/** The pages as one timeline, newest first; at one instant the records come before the moment they began at. */
export function feedItems(pages: readonly { records: readonly RecordView[]; moments: readonly FeedMoment[] }[]): FeedItem[] {
  const seen = new Set<string>();
  const items: FeedItem[] = [];
  for (const page of pages) {
    for (const r of page.records) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        items.push({ key: r.id, sort: 'record', time: r.time, record: r });
      }
    }
    for (const m of page.moments) {
      const key = `m:${m.time}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push({ key, sort: 'moment', time: m.time, moment: m });
      }
    }
  }
  const rank = (i: FeedItem) => (i.sort === 'moment' ? 1 : 0);
  return items.sort((a, b) => b.time - a.time || rank(a) - rank(b));
}

export interface FeedMedia {
  /** What to show: a still's hash (null for a sound or a file). */
  still: string | null;
  /** The file itself, when it plays. */
  play: { hash: string; what: 'video' | 'audio' } | null;
  /** The whole picture, for a photo. */
  photo: string | null;
  name: string;
}

/** A record's files as the page shows them: a video by its poster, a photo, a sound; anything else by its name. */
export function mediaOf(r: RecordView): FeedMedia[] {
  const posters = new Set(r.blobs.filter((b) => b.role === 'poster').map((b) => b.hash));
  return r.blobs
    .filter((b) => !posters.has(b.hash))
    .map((b) => {
      const video = b.type.startsWith('video/');
      const audio = b.type.startsWith('audio/');
      const image = b.type.startsWith('image/') && b.type !== 'image/svg+xml';
      const poster = typeof b.poster === 'string' ? b.poster : null;
      return {
        still: video ? (poster ?? b.hash) : image ? b.hash : null,
        play: video ? { hash: b.hash, what: 'video' as const } : audio ? { hash: b.hash, what: 'audio' as const } : null,
        photo: image ? b.hash : null,
        name: typeof b.name === 'string' ? b.name : b.role,
      };
    });
}

/** Where this hub serves a record's file, or its picture at most `px` large. */
export const blobUrl = (hash: string, px?: number): string => `/records/blobs/${hash}${px ? `?thumb=${px}` : ''}`;

/** What a person wrote, first line and the rest: the title with its emoji, else the first line of the text. */
export function entryWords(r: RecordView): { title: string; text: string } {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const title = [s(r.data.emoji), s(r.data.title)].filter(Boolean).join(' ');
  const text = s(r.data.markdown) || s(r.data.text) || s(r.text) || s(r.data.transcript);
  return { title, text };
}

type Point = readonly [min: number, mean: number, max: number, n: number];

const pointsOf = (r: RecordView): (Point | null)[] =>
  (Array.isArray(r.data.points) ? (r.data.points as unknown[]) : []).map((p) => (Array.isArray(p) && p.length >= 3 && p.slice(0, 3).every((v) => typeof v === 'number' && Number.isFinite(v)) ? (p as unknown as Point) : null));

/** The least and the most a curve shows (0 and 0 of an empty one). */
export function curveScale(r: RecordView): { min: number; max: number } {
  const have = pointsOf(r).filter((p) => p !== null);
  return have.length ? { min: Math.min(...have.map((p) => p[0])), max: Math.max(...have.map((p) => p[2])) } : { min: 0, max: 0 };
}

/** The curve as two SVG paths in a box: the means joined where its parts follow each other, and each part's least to most. */
export function curveParts(r: RecordView, width: number, height: number, pad: number): { line: string; span: string } {
  const points = pointsOf(r);
  const { min, max } = curveScale(r);
  const step = width / Math.max(1, points.length);
  const y = (v: number) => (max === min ? height / 2 : pad + (1 - (v - min) / (max - min)) * (height - 2 * pad)).toFixed(1);
  let line = '';
  let span = '';
  points.forEach((p, i) => {
    if (!p) {
      return;
    }
    const x = ((i + 0.5) * step).toFixed(1);
    // a part with nothing on either side is a short stroke of its own, so it is seen
    const alone = !points[i - 1] && !points[i + 1];
    line += alone ? `M${(i * step).toFixed(1)} ${y(p[1])}h${step.toFixed(1)}` : `${points[i - 1] ? 'L' : 'M'}${x} ${y(p[1])}`;
    if (p[0] !== p[2]) {
      span += `M${x} ${y(p[0])}V${y(p[2])}`;
    }
  });
  return { line, span };
}

/** A recording's loudness as strokes about a middle line, in a box: `data.levels`, 0..100 for each part of it. */
export function levelStrokes(r: RecordView, width: number, height: number): string {
  const levels = (Array.isArray(r.data.levels) ? r.data.levels : []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const step = width / Math.max(1, levels.length);
  return levels
    .map((v, i) => {
      const half = Math.max(0.5, (Math.min(100, Math.max(0, v)) / 100) * (height / 2));
      return `M${((i + 0.5) * step).toFixed(1)} ${(height / 2 - half).toFixed(1)}v${(2 * half).toFixed(1)}`;
    })
    .join('');
}

/** The part heard nearest to a place on the curve (0 its left end, 1 its right). */
export function curveAt(r: RecordView, place: number): { index: number; value: number; x: number } | null {
  const points = pointsOf(r);
  const want = place * points.length - 0.5;
  let best: number | null = null;
  points.forEach((p, i) => {
    if (p && (best === null || Math.abs(i - want) < Math.abs(best - want))) {
      best = i;
    }
  });
  return best === null ? null : { index: best, value: points[best]![1], x: (best + 0.5) / points.length };
}

/** A moment of the clock in words: "Helion 35 David begins", "Peak of Helion 35 David", "a new Nuclide begins". */
export function momentWords(m: FeedMoment): string {
  const of = m.unit === 'Helion' ? `Helion ${m.helion.number} ${m.helion.name}` : `the ${m.unit ?? m.symbol}`;
  return m.quarter === 'begins' ? `${m.unit === 'Helion' ? of : `a new ${m.unit ?? m.symbol}`} begins` : `${m.word} of ${of}`;
}
