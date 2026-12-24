// Widgets (design screen-s1 D5; what one may hold is protocol widget-spec.ts): something to see and to answer on a screen
// that is a page. The hub keeps each as a folder, so a question outlives a restart, a reloaded page and the agent that
// asked it:
//   FR_HOME/widgets/<id>/widget.json   how it stands, what was asked, what was answered
//   FR_HOME/widgets/<id>/show-<n>.<x>  a file it shows (a copy), or its page
//   FR_HOME/widgets/<id>/<name>        a file somebody gave
//
// One widget is on a screen at a time; the next waits. One for a device that is away, or whose screen is switched off,
// waits as well and is sent when it is back. The page is sent a number (fr.display `show {widget, show_id}`) and asks for
// the rest over the client port (spec 13 §13.14).
//
// What people answer goes to who asked and nowhere else: no event, log line or job holds a word of it.

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { paths } from '@fractonica/host';
import {
  answerProblem,
  answersOn,
  asksOf,
  checkWidget,
  FILE_PARTS,
  FrError,
  judge,
  judgedOf,
  missingOf,
  partName,
  partsOf,
  WIDGET_KEEP_DAYS,
  widgetAsks,
  type WidgetFile,
  widgetOver,
  type WidgetPart,
  type WidgetPublic,
  type WidgetSpec,
  type WidgetState,
  type WidgetVerdict,
  type WidgetView,
} from '@fractonica/protocol';

import type { Device, HubContext } from '../context.ts';
import { bad as badRequest, conflict, notFound, tooLarge } from '../records/util.ts';
import { fileType } from '../screens/index.ts';
import { sendShow } from '../screens/send.ts';
import { nowUs } from '../ring.ts';
import { widgetEntry } from './entry.ts';
import { type ShownFile, takeFiles } from './files.ts';
import { withBridge } from './page.ts';

const DAY_S = 86_400;
/** A file somebody gives, and how many of them one widget takes. */
export const GIVEN_MAX = 2 * 1024 ** 3;
const GIVEN_COUNT = 200;
/** What a page of one's own said on the way: the last of them are kept. */
const SAID_KEEP = 1000;
export const SAID_MAX = 64 * 1024;
const ID = /^w_[0-9a-f]{8}$/;
const TIMER_MAX = 2 ** 31 - 1;

export interface Kept {
  widget_id: string;
  /** Its number on the wire and on the client port. */
  n: number;
  /** Names its files without a token. */
  ticket: string;
  device: string;
  alias: string;
  instance: string;
  spec: WidgetSpec;
  /** What its parts name, as copies here: by what the description said. */
  shows: Record<string, ShownFile>;
  state: WidgetState;
  why?: string;
  created: number;
  shown?: number;
  ended?: number;
  until?: number;
  feed?: boolean;
  answers: Record<string, unknown>;
  verdicts: Record<string, WidgetVerdict>;
  given: WidgetFile[];
  said: unknown[];
  /** How many were said in all. */
  said_count?: number;
  entry?: string;
}

const seconds = (): number => Math.round(nowUs() / 1000) / 1000;
const gone = (id: string): FrError => new FrError('NOT_FOUND', `no widget ${id}: they are kept ${WIDGET_KEEP_DAYS} days after they ended`);

export class Widgets {
  /** `change` (id) whenever one stands differently. */
  readonly events = new EventEmitter().setMaxListeners(0);
  readonly #hub: HubContext;
  #all = new Map<string, Kept>();
  #sending = new Set<string>();
  /** Asked again while it was being sent. */
  #again = new Set<string>();
  #timer: NodeJS.Timeout | null = null;
  #off: (() => void) | null = null;

  constructor(hub: HubContext) {
    this.#hub = hub;
    let ids: string[] = [];
    try {
      ids = readdirSync(paths.widgets()).filter((f) => ID.test(f));
    } catch {
      // none yet
    }
    for (const id of ids) {
      try {
        const w = JSON.parse(readFileSync(join(this.dir(id), 'widget.json'), 'utf8')) as Kept;
        if (w.widget_id === id) {
          this.#all.set(id, w);
          continue;
        }
      } catch {
        // half written: it never was one
      }
      rmSync(this.dir(id), { recursive: true, force: true });
    }
  }

