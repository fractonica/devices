// Widgets and one question (design screen-s1 D5): something to see and to answer on a screen that is a page.
//   fr widget show kitchen dinner.json --wait 600     a description put together from parts (or a page of your own, .html)
//   fr widget parts                                   the parts, each with an example;  fr widget parts choice
//   fr widget check dinner.json                       what is wrong with it, without a hub
//   fr ask kitchen "What shall we cook?" --options "Soup,Tacos" --other
//   fr ask kitchen "Show me the fridge" --photo       waits, then prints the answer alone (a file: its path)
// The rest (`fr widget wait|get|ls|end|rm`) are the ops as they are.

import { readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';

import { type Command, InvalidArgumentError } from 'commander';

import { checkWidget, type OpName, PART_ASKS, REGISTRY_HASH, type Result, WIDGET_FOR_MAX_S, WIDGET_PARTS, WIDGET_WAIT_MAX_S, widgetOver, type WidgetPartName, type WidgetState, type WidgetView } from '@fractonica/protocol';

import { hubCall, hubHealth } from './client.ts';
import type { CliKit } from './kit.ts';

/** The op whose command is written here: program.ts generates none for it. */
export const WIDGET_CLI_OPS: readonly OpName[] = ['widget_show'];

type Row = Record<string, unknown>;
const isObj = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Files of a description are named from its own folder; the op takes whole paths. */
export function wholePaths(v: unknown, dir: string): unknown {
  const whole = (x: unknown) => (typeof x === 'string' && !x.startsWith('entry:') && !isAbsolute(x) ? resolve(dir, x) : x);
  if (Array.isArray(v)) {
    return v.map((x) => wholePaths(x, dir));
  }
  if (!isObj(v)) {
    return v;
  }
  // A part that asks is named by its first word, so `video` and `image` are always files.
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'image' || k === 'video' || k === 'sound' ? whole(x) : k === 'right' || k === 'if' ? x : wholePaths(x, dir)]));
}

/** A description from a file (`-`: stdin): JSON, or an HTML page of one's own. */
export function readWidget(file: string, read: (path: string | 0) => string = (p) => readFileSync(p, 'utf8')): Row {
  const text = read(file === '-' ? 0 : resolve(file));
  if (/^\.html?$/i.test(extname(file)) || /^\s*<(!doctype|html)/i.test(text)) {
    const title = /<title>([^<]{1,200})<\/title>/i.exec(text)?.[1]?.trim();
    return { ...(title ? { title } : {}), html: text };
  }
  const v: unknown = JSON.parse(text);
  if (!isObj(v)) {
    throw new Error('a description is one JSON object: { "parts": [ … ] }');
  }
  return wholePaths(v, file === '-' ? process.cwd() : dirname(resolve(file))) as Row;
}

/** The parts as text: one line each, or one with its fields. */
export function partsText(name?: string): string {
  const all = Object.entries(WIDGET_PARTS);
  const one = name === undefined ? undefined : WIDGET_PARTS[name as WidgetPartName];
  if (one) {
    const fields = Object.entries(one.schema.shape as Record<string, { description?: string; isOptional(): boolean }>);
    const w = Math.max(...fields.map(([k]) => k.length));
    return [`${name}: ${one.says}`, ...fields.map(([k, f]) => `  ${k.padEnd(w)}  ${[f.isOptional() ? '' : 'needed', f.description ?? ''].filter(Boolean).join('; ')}`.trimEnd()), '', JSON.stringify(one.example)].join('\n');
  }
  const w = Math.max(...all.map(([k]) => k.length));
  const list = (asks: boolean) => all.filter(([k]) => PART_ASKS[k as WidgetPartName] === asks).map(([k, d]) => `  ${k.padEnd(w)}  ${d.says}\n  ${' '.repeat(w)}  ${JSON.stringify(d.example)}`);
  return [
    'A widget is { "title", "from", "parts": [ … ] }, or "pages": [ { "title", "parts", "if": { "cook": "Soup" } } ], or "html" (a page of your own).',
    'Also: "done" (the word on the last button), "thanks", "quiz": "each" | "end" | "never" for parts with "right".',
    '',
    'To ask (the first word names the answer):',
    ...list(true),
    '',
    'To show:',
    ...list(false),
  ].join('\n');
}

const secondsUpTo = (max: number) => (v: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max || v.trim() === '') {
    throw new InvalidArgumentError(`seconds, 0..${max}`);
  }
  return n;
};
const number = (v: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || v.trim() === '') {
    throw new InvalidArgumentError('a number');
  }
  return n;
};

export interface AskOptions {
  options?: string;
  many?: boolean;
  other?: boolean;
  number?: boolean;
  min?: number;
  max?: number;
  yesNo?: boolean;
  photo?: boolean;
  film?: boolean;
  voice?: boolean;
  file?: boolean;
  sketch?: boolean;
  image?: string;
  from?: string;
}

