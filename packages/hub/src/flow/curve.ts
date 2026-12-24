// A value over a stretch of time (design flow-f1 D3 `curve`), read back from what the hub has kept of it: the board's own
// reports in the event ring (7 days, one a second at most). Looking back needs nothing to run meanwhile, so a curve over
// a Helion or a Nuclide is whole after any number of hub restarts.
//
// A board reports a value when it changes, so between two reports the last one holds, as long as the board stayed
// connected; the time it was away is a gap.

import type { HubContext } from '../context.ts';
import type { Db } from '../db.ts';
import { EventStore } from '../events/index.ts';
import { wallAheadUs } from '../ring.ts';

/** How many parts a curve has: a Helion's are its Preons. */
export const CURVE_PARTS = 36;

/** One part: the least, mean and greatest value in it, and how many reports (0: held from before); null: a gap. */
export type Point = [min: number, mean: number, max: number, n: number];

export interface Curve {
  points: (Point | null)[];
  n: number;
  min: number;
  mean: number;
  max: number;
}

interface Report {
  us: number;
  /** null: the board went away. */
  v: number | null;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round = (v: number): number => Math.round(v * 1000) / 1000;

/** The curve of reports in time order from `startUs` to `endUs`; those before the start say what held at it. */
export function curveOf(reports: readonly Report[], startUs: number, endUs: number, parts = CURVE_PARTS): Curve | null {
  const width = (endUs - startUs) / parts;
  const seen: { min: number; sum: number; max: number; n: number }[] = [];
  const held: (number | null)[] = Array.from({ length: parts }, () => null);
  let last: number | null = null;
  let part = 0;
  const holdTo = (upTo: number) => {
    for (; part < upTo; part++) {
      held[part] = last;
    }
  };
  for (const r of reports) {
    if (r.us >= endUs) {
      break;
    }
    if (r.us >= startUs) {
      const at = Math.min(parts - 1, Math.floor((r.us - startUs) / width));
      holdTo(at);
      if (r.v !== null) {
        const s = seen[at];
        seen[at] = s ? { min: Math.min(s.min, r.v), sum: s.sum + r.v, max: Math.max(s.max, r.v), n: s.n + 1 } : { min: r.v, sum: r.v, max: r.v, n: 1 };
        part = Math.max(part, at + 1);
      }
    }
    last = r.v;
  }
  holdTo(parts);
  const points = held.map((h, i): Point | null => {
    const s = seen[i];
    return s ? [s.min, round(s.sum / s.n), s.max, s.n] : h === null ? null : [h, h, h, 0];
  });
  const told = points.filter((p): p is Point => p !== null);
  if (!told.length) {
    return null;
  }
  return {
    points,
    n: told.reduce((n, p) => n + p[3], 0),
    min: Math.min(...told.map((p) => p[0])),
    // Every part counts the same, however often the board reported in it.
    mean: round(told.reduce((sum, p) => sum + p[1], 0) / told.length),
    max: Math.max(...told.map((p) => p[2])),
  };
}

/**
 * A board's reports of a value around a stretch of the wall clock's time, from the event ring: with the last one before
 * it. Events carry the hub's own time (ring.ts), which goes apart from the wall clock: they are looked for, and told, as
 * far ahead as the wall clock is now. `read` takes the value out of a report's fields.
 */
export function reportsOf(hub: Pick<HubContext, 'db' | 'events' | 'logs'>, device: string, type: string, read: (fields: Record<string, unknown>) => unknown, fromUs: number, toUs: number): Report[] {
  const ahead = wallAheadUs();
  const startUs = fromUs - ahead;
  const endUs = toUs - ahead;
  if (hub.events instanceof EventStore) {
    hub.events.flush();
  }
  const db: Db = hub.db;
  const report = (row: { us: number; type: string; json: string }): Report => {
    const v = row.type === type ? read((JSON.parse(row.json) as { fields?: Record<string, unknown> }).fields ?? {}) : null;
    return { us: row.us + ahead, v: isNum(v) ? v : null };
  };
  const cols = 't_hub_us AS us, type, json';
  const before = db.prepare(`SELECT ${cols} FROM events WHERE type = ? AND device = ? AND t_hub_us < ? ORDER BY seq DESC LIMIT 1`).get(type, device, startUs) as Parameters<typeof report>[0] | undefined;
  const away = db.prepare(`SELECT ${cols} FROM events WHERE type = 'device.offline' AND device = ? AND t_hub_us < ? ORDER BY seq DESC LIMIT 1`).get(device, startUs) as Parameters<typeof report>[0] | undefined;
  const within = db
    .prepare(`SELECT ${cols} FROM events WHERE type IN (?, 'device.offline') AND device = ? AND t_hub_us >= ? AND t_hub_us < ? ORDER BY t_hub_us, seq`)
    .all(type, device, startUs, endUs) as Parameters<typeof report>[0][];
  return [before, away].filter((r) => r !== undefined).sort((a, b) => a.us - b.us).concat(within).map(report);
}
