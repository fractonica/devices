// The wall (design phone-p1 D10): several instruments' views on one page, as arrangements that have names and are kept in
// this browser. Pure and tested in node (test/wall.test.ts); pages/wall.tsx draws it.

/** One view on a wall. `alias` is the device's name when it was added: said while the hub cannot be asked. */
export interface WallView {
  device: string;
  alias: string;
  instance: string;
  /** Twice as wide as the others, where the window has room. */
  wide?: boolean;
}

export interface Wall {
  name: string;
  views: WallView[];
}

export interface Walls {
  v: 1;
  /** The one that shows, by its place in `walls`; there is always one. */
  at: number;
  walls: Wall[];
}

export const WALLS_KEY = 'fractonica.walls';
export const FIRST_WALL = 'wall';
/** Views on one wall (each camera is a stream of its own). */
export const WALL_MAX = 24;
export const WALL_NAME_MAX = 31;

export const NO_WALLS: Walls = { v: 1, at: 0, walls: [{ name: FIRST_WALL, views: [] }] };

export const viewKey = (v: Pick<WallView, 'device' | 'instance'>): string => `${v.device}/${v.instance}`;

const str = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** What localStorage held, or a first empty wall: a broken entry never costs the rest. */
export function readWalls(text: string | null): Walls {
  try {
    const raw = JSON.parse(text ?? 'null') as { walls?: unknown; at?: unknown } | null;
    const walls = (Array.isArray(raw?.walls) ? raw.walls : [])
      .filter((w): w is { name: string; views: unknown[] } => str((w as Wall | null)?.name) && Array.isArray((w as Wall).views))
      .map((w): Wall => {
        const seen = new Set<string>();
        const views = (w.views as WallView[])
          .filter((v) => str(v?.device) && str(v.instance) && !seen.has(viewKey(v)) && seen.add(viewKey(v)))
          .slice(0, WALL_MAX)
          .map((v): WallView => ({ device: v.device, alias: str(v.alias) ? v.alias : v.device, instance: v.instance, ...(v.wide === true ? { wide: true } : {}) }));
        return { name: w.name.slice(0, WALL_NAME_MAX), views };
      });
    return walls.length ? { v: 1, at: Math.min(walls.length - 1, Math.max(0, Number(raw?.at) || 0)), walls } : NO_WALLS;
  } catch {
    return NO_WALLS;
  }
}

export const currentWall = (w: Walls): Wall => w.walls[w.at] ?? NO_WALLS.walls[0]!;

const change = (w: Walls, fn: (views: WallView[]) => WallView[]): Walls => ({ ...w, walls: w.walls.map((x, i) => (i === w.at ? { ...x, views: fn(x.views) } : x)) });

/** Adds views to the wall that shows; one that is there already stays where it is. */
export function addViews(w: Walls, add: readonly WallView[]): Walls {
  const have = new Set(currentWall(w).views.map(viewKey));
  const fresh = add.filter((v) => !have.has(viewKey(v)) && have.add(viewKey(v)));
  return fresh.length ? change(w, (vs) => [...vs, ...fresh].slice(0, WALL_MAX)) : w;
}

export const removeView = (w: Walls, key: string): Walls => change(w, (vs) => vs.filter((v) => viewKey(v) !== key));

/** Moves a view `by` places (−1: earlier). */
export function moveView(w: Walls, key: string, by: number): Walls {
  return change(w, (vs) => {
    const from = vs.findIndex((v) => viewKey(v) === key);
    const to = Math.min(vs.length - 1, Math.max(0, from + by));
    if (from < 0 || to === from) {
      return vs;
    }
    const out = [...vs];
    out.splice(to, 0, ...out.splice(from, 1));
    return out;
  });
}

export const widen = (w: Walls, key: string): Walls => change(w, (vs) => vs.map((v) => (viewKey(v) === key ? { device: v.device, alias: v.alias, instance: v.instance, ...(v.wide ? {} : { wide: true }) } : v)));

/** The view shows another instrument of its device (the other camera); when that one is on the wall already, they change places. */
export function switchView(w: Walls, key: string, instance: string): Walls {
  return change(w, (vs) => {
    const me = vs.find((v) => viewKey(v) === key);
    if (!me || me.instance === instance) {
      return vs;
    }
    const other = viewKey({ device: me.device, instance });
    return vs.map((v) => (v === me ? { ...v, instance } : viewKey(v) === other ? { ...v, instance: me.instance } : v));
  });
}

// ---- the arrangements ----

/** Why a name is not taken, or null. */
export function wallNameError(w: Walls, name: string, self: number | null = null): string | null {
  const n = name.trim();
  return n === '' ? 'a name is needed' : n.length > WALL_NAME_MAX ? `${WALL_NAME_MAX} letters at most` : w.walls.some((x, i) => i !== self && x.name === n) ? 'there is one of this name' : null;
}

export const newWall = (w: Walls, name: string): Walls => (wallNameError(w, name) ? w : { ...w, at: w.walls.length, walls: [...w.walls, { name: name.trim(), views: [] }] });

export const renameWall = (w: Walls, name: string): Walls => (wallNameError(w, name, w.at) ? w : { ...w, walls: w.walls.map((x, i) => (i === w.at ? { ...x, name: name.trim() } : x)) });

/** Removes the wall that shows; the last one is only emptied. */
export function dropWall(w: Walls): Walls {
  const walls = w.walls.filter((_, i) => i !== w.at);
  return walls.length ? { ...w, at: Math.max(0, w.at - 1), walls } : NO_WALLS;
}

export const showWall = (w: Walls, at: number): Walls => (w.walls[at] ? { ...w, at } : w);