/** The one part a question is. */
export function askPart(question: string, o: AskOptions): Row {
  const kinds = (['number', 'yesNo', 'photo', 'film', 'voice', 'file', 'sketch'] as const).filter((k) => o[k]);
  if (kinds.length + (o.options !== undefined ? 1 : 0) > 1) {
    throw new Error('one kind of answer: --options, --yes-no, --number, --photo, --film, --voice, --file or --sketch');
  }
  if ((o.many || o.other) && o.options === undefined) {
    throw new Error('--many and --other go with --options');
  }
  const ask = { ask: question };
  if (o.options !== undefined) {
    const options = o.options.split(',').map((x) => x.trim()).filter(Boolean);
    // A few, one of them: large buttons, and one press is the answer.
    return options.length <= 4 && !o.many && !o.other ? { buttons: 'answer', ...ask, options } : { choice: 'answer', ...ask, options, ...(o.many ? { many: true } : {}), ...(o.other ? { other: true } : {}) };
  }
  switch (kinds[0]) {
    case 'yesNo':
      return { buttons: 'answer', ...ask, options: ['Yes', 'No'] };
    case 'number':
      return { number: 'answer', ...ask, ...(o.min !== undefined ? { min: o.min } : {}), ...(o.max !== undefined ? { max: o.max } : {}) };
    case 'photo':
    case 'film':
    case 'file':
    case 'sketch':
      return { [kinds[0]]: 'answer', ...ask };
    case 'voice':
      return { audio: 'answer', ...ask };
    default:
      return { words: 'answer', ...ask };
  }
}

/** The answer alone, as a script wants it: a line an item, a file's path. */
export function answerText(v: unknown): string {
  if (Array.isArray(v)) {
    return v.map(answerText).join('\n');
  }
  if (isObj(v)) {
    return typeof v.file === 'string' ? v.file : JSON.stringify(v);
  }
  return String(v);
}

const WORDS: Record<WidgetState, string> = {
  waiting: 'waits to be shown',
  shown: 'is on the screen',
  answered: 'was answered',
  declined: 'was put aside (NOT NOW)',
  expired: 'was not answered in time',
  ended: 'was taken off',
};

/** One widget for people: how it stands, then a line an answer. */
export function renderWidget(w: Row): string {
  const answers = isObj(w.answers) ? Object.entries(w.answers) : [];
  const quiz = isObj(w.quiz) ? w.quiz : null;
  const wrong = quiz && isObj(quiz.answers) ? quiz.answers : {};
  const said = Array.isArray(w.said) ? w.said : [];
  const width = Math.max(0, ...answers.map(([k]) => k.length));
  return [
    `${String(w.widget_id)}${w.title ? ` ${JSON.stringify(w.title)}` : ''} on ${String(w.alias)} ${WORDS[w.state as WidgetState] ?? String(w.state)}${w.why ? `: ${String(w.why)}` : ''}${w.unfinished ? ', half answered' : ''}`,
    ...answers.map(([k, v]) => `  ${k.padEnd(width)}  ${answerText(v).split('\n').join(`\n  ${' '.repeat(width)}  `)}${k in wrong ? (wrong[k] ? '  (right)' : '  (wrong)') : ''}`),
    ...(quiz ? [`  ${String(quiz.right)} of ${String(quiz.of)} right`] : []),
    ...said.map((s) => `  said ${JSON.stringify(s)}`),
    ...(w.entry ? [`  in the Feed as ${String(w.entry)}`] : []),
  ].join('\n');
}

export function renderWidgets(rows: readonly Row[]): string {
  return rows.length ? rows.map((w) => renderWidget(w)).join('\n') : 'no widgets';
}

