// Human rendering of `fr feed …` (design feed-f1): the timeline as lines, newest first, a record's in the words of
// feed-words.ts and the clock's moments between them, and what it can be filtered by. `--json` prints the Result as it is.

import { feedType, feedWords } from '@fractonica/protocol';

import { aligned, recordLine, type Row, rows, utc } from './render-records.ts';

/** A moment's line: "Helion 35 David begins", "Peak of Helion 35 David", "Node of the Nuclide". */
export function momentWords(m: Row): string {
  const h = (m.helion ?? {}) as Row;
  const period = m.unit === 'Helion' ? `Helion ${String(h.number)} ${String(h.name)}` : `the ${m.unit ? String(m.unit) : String(m.symbol)}`;
  return m.quarter === 'begins' ? `${period.replace(/^the /, 'a new ')} begins` : `${String(m.word)} of ${period}`;
}

function recordCells(r: Row): string[] {
  const data = (r.data ?? {}) as Row;
  const stamp = (r.fx as { stamp?: string | null } | null)?.stamp ?? '-';
  const kind = String(r.kind);
  const files = rows(r.blobs).length;
  if (feedType(kind) === null || feedType(kind) === 'journal') {
    return [utc(r.time), stamp, kind, [recordLine(r), files ? `[${files} file${files === 1 ? '' : 's'}]` : ''].filter(Boolean).join(' ')];
  }
  const says = [data.title ?? r.text, feedWords({ kind, data })].filter(Boolean).join(': ');
  return [utc(r.time), stamp, [data.alias, feedType(kind)].filter(Boolean).join(' '), [data.emoji, says].filter(Boolean).join(' ')];
}

function renderList(r: Row): string {
  const lines = [
    ...rows(r.records).map((x) => ({ time: x.time as number, rank: 0, cells: recordCells(x) })),
    ...rows(r.moments).map((m) => ({ time: m.time as number, rank: 1, cells: [utc(m.time), String(m.stamp), '·', momentWords(m)] })),
  ].sort((a, b) => b.time - a.time || a.rank - b.rank);
  if (!rows(r.records).length) {
    return 'nothing in the Feed for this';
  }
  return [...aligned(['TIME (UTC)', 'STAMP', 'WHO', ''], lines.map((l) => l.cells)), ...(r.more ? [`(more: --cursor ${String(r.cursor)})`] : [])].join('\n');
}

function renderSources(r: Row): string {
  const types = rows(r.types).map((t) => `${String(t.type)} (${String(t.entries)})`).join(', ');
  const boards = rows(r.boards).map((b) => String(b.alias)).join(', ');
  return [`types    ${types || 'none: the Feed is empty'}`, `boards   ${boards || 'none'}`, `from     ${((r.caps as string[] | undefined) ?? []).join(', ') || '-'}`].join('\n');
}

export function feedRenderer(op: string): ((r: Row) => string) | null {
  return op === 'feed_list' ? renderList : op === 'feed_sources' ? renderSources : null;
}
