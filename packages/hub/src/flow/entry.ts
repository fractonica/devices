// An entry of the Feed (design flow-f1 D3-D4): a record of kind `feed.<type>` that a capture or a flow sent. Its type is
// its owner's; `data.medium` says what it is made of, so a page that never heard of the type can still draw it. Every
// Fractonica word in it is the temporal core's, and a record's own `fx` says when it was.

import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { type EntrySpec, FEED_PREFIX, type FeedMedium, FrError } from '@fractonica/protocol';

import type { Device, HubContext } from '../context.ts';
import { local } from '../records/ops.ts';
import type { FlowClock } from './clock.ts';
import { fillText, type Values } from './fill.ts';

/** What an entry's title and text can name without a flow: the rest of a place begins with a block's name. */
export const OWN_PLACES = ['device', 'value', 'unit', 'reading', 'raw', 'measures', 'helion', 'number', 'stamp', 'count'] as const;

let emoji: string[] | null = null;
/** Every emoji `random` picks from: the list the app's calls use (ios App/Resources/emoji.txt), groups in `#` lines. */
export function emojiList(): readonly string[] {
  return (emoji ??= readFileSync(new URL('./emoji.txt', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .flatMap((l) => l.split(/\s+/))
    .filter(Boolean));
}

/** Where an entry comes from: its tag is what `keep` counts by, and how the entries of one capture are found. */
export interface EntrySource {
  /** `<device id>/<capture>`, or `<flow>/<block>` for one written out in a flow; none for one taken by hand (capture_take). */
  tag?: string;
  /** The capture's name, when it has one. */
  capture?: string;
  flow?: string;
  run?: string;
  /** When what sends it was first set, Unix s: `keep` counts nothing older. */
  since?: number;
}

export interface EntryDraft {
  /** One that is written again under the same id stays one entry. */
  id: string;
  look: EntrySpec;
  medium: FeedMedium;
  /** Unix seconds; `end` for one that lasted. */
  time: number;
  end?: number | null;
  source: EntrySource;
  device?: Device;
  /** The capability it came from. */
  cap?: string;
  instance?: string;
  data?: Record<string, unknown>;
  blobs?: Record<string, unknown>[];
  /** What the title and the text are filled in with, over what a flow's earlier blocks gave. */
  own?: Values;
  values?: Values;
  keep?: number;
  /** The client whose entry it is, as if it had written it itself: it may change and delete it. Default: the hub's own. */
  by?: string;
}

/** Writes the entry and, with `keep`, deletes those made longest ago beyond it, never this one. Answers its record id and kind. */
export async function writeEntry(hub: HubContext, clock: FlowClock, d: EntryDraft): Promise<{ entry: string; type: string }> {
  const { look, source } = d;
  const type = look.type ?? d.medium;
  const words = clock.words((d.end ?? d.time) * 1e6);
  const values = { ...d.values, ...words, ...(d.device ? { device: d.device.alias } : {}), ...d.own };
  const title = look.title && fillText(look.title, values).trim();
  const text = look.text && fillText(look.text, values).trim();
  const list = emojiList();
  const sign = look.emoji === 'random' ? list[randomInt(list.length)] : look.emoji;
  const tag = source.tag !== undefined ? `capture:${source.tag}` : null;
  const tags = [
    ...(d.device ? [`board:${d.device.device_id}`] : []),
    ...(d.cap ? [`cap:${d.cap}`] : []),
    ...(source.flow ? [`flow:${source.flow}`] : []),
    ...(tag !== null ? [tag] : []),
    ...(look.tags ?? []),
  ];
  return local(hub, (store, me) => {
    const now = store.clock();
    const by = d.by !== undefined ? store.getClient(d.by) : me;
    if (!by || by.revoked) {
      throw new FrError('INVALID_ARGS', 'the client that asked for this was revoked: its entry is not kept');
    }
    store.putRecord(by, d.id, {
      kind: `${FEED_PREFIX}${type}`,
      time: d.time,
      end: d.end ?? null,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      data: {
        medium: d.medium,
        ...(sign ? { emoji: sign } : {}),
        ...(title ? { title } : {}),
        ...(d.device ? { device: d.device.device_id, alias: d.device.alias, ...(d.device.board ? { board: d.device.board } : {}) } : {}),
        ...(d.instance ? { instance: d.instance } : {}),
        ...(d.cap ? { cap: d.cap } : {}),
        ...d.data,
        ...(source.capture ? { capture: source.capture } : {}),
        ...(source.flow ? { flow: source.flow } : {}),
        ...(source.run ? { run: source.run } : {}),
      },
      text: text || null,
      tags: [...new Set(tags)],
      blobs: d.blobs ?? [],
      created: now,
      updated: now,
    });
    if (d.keep !== undefined && tag !== null) {
      for (const id of store.tagged(me, tag, d.keep, source.since).past) {
        if (id !== d.id) {
          store.deleteRecord(me, id);
        }
      }
    }
    return { entry: d.id, type };
  });
}
