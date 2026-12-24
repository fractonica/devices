// Widgets (design screen-s1 D5, ask-a1 D1-D6): what a screen that is a page shows and asks, put together from a box of
// parts, so nobody writes code for it. This file is the box: each part's fields, what is wrong with a description (with the
// place it is wrong at). The hub (packages/hub/src/widgets) checks with it, `fr widget parts` prints it. What a widget
// means once it is checked (which page is on, what an answer may be, how a quiz is judged) is widget.ts, which the page
// (packages/device-page/src/widget) has too.
//
// A part is named by the key it begins with. One that asks has its answer's name there, one that shows has what it shows:
//   { "choice": "cook", "ask": "What shall we cook?", "options": ["Soup", "Tacos"] }        { "text": "Dinner is at **7**." }

import { z } from 'zod';

import { CLOCK_FACES, optionName, OTHER, PART_ASKS, PART_NAMES, partName, partsOf, QUIZ_SAYS, type WidgetPage, type WidgetPart, type WidgetPartName, type WidgetSpec } from './widget.ts';

export const WIDGET_PARTS_MAX = 40;
export const WIDGET_PAGES_MAX = 40;
/** A page of one's own. */
export const WIDGET_HTML_MAX = 900_000;
export const CHART_SERIES_MAX = 4;
export const CHART_POINTS_MAX = 500;

const line = (max: number) => z.string().min(1).max(max);
const name = z.string().regex(/^[a-z][A-Za-z0-9_]{0,31}$/, 'a name like cook or fridge_photo: a letter, then letters, digits and _');
const num = z.number().finite();
/** A file: an absolute path of the hub's machine, or a Feed entry. */
const file = z.string().min(1).max(1000).describe('an absolute path, or entry:<record id>');

/** What every part that asks has. */
const ASKS = {
  ask: line(500).optional().describe('the question'),
  optional: z.boolean().optional().describe('it may be left out (else the widget cannot be finished without it)'),
};
/** A part whose answer can be right or wrong. */
const JUDGED = { because: line(1000).optional().describe('a quiz: said with the verdict') };

const option = z.union([line(200), z.strictObject({ name: line(200), image: file.optional(), text: line(300).optional() })]);
const options = (min: number) => z.array(option).min(min, `at least ${min}`).max(60);

const series = z.strictObject({
  name: line(60),
  values: z.array(num.nullable()).min(1).max(CHART_POINTS_MAX).optional(),
  points: z.array(z.tuple([num, num])).min(1).max(CHART_POINTS_MAX).optional().describe('dots: [across, up]'),
});

type Shape = z.ZodObject;
interface PartDef {
  schema: Shape;
  /** One line for people and agents. */
  says: string;
  example: Record<string, unknown>;
}
const def = (says: string, shape: z.ZodRawShape, example: Record<string, unknown>): PartDef => ({ says, schema: z.strictObject(shape), example });

