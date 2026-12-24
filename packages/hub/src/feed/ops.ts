// feed_list, feed_sources (packages/protocol/src/ops/feed.ts), spread into HANDLERS (packages/hub/src/ops.ts).
// The list is the record store's own timeline, read as the hub's client (records/store.ts); what this file adds is the
// choice of boards by name and the clock's moments between the rows.

import { type FeedOpName, type FeedSources, feedKind, feedType } from '@fractonica/protocol';

import type { Handler, HubContext, OpInput } from '../context.ts';
import { netPresence } from '../peers/index.ts';
import { local, seconds } from '../records/ops.ts';
import { theFeedClock } from './spans.ts';

const ID = /^(?:id:)?([0-9a-f]{12})$/;

/** The boards the selectors name; an id the registry no longer has stands for itself (its records are still here). */
function devices(hub: HubContext, selectors: readonly string[]): string[] {
  const out = new Set<string>();
  for (const s of selectors) {
    const id = ID.exec(s)?.[1];
    if (id && !hub.registry.get(id)) {
      out.add(id);
      continue;
    }
    for (const d of hub.registry.resolve(s, netPresence(hub))) {
      out.add(d.device_id);
    }
  }
  return [...out];
}

/** What the Feed can be filtered by: the boards, the types and the capabilities it has entries of. */
function sources(hub: HubContext): Promise<FeedSources> {
  return local(hub, (store, me) => {
    const boards = store.tagsFrom(me, 'board:').map((id) => {
      const dev = hub.registry.get(id);
      // A board gone from the registry is called what its last entry calls it.
      const data = dev ? undefined : store.timeline(me, { tags: [[`board:${id}`]], limit: 1 }).records[0]?.data;
      return { device: id, alias: dev?.alias ?? (typeof data?.alias === 'string' ? data.alias : id), board: dev?.board ?? (typeof data?.board === 'string' ? data.board : null) };
    });
    const types = new Map<string, number>();
    for (const { kind, count } of store.kinds(me).kinds) {
      const type = feedType(kind);
      if (type !== null) {
        types.set(type, (types.get(type) ?? 0) + count);
      }
    }
    return {
      boards: boards.sort((a, b) => a.alias.localeCompare(b.alias)),
      types: [...types].map(([type, entries]) => ({ type, entries })).sort((a, b) => b.entries - a.entries || a.type.localeCompare(b.type)),
      caps: store.tagsFrom(me, 'cap:'),
    };
  });
}

export const FEED_HANDLERS: Record<FeedOpName, Handler> = {
  feed_list: async (input: OpInput<'feed_list'>, hub) => {
    const since = await seconds(input.since, 'since');
    const until = await seconds(input.until, 'until');
    const boards = input.device && devices(hub, input.device);
    const caps = input.cap?.map((c) => (c.includes('.') ? c : `fr.${c}`));
    const kinds = [...(input.type ?? []).map(feedKind), ...(input.kind ?? [])];
    if (boards && !boards.length) {
      return { records: [], moments: [], cursor: null, more: false };
    }
    const page = await local(hub, (store, me) => ({
      now: store.clock(),
      // Where the page before ended: the moments of this one begin below it.
      from: input.cursor ? store.cursorTime(input.cursor) : null,
      ...store.timeline(me, {
        kinds,
        tags: [boards?.map((id) => `board:${id}`), caps?.map((c) => `cap:${c}`)].filter((x) => x !== undefined),
        since,
        until,
        q: input.q,
        limit: input.limit,
        cursor: input.cursor,
      }),
    }));
    const { now, from, ...list } = page;
    const oldest = list.records.at(-1)?.time;
    const bottom = list.more ? oldest! : (since ?? oldest);
    const top = from === null ? Math.min(until ?? now, now) : from;
    // From where the page began down to its oldest row, whose own instant is the next page's: a curve's time is where its
    // Helion begins, and that moment is told after every curve of it. At most two for a row: few rows over many Helions
    // (three entries of a Nuclide) get a longer period's.
    const moments = bottom === undefined ? [] : (await theFeedClock()).moments(Math.round(bottom * 1e6) + (list.more ? 1 : 0), Math.round(top * 1e6), Math.max(4, 2 * list.records.length));
    return { ...list, moments: moments.reverse() };
  },

  feed_sources: (_input: OpInput<'feed_sources'>, hub) => sources(hub),
};
