// A widget over whatever the screen shows (design screen-s1 D5): something to see and to answer, put together from the
// parts of asks.ts and shows.ts, or a page of somebody's own in a closed frame. The hub has the number, this asks for the
// rest and hands back what was answered (spec 13 §13.14). Answers go to the hub as they are given, so a page that is
// loaded anew goes on where it was; what stands there untouched (a slider, a switch) counts once DONE is pressed under it.

import { Refused } from '@fractonica/node';
import { answerProblem, answersOn, asksOf, FILE_PARTS, pageOn, partName, type WidgetFile, widgetOver, type WidgetPage, type WidgetPart, type WidgetPublic, type WidgetState, type WidgetVerdict } from '@fractonica/protocol/widget';
import type { Core } from '@fractonica/time/browser';

import { caps, el } from '../dom.ts';
import { type Ask, ask } from './asks.ts';
import type { Recorder } from './record.ts';
import { show as showPart, type Shows } from './shows.ts';

import './widget.css';

/** How the page reaches the hub: packages/node's InstrumentPort has it, and the page inside an app its own (app.ts). */
export interface WidgetPort {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  url(path: string): string;
}
export interface LayerOptions {
  core: Promise<Core>;
  recorder(): Recorder | null;
  /** The device has a camera program of its own, which a file field opens. */
  phone: boolean;
  /** This page may open a camera itself. */
  camera: boolean;
  loud(): number;
  /** The widget is not on the screen any more: answered, put away, or ended by the hub. */
  gone(n: number): void;
}
export interface Layer {
  readonly el: HTMLElement;
  /** The number of the widget that is up; 0: none. */
  readonly n: number;
  /** Puts it up; 0 takes away what is there. Answers its name. */
  show(n: number, port: WidgetPort): Promise<string>;
  /** Takes it away, and says nothing to the hub. */
  off(): void;
  /** Somebody put it away: declined. */
  close(): void;
  resize(): void;
  earth(on: boolean): void;
}

/** What is touched goes to the hub after so long. */
const SAVE_MS = 500;
const AGAIN_MS = 3000;
/** So often the page asks whether the widget still stands: it may have ended while the page was away. */
const LOOK_MS = 10_000;
/** Words of thanks go by themselves; the end of a quiz stays longer, to be read. */
const THANKS_MS = 6000;
const QUIZ_MS = 60_000;
const BEADS_MOST = 12;

type Told = WidgetPublic & { state: WidgetState };
interface Ended {
  state: WidgetState;
  quiz?: { right: number; of: number; verdicts: Record<string, WidgetVerdict> };
}

