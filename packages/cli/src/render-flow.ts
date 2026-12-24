// Human rendering of `fr capture …`, `fr trigger …` and `fr flow …` (design flow-f1): lists as tables, a flow as the
// words of its blocks, a run as what each block did, and what a flow can be made of. `--json` prints the Result as it is.

import { aligned, isNum, type Row, rows, utc } from './render-records.ts';

const when = (iso: unknown): string => (typeof iso === 'string' ? utc(Date.parse(iso) / 1000) : '-');
const list = (v: unknown): string => (Array.isArray(v) && v.length ? v.join(', ') : '-');
const indent = (lines: string[]): string[] => lines.map((l) => `  ${l}`);
const problems = (views: Row[], name: (v: Row) => unknown): string[] => views.filter((v) => v.problem).map((v) => `! ${String(name(v))}: ${String(v.problem)}`);

function captures(views: Row[]): string {
  if (!views.length) {
    return 'no captures yet: fr capture set <device> <name> --take photo';
  }
  return [
    ...aligned(['CAPTURE', 'ENTRIES', 'USED BY', 'TAKES'], views.map((c) => [String(c.capture), String(c.entries), list(c.flows), String(c.words)])),
    ...problems(views, (c) => c.capture),
  ].join('\n');
}

const triggerState = (t: Row): string => (t.spent ? 'spent' : t.on ? 'on' : 'off');

function triggers(views: Row[]): string {
  if (!views.length) {
    return 'no named triggers yet: fr trigger set <name> --schedule Helion';
  }
  return [
    ...aligned(['TRIGGER', '', 'FIRED', 'LAST (UTC)', 'NEXT (UTC)', 'USED BY', 'FIRES'], views.map((t) => [String(t.name), triggerState(t), String(t.fired), when(t.last), when(t.next), list(t.flows), String(t.words)])),
    ...problems(views, (t) => t.name),
  ].join('\n');
}

/** "done", "failed (shot: cam is offline)", "running". */
const runWords = (r: Row): string => `${String(r.state)}${r.error ? ` (${String(r.error)})` : ''}`;

function flow(f: Row): string {
  const last = f.last as Row | null;
  const facts = [
    f.on ? 'on' : 'off',
    f.next ? `next ${when(f.next)}` : '',
    `${String(f.runs)} run${f.runs === 1 ? '' : 's'}`,
    f.skipped ? `${String(f.skipped)} skipped` : '',
    last ? `last ${when(last.started)} ${runWords(last)}` : '',
    f.busy !== 'skip' ? `when busy: ${String(f.busy)}` : '',
    f.min_gap_s ? `at least ${String(f.min_gap_s)} s apart` : '',
  ];
  const blocks = f.blocks as Record<string, unknown> | undefined;
  return [
    `${String(f.name)}  ${facts.filter(Boolean).join(', ')}`,
    ...(f.note ? [`  ${String(f.note)}`] : []),
    ...(f.problem ? [`  ! ${String(f.problem)}`] : []),
    ...indent((f.words as string[]) ?? []),
    // As flow_set takes them, one to a line, so a flow can be copied and changed.
    ...(blocks ? ['', `  '{${Object.entries(blocks).map(([name, b], i) => `${i ? '    ' : ''}${JSON.stringify(name)}: ${JSON.stringify(b)}`).join(',\n')}}'`] : []),
  ].join('\n');
}

const flows = (views: Row[]): string => (views.length ? views.map(flow).join('\n\n') : 'no flows yet: fr flow blocks <device> says what one can be made of');

function run(r: Row): string {
  const took = typeof r.started === 'string' && typeof r.ended === 'string' ? `, ${((Date.parse(r.ended) - Date.parse(r.started)) / 1000).toFixed(1)} s` : '';
  const by = r.by === 'itself' ? '' : r.by === 'call' ? ', called' : ', set off by a flow';
  const steps = rows(r.blocks).map((b) => [String(b.block), String(b.out ?? 'running'), isNum(b.ms) && b.ms >= 100 ? `${(b.ms / 1000).toFixed(1)} s` : '', String(b.error ?? (b.values as Row | undefined)?.says ?? '')]);
  const w = [0, 1, 2].map((i) => Math.max(0, ...steps.map((s) => s[i].length)));
  return [
    `${when(r.started)}  ${String(r.flow)}  ${runWords(r)}${took}${by}  ${String(r.run)}`,
    ...indent(steps.map((s) => s.map((x, i) => (i < 3 ? x.padEnd(w[i]) : x)).join('  ').trimEnd())),
    ...(r.entries as string[]).map((e) => `  entry ${e}`),
  ].join('\n');
}

function test(t: Row): string {
  const cells = rows(t.blocks).map((b) => [b.reached ? String(b.out) : '·', String(b.block), `${String(b.says)}${b.problem ? `  ! ${String(b.problem)}` : ''}`]);
  return [...aligned(['WOULD', 'BLOCK', ''], cells), t.ok ? 'nothing was done; it would work now' : 'nothing was done; something in it would fail now'].join('\n');
}

const fieldWords = (fields: unknown): string => {
  const words = rows(fields).map((f) => `${String(f.name)}${f.optional ? '?' : ''}`);
  return words.length ? ` {${words.join(', ')}}` : '';
};

function blocks(b: Row): string {
  const clock = b.schedule as { periods: string[]; moments: string[] };
  const section = (title: string, lines: string[]) => (lines.length ? [`  ${title}`, ...lines.map((l) => `    ${l}`)] : []);
  const boards = rows(b.devices).flatMap((d) => [
    `${String(d.alias)}${d.online ? '' : ' (offline)'}`,
    ...section('events', rows(d.events).map((e) => `${String(e.event)}${fieldWords(e.fields)}`)),
    ...section('values', rows(d.values).map((v) => `${String(v.value)}${v.unit ? ` in ${String(v.unit)}` : ''}${v.measures ? ` (${String(v.measures)})` : ''}${v.now !== undefined ? `, now ${String(v.now)}` : ''}`)),
    ...section('captures', rows(d.captures).map((c) => `${String(c.take)}${c.from ? ` from ${String(c.from)}` : ''}`)),
    ...section('commands', rows(d.commands).map((c) => `${String(c.command)}${fieldWords(c.args)}`)),
    '',
  ]);
  return [
    ...boards,
    `clock     ${clock.periods.join(', ')}; at ${clock.moments.join(', ')}`,
    `triggers  ${list(b.triggers)}`,
    `captures  ${list(b.named_captures)}`,
    ...rows(b.examples).flatMap((e, i) => [...(i ? [] : ['', 'examples']), `  fr flow set ${String(e.name)} '${JSON.stringify(e.blocks)}'`]),
  ].join('\n');
}

const RENDER: Readonly<Record<string, (r: Row) => string>> = {
  capture_set: (r) => captures([r]),
  capture_list: (r) => captures(rows(r.captures)),
  trigger_set: (r) => triggers([r]),
  trigger_list: (r) => triggers(rows(r.triggers)),
  trigger_fire: (r) => `${String(r.trigger)} fired: ${(r.runs as string[]).length ? `runs ${list(r.runs)}` : 'no flow begins with it'}${(r.skipped as string[]).length ? `; busy, so skipped: ${list(r.skipped)}` : ''}`,
  flow_set: flow,
  flow_list: (r) => flows(rows(r.flows)),
  flow_run: run,
  flow_runs: (r) => (rows(r.runs).length ? rows(r.runs).map(run).join('\n\n') : 'no runs yet'),
  flow_test: test,
  flow_blocks: blocks,
};

export const flowRenderer = (op: string): ((r: Row) => string) | null => RENDER[op] ?? null;
