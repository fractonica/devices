// What a widget means, without its checks (widget-spec.ts): the page that draws one (packages/device-page) and the hub that
// keeps it agree here on which page is on, what is still to be answered, what an answer may be and whether it is right. It
// imports nothing: the page starts on old tablets, and a checker of descriptions is no use to it.

/** Answers are gone this long after a widget ended. */
export const WIDGET_KEEP_DAYS = 30;

/** What somebody types is at most this long. */
export const WORDS_MAX = 10_000;

/** The word a `choice` with `other` has for it, and what an `if` calls it. */
export const OTHER = 'Something else';

/** The clock's faces (design screen-s1 D4): `screen_show clock <face>`, and the part `clock`. The first is the usual one. */
export const CLOCK_FACES = ['instrument', 'reading', 'earth-phase'] as const;
export type ClockFace = (typeof CLOCK_FACES)[number];

/**
 * Every part, by the key it begins with. The order decides which key names a part that has two of them (`{ "point": …,
 * "image": … }` is a point): what asks comes first, `text` and `image` last. `true`: it asks, and its key is the answer's name.
 */
export const PART_ASKS = {
  choice: true,
  words: true,
  number: true,
  scale: true,
  switch: true,
  order: true,
  photo: true,
  film: true,
  audio: true,
  file: true,
  point: true,
  sketch: true,
  buttons: true,
  row: false,
  chart: false,
  table: false,
  steps: false,
  value: false,
  drawing: false,
  clock: false,
  title: false,
  video: false,
  sound: false,
  image: false,
  text: false,
} as const;
export type WidgetPartName = keyof typeof PART_ASKS;
export const PART_NAMES = Object.keys(PART_ASKS) as WidgetPartName[];

/** A checked part: its fields, as WIDGET_PARTS has them. */
export type WidgetPart = Record<string, unknown>;
export interface WidgetPage {
  title?: string;
  parts: WidgetPart[];
  /** Only when these answers were given: a name to the answer, or to any of several. */
  if?: Record<string, unknown>;
}
/** When a quiz says how it went: after each question, at the end, or only to who asked. */
export const QUIZ_SAYS = ['each', 'end', 'never'] as const;
export interface WidgetSpec {
  title?: string;
  /** Who asks, as it stands on the screen: "FROM CLAUDE". A claim, not a proof. */
  from?: string;
  pages?: WidgetPage[];
  html?: string;
  /** The word on the last button. */
  done?: string;
  /** Said when it was answered. */
  thanks?: string;
  quiz: (typeof QUIZ_SAYS)[number];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The name of the part these fields are; null when there is none. */
export function partName(p: unknown): WidgetPartName | null {
  return isObj(p) ? (PART_NAMES.find((n) => p[n] !== undefined) ?? null) : null;
}

/** The names of an option: what an answer calls it. */
export const optionName = (o: unknown): string => (typeof o === 'string' ? o : isObj(o) ? String(o.name) : '');

/** Every part of a page, those of its rows among them. */
export const partsOf = (p: WidgetPage): WidgetPart[] => p.parts.flatMap((x) => (Array.isArray(x.row) ? (x.row as WidgetPart[]) : [x]));
/** The parts that ask, by the names of their answers. */
export function asksOf(w: Pick<WidgetSpec, 'pages'>): Map<string, WidgetPart> {
  const out = new Map<string, WidgetPart>();
  for (const pg of w.pages ?? []) {
    for (const p of partsOf(pg)) {
      const n = partName(p)!;
      if (PART_ASKS[n]) {
        out.set(p[n] as string, p);
      }
    }
  }
  return out;
}

/** Whether it asks anything: one that does not is taken off with CLOSE. */
export const widgetAsks = (w: WidgetSpec): boolean => w.html !== undefined || asksOf(w).size > 0;
/** The names of the parts that can be judged. */
export const judgedOf = (w: Pick<WidgetSpec, 'pages'>): string[] => [...asksOf(w)].filter(([, p]) => p.right !== undefined).map(([id]) => id);

/** Whether a page is on, with the answers so far. */
export function pageOn(w: Pick<WidgetSpec, 'pages'>, pg: WidgetPage, answers: Readonly<Record<string, unknown>>): boolean {
  if (!pg.if) {
    return true;
  }
  const asks = asksOf(w);
  return Object.entries(pg.if).every(([id, want]) => {
    const got = [answers[id]].flat();
    const p = asks.get(id);
    const names = p && p.other === true ? (p.options as unknown[]).map(optionName) : null;
    return [want].flat().some((x) => got.includes(x) || (x === OTHER && names !== null && got.some((g) => typeof g === 'string' && !names.includes(g))));
  });
}

/** The answers that count: of pages that are on. A page that went off again keeps nothing. */
export function answersOn(w: Pick<WidgetSpec, 'pages'>, answers: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pg of w.pages ?? []) {
    if (!pageOn(w, pg, out)) {
      continue;
    }
    for (const p of partsOf(pg)) {
      const n = partName(p)!;
      const id = p[n] as string;
      if (PART_ASKS[n] && answers[id] !== undefined) {
        out[id] = answers[id];
      }
    }
  }
  return out;
}