/** The hub answered, and it was a no. */
class HubSays extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const sentence = (s: string): string => `${s.slice(0, 1).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`;
const whyNot = (e: unknown): string => (e instanceof HubSays ? sentence(e.message) : e instanceof TypeError ? 'The hub did not answer. Press again.' : sentence((e as Error).message));
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function createLayer(o: LayerOptions): Layer {
  const root = el('section', { class: 'wg', hidden: true, role: 'dialog' });
  let earth = false;
  let core: Core | null = null;
  void o.core.then((c) => (core = c)).catch(() => undefined);
  let turn = 0;
  /** The widget that is up. */
  let now: { n: number; name: string; off(): void; look(): Promise<void>; decline(): void; resize(): void; earth(on: boolean): void } | null = null;
  /** Its last words stay a moment: the next one waits for them. */
  let last: { off(): void } | null = null;
  let next: (() => void) | null = null;

  const span = (ms: number): string => {
    if (earth) {
      const s = Math.round(ms / 1000);
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    if (!core) {
      return '';
    }
    const t = core.frc.now();
    return core.frc.formatSpan(core.cat.spanBetween(t - BigInt(Math.round(ms * 1000)), t), 2);
  };

  function clear(): void {
    root.hidden = true;
    root.replaceChildren();
    root.removeAttribute('data-own');
    root.removeAttribute('data-wide');
  }

  // ---- one widget ----

  function put(w: Told, port: WidgetPort, name: string): void {
    const n = w.widget;
    const pages: WidgetPage[] = w.pages ?? [];
    const answers: Record<string, unknown> = { ...w.answers };
    const verdicts: Record<string, WidgetVerdict> = { ...w.verdicts };
    const asks = asksOf(w);
    const dirty = new Set<string>();
    let saving: ReturnType<typeof setTimeout> | undefined;
    let line: Promise<unknown> = Promise.resolve();
    let over = false;
    let busy = false;
    let at = 0;
    let views = new Map<string, { a: Ask; p: WidgetPart; box: HTMLElement; body: HTMLFieldSetElement; note(words: string): void }>();
    let shows: Shows[] = [];

    async function request(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
      const r = await port.fetch(`/v1/node/widget/${n}${path}`, init);
      const body = (await r.json().catch(() => null)) as Record<string, unknown> | null;
      if (!r.ok) {
        const e = new HubSays(r.status, (body?.error as { message?: string } | undefined)?.message ?? `the hub answered ${r.status}`);
        if ((r.status === 404 || r.status === 409) && !over) {
          leave(); // it is over: ended by who asked, or its time is up
        }
        throw e;
      }
      return body ?? {};
    }
    const send = (path: string, method: string, body: unknown) => request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    /** It is not on the screen any more. */
    function leave(): void {
      if (over) {
        return;
      }
      over = true;
      clearTimeout(saving);
      clearInterval(looking);
      removeEventListener('message', heard);
      letGo();
      if (now?.n === n) {
        now = null;
        clear();
      }
      o.gone(n);
    }
    function letGo(): void {
      views.forEach((v) => v.a.off?.());
      shows.forEach((s) => s.off?.());
      views = new Map();
      shows = [];
    }

    // ---- answers ----

    /** What stands there now, into the answers; what is no answer (yet) stays out. */
    function take(id: string): void {
      const v = views.get(id);
      if (!v || verdicts[id]) {
        return;
      }
      const value = v.a.value();
      if (value === undefined ? answers[id] === undefined : same(value, answers[id])) {
        return;
      }
      if (value === undefined || answerProblem(v.p, value) !== null) {
        if (answers[id] === undefined) {
          return;
        }
        delete answers[id];
      } else {
        answers[id] = value;
      }
      dirty.add(id);
    }
    /** Sends what changed. One at a time, so the last word is the last to arrive. */
    function save(): Promise<void> {
      clearTimeout(saving);
      const go = line.then(async () => {
        const ids = [...dirty];
        if (!ids.length || over) {
          return;
        }
        dirty.clear();
        try {
          await send('/answers', 'PUT', Object.fromEntries(ids.map((id) => [id, answers[id] ?? null])));
        } catch (e) {
          if (!(e instanceof HubSays)) {
            ids.forEach((id) => dirty.add(id));
          }
          throw e;
        }
      });
      line = go.catch(() => undefined);
      return go;
    }
    function soon(ms = SAVE_MS): void {
      clearTimeout(saving);
      saving = setTimeout(() => void save().catch((e: unknown) => !(e instanceof HubSays) && !over && soon(AGAIN_MS)), ms);
    }

    // ---- pages ----

    const isOn = (i: number): boolean => pageOn(w, pages[i]!, answersOn(w, answers));
    const step = (from: number, by: 1 | -1): number | null => {
      for (let i = from + by; i >= 0 && i < pages.length; i += by) {
        if (isOn(i)) {
          return i;
        }
      }
      return null;
    };
    /** Of this page: judged after each question, answered, and not judged yet. */
    const toCheck = (): string[] => (w.quiz === 'each' ? [...views].filter(([id, v]) => v.p.judged && !verdicts[id] && v.a.value() !== undefined).map(([id]) => id) : []);

    const say = el('p', { class: 'wg-say', role: 'alert' });
    const back = el('button', { type: 'button', class: 'plate bare' });
    const main = el('button', { type: 'button', class: 'plate wg-main' });
    const beads = el('div', { class: 'wg-beads' });
    const head = el('header', {}, el('p', {}, w.from ? caps(`From ${w.from}`) : ''), beads);
    const body = el('div', { class: 'wg-body' });
    const scroll = el('div', { class: 'wg-scroll' }, body);
    const more = el('div', { class: 'wg-more', hidden: true });
    const below = () => (more.hidden = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 12);
    scroll.addEventListener('scroll', below, { passive: true });
    const foot = el('footer', {}, say, el('div', {}, back, main));

    function refresh(): void {
      if (over) {
        return;
      }
      const before = step(at, -1);
      back.textContent = caps(before === null ? 'Not now' : 'Back');
      back.hidden = before === null && !w.asks;
      main.textContent = caps(toCheck().length ? 'Check' : step(at, 1) !== null ? 'Next' : (w.done ?? (w.asks ? 'Done' : 'Close')));
      // Large buttons go on by themselves: then there is no second one.
      main.hidden = [...views].some(([id, v]) => partName(v.p) === 'buttons' && !v.p.optional && answers[id] === undefined);
      main.disabled = back.disabled = busy;
      below();
      const on = pages.map((_, i) => i).filter(isOn);
      beads.hidden = on.length < 2;
      beads.setAttribute('aria-label', `Page ${on.indexOf(at) + 1} of ${on.length}`);
      beads.replaceChildren(...(on.length > BEADS_MOST ? [`${on.indexOf(at) + 1} / ${on.length}`] : on.map((i) => el('span', { class: i === at ? 'now' : i < at ? 'had' : '' }))));
    }

    function part(p: WidgetPart, large: boolean): HTMLElement {
      const kind = partName(p)!;
      if (kind === 'row') {
        return el('div', { class: 'wg-row' }, ...(p.row as WidgetPart[]).map((x) => part(x, false)));
      }
      const id = p[kind] as string;
      const note = el('p', { class: 'wg-quiet', role: 'status' });
      const a = ask(p, answers[id], {
        url: port.url,
        async blob(path) {
          const r = await port.fetch(path);
          if (!r.ok) {
            throw new Error('it did not come');
          }
          return r.blob();
        },
        async upload(part, file, name) {
          const q = new URLSearchParams({ for: part, name });
          const r = await port.fetch(`/v1/node/widget/${n}/files?${q.toString()}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
          const b = (await r.json().catch(() => null)) as (WidgetFile & { error?: { message?: string } }) | null;
          if (!r.ok || !b) {
            throw new Error(sentence(b?.error?.message ?? `the hub answered ${r.status}`));
          }
          return b;
        },
        recorder: o.recorder,
        phone: o.phone,
        camera: o.camera,
        span,
        note: (words) => (note.textContent = words),
        changed(done) {
          if (over) {
            return;
          }
          say.textContent = '';
          views.get(id)?.box.removeAttribute('data-missing');
          take(id);
          refresh();
          soon(done ? 0 : SAVE_MS);
          if (done) {
            void go();
          }
        },
      });
      if (!a) {
        let s: Shows;
        try {
          s = showPart(p, { url: port.url, core: o.core, earth: () => earth, loud: o.loud });
        } catch (e) {
          console.error(`the part ${kind} was not drawn:`, e);
          s = { el: el('p', { class: 'wg-quiet' }, 'This cannot be shown here.') }; // the rest can
        }
        shows.push(s);
        return el('div', { class: 'wg-part', 'data-part': kind }, s.el);
      }
      const fs = el('fieldset', { 'aria-label': p.ask ?? id }, a.el);
      const words = p.ask as string | undefined;
      const box = el('div', { class: 'wg-part', 'data-part': kind }, words ? (large ? el('h1', {}, words) : el('p', { class: `wg-ask${words.length <= 24 && !/[?.!]/.test(words) ? ' short' : ''}` }, words.length <= 24 && !/[?.!]/.test(words) ? caps(words) : words)) : null, kind === 'choice' && p.many ? el('p', { class: 'wg-quiet' }, 'Pick as many as you like.') : null, fs, note);
      views.set(id, { a, p, box, body: fs, note: (x) => (note.textContent = x) });
      if (verdicts[id]) {
        judged(id, verdicts[id]);
      }
      return box;
    }

    function judged(id: string, v: WidgetVerdict): void {
      const { a, p, box, body: fs } = views.get(id)!;
      fs.disabled = true;
      a.judged?.(v);
      box.append(verdict(p, v, a.judged !== undefined));
    }

    function turnTo(i: number): void {
      letGo();
      at = i;
      const pg = pages[i]!;
      const title = pg.title ?? (step(i, -1) === null ? w.title : undefined);
      const parts = pg.parts;
      // Without a title the first question is the heading; a page that begins with a heading of its own has one.
      const first = title || partName(parts[0]) === 'title' ? -1 : parts.findIndex((p) => FIRST.has(partName(p)!));
      root.toggleAttribute('data-wide', parts.some((p) => partName(p) === 'row'));
      body.replaceChildren(...[title ? el('h1', {}, title) : null, ...parts.map((p, k) => part(p, k === first))].filter((x): x is HTMLElement => x !== null));
      say.textContent = '';
      scroll.scrollTop = 0;
      refresh();
      resize();
    }

    /** The large button: checks what is to be checked, else goes on, else it is answered. */
    async function go(): Promise<void> {
      if (busy || over) {
        return;
      }
      busy = true;
      refresh();
      try {
        for (const v of [...views.values()]) {
          await v.a.settle?.();
        }
        if (over) {
          return;
        }
        for (const [id, v] of views) {
          if (verdicts[id]) {
            continue;
          }
          const value = v.a.value();
          const wrong = value === undefined ? (v.p.optional ? null : 'This one is still open.') : answerProblem(v.p, value) === null ? null : `Needed here: ${answerProblem(v.p, value)}.`;
          if (wrong) {
            v.box.dataset.missing = '';
            say.textContent = wrong;
            v.box.scrollIntoView({ block: 'center' });
            return;
          }
          take(id);
        }
        await save();
        const check = toCheck();
        if (check.length) {
          for (const id of check) {
            const v = (await send('/check', 'POST', { part: id })) as unknown as WidgetVerdict;
            verdicts[id] = v;
            answers[id] = views.get(id)!.a.value();
            judged(id, v);
          }
          views.get(check[0]!)!.box.scrollIntoView({ block: 'nearest' });
          return;
        }
        const on = step(at, 1);
        if (on !== null) {
          turnTo(on);
        } else {
          await finish();
        }
      } catch (e) {
        say.textContent = over ? '' : whyNot(e);
      } finally {
        busy = false;
        refresh();
      }
    }

    async function finish(): Promise<void> {
      const r = (await send('/end', 'POST', { how: 'answered', answers: answersOn(w, answers) })) as unknown as Ended;
      leave();
      if (r.state === 'answered' && (r.quiz || w.thanks)) {
        farewell(w, r, answers);
      }
    }
    function decline(): void {
      // Taken off at once; the hub hears of it, now or when it is back.
      const tell = (left: number): void => void send('/end', 'POST', { how: 'declined', ...(pages.length ? { answers: Object.fromEntries([...dirty].map((id) => [id, answers[id] ?? null])) } : {}) }).catch((e: unknown) => !(e instanceof HubSays) && left && setTimeout(() => tell(left - 1), AGAIN_MS));
      leave();
      tell(20);
    }

    main.addEventListener('click', () => void go());
    back.addEventListener('click', () => {
      const before = step(at, -1);
      if (before === null) {
        decline();
        return;
      }
      views.forEach((_, id) => take(id));
      soon();
      turnTo(before);
    });
    root.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
        e.preventDefault();
        void go();
      }
    };

    // ---- a page of somebody's own ----

    let frame: HTMLIFrameElement | null = null;
    function heard(e: MessageEvent): void {
      const m = e.data as { fractonica?: unknown; value?: unknown } | null;
      if (!frame || e.source !== frame.contentWindow || typeof m !== 'object' || m === null) {
        return;
      }
      if (m.fractonica === 'close') {
        decline();
      } else if (m.fractonica === 'say') {
        void send('/say', 'POST', { value: m.value ?? null }).catch(() => undefined);
      } else if (m.fractonica === 'answer') {
        const tell = (): void =>
          void send('/say', 'POST', { value: m.value ?? null, last: true })
            .then(() => {
              leave();
              if (w.thanks) {
                farewell(w, { state: 'answered' }, {});
              }
            })
            .catch((x: unknown) => {
              if (!over) {
                say.textContent = whyNot(x).replace(' Press again.', '');
                if (!(x instanceof HubSays)) {
                  setTimeout(tell, AGAIN_MS); // the hub is away: it stays up until the answer is there
                }
              }
            });
        tell();
      }
    }

    // ---- up ----

    const resize = () => {
      views.forEach((v) => v.a.resize?.());
      shows.forEach((s) => s.resize?.());
      below();
    };
    const looking = setInterval(() => void look(), LOOK_MS);
    async function look(): Promise<void> {
      try {
        const r = (await request('')) as unknown as Told;
        if (widgetOver(r.state)) {
          leave();
        } else if (dirty.size) {
          soon(0);
        }
      } catch {
        // away: it is asked again
      }
    }

    now = { n, name, off: leave, look, decline, resize, earth: (on) => shows.forEach((s) => s.earth?.(on)) };
    root.setAttribute('aria-label', name || 'A question');
    root.toggleAttribute('data-own', w.html !== undefined);
    if (w.html !== undefined) {
      frame = el('iframe', { sandbox: 'allow-scripts allow-forms', referrerpolicy: 'no-referrer', allow: 'autoplay; fullscreen', title: name });
      frame.src = port.url(w.html);
      addEventListener('message', heard);
      const close = el('button', { type: 'button', class: 'plate bare', onclick: decline }, caps('Not now'));
      root.replaceChildren(el('header', {}, el('p', {}, w.from ? caps(`From ${w.from}`) : ''), close), frame, say);
      root.hidden = false;
      return;
    }
    root.replaceChildren(head, scroll, more, foot);
    root.hidden = false;
    // Where it was left: the first page with something still open.
    const open = pages.findIndex((pg, i) => isOn(i) && [...asks].some(([id]) => answers[id] === undefined && askedOn(pg, id)));
    turnTo(open >= 0 ? open : (step(-1, 1) ?? 0));
  }

  /** How it went, and the thanks. */
  function farewell(w: Told, r: Ended, answers: Record<string, unknown>): void {
    const asks = asksOf(w);
    const close = el('button', { type: 'button', class: 'plate wg-main' }, caps('Close'));
    const list =
      r.quiz && w.quiz === 'end'
        ? Object.entries(r.quiz.verdicts).map(([id, v]) => {
            const p = asks.get(id)!;
            return el('li', {}, el('p', { class: 'wg-ask' }, String(p.ask ?? id)), el('p', { class: 'wg-quiet' }, [answers[id]].flat().map(String).join(', ')), verdict(p, v, false));
          })
        : [];
    const body = el(
      'div',
      { class: 'wg-body' },
      r.quiz ? el('div', { class: 'wg-value' }, el('p', {}, String(r.quiz.right), el('span', {}, ` of ${r.quiz.of}`)), el('p', { class: 'wg-quiet' }, 'answered right')) : null,
      w.thanks ? el(r.quiz ? 'p' : 'h1', {}, w.thanks) : null,
      list.length ? el('ol', { class: 'wg-results' }, ...list) : null,
    );
    root.replaceChildren(el('header', {}, el('p', {}, w.from ? caps(`From ${w.from}`) : '')), el('div', { class: 'wg-scroll' }, body), el('footer', {}, el('div', {}, close)));
    root.hidden = false;
    const off = () => {
      clearTimeout(timer);
      last = null;
      clear();
      const then = next;
      next = null;
      then?.();
    };
    const timer = setTimeout(off, r.quiz ? QUIZ_MS : THANKS_MS);
    close.addEventListener('click', off);
    last = { off };
  }

  function off(): void {
    turn++;
    next = null;
    now?.off();
  }

  return {
    el: root,
    get n() {
      return now?.n ?? 0;
    },
    async show(n, port) {
      if (n === 0) {
        off();
        return '';
      }
      const mine = ++turn;
      if (now?.n === n) {
        void now.look(); // the hub sends it again when the device is back: it is there already
        return now.name;
      }
      const r = await port.fetch(`/v1/node/widget/${n}`);
      if (!r.ok) {
        throw new Refused(r.status === 404 ? 'not_found' : 'failed');
      }
      const w = (await r.json()) as Told;
      if (widgetOver(w.state)) {
        throw new Refused('not_found');
      }
      const name = w.title ?? w.pages?.[0]?.title ?? [...asksOf(w).values()].map((p) => p.ask).find((x) => typeof x === 'string') ?? '';
      if (mine !== turn) {
        return name;
      }
      const up = () => {
        now?.off();
        try {
          put(w, port, name);
        } catch (e) {
          console.error('the widget was not drawn:', e);
          now?.off();
          clear();
          throw new Refused('failed');
        }
      };
      if (last) {
        next = () => {
          try {
            up();
          } catch {
            // said above; the hub sends it again when the page is back
          }
        };
      } else {
        up();
      }
      return name;
    },
    off,
    close() {
      last?.off();
      now?.decline();
    },
    resize: () => now?.resize(),
    earth(on) {
      earth = on;
      now?.earth(on);
    },
  };
}

const FIRST = new Set(['choice', 'words', 'number', 'scale', 'switch', 'order', 'photo', 'film', 'audio', 'file', 'point', 'sketch', 'buttons']);
const askedOn = (pg: WidgetPage, id: string): boolean => pg.parts.some((p) => (p.row ? (p.row as WidgetPart[]) : [p]).some((x) => x[partName(x)!] === id));

/** Right or not, what was right, and why. `marked`: the part itself shows the right one. */
function verdict(p: WidgetPart, v: WidgetVerdict, marked: boolean): HTMLElement {
  const said = marked ? '' : v.right ? 'Right' : 'Wrong';
  const right = !marked && !v.right && v.answer !== undefined && !(FILE_PARTS as readonly string[]).includes(partName(p)!) ? `The answer: ${[v.answer].flat().map(String).join(', ')}.` : '';
  return el('div', { class: 'wg-verdict', role: 'status', 'data-right': v.right }, said ? el('strong', {}, caps(said)) : null, right ? el('p', {}, right) : null, v.because ? el('p', {}, v.because) : null);
}
