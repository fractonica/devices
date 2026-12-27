// Words for the apps of screens (pages/apps.tsx, pages/app-page.tsx, pages/device/page-apps.tsx).

import { DEVICE_APP_KINDS, type DeviceAppInfo, type DeviceAppRun, markCount, marksOf } from '@fractonica/protocol/client';

/** What is read again after anything was done to an app. */
export const APPS_REFRESH = ['device_app_list'] as const;

export const kindTitle = (kind: string): string => DEVICE_APP_KINDS.find((k) => k.kind === kind)?.title ?? kind;

/** A device an app runs on: by itself, or shown there by a Mixer (`by`, that one's name). */
export interface AppPlace {
  run: DeviceAppRun;
  by?: string;
}

/** Where an app runs, a screen once: what it does there by itself says more than a Mixer that shows it. */
export function placesOf(app: string, running: readonly DeviceAppRun[]): AppPlace[] {
  const own = running.filter((r) => r.app === app && r.state !== 'off');
  const shown = running.filter((r) => r.state !== 'off' && r.app !== app && r.parts?.some((p) => p.app === app));
  const at = (a: DeviceAppRun, b: DeviceAppRun) => a.device === b.device && a.instance === b.instance;
  const front = (r: DeviceAppRun) => r.state === 'front';
  const byMixer = shown.filter((r) => !own.some((o) => at(o, r) && (front(o) || !front(r)))).map((run) => ({ run, by: run.app }));
  return [...own.filter((o) => !byMixer.some((m) => at(m.run, o))).map((run) => ({ run })), ...byMixer];
}

export function placeWord(p: AppPlace, titles: ReadonlyMap<string, string>): string {
  return `${p.by ? `in ${titles.get(p.by) ?? p.by}, ` : ''}${runWord(p.run, true)}`;
}

export function runWord(run: DeviceAppRun | undefined, online: boolean): string {
  if (!run || run.state === 'off') {
    return online ? 'not running' : 'away';
  }
  const word = run.state === 'front' ? 'on the screen' : 'in the background';
  return run.there === false ? `${word}, once it is back` : word;
}

/** Numbers as runs: 1–3, 7. At most six of them. */
export function runsOf(ns: readonly number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ns.length; ) {
    let j = i;
    while (ns[j + 1] === ns[j]! + 1) {
      j++;
    }
    out.push(i === j ? String(ns[i]) : `${ns[i]}–${ns[j]}`);
    i = j + 1;
  }
  return out.length > 6 ? `${out.slice(0, 6).join(', ')} and more` : out.join(', ');
}

/** What was found in its folder or file, for whoever must put it right. */
export function contentNote(app: DeviceAppInfo): string | undefined {
  const c = app.content;
  if (!c || (!c.found && !app.settings.folder && !app.settings.source)) {
    return undefined; // nothing is chosen: the setting says what belongs there
  }
  const ignored = c.ignored ? ` · ${c.ignored} ignored` : '';
  if (!c.found) {
    return `${c.why ?? 'no numbered photo in it'}${ignored}`;
  }
  if (c.of === undefined) {
    const places = markCount(marksOf(app.settings.period));
    return `${c.found === 1 ? 'one text' : `${c.found} texts`} for ${places === 1 ? 'one place' : `${places} places`}${ignored}`;
  }
  return `${c.found} of ${c.of} · ${c.missing?.length ? `missing ${runsOf(c.missing)}` : 'all there'}${ignored}`;
}

/** 1st, 2nd, 3rd, 11th, 35th. */
export function ordinal(n: number): string {
  const end = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${end}`;
}