  /** Follows the fleet: a screen that is there again gets what waits for it. */
  start(): void {
    this.#off ??= this.#hub.events.subscribe((e) => {
      if (!e.device || !this.#open(e.device).length) {
        return;
      }
      if (e.type === 'device.online') {
        // A page that was opened anew forgot its widget: it is sent again (the page knows one it has).
        for (const w of this.#open(e.device)) {
          this.#send(w.device, w.instance, true);
        }
      } else if (e.type.endsWith('.access')) {
        this.#send(e.device, e.type.slice(0, -'.access'.length), true);
      }
    });
    this.#sweep();
    for (const w of this.#all.values()) {
      if (!widgetOver(w.state)) {
        this.#send(w.device, w.instance, true);
      }
    }
  }

  stop(): void {
    this.#off?.();
    this.#off = null;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }

  dir(id: string): string {
    if (!ID.test(id)) {
      throw new FrError('INVALID_ARGS', `${JSON.stringify(id)} is no widget id`);
    }
    return join(paths.widgets(), id);
  }

  has(id: string): boolean {
    return this.#all.has(id);
  }

  need(id: string): Kept {
    const w = this.#all.get(id);
    if (!w) {
      throw gone(id);
    }
    return w;
  }

  list(): Kept[] {
    return [...this.#all.values()].sort((a, b) => b.created - a.created);
  }

  /** The ones of a device that are not over, in the order they were asked. */
  #open(device: string): Kept[] {
    return [...this.#all.values()].filter((w) => w.device === device && !widgetOver(w.state)).sort((a, b) => a.created - b.created);
  }

  // ---- asking ----

  /** Checks and keeps it, and sends it when the screen is free. A wrong description is refused, every mistake with its place. */
  async make(dev: Device, instance: string, description: unknown, o: { for_s?: number; feed?: boolean }): Promise<Kept> {
    const checked = checkWidget(description);
    if ('problems' in checked) {
      const { problems } = checked;
      throw new FrError('INVALID_ARGS', `the widget is wrong:\n${problems.slice(0, 20).map((p) => `- ${p.at}: ${p.why}`).join('\n')}${problems.length > 20 ? `\nand ${problems.length - 20} more` : ''}`, {
        details: { problems },
        hint: 'fr widget parts lists every part with an example',
      });
    }
    const { widget } = checked;
    if (o.feed && !this.#hub.records) {
      throw new FrError('ENV_MISSING', 'this hub runs without a record store: there is no Feed to put the answers in');
    }
    const id = `w_${randomBytes(4).toString('hex')}`;
    const dir = this.dir(id);
    mkdirSync(dir, { recursive: true });
    try {
      const shows = await takeFiles(this.#hub, widget, dir);
      if (widget.html !== undefined) {
        const file = 'page.html';
        const page = withBridge(widget.html);
        writeFileSync(join(dir, file), page);
        shows.html = { file, type: fileType(file).type, size: Buffer.byteLength(page) };
      }
      const now = seconds();
      const w: Kept = {
        widget_id: id,
        n: randomInt(1, 0xffffffff),
        ticket: randomBytes(16).toString('hex'),
        device: dev.device_id,
        alias: dev.alias,
        instance,
        spec: widget,
        shows,
        state: 'waiting',
        created: now,
        ...(o.for_s !== undefined ? { until: now + o.for_s } : {}),
        ...(o.feed ? { feed: true } : {}),
        answers: {},
        verdicts: {},
        given: [],
        said: [],
      };
      this.#all.set(id, w);
      this.#keep(w);
    } catch (e) {
      this.#all.delete(id);
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    this.#sweep();
    await this.#send(dev.device_id, instance);
    return this.need(id);
  }

  /** Puts the oldest one that is not over on its screen; `again`: also one that is there already. */
  async #send(device: string, instance: string, again = false): Promise<void> {
    const key = `${device}/${instance}`;
    if (this.#sending.has(key)) {
      this.#again.add(key);
      return;
    }
    this.#sending.add(key);
    try {
      do {
        this.#again.delete(key);
        const [next, ...rest] = this.#open(device).filter((w) => w.instance === instance);
        for (const w of rest) {
          this.#stand(w, 'waiting', `after ${next!.spec.title ? JSON.stringify(next!.spec.title) : next!.widget_id}, which is on that screen`);
        }
        if (next && (again || next.state === 'waiting')) {
          await this.#sendOne(next);
        }
      } while (this.#again.has(key));
    } catch (e) {
      console.error(JSON.stringify({ event: 'widget_not_sent', device, instance, message: (e as Error).message }));
    } finally {
      this.#sending.delete(key);
    }
  }

  async #sendOne(w: Kept): Promise<void> {
    let status: string;
    let why = 'the device is away';
    try {
      const dev = this.#hub.registry.resolve(`id:${w.device}`, () => 'online')[0]!;
      const o = await sendShow(this.#hub, dev, w.instance, { what: 'widget', show_id: w.n }, 5000);
      status = o.status;
      if ((status === 'unsupported' || status === 'invalid_args') && o.details?.access === undefined) {
        why = `${dev.alias} knows no widgets yet: its page or its app is older than this hub`;
      } else if (status !== 'offline') {
        why = o.error ?? status;
      }
    } catch (e) {
      status = 'failed';
      why = (e as Error).message;
    }
    if (!widgetOver(w.state) && this.#all.get(w.widget_id) === w) {
      this.#stand(w, status === 'ok' ? 'shown' : 'waiting', status === 'ok' ? undefined : why);
    }
  }

  #stand(w: Kept, state: WidgetState, why?: string): void {
    if (w.state === state && w.why === why) {
      return;
    }
    const was = w.state;
    w.state = state;
    if (why === undefined) {
      delete w.why;
    } else {
      w.why = why;
    }
    if (state === 'shown') {
      w.shown ??= seconds();
    }
    this.#changed(w, was !== state);
  }

  #changed(w: Kept, tell: boolean): void {
    this.#keep(w);
    if (tell) {
      this.#hub.events.publish({ type: 'widget.state', device: w.device, alias: w.alias, t_hub_us: nowUs(), fields: { widget: w.widget_id, instance: w.instance, state: w.state } });
    }
    this.events.emit('change', w.widget_id);
  }

  #keep(w: Kept): void {
    const file = join(this.dir(w.widget_id), 'widget.json');
    writeFileSync(`${file}.tmp`, JSON.stringify(w));
    renameSync(`${file}.tmp`, file);
  }

  // ---- ending ----

  /** It is over: what was answered stays. `take`: the screen still has it and is told. */
  async #over(w: Kept, state: 'answered' | 'declined' | 'expired' | 'ended', take: boolean): Promise<void> {
    if (widgetOver(w.state)) {
      return;
    }
    const wasShown = w.state === 'shown';
    if (w.spec.pages) {
      w.answers = answersOn(w.spec, w.answers);
      for (const id of judgedOf(w.spec)) {
        if (w.answers[id] !== undefined && !w.verdicts[id]) {
          w.verdicts[id] = verdictOf(asksOf(w.spec).get(id)!, w.answers[id]);
        }
      }
    }
    w.ended = seconds();
    w.state = state;
    delete w.why;
    if (state === 'answered' && w.feed) {
      // Before anybody is told, so who waits for the answer hears of the entry too.
      w.entry = await widgetEntry(this.#hub, w, (f) => join(this.dir(w.widget_id), f)).catch((e: unknown) => {
        console.error(JSON.stringify({ event: 'widget_entry_failed', widget: w.widget_id, message: (e as Error).message }));
        return undefined;
      });
    }
    this.#changed(w, true);
    this.#due();
    if (take && wasShown) {
      const dev = this.#hub.registry.resolve(`id:${w.device}`, () => 'online')[0];
      if (dev && !this.#open(w.device).some((x) => x.instance === w.instance)) {
        await sendShow(this.#hub, dev, w.instance, { what: 'widget', show_id: 0 }, 5000).catch(() => undefined);
      }
    }
    void this.#send(w.device, w.instance);
  }

  async end(id: string): Promise<Kept> {
    const w = this.need(id);
    await this.#over(w, 'ended', true);
    return w;
  }

  async remove(id: string): Promise<boolean> {
    const w = this.#all.get(id);
    if (!w) {
      return false;
    }
    await this.#over(w, 'ended', true);
    this.#all.delete(id);
    rmSync(this.dir(id), { recursive: true, force: true });
    this.events.emit('change', id);
    return true;
  }

  /** The device is none any more: nobody answers these. */
  forget(device: string): void {
    for (const w of this.#open(device)) {
      void this.#over(w, 'ended', false);
    }
  }

  /** Ends what is past its time and deletes what is past its keeping. */
  #sweep(): void {
    const now = seconds();
    for (const w of [...this.#all.values()]) {
      if (widgetOver(w.state) && now - (w.ended ?? w.created) > WIDGET_KEEP_DAYS * DAY_S) {
        this.#all.delete(w.widget_id);
        rmSync(this.dir(w.widget_id), { recursive: true, force: true });
      } else if (!widgetOver(w.state) && w.until !== undefined && w.until <= now) {
        void this.#over(w, 'expired', true);
      }
    }
    this.#due();
  }

  /** Wakes at the next one's time, and once a day. */
  #due(): void {
    if (this.#timer) {
      clearTimeout(this.#timer);
    }
    const next = Math.min(seconds() + DAY_S, ...[...this.#all.values()].filter((w) => !widgetOver(w.state)).map((w) => w.until ?? Infinity));
    this.#timer = setTimeout(() => this.#sweep(), Math.min(TIMER_MAX, Math.max(20, (next - seconds()) * 1000)));
    this.#timer.unref();
  }

  // ---- what who asked sees ----

  view(w: Kept, o: { spec?: boolean; answers?: boolean } = {}): WidgetView {
    const over = widgetOver(w.state);
    const judged = judgedOf(w.spec);
    const answers = o.answers === false ? undefined : withPaths(w.spec.pages ? answersOn(w.spec, w.answers) : w.answers, (f) => join(this.dir(w.widget_id), f));
    const some = answers !== undefined && Object.keys(answers).length > 0;
    return {
      widget_id: w.widget_id,
      device: w.device,
      alias: w.alias,
      instance: w.instance,
      ...(w.spec.title !== undefined ? { title: w.spec.title } : {}),
      ...(w.spec.from !== undefined ? { from: w.spec.from } : {}),
      state: w.state,
      ...(w.why !== undefined ? { why: w.why } : {}),
      created: w.created,
      ...(w.ended !== undefined ? { ended: w.ended } : {}),
      ...(w.until !== undefined ? { until: w.until } : {}),
      ...(some ? { answers } : {}),
      ...(some && over && w.state !== 'answered' ? { unfinished: true } : {}),
      ...(judged.length && Object.keys(w.verdicts).length
        ? { quiz: { right: Object.values(w.verdicts).filter((v) => v.right).length, of: judged.filter((id) => !over || w.answers[id] !== undefined).length, answers: Object.fromEntries(Object.entries(w.verdicts).map(([id, v]) => [id, v.right])) } }
        : {}),
      ...(w.said.length && o.answers !== false ? { said: w.said } : {}),
      ...(w.entry !== undefined ? { entry: w.entry } : {}),
      ...(o.spec ? { spec: w.spec } : {}),
    };
  }

  // ---- what the page asks (spec 13 §13.14) ----

  /** The widget this number is, of that device. */
  of(device: string, n: number): Kept {
    const w = [...this.#all.values()].find((x) => x.n === n && x.device === device);
    if (!w) {
      throw notFound('no such widget on this device');
    }
    return w;
  }

  #live(device: string, n: number): Kept {
    const w = this.of(device, n);
    if (widgetOver(w.state)) {
      throw conflict(`this widget is over (${w.state})`, { state: w.state });
    }
    return w;
  }

  /** What the page draws. A right answer is in it only once the question was judged. */
  told(device: string, n: number): WidgetPublic & { state: WidgetState } {
    const w = this.of(device, n);
    const at = (name: unknown) => (w.shows[name as string] ? `/v1/node/widget/${n}/shown/${w.shows[name as string]!.file}/${w.ticket}` : undefined);
    const part = (p: WidgetPart): WidgetPart => {
      const { right, because: _because, ...rest } = p;
      const out: WidgetPart = { ...rest, ...(right !== undefined ? { judged: true } : {}) };
      const n = partName(p)!;
      if (n === 'row') {
        out.row = (p.row as WidgetPart[]).map(part);
      }
      for (const k of ['image', 'video', 'sound'] as const) {
        if (typeof out[k] === 'string') {
          out[k] = at(out[k]);
        }
      }
      if (n === 'choice' || n === 'buttons') {
        out.options = (p.options as unknown[]).map((o) => (typeof o === 'object' && o !== null && 'image' in o ? { ...o, image: at(o.image) } : o));
      }
      return out;
    };
    const { pages, html, ...rest } = w.spec;
    return {
      widget: n,
      state: w.state,
      asks: widgetAsks(w.spec),
      ...rest,
      ...(pages ? { pages: pages.map((pg) => ({ ...pg, parts: pg.parts.map(part) })) } : {}),
      ...(html !== undefined ? { html: at('html')! } : {}),
      answers: w.answers,
      verdicts: w.spec.quiz === 'each' ? w.verdicts : {},
    };
  }

  /** Answers so far, some or all: null takes one back. One that was judged stays. */
  answer(device: string, n: number, body: unknown): void {
    const w = this.#live(device, n);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw badRequest('answers is an object: the names of the parts, each with its answer');
    }
    const asks = asksOf(w.spec);
    const next = { ...w.answers };
    for (const [id, v] of Object.entries(body)) {
      const p = asks.get(id);
      if (!p) {
        throw badRequest(`this widget does not ask ${JSON.stringify(id)}`);
      }
      if (w.verdicts[id]) {
        continue; // judged: what was said counts
      }
      if (v === null) {
        delete next[id];
        continue;
      }
      const why = answerProblem(p, v);
      if (why) {
        throw badRequest(`${id}: ${why}`);
      }
      next[id] = (FILE_PARTS as readonly string[]).includes(partName(p)!) ? (v as WidgetFile[]).map((f) => this.#given(w, f.file)) : v;
    }
    w.answers = next;
    this.#changed(w, false);
  }

  #given(w: Kept, file: string): WidgetFile {
    const f = w.given.find((g) => g.file === file);
    if (!f) {
      throw badRequest('that file was not sent for this widget');
    }
    return f;
  }

  /** A quiz that says after each question how it went: the answer is final from here. */
  check(device: string, n: number, id: unknown): WidgetVerdict {
    const w = this.#live(device, n);
    const p = typeof id === 'string' ? asksOf(w.spec).get(id) : undefined;
    if (!p || p.right === undefined || w.spec.quiz !== 'each') {
      throw badRequest('there is nothing to check');
    }
    const v = w.answers[id as string];
    if (v === undefined) {
      throw badRequest('it was not answered yet');
    }
    const verdict = (w.verdicts[id as string] ??= verdictOf(p, v));
    this.#changed(w, false);
    return verdict;
  }

  /**
   * Somebody finished it, or would not (`declined`), with the last `answers`: what stood there untouched (a switch, a
   * slider) counts from here, since they pressed DONE under it. Answers how the quiz went, when it says so at the end.
   */
  async finish(device: string, n: number, how: unknown, answers?: unknown): Promise<{ state: WidgetState; quiz?: { right: number; of: number; verdicts: Record<string, WidgetVerdict> } }> {
    const w = this.of(device, n);
    if (how !== 'answered' && how !== 'declined') {
      throw badRequest('how is answered or declined');
    }
    if (!widgetOver(w.state)) {
      if (answers !== undefined) {
        this.answer(device, n, answers);
      }
      if (how === 'answered' && w.spec.pages) {
        const missing = missingOf(w.spec, w.answers);
        if (missing.length) {
          throw badRequest(`not answered yet: ${missing.join(', ')}`);
        }
      }
      await this.#over(w, how, false);
    }
    const told = w.state === 'answered' && w.spec.quiz !== 'never' && judgedOf(w.spec).length > 0;
    return { state: w.state, ...(told ? { quiz: { ...(this.view(w).quiz as { right: number; of: number }), verdicts: w.verdicts } } : {}) };
  }

  /** A page of one's own says something on the way, or answers (which ends it). */
  async say(device: string, n: number, value: unknown, last: boolean): Promise<void> {
    const w = this.#live(device, n);
    if (w.spec.html === undefined) {
      throw badRequest('only a page of your own says things');
    }
    if (Buffer.byteLength(JSON.stringify(value) ?? '') > SAID_MAX) {
      throw tooLarge(`at most ${SAID_MAX} bytes at a time`);
    }
    if (last) {
      w.answers = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : { answer: value ?? null };
      await this.#over(w, 'answered', false);
      return;
    }
    w.said = [...w.said, value ?? null].slice(-SAID_KEEP);
    w.said_count = (w.said_count ?? 0) + 1;
    this.#changed(w, false);
  }

  /** A file for a part that asks for one. It counts once an answer names it. */
  async give(device: string, n: number, o: { for: string; name: string; type: string; length?: number }, body: Readable): Promise<WidgetFile> {
    const w = this.#live(device, n);
    if (w.spec.pages && !(FILE_PARTS as readonly string[]).includes(partName(asksOf(w.spec).get(o.for)) ?? '')) {
      throw badRequest(`${JSON.stringify(o.for)} asks for no file`);
    }
    if (w.given.length >= GIVEN_COUNT) {
      throw tooLarge(`a widget takes at most ${GIVEN_COUNT} files`);
    }
    if ((o.length ?? 0) > GIVEN_MAX) {
      throw tooLarge(`a file is at most ${GIVEN_MAX / 1024 ** 3} GB`);
    }
    const name = cleanName(o.name, o.for);
    const file = `${/^[A-Za-z0-9_]{1,32}$/.test(o.for) ? o.for : 'file'}-${w.given.length + 1}${extname(name).toLowerCase()}`;
    const to = join(this.dir(w.widget_id), file);
    const part = `${to}.part-${randomBytes(4).toString('hex')}`;
    let size = 0;
    try {
      await pipeline(
        body,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const c of chunks) {
            size += c.length;
            if (size > GIVEN_MAX) {
              throw tooLarge(`a file is at most ${GIVEN_MAX / 1024 ** 3} GB`);
            }
            yield c;
          }
        },
        createWriteStream(part, { mode: 0o600 }),
      );
      if (size === 0 || (o.length !== undefined && size !== o.length)) {
        throw badRequest(size === 0 ? 'the file is empty' : 'the file came in part only');
      }
      this.#live(device, n); // it may have ended meanwhile
      if (existsSync(to)) {
        throw conflict('another file came at the same time: send it again');
      }
      renameSync(part, to);
    } catch (e) {
      rmSync(part, { force: true });
      throw e;
    }
    const f: WidgetFile = { file, name, type: /^[\w.+-]+\/[\w.+-]+$/.test(o.type) ? o.type : 'application/octet-stream', size };
    w.given.push(f);
    this.#changed(w, false);
    return f;
  }

  /** A file it shows, or one that was given to it, for the page that shows it: without a token, by the ticket. */
  file(n: number, name: string, ticket: string): { path: string; type: string; size: number } {
    const w = [...this.#all.values()].find((x) => x.n === n);
    const [a, b] = [Buffer.from(w?.ticket ?? ''), Buffer.from(ticket)];
    const f = w && a.length === b.length && timingSafeEqual(a, b) ? (Object.values(w.shows).find((s) => s.file === name) ?? w.given.find((g) => g.file === name)) : undefined;
    if (!w || !f) {
      throw notFound('no such file');
    }
    const path = join(this.dir(w.widget_id), basename(f.file));
    try {
      return { path, type: f.type, size: statSync(path).size };
    } catch {
      throw notFound('no such file');
    }
  }
}