/** The box. Which of them ask, and which key names a part that has two of them, is PART_ASKS (widget.ts). */
export const WIDGET_PARTS = {
  choice: def(
    'one of a list, or several; the answer is the name, or a list of names with `many`',
    { choice: name, ...ASKS, options: options(2), many: z.boolean().optional().describe('several may be picked'), other: z.boolean().optional().describe(`"${OTHER}": typed`), right: z.union([line(200), z.array(line(200)).min(1)]).optional().describe('a quiz: the right one, or the right ones of `many`'), ...JUDGED },
    { choice: 'cook', ask: 'What shall we cook tonight?', options: ['Mushroom risotto', 'Lentil soup', 'Fish tacos'], many: true, other: true },
  ),
  words: def(
    'a line, or a longer text with `lines`',
    { words: name, ...ASKS, lines: z.number().int().min(1).max(20).optional(), hint: line(200).optional(), right: z.union([line(200), z.array(line(200)).min(1)]).optional().describe('a quiz: the right words, or any of several; capitals and spaces do not count'), ...JUDGED },
    { words: 'note', ask: 'Anything else?', lines: 4, optional: true },
  ),
  number: def(
    'a number, with − and +',
    { number: name, ...ASKS, min: num.optional(), max: num.optional(), step: num.positive().optional(), start: num.optional(), unit: line(20).optional(), right: num.optional(), ...JUDGED },
    { number: 'guests', ask: 'How many of us?', min: 1, max: 12, start: 2 },
  ),
  scale: def(
    'a place between two ends: buttons up to ten steps, else a slider',
    { scale: name, ...ASKS, min: num.default(1), max: num.default(5), step: num.positive().optional(), start: num.optional(), low: line(40).optional().describe('what the lower end means'), high: line(40).optional() },
    { scale: 'tired', ask: 'How tired are you?', min: 1, max: 5, low: 'Not at all', high: 'Very' },
  ),
  switch: def('on or off; the answer is true or false', { switch: name, ...ASKS, start: z.boolean().optional() }, { switch: 'wake', ask: 'Wake me tomorrow', start: true }),
  order: def('a list put in order; the answer is the list', { order: name, ...ASKS, items: z.array(line(200)).min(2, 'at least 2').max(20), right: z.array(line(200)).min(2).optional(), ...JUDGED }, { order: 'first', ask: 'What first?', items: ['Dishes', 'Laundry', 'Shopping'] }),
  photo: def('a photo, taken now or picked; several with `many`', { photo: name, ...ASKS, many: z.boolean().optional() }, { photo: 'fridge', ask: 'Show me the fridge', optional: true }),
  video: def(
    'a film (to ask for one: film)',
    { video: file, caption: line(300).optional() },
    { video: '/Users/me/walk.mp4', caption: 'Our walk' },
  ),
  film: def('a film, taken now or picked', { film: name, ...ASKS }, { film: 'jump', ask: 'Film the jump' }),
  audio: def('a recording of a voice', { audio: name, ...ASKS }, { audio: 'story', ask: 'Tell it in your words' }),
  file: def('any file of the device; several with `many`', { file: name, ...ASKS, many: z.boolean().optional() }, { file: 'invoice', ask: 'The invoice, please' }),
  point: def('a place tapped on a picture; the answer is { x, y }, 0 to 1 from the upper left', { point: name, ...ASKS, image: file }, { point: 'leak', ask: 'Where does it leak?', image: '/Users/me/sink.jpg' }),
  sketch: def('something drawn with a finger, on an empty sheet or over a picture; the answer is a picture', { sketch: name, ...ASKS, image: file.optional() }, { sketch: 'plan', ask: 'Draw where the shelf goes' }),
  buttons: def(
    'large buttons: one press answers and goes on, or finishes',
    { buttons: name, ...ASKS, options: options(1), right: line(200).optional(), ...JUDGED },
    { buttons: 'water', ask: 'Water the plants?', options: ['Yes', 'No'] },
  ),
  row: def('parts side by side where there is room', { row: z.array(z.unknown()).min(2, 'at least 2').max(4) }, { row: [{ value: '21.4', unit: '°C', means: 'kitchen' }, { value: '58', unit: '%', means: 'humidity' }] }),
  chart: def(
    '`lines`, `columns`, `bars`, `dots`, or `parts` of a whole; up to 4 series',
    {
      chart: z.enum(['lines', 'columns', 'bars', 'dots', 'parts']),
      name: line(200).optional(),
      across: z.array(z.union([z.string().max(60), num])).max(CHART_POINTS_MAX).optional().describe('the words or numbers under the values (parts: their names)'),
      series: z.array(series).min(1).max(CHART_SERIES_MAX, `at most ${CHART_SERIES_MAX}: more cannot be told apart`).optional(),
      values: z.array(num.nullable()).min(1).max(CHART_POINTS_MAX).optional().describe('instead of series, for one'),
      unit: line(20).optional(),
      min: num.optional(),
      max: num.optional(),
      caption: line(300).optional(),
    },
    { chart: 'lines', name: 'Kitchen', across: ['Mon', 'Tue', 'Wed', 'Thu'], values: [20.1, 20.8, 21.4, 21.1], unit: '°C' },
  ),
  table: def(
    'rows of words and numbers',
    { table: z.array(z.array(z.union([z.string().max(300), num, z.null()])).min(1).max(8)).min(1).max(200), head: z.array(z.string().max(60)).max(8).optional(), caption: line(300).optional() },
    { table: [['Soup', 12], ['Tacos', 7]], head: ['Dish', 'Votes'] },
  ),
  steps: def('a numbered list of things to do', { steps: z.array(line(500)).min(1).max(40) }, { steps: ['Turn the water off', 'Unscrew the trap', 'Clean it'] }),
  value: def('one large figure', { value: z.union([line(40), num]), unit: line(20).optional(), means: line(200).optional() }, { value: '21.4', unit: '°C', means: 'in the kitchen' }),
  drawing: def('an SVG: a diagram, a map, an infographic', { drawing: z.string().min(1).max(400_000).regex(/<svg[\s>]/i, 'an <svg …> element'), caption: line(300).optional() }, { drawing: '<svg viewBox="0 0 100 40"><circle cx="20" cy="20" r="12" fill="currentColor"/></svg>' }),
  clock: def(`the Fractonica clock: ${CLOCK_FACES.join(', ')}`, { clock: z.enum(CLOCK_FACES) }, { clock: 'instrument' }),
  title: def('a heading', { title: line(200) }, { title: 'Dinner' }),
  sound: def('a sound, with a button', { sound: file, caption: line(300).optional() }, { sound: '/Users/me/bell.mp3' }),
  image: def('a picture', { image: file, caption: line(300).optional() }, { image: '/Users/me/fridge.jpg', caption: 'This morning' }),
  text: def('a paragraph; **bold**, *slanted*, [links](https://…), lines that begin with - are a list', { text: line(5000) }, { text: 'Dinner is at **7**. Bring:\n- bread\n- wine' }),
} as const satisfies Record<WidgetPartName, PartDef>;

