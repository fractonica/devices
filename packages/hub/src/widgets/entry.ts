// A widget that was answered as an entry of the Feed (`feed`): what was asked as its title, each question with its answer
// as its text, and the photos, films and recordings among the answers as its files.

import { copyFileSync, statSync } from 'node:fs';

import { asksOf, partName, type WidgetFile } from '@fractonica/protocol';

import type { HubContext } from '../context.ts';
import { loadFlowClock } from '../flow/clock.ts';
import { writeEntry } from '../flow/entry.ts';
import { hashFile } from '../records/blobs.ts';
import type { Kept } from './index.ts';

const isFiles = (v: unknown): v is WidgetFile[] => Array.isArray(v) && v.length > 0 && typeof v[0] === 'object' && v[0] !== null && 'file' in v[0];

/** An answer as a person reads it. */
function said(v: unknown): string {
  if (typeof v === 'boolean') {
    return v ? 'yes' : 'no';
  }
  if (Array.isArray(v)) {
    return v.map(said).join(', ');
  }
  if (typeof v === 'object' && v !== null) {
    const p = v as { x?: number; y?: number };
    return p.x !== undefined && p.y !== undefined ? `${Math.round(p.x * 1000) / 1000}, ${Math.round(p.y * 1000) / 1000}` : JSON.stringify(v);
  }
  return String(v);
}

export async function widgetEntry(hub: HubContext, w: Kept, path: (file: string) => string): Promise<string> {
  const { blobs, store } = hub.records!;
  const asks = asksOf(w.spec);
  const lines: string[] = [];
  const files: Record<string, unknown>[] = [];
  for (const [id, v] of Object.entries(w.answers)) {
    if (isFiles(v)) {
      for (const f of v) {
        const from = path(f.file);
        const hash = await hashFile(from);
        if (!blobs().exists(hash)) {
          const copy = `${from}.feed`;
          copyFileSync(from, copy); // the store takes the file it is given; the widget keeps its own
          await blobs().adopt(hash, copy);
        }
        const size = statSync(from).size;
        store().blobAdded(hash, f.type, size);
        files.push({ hash, type: f.type, size, role: f.type.split('/')[0] === 'image' ? 'photo' : f.type.split('/')[0], name: f.name });
      }
      continue;
    }
    const p = asks.get(id);
    lines.push(`${p?.ask ?? (p ? p[partName(p)!] : id)}\n${said(v)}`);
  }
  const first = String(files[0]?.type ?? '').split('/')[0];
  const { entry } = await writeEntry(hub, await loadFlowClock(), {
    id: `feed:${w.widget_id}`,
    // By way of their places, so braces somebody typed stay braces.
    look: { type: 'answer', title: '{title}', text: '{text}' },
    own: { title: w.spec.title ?? 'Answer', text: lines.join('\n\n').slice(0, 8000) },
    medium: first === 'image' ? 'photo' : first === 'video' ? 'video' : first === 'audio' ? 'audio' : 'note',
    time: w.ended ?? w.created,
    source: {},
    data: { widget: w.widget_id, alias: w.alias, device: w.device },
    blobs: files,
  });
  return entry;
}