/** What is still to be answered on the pages that are on: the names. */
export function missingOf(w: Pick<WidgetSpec, 'pages'>, answers: Readonly<Record<string, unknown>>): string[] {
  const on = answersOn(w, answers);
  return (w.pages ?? [])
    .filter((pg) => pageOn(w, pg, on))
    .flatMap(partsOf)
    .flatMap((p) => {
      const n = partName(p)!;
      const id = p[n] as string;
      return PART_ASKS[n] && !p.optional && on[id] === undefined ? [id] : [];
    });
}

/** A file somebody gave, by the hub's name for it. */
export interface WidgetFile {
  file: string;
  name: string;
  type: string;
  size: number;
}
/** The parts whose answer is made of files. */
export const FILE_PARTS: readonly WidgetPartName[] = ['photo', 'film', 'audio', 'file', 'sketch'];

/** Why `v` is no answer to this part; null when it is one. Files are checked by who keeps them. */
export function answerProblem(p: WidgetPart, v: unknown): string | null {
  const n = partName(p)!;
  const text = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= WORDS_MAX;
  switch (n) {
    case 'choice':
    case 'buttons': {
      const names = (p.options as unknown[]).map(optionName);
      const good = (x: unknown) => names.includes(x as string) || (p.other === true && text(x));
      if (p.many) {
        return Array.isArray(v) && v.length > 0 && v.length <= 60 && new Set(v).size === v.length && v.every(good) ? null : 'a list of the options';
      }
      return good(v) ? null : 'one of the options';
    }
    case 'words':
      return text(v) ? null : `a text of at most ${WORDS_MAX} characters`;
    case 'number':
    case 'scale': {
      const { min, max } = p as { min?: number; max?: number };
      return typeof v === 'number' && Number.isFinite(v) && (min === undefined || v >= min) && (max === undefined || v <= max) ? null : `a number${min !== undefined ? ` from ${min}` : ''}${max !== undefined ? ` to ${max}` : ''}`;
    }
    case 'switch':
      return typeof v === 'boolean' ? null : 'true or false';
    case 'order':
      return Array.isArray(v) && [...v].sort().join('\n') === [...(p.items as string[])].sort().join('\n') ? null : 'the items, each once';
    case 'point':
      return isObj(v) && [v.x, v.y].every((k) => typeof k === 'number' && k >= 0 && k <= 1) ? null : '{ x, y }, 0 to 1';
    default:
      return Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) && typeof x.file === 'string') && (p.many === true || v.length === 1) ? null : 'files that were sent first';
  }
}

const plain = (s: unknown): string => String(s).trim().replace(/\s+/g, ' ').toLocaleLowerCase();
/** Whether an answer is the right one; null for a part that has none. */
export function judge(p: WidgetPart, v: unknown): boolean | null {
  if (p.right === undefined) {
    return null;
  }
  switch (partName(p)) {
    case 'words':
      return [p.right].flat().some((r) => plain(r) === plain(v));
    case 'order':
      return JSON.stringify(v) === JSON.stringify(p.right);
    case 'choice':
      if (p.many) {
        return JSON.stringify([v].flat().sort()) === JSON.stringify([p.right].flat().sort());
      }
      return v === p.right;
    default:
      return v === p.right;
  }
}

/** How a widget stands. The last four are ends. */
export const WIDGET_STATES = ['waiting', 'shown', 'answered', 'declined', 'expired', 'ended'] as const;
export type WidgetState = (typeof WIDGET_STATES)[number];
export const widgetOver = (s: WidgetState): boolean => s !== 'waiting' && s !== 'shown';

/** What a page is told of a widget (spec 13 §13.14): never a right answer before its time. */
export interface WidgetPublic {
  widget: number;
  title?: string;
  from?: string;
  asks: boolean;
  /** Its files are paths of the client port that need no token; a part of a quiz says `judged`. */
  pages?: WidgetPage[];
  /** A page of one's own: its path. */
  html?: string;
  done?: string;
  thanks?: string;
  quiz: (typeof QUIZ_SAYS)[number];
  answers: Record<string, unknown>;
  /** The answers that were judged already: they stay as they are. */
  verdicts: Record<string, WidgetVerdict>;
}
export interface WidgetVerdict {
  right: boolean;
  /** The right answer and why, once this one is given. */
  answer?: unknown;
  because?: string;
}