const ifs = z.record(name, z.union([z.string(), num, z.boolean(), z.array(z.union([z.string(), num])).min(1)]));
const page = z.strictObject({ title: line(200).optional(), parts: z.array(z.unknown()).min(1, 'at least 1').max(WIDGET_PARTS_MAX), if: ifs.optional() });
const spec = z.strictObject({
  title: line(200).optional(),
  from: line(40).optional(),
  parts: z.array(z.unknown()).min(1, 'at least 1').max(WIDGET_PARTS_MAX).optional(),
  pages: z.array(page).min(1, 'at least 1').max(WIDGET_PAGES_MAX).optional(),
  html: z.string().min(1).max(WIDGET_HTML_MAX).optional(),
  done: line(40).optional(),
  thanks: line(300).optional(),
  quiz: z.enum(QUIZ_SAYS).optional(),
});

/** What is wrong with a description, and where: `pages[0].parts[2].options`. */
export interface WidgetProblem {
  at: string;
  why: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const place = (base: string, path: readonly PropertyKey[]): string => path.reduce<string>((a, k) => (typeof k === 'number' ? `${a}[${k}]` : a ? `${a}.${String(k)}` : String(k)), base);

function problems(base: string, e: z.ZodError): WidgetProblem[] {
  return e.issues.flatMap((i): WidgetProblem[] => {
    if (i.code === 'unrecognized_keys') {
      return i.keys.map((k) => ({ at: place(base, i.path), why: `has no field ${JSON.stringify(k)}` }));
    }
    if (i.code === 'invalid_union') {
      const some = i.errors.flat().filter((x) => x.path.length || x.code !== 'invalid_type');
      return [{ at: place(base, some[0] ? [...i.path, ...some[0].path] : i.path), why: some[0]?.message ?? i.message }];
    }
    return [{ at: place(base, i.path), why: i.message }];
  });
}

function checkPart(at: string, v: unknown, wrong: WidgetProblem[], inRow = false): WidgetPart | null {
  if (!isObj(v)) {
    wrong.push({ at, why: 'a part is an object that begins with its name, like { "text": "Hello" }' });
    return null;
  }
  const n = partName(v);
  if (n === null) {
    const key = Object.keys(v)[0];
    wrong.push({ at, why: `${key === undefined ? 'empty' : `${JSON.stringify(key)} is no part`}: there is ${PART_NAMES.join(', ')}` });
    return null;
  }
  const r = WIDGET_PARTS[n].schema.safeParse(v);
  if (!r.success) {
    wrong.push(...problems(at, r.error).map((p) => ({ ...p, why: `${p.why} (${n}, like ${JSON.stringify(WIDGET_PARTS[n].example)})` })));
    return null;
  }
  const p = r.data as WidgetPart;
  const say = (field: string, why: string) => wrong.push({ at: `${at}.${field}`, why });
  if (n === 'row') {
    if (inRow) {
      say('row', 'a row stands in no row');
      return null;
    }
    return { row: (p.row as unknown[]).map((x, i) => checkPart(`${at}.row[${i}]`, x, wrong, true)).filter((x): x is WidgetPart => x !== null) };
  }
  if (n === 'choice' || n === 'buttons') {
    const names = (p.options as unknown[]).map(optionName);
    if (new Set(names).size !== names.length) {
      say('options', 'two of them have one name');
    }
    const right = p.right === undefined ? [] : [p.right].flat();
    const no = right.find((x) => !names.includes(x as string));
    if (no !== undefined) {
      say('right', `${JSON.stringify(no)} is not among the options`);
    }
    if (n === 'choice' && Array.isArray(p.right) && !p.many) {
      say('right', 'several right ones go with "many": true');
    }
  }
  if (n === 'order' && p.right !== undefined && [...(p.right as string[])].sort().join('\n') !== [...(p.items as string[])].sort().join('\n')) {
    say('right', 'has to be the items, in their right order');
  }
  if (n === 'number' || n === 'scale') {
    const { min, max, start, step } = p as { min?: number; max?: number; start?: number; step?: number };
    if (min !== undefined && max !== undefined && min >= max) {
      say('max', 'has to be more than min');
    } else if (start !== undefined && ((min !== undefined && start < min) || (max !== undefined && start > max))) {
      say('start', 'lies outside min and max');
    } else if (step !== undefined && min !== undefined && max !== undefined && step > max - min) {
      say('step', 'is larger than the whole');
    }
  }
  if (n === 'chart') {
    checkChart(p, say);
  }
  if (n === 'table' && p.head !== undefined && (p.table as unknown[][]).some((r) => r.length !== (p.head as unknown[]).length)) {
    say('table', 'every row has as many cells as head');
  }
  return p;
}

function checkChart(p: WidgetPart, say: (field: string, why: string) => void): void {
  const all = p.series as { name: string; values?: (number | null)[]; points?: [number, number][] }[] | undefined;
  const across = p.across as unknown[] | undefined;
  if ((all === undefined) === (p.values === undefined)) {
    say('series', 'one of series and values');
    return;
  }
  const rows = all ?? [{ name: String(p.name ?? ''), values: p.values as (number | null)[] }];
  if (p.chart === 'dots') {
    if (rows.some((s) => !s.points)) {
      say('series', 'dots have points: [[across, up], …]');
    }
    return;
  }
  const lengths = new Set(rows.map((s) => s.values?.length ?? -1));
  if (lengths.has(-1)) {
    say('series', `${String(p.chart)} have values, not points`);
  } else if (lengths.size > 1) {
    say('series', 'every series has as many values as the others');
  } else if (across && !lengths.has(across.length)) {
    say('across', `has ${across.length} for ${[...lengths][0]} values`);
  } else if (p.chart === 'parts') {
    const v = rows[0]!.values!;
    if (rows.length > 1) {
      say('series', 'parts of a whole are one series');
    } else if (!across) {
      say('across', 'the names of the parts');
    } else if (v.length < 2 || v.length > 6) {
      say(all ? 'series' : 'values', 'between 2 and 6 parts: put the small ones together');
    } else if (v.some((x) => x === null || x < 0)) {
      say(all ? 'series' : 'values', 'a part is a number, 0 or more');
    }
  }
}

/** A description as a widget, or everything that is wrong with it. */
export function checkWidget(v: unknown): { widget: WidgetSpec } | { problems: WidgetProblem[] } {
  const r = spec.safeParse(v);
  if (!r.success) {
    return { problems: problems('', r.error).map((p) => ({ at: p.at || 'the widget', why: p.why })) };
  }
  const { parts, pages, html, quiz, ...rest } = r.data;
  const wrong: WidgetProblem[] = [];
  if ([parts, pages, html].filter((x) => x !== undefined).length !== 1) {
    return { problems: [{ at: 'the widget', why: 'has one of parts (a list of parts), pages (each with parts) and html (a page of your own)' }] };
  }
  if (html !== undefined) {
    if (quiz !== undefined) {
      wrong.push({ at: 'quiz', why: 'is for parts: a page of your own judges itself' });
    }
    return wrong.length ? { problems: wrong } : { widget: { ...rest, html, quiz: 'each' } };
  }
  const list = (pages ?? [{ parts: parts! }]).map((pg, i): WidgetPage => {
    const at = pages ? `pages[${i}].parts` : 'parts';
    return { ...(pg.title ? { title: pg.title } : {}), parts: (pg.parts as unknown[]).map((p, k) => checkPart(`${at}[${k}]`, p, wrong)).filter((p): p is WidgetPart => p !== null), ...('if' in pg && pg.if ? { if: pg.if } : {}) };
  });
  if (wrong.length) {
    return { problems: wrong };
  }
  const seen = new Set<string>();
  list.forEach((pg, i) => {
    const at = pages ? `pages[${i}]` : 'parts';
    for (const k of Object.keys(pg.if ?? {})) {
      if (!seen.has(k)) {
        wrong.push({ at: `${at}.if`, why: `${JSON.stringify(k)} is asked on no page before this one` });
      }
    }
    for (const p of partsOf(pg)) {
      const n = partName(p)!;
      if (PART_ASKS[n]) {
        const id = p[n] as string;
        if (seen.has(id)) {
          wrong.push({ at, why: `two parts are named ${JSON.stringify(id)}: each answer has a name of its own` });
        }
        seen.add(id);
      }
    }
  });
  return wrong.length ? { problems: wrong } : { widget: { ...rest, pages: list, quiz: quiz ?? 'each' } };
}

