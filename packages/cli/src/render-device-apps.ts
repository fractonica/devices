// `fr device-app …` in words (designs device-apps-d1, d2): the apps, how each is set, what it found, and which runs on which screen.

import type { DeviceAppInfo, DeviceAppRun } from '@fractonica/protocol';

const STATE: Record<DeviceAppRun['state'], string> = { front: 'on the screen', background: 'in the background', off: 'not running' };

/** 1 2 3 7 -> 1-3, 7 */
export function ranges(ns: readonly number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ns.length; ) {
    let j = i;
    while (ns[j + 1] === ns[j]! + 1) {
      j++;
    }
    out.push(i === j ? String(ns[i]) : `${ns[i]}-${ns[j]}`);
    i = j + 1;
  }
  return out.length > 8 ? `${out.slice(0, 8).join(', ')} and more` : out.join(', ');
}

function runLine(r: DeviceAppRun): string {
  const kept = r.of ? `, ${r.have ?? 0} of ${r.of} on the device` : '';
  const time = (s: number) => new Date(s * 1000).toLocaleString();
  const wake = r.woken ? `, woke by itself${r.until ? `, until ${time(r.until)}` : ', until it is closed'}` : r.wakes ? `, wakes at ${time(r.wakes)}` : '';
  return `${r.alias}  ${r.app} is ${STATE[r.state]}${wake}${kept}${r.note ? `, ${r.note}` : ''}${r.state !== 'off' && r.there === false ? ' (its page is not open now)' : ''}`;
}

function appLines(a: DeviceAppInfo): string[] {
  const out = [`${a.app}  ${a.title}: ${a.about}`];
  for (const [name, value] of Object.entries(a.settings)) {
    out.push(`  ${name}: ${value || 'not set'}${a.own.includes(name) ? '' : value ? ' (from the start)' : ''}`);
  }
  const c = a.content;
  if (c) {
    out.push(`  ${c.of === undefined ? 'texts' : 'photos'}: ${c.found}${c.of === undefined ? '' : ` of ${c.of}`}${c.why ? ` (${c.why})` : ''}`);
    if (c.found && c.missing?.length) {
      out.push(`  missing: ${ranges(c.missing)}`);
    }
    if (c.ignored) {
      out.push(`  ignored: ${c.ignored} (${c.of === undefined ? 'files no text was found in' : `no number, a number past ${c.of}, or one that is there twice`})`);
    }
    if (c.fields?.length) {
      out.push(`  fields there: ${c.fields.join(', ')}`);
    }
    c.sample?.forEach((t) => out.push(`  > ${t.text.replace(/\s*\n\s*/g, ' / ')}${t.by ? ` (${t.by})` : ''}`));
  }
  return out;
}

interface List {
  apps: DeviceAppInfo[];
  running: DeviceAppRun[];
  screens: { alias: string; instance: string; online: boolean }[];
}

export function deviceAppRenderer(op: string): ((data: never) => string) | undefined {
  switch (op) {
    case 'device_app_list':
      return ((d: List) =>
        [
          ...d.apps.flatMap(appLines),
          '',
          d.screens.length ? `screens: ${d.screens.map((s) => `${s.alias}${s.online ? '' : ' (away)'}`).join(', ')}` : 'screens: none (a browser or a phone that is a device has one)',
          ...(d.running.length ? d.running.map(runLine) : ['no app runs']),
        ].join('\n')) as never;
    case 'device_app_launch':
    case 'device_app_close':
    case 'device_app_shutdown':
      return runLine as never;
    case 'device_app_make':
    case 'device_app_set':
      return ((a: DeviceAppInfo) => appLines(a).join('\n')) as never;
    case 'device_app_remove':
      return ((d: { app: string; removed: boolean }) => (d.removed ? `${d.app} is removed` : `there was no ${d.app}`)) as never;
    case 'folder_list':
      return ((f: { path: string; folders: string[]; pictures: number; texts: string[] }) => [`${f.path}  ${f.pictures} pictures`, ...f.folders.map((n) => `  ${n}/`), ...f.texts.map((n) => `  ${n}`)].join('\n')) as never;
    default:
      return undefined;
  }
}