function verdictOf(p: WidgetPart, v: unknown): WidgetVerdict {
  const words = partName(p) === 'words' && Array.isArray(p.right) ? p.right[0] : p.right;
  return { right: judge(p, v) === true, answer: words, ...(typeof p.because === 'string' ? { because: p.because } : {}) };
}

/** The files among answers, with their paths: what an agent opens. */
function withPaths(answers: Record<string, unknown>, at: (file: string) => string): Record<string, unknown> {
  const isFile = (x: unknown): x is WidgetFile => typeof x === 'object' && x !== null && 'file' in x && 'size' in x;
  return Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, Array.isArray(v) && v.length && v.every(isFile) ? v.map((f) => ({ ...f, file: at(f.file) })) : v]));
}

/** A name from somebody's phone, for people to read: no path and nothing that is not seen. */
function cleanName(name: string, other: string): string {
  const s = basename(name.replace(/\\/g, '/')).replace(/[\p{C}]/gu, '').trim().slice(-120);
  return s && s !== '.' && s !== '..' ? s : other;
}

const all = new WeakMap<object, Widgets>();
/** The hub's widgets. */
export function widgetsOf(hub: HubContext): Widgets {
  let w = all.get(hub.db);
  if (!w) {
    all.set(hub.db, (w = new Widgets(hub)));
  }
  return w;
}
