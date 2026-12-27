// Mixer (design device-apps-d2 §5): shows other apps in turn. What is due when is protocol device-apps-mix.ts's; here the
// apps are started inside it, brought to the front for their time, and faded one into the other.

import { linesOf, mixAt, type MixLine } from '@fractonica/protocol/device-apps';

import type { App, AppHost } from './app.ts';
import { layers, moments } from './moment.ts';

interface Part {
  app: App;
  el: HTMLElement;
  end(): void;
}

export function mixer(host: AppHost): App {
  const { frc } = host.core;
  const time = moments(host.core);
  const stage = layers(host.el);
  let on = false;
  let over = false;
  let lines: MixLine[] = [];
  let program = '';
  const parts = new Map<string, Part>();
  let front: Part | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What stands there: this turn of this app, no need to tell it again. */
  let shown = '';

  /** The apps of the program run here, no others. */
  async function gather(): Promise<void> {
    if (host.set.program !== program) {
      program = host.set.program ?? '';
      lines = linesOf(program);
    }
    const wanted = new Set(lines.map((l) => l.app));
    for (const [name, p] of [...parts]) {
      if (!wanted.has(name)) {
        parts.delete(name);
        if (front === p) {
          show(null);
        }
        p.end();
      }
    }
    await Promise.all(
      [...wanted]
        .filter((name) => !parts.has(name))
        .map(async (name) => {
          const p = await host.part(name, () => void draw());
          if (p && !over && linesOf(program).some((l) => l.app === name)) {
            parts.set(name, p);
          } else {
            p?.end();
          }
        }),
    );
  }

  function show(next: Part | null): void {
    if (next === front) {
      return;
    }
    front = next;
    stage.put(next?.el ?? null, time.ms(host.set.fade ?? ''), () => front !== next && next?.app.close());
  }

  let drawing = 0;
  async function draw(): Promise<void> {
    clearTimeout(timer);
    if (!on || over) {
      return;
    }
    const mine = ++drawing;
    const m = time.at(frc.now());
    const t = mixAt(lines, m.nuclide, m.slot, m.blink);
    timer = setTimeout(() => void draw(), time.until(time.when(m, t.to)));
    // Who has nothing to show gives the turn to the next; if nobody has, the one that is due says why.
    const can = (i: number): Part | null => {
      const p = parts.get(lines[i]!.app);
      return p && (p.app.has?.() ?? true) ? p : null;
    };
    const due = t.line === null ? null : ([t.line, ...t.others].map(can).find((p) => p !== null) ?? parts.get(lines[t.line]!.app) ?? null);
    const name = [...parts].find(([, p]) => p === due)?.[0] ?? '';
    const now = `${name} ${m.nuclide} ${m.slot} ${t.turn} ${t.nth}`;
    if (due && due !== front) {
      due.app.turn?.({ turn: t.turn, nth: t.nth });
      await due.app.launch();
      if (mine !== drawing) {
        return;
      }
    } else if (due && now !== shown) {
      due.app.turn?.({ turn: t.turn, nth: t.nth });
    }
    shown = now;
    host.el.dataset.shows = name;
    const other = due !== front;
    show(due);
    if (other) {
      due?.app.resize?.(); // now it has a size
    }
  }
  const seen = () => document.visibilityState === 'visible' && void draw();
  document.addEventListener('visibilitychange', seen);
  const ready = gather().then(draw);

  return {
    async launch() {
      on = true;
      await ready;
      await draw();
    },
    close() {
      on = false;
      drawing++;
      clearTimeout(timer);
      show(null);
      shown = '';
    },
    shutdown() {
      over = true;
      on = false;
      drawing++;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
      parts.forEach((p) => p.end());
      parts.clear();
    },
    resize: () => front?.app.resize?.(),
    changed: () => void gather().then(draw),
  };
}