export function addWidgetCommands(program: Command, widget: Command, kit: CliKit): void {
  widget.description('Something to see and to answer on a screen that is a browser or a phone: questions, forms, quizzes, charts');
  widget
    .command('show')
    .description('Show a widget (widget_show): a JSON description put together from parts (`fr widget parts`), or an HTML page of your own')
    .argument('<device>', 'the device: an alias, id:<12hex> or any selector that matches exactly one device')
    .argument('<file>', 'a .json description or an .html page; - reads stdin. Pictures in it are found from its folder')
    .option('--wait <seconds>', 'wait this long for the answer', secondsUpTo(WIDGET_WAIT_MAX_S))
    .option('--for <seconds>', 'then it is taken off, unanswered (default: it stays)', secondsUpTo(WIDGET_FOR_MAX_S))
    .option('--feed', 'once answered it becomes an entry of the Feed')
    .option('--instance <name>', "the fr.display instance (default: the device's only page)")
    .action((device: string, file: string, o: { wait?: number; for?: number; feed?: boolean; instance?: string }) => {
      let w: Row;
      try {
        w = readWidget(file);
      } catch (e) {
        return kit.fail('INVALID_ARGS', `${file}: ${(e as Error).message}`, 'widget_show');
      }
      return kit.run('widget_show', {
        device,
        widget: w,
        ...(o.wait !== undefined ? { wait_s: o.wait } : {}),
        ...(o.for !== undefined ? { for_s: o.for } : {}),
        ...(o.feed ? { feed: true } : {}),
        ...(o.instance !== undefined ? { instance: o.instance } : {}),
      });
    });
  widget
    .command('parts')
    .description('What a widget can be put together from, each part with an example')
    .argument('[part]', 'one part, with its fields')
    .action((part?: string) => {
      if (part !== undefined && !(part in WIDGET_PARTS)) {
        return kit.fail('NOT_FOUND', `no part ${part}: there is ${Object.keys(WIDGET_PARTS).join(', ')}`, 'widget_show');
      }
      return kit.exit(0, `${partsText(part)}\n`);
    });
  widget
    .command('check')
    .description('Say what is wrong with a description, without showing it')
    .argument('<file>', 'a .json description or an .html page; - reads stdin')
    .action((file: string) => {
      let r: ReturnType<typeof checkWidget>;
      try {
        r = checkWidget(readWidget(file));
      } catch (e) {
        return kit.fail('INVALID_ARGS', `${file}: ${(e as Error).message}`, 'widget_show');
      }
      return 'problems' in r ? kit.fail('INVALID_ARGS', r.problems.map((p) => `${p.at}: ${p.why}`).join('\n'), 'widget_show') : kit.exit(0, 'it is good\n');
    });
  program
    .command('ask')
    .description('Ask one thing on a screen and print the answer: words, one of --options, a number, a photo, a voice')
    .argument('<device>', 'the device: an alias, id:<12hex> or any selector that matches exactly one device')
    .argument('<question...>', 'the question')
    .option('--options <a,b,c>', 'one of these')
    .option('--many', 'several of them')
    .option('--other', 'or something else, typed')
    .option('--yes-no', 'yes or no')
    .option('--number', 'a number')
    .option('--min <n>', '--number: at least', number)
    .option('--max <n>', '--number: at most', number)
    .option('--photo', 'a photo')
    .option('--film', 'a film')
    .option('--voice', 'a recording of a voice')
    .option('--file', 'a file of the device')
    .option('--sketch', 'a drawing')
    .option('--image <file>', 'a picture above the question')
    .option('--from <name>', 'who asks, as it stands on the screen')
    .option('--for <seconds>', 'give up after this long (default: until somebody answers)', secondsUpTo(WIDGET_FOR_MAX_S))
    .option('--instance <name>', "the fr.display instance (default: the device's only page)")
    .action(async (device: string, words: string[], o: AskOptions & { for?: number; instance?: string }) => {
      let parts: Row[];
      try {
        parts = [...(o.image !== undefined ? [{ image: o.image.startsWith('entry:') ? o.image : resolve(o.image) }] : []), askPart(words.join(' '), o)];
      } catch (e) {
        return kit.fail('INVALID_ARGS', (e as Error).message, 'widget_show');
      }
      return ask(kit, { device, widget: { ...(o.from !== undefined ? { from: o.from } : {}), parts }, ...(o.for !== undefined ? { for_s: o.for } : {}), ...(o.instance !== undefined ? { instance: o.instance } : {}) });
    });
}

/** Shows it, waits until it is over and prints the answer alone; Ctrl-C takes it off the screen. */
async function ask(kit: CliKit, input: Row): Promise<never> {
  const health = await hubHealth();
  if (!health) {
    return kit.fail('HUB_UNREACHABLE', 'the hub is not running', 'widget_show', [{ cli: 'fr hub start' }]);
  }
  if (health.registry_hash !== REGISTRY_HASH) {
    return kit.fail('HUB_VERSION_MISMATCH', `hub registry ${health.registry_hash} != CLI ${REGISTRY_HASH}`, 'widget_show', [{ cli: 'fr hub restart' }]);
  }
  // Ctrl+C takes the question off the screen, also while it is on its way there.
  let id: string | null = null;
  let left = false;
  const off = (widget: string) => void hubCall('widget_end', { widget_id: widget }, 10_000).finally(() => process.exit(130));
  const onSigint = () => {
    left = true;
    if (id !== null) {
      off(id);
    }
  };
  process.on('SIGINT', onSigint);
  let r: Result = await hubCall('widget_show', input, 45_000);
  if (!r.ok) {
    return left ? kit.exit(130) : kit.emit(r, 'widget_show');
  }
  id = (r.data as WidgetView).widget_id;
  if (left) {
    off(id);
  }
  let told = '';
  for (;;) {
    const w = r.data as WidgetView;
    if (widgetOver(w.state)) {
      process.off('SIGINT', onSigint);
      if (left) {
        return kit.exit(130);
      }
      if (kit.json()) {
        return kit.emit(r, 'widget_wait');
      }
      return w.state === 'answered' ? kit.exit(0, `${answerText(w.answers?.answer ?? '')}\n`) : kit.exit(1, '', `${renderWidget(w as Row)}\n`);
    }
    const now = `${w.alias}: ${WORDS[w.state]}${w.why ? `: ${w.why}` : ''}`;
    if (now !== told && process.stderr.isTTY && !kit.json()) {
      process.stderr.write(`${now}\n`);
      told = now;
    }
    r = await hubCall('widget_wait', { widget_id: id, wait_s: 30 }, 60_000);
    if (!r.ok) {
      return kit.emit(r, 'widget_wait');
    }
  }
}
