// `fr feed` in words (designs feed-f1, flow-f1): the timeline with the clock's moments between the rows, and what it can
// be filtered by.

import { describe, expect, it } from 'vitest';

import { feedRenderer, momentWords } from '../src/render-feed.ts';

const out = (op: string, data: Record<string, unknown>) => feedRenderer(op)!(data);
const rec = (time: number, kind: string, data: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ id: 'x', kind, time, end: null, data, blobs: [], fx: { stamp: '34η 29ι' }, ...more });
const T = 1791460800;

describe('fr feed', () => {
  it('ls: newest first, moments between the rows', () => {
    const text = out('feed_list', {
      records: [
        rec(T + 60, 'feed.photo', { medium: 'photo', alias: 'cam', emoji: '🌙', title: 'Porch', width: 800, height: 600 }, { blobs: [{}] }),
        rec(T + 30, 'feed.alarm', { medium: 'note', title: 'Too low' }),
        rec(T, 'feed.value', { medium: 'value', alias: 'desk', measures: 'battery voltage', unit: 'mV', value: 3712 }),
        rec(T - 60, 'journal.entry', { title: 'Lake', emoji: '🌊' }, { blobs: [{}] }),
      ],
      moments: [{ time: T, symbol: 'η', unit: 'Helion', quarter: 'begins', word: '', helion: { number: 34, name: 'Jesse' }, stamp: '34η' }],
      cursor: 'abc',
      more: true,
    });
    expect(text.split('\n')).toEqual([
      'TIME (UTC)            STAMP    WHO',
      '2026-10-08 12:01:00Z  34η 29ι  cam photo      🌙 Porch: a photo, 800×600',
      '2026-10-08 12:00:30Z  34η 29ι  alarm          Too low',
      '2026-10-08 12:00:00Z  34η 29ι  desk value     battery voltage: 3.71 V',
      '2026-10-08 12:00:00Z  34η      ·              Helion 34 Jesse begins',
      '2026-10-08 11:59:00Z  34η 29ι  journal.entry  🌊 Lake [1 file]',
      '(more: --cursor abc)',
    ]);
    expect(out('feed_list', { records: [], moments: [], cursor: null, more: false })).toBe('nothing in the Feed for this');
  });

  it('a moment is named after its period', () => {
    const m = { symbol: 'ζ', unit: null, helion: { number: 34, name: 'Jesse' }, word: 'Peak', quarter: 'peak' };
    expect(momentWords(m)).toBe('Peak of the ζ');
    expect(momentWords({ ...m, unit: 'Nuclide', quarter: 'begins', word: '' })).toBe('a new Nuclide begins');
    expect(momentWords({ ...m, unit: 'Helion', quarter: 'node', word: 'Node' })).toBe('Node of Helion 34 Jesse');
  });

  it('sources: what it has entries of', () => {
    expect(out('feed_sources', { types: [{ type: 'journal', entries: 12 }, { type: 'photo', entries: 3 }], boards: [{ device: 'a', alias: 'cam', board: null }], caps: ['fr.camera'] }).split('\n')).toEqual([
      'types    journal (12), photo (3)',
      'boards   cam',
      'from     fr.camera',
    ]);
    expect(out('feed_sources', { types: [], boards: [], caps: [] })).toContain('none: the Feed is empty');
  });
});
