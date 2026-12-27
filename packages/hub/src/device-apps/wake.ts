// Apps that come to the front by themselves (design device-apps-d3 W1-W7). An app in the background of a device with a
// `wake` schedule is launched there at its moments, as somebody would launch it, and goes behind again when its time is
// over or somebody closes it; what was in front before comes back. It is the hub that does it: a phone or a tablet that
// shows its own clock has no page there that could.
//
// Everything is in Blinks from the first of all (protocol device-apps-marks.ts), so what was due while the hub was away,
// or a device was, is known afterwards.

import { nextWake, wakesOf, wakingAt } from '@fractonica/protocol';
import { type Core, loadCore, Unit } from '@fractonica/time';

import type { Device } from '../context.ts';
import type { DeviceApps, Run } from './index.ts';

/** A device that is away while an app of its is due: looked for again after this. */
const AWAY_MS = 5000;
/** The screen says what is there instead within this long. */
const SEEN_MS = 400;
/** Reckoned anew at least this often: a timer does not know that the machine slept. */
const MOST_MS = 60_000;

export interface BlinkClock {
  now(): number;
  /** Unix milliseconds. */
  ms(blink: number): number;
}
export async function blinkClock(): Promise<BlinkClock> {
  const { frc, cat }: Core = await loadCore();
  const level = frc.unitLevel(Unit.BLINK)!;
  return {
    now: () => Number(cat.cycleAt(frc.now(), level).cycle),
    ms: (blink) => Number(cat.cycleByIndex(level, BigInt(blink)).start!) / 1000,
  };
}

export interface WakeOptions {
  apps: DeviceApps;
  clock: BlinkClock;
  /** The device, if it is there. */
  device(id: string): Device | null;
  /** Something that is no app lies on its screen to stay: a text, a picture. */
  covered(r: Run): boolean;
}

const place = (r: Run): string => `${r.device}/${r.instance}`;

export function createWakes({ apps, clock, device, covered }: WakeOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  /** Screens on which something is under way. */
  const busy = new Set<string>();

  const linesOf = (r: Run) => wakesOf(apps.values(r.app).wake);
  const over = (r: Run, now: number): boolean => !!r.woken && r.woken.until !== null && now >= r.woken.until;
  /** What was in front before a woken app, past those whose own time is over by now. */
  function before(r: Run, now: number): Run | null {
    let back = r.woken?.back;
    for (const seen = new Set([r.app]); back && !seen.has(back); ) {
      seen.add(back);
      const b = apps.run(r.device, back, r.instance);
      if (!b || !over(b, now)) {
        return b;
      }
      back = b.woken?.back;
    }
    return null;
  }

  async function bring(r: Run, dev: Device, now: number): Promise<boolean> {
    const due = wakingAt(linesOf(r), now, r.slept ?? now)!;
    const front = apps.runs().find((x) => place(x) === place(r) && x.state !== 'background');
    const back = front && (over(front, now) ? before(front, now)?.app : front.app);
    const { run } = await apps.launch(dev, r.instance, r.app, { ...due, ...(back ? { back } : {}) }).catch(() => ({ run: null }));
    if (!run) {
      const still = apps.run(r.device, r.app, r.instance);
      if (still?.state === 'background') {
        apps.slept(still, due.mark); // its screen would not: not asked again for this moment
      }
    }
    return !!run;
  }

  /** Its time is over, or somebody closed it: behind again, and what was there before is back. */
  async function rest(r: Run, now: number): Promise<void> {
    const back = before(r, now);
    if (!back || back === r) {
      apps.away(r);
      return;
    }
    const dev = device(r.device);
    const { run } = dev ? await apps.launch(dev, r.instance, back.app, back.woken).catch(() => ({ run: null })) : { run: null };
    if (!run && !dev) {
      apps.away(r, back); // it finds it so when it is there again
    } else if (!run && apps.runs().includes(r)) {
      apps.away(r);
    }
  }

  function on(screen: string, f: () => Promise<unknown>): void {
    busy.add(screen);
    void f().finally(() => {
      busy.delete(screen);
      tick();
    });
  }

  function tick(): void {
    clearTimeout(timer);
    if (stopped) {
      return;
    }
    const now = clock.now();
    let next: number | null = null;
    let away = false;
    const at = (blink: number | null) => {
      next = blink === null ? next : Math.min(next ?? Infinity, blink);
    };
    for (const screen of new Set(apps.runs().map(place))) {
      const runs = apps.runs().filter((r) => place(r) === screen);
      const front = runs.find((r) => r.state !== 'background');
      const woken = front?.woken && !over(front, now) ? front : null;
      const due: { r: Run; mark: number }[] = [];
      for (const r of runs) {
        const lines = linesOf(r);
        if (r.state === 'background') {
          if (r.slept === undefined) {
            apps.slept(r, now);
          }
          const w = wakingAt(lines, now, r.slept ?? now);
          if (w && (!woken || w.mark > woken.woken!.mark)) {
            due.push({ r, mark: w.mark });
          }
        } else if (r.woken) {
          // Its next moment came while it is there: it stays for that one too.
          const w = wakingAt(lines, now, r.woken.mark);
          if (w) {
            apps.stays(r, w);
          }
        }
        at(nextWake(lines, now));
      }
      at(front?.woken?.until ?? null);
      if (busy.has(screen)) {
        continue;
      }
      due.sort((a, b) => b.mark - a.mark);
      const dev = due.length ? device(runs[0]!.device) : null;
      if (due.length && dev) {
        on(screen, () => bring(due[0]!.r, dev, now));
      } else if (front && over(front, now)) {
        on(screen, () => rest(front, now));
      } else {
        away ||= due.length > 0;
      }
    }
    if (next !== null || away) {
      const ms = next === null ? MOST_MS : clock.ms(next) - Date.now() + 5;
      timer = setTimeout(tick, Math.max(20, Math.min(ms, away ? AWAY_MS : MOST_MS)));
      timer.unref();
    }
  }

  /** Something was closed that had come by itself: for another app, or a text, or to be rid of it. */
  const closed = (r: Run): void => {
    const free = () => !busy.has(place(r)) && !apps.runs().some((x) => place(x) === place(r) && x.state !== 'background');
    if (free()) {
      setTimeout(() => {
        const back = before(r, clock.now());
        const dev = device(r.device);
        if (!stopped && free() && back && dev && !covered(r)) {
          on(place(r), () => apps.launch(dev, r.instance, back.app, back.woken).catch(() => undefined));
        }
      }, SEEN_MS);
    }
  };

  let soon = false;
  const changed = () => {
    if (!soon) {
      soon = true;
      setImmediate(() => {
        soon = false;
        tick();
      });
    }
  };
  apps.events.on('change', changed);
  apps.events.on('closed', closed);
  tick();
  return {
    stop(): void {
      stopped = true;
      clearTimeout(timer);
      apps.events.off('change', changed);
      apps.events.off('closed', closed);
    },
  };
}
