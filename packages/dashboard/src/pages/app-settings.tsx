// The settings of an app (design device-apps-d2 §2): a field for each its kind declares, whatever the kind is. A choice is
// set at once, what is typed after a moment. The Mixer's program has an editor of its own, saved with a button, for the
// screens follow it at once.

import { useEffect, useRef, useState } from 'react';

import {
  airTime,
  checkSetting,
  DEVICE_APP_KINDS,
  type DeviceAppInfo,
  formatProgram,
  linesOf,
  MIX_LINES_MAX,
  MIX_PHASES,
  type MixLine,
  type MixPhase,
  parseSpan,
  type Setting,
  SPAN_UNITS,
  type SpanUnit,
} from '@fractonica/protocol/client';

import { theme } from '../design/tokens.js';
import { useAct, useOp } from '../hooks.ts';
import { APPS_REFRESH as REFRESH, contentNote } from '../state/device-apps.ts';
import { PeriodEditor } from './app-marks.tsx';
import { Button, ButtonRow, Caps, ErrorLine, Pending, Row, Select, SpanField, TextField, Toggle } from '../ui/index.ts';

/** What is typed is set this long after the last key. */
const TYPED_MS = 700;
const RUNGS = SPAN_UNITS.map((u) => ({ value: u.letter, label: `${u.letter} · ${u.title}` }));

export const settingsOfKind = (kind: string): readonly Setting[] => DEVICE_APP_KINDS.find((k) => k.kind === kind)?.settings ?? [];

/** Those that stand above the settings, on the app's page. */
const OWN_PLACE: ReadonlySet<Setting['kind']> = new Set(['path', 'marks', 'program', 'wake']);

const useSet = () => useAct('device_app_set', { refresh: REFRESH });

/** Chooses a folder, or a file of texts, on the hub's machine. */
function PathPick({ app, s, onDone }: { app: DeviceAppInfo; s: Setting & { kind: 'path' }; onDone: () => void }) {
  const start = app.settings[s.name] || null;
  const texts = s.of === 'text';
  const [path, setPath] = useState((texts ? start?.replace(/\/[^/]*\.[a-z]+$/i, '') : start) || '~/');
  const [typed, setTyped] = useState(start ?? '');
  const q = useOp('folder_list', { path });
  const set = useSet();
  const go = (to: string) => {
    setPath(to);
    setTyped(to);
  };
  const use = (value?: string) => set.mutate({ app: app.app, name: s.name, ...(value === undefined ? {} : { value }) }, { onSuccess: onDone });
  const at = q.data;
  const inside = (name: string) => `${at!.path.replace(/\/$/, '')}/${name}`;
  const holds = !at ? '' : texts ? `${at.texts.length === 1 ? 'one file' : `${at.texts.length} files`} with texts` : at.pictures === 1 ? 'one picture' : `${at.pictures} pictures`;
  return (
    <div className="apps-folder">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const to = typed.trim();
          if (texts && /\.[a-z]+$/i.test(to)) {
            use(to);
          } else if (to) {
            go(to);
          }
        }}
      >
        <TextField label={texts ? "Folder or file on the hub's machine" : "Folder on the hub's machine"} value={typed} onChange={setTyped} mono placeholder={at?.path ?? ''} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
      </form>
      {q.error ? (
        <ErrorLine error={q.error} what="The folder" />
      ) : !at ? (
        <Pending what="the folder" />
      ) : (
        <>
          <p className="ash">
            <span className="apps-path">{at.path}</span> · {holds}
          </p>
          <div className="apps-list">
            {at.parent ? <Row name="Up" sub={at.parent} onClick={() => go(at.parent!)} id="up" /> : null}
            {at.folders.map((f) => (
              <Row key={f} name={`${f}/`} onClick={() => go(inside(f))} id={`folder-${f}`} />
            ))}
            {texts ? at.texts.map((f) => <Row key={f} name={f} value="use this file" onClick={() => use(inside(f))} id={`file-${f}`} />) : null}
          </div>
        </>
      )}
      <ButtonRow>
        <Button variant="primary" disabled={!at || !!q.error} busy={set.isPending} data-action="use-folder" onClick={() => use(at!.path)}>
          Use this folder
        </Button>
        {start ? (
          <Button variant="quiet" onClick={() => use()}>
            Use none
          </Button>
        ) : null}
        <Button variant="quiet" onClick={onDone}>
          Cancel
        </Button>
      </ButtonRow>
    </div>
  );
}

function PathSetting({ app, s }: { app: DeviceAppInfo; s: Setting & { kind: 'path' } }) {
  const [open, setOpen] = useState(false);
  const value = app.settings[s.name];
  return open ? (
    <PathPick app={app} s={s} onDone={() => setOpen(false)} />
  ) : (
    <Row
      id={s.name}
      label={s.title}
      value={value ? <span className="apps-path">{value}</span> : 'none yet'}
      extra={contentNote(app) ?? s.about}
      actions={
        <Button variant={value ? 'quiet' : 'default'} data-action={`choose-${s.name}`} onClick={() => setOpen(true)}>
          Choose
        </Button>
      }
    />
  );
}

/** What is typed, until the hub has it: what is wrong stays in the field and is said there. */
function useTyped(app: DeviceAppInfo, s: Setting) {
  const is = app.settings[s.name] ?? '';
  const set = useSet();
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const checked = draft === null || draft.trim() === '' ? null : checkSetting(s, draft);
  const error = checked && 'problem' in checked ? checked.problem : null;
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (text: string, ms = TYPED_MS) => {
    setDraft(text);
    clearTimeout(timer.current);
    const c = text.trim() === '' ? { value: '' } : checkSetting(s, text);
    if ('value' in c) {
      // Empty: as from the start. It is not sent before somebody stops typing, so a field may be cleared and filled.
      timer.current = setTimeout(() => set.mutate({ app: app.app, name: s.name, value: c.value }, { onSettled: () => setDraft((d) => (d === text ? null : d)) }), ms);
    }
  };
  return { text: draft ?? is, change, error };
}

export function SettingField({ app, s }: { app: DeviceAppInfo; s: Setting }) {
  const set = useSet();
  const { text, change, error } = useTyped(app, s);
  const frame = { label: s.title, note: s.about, error };
  const now = (value: string) => set.mutate({ app: app.app, name: s.name, value });
  switch (s.kind) {
    case 'path':
      return <PathSetting app={app} s={s} />;
    case 'choice':
      return <Select {...frame} value={text} onChange={(v) => change(v, 0)} options={s.options.map((o) => ({ value: o.value, label: o.title }))} />;
    case 'many': {
      const on = text.split(',');
      return (
        <div className="ui-field">
          <Caps>{s.title}</Caps>
          <div className="apps-many">
            {s.options.map((o) => (
              <Toggle
                key={o.value}
                label={o.title}
                checked={on.includes(o.value)}
                disabled={on.length === 1 && on[0] === o.value}
                onChange={(yes) => change(s.options.map((x) => x.value).filter((v) => (v === o.value ? yes : on.includes(v))).join(','), 0)}
              />
            ))}
          </div>
        </div>
      );
    }
    case 'span': {
      const m = /^\s*(\S*?)\s*([^\d\s.,-]*)$/.exec(text);
      const rung = parseSpan(`1${m?.[2] || 'λ'}`)?.unit ?? 'λ';
      return <SpanField {...frame} count={m?.[1] ?? text} rung={rung} rungs={RUNGS} onChange={(count, r) => change(`${count}${r}`)} />;
    }
    case 'color':
      return (
        <div className="apps-color">
          <TextField {...frame} value={text} onChange={change} mono placeholder="the design's own" />
          <input type="color" aria-label={`${s.title}, chosen by eye`} value={/^#[0-9a-f]{6}$/.test(text) ? text : theme().color.ash} onChange={(e) => change(e.target.value, 250)} />
          {text ? (
            <Button variant="quiet" onClick={() => now('')}>
              None
            </Button>
          ) : null}
        </div>
      );
    case 'number':
      return <TextField {...frame} value={text} onChange={change} inputMode="numeric" />;
    case 'text':
      return <TextField {...frame} value={text} onChange={change} />;
    case 'marks':
      return <PeriodEditor app={app} s={s} />;
    case 'program':
    case 'wake':
      return null; // MixerEditor, WakeEditor
  }
}

export function AppSettings({ app }: { app: DeviceAppInfo }) {
  const set = useSet();
  const title: Setting = { name: 'title', title: 'Name', kind: 'text', default: '', max: 40 };
  const all = settingsOfKind(app.kind).filter((s) => !OWN_PLACE.has(s.kind));
  const own = all.filter((s) => app.own.includes(s.name));
  return (
    <div className="apps-settings">
      <SettingField app={{ ...app, settings: { title: app.title } }} s={title} />
      {all.map((s) => (
        <SettingField key={s.name} app={app} s={s} />
      ))}
      {own.length ? (
        <ButtonRow>
          <Button variant="quiet" busy={set.isPending} data-action="defaults" onClick={() => own.forEach((s) => set.mutate({ app: app.app, name: s.name }))}>
            All as from the start
          </Button>
        </ButtonRow>
      ) : null}
    </div>
  );
}

// ---- the Mixer's program ----

const PHASE_WORDS: Readonly<Record<MixPhase, string>> = { ascent: 'Ascent', peak: 'Peak', descent: 'Descent', valley: 'Valley' };

interface Draft extends Omit<MixLine, 'for' | 'every' | 'from'> {
  id: number;
  count: string;
  unit: SpanUnit;
  every: string;
  from: string;
}
let ids = 0;
const draftOf = (l: MixLine): Draft => ({ id: ++ids, app: l.app, once: l.once, phases: l.phases, count: String(l.for.n), unit: l.for.unit, every: String(l.every), from: String(l.from) });
/** The line as it would be saved, or what is wrong with it. */
function lineOf(d: Draft): MixLine | string {
  const span = parseSpan(`${d.count.trim()}${d.unit}`);
  const [every, from] = [Number(d.every), Number(d.from)];
  if (!span || span.n < 1) {
    return 'the time is a whole number';
  }
  if (!Number.isInteger(every) || every < 1 || every > 77) {
    return 'every 1st to 77th Helion';
  }
  if (!Number.isInteger(from) || from < 1 || from > every) {
    return `the first is 1 to ${every}`;
  }
  return d.phases.length ? { app: d.app, for: span, once: d.once, phases: d.phases, every, from } : 'at least one phase';
}

const share = (n: number): string => (n > 0 && n < 0.001 ? 'under 0.1 %' : `${(n * 100).toFixed(1).replace(/\.0$/, '')} %`);

export function MixerEditor({ app, apps }: { app: DeviceAppInfo; apps: readonly DeviceAppInfo[] }) {
  const is = app.settings.program ?? '';
  const [draft, setDraft] = useState<Draft[]>(() => linesOf(is).map(draftOf));
  const [base, setBase] = useState(is);
  const set = useSet();
  const lines = draft.map(lineOf);
  const good = lines.filter((l): l is MixLine => typeof l !== 'string');
  const whole = good.length === lines.length && lines.length > 0;
  const text = whole ? formatProgram(good) : null;
  const touched = text !== base;
  if (is !== base && !touched) {
    // Set somewhere else, and nothing begun here.
    setBase(is);
    setDraft(linesOf(is).map(draftOf));
  }
  const air = whole ? airTime(good) : null;
  const can = apps.filter((a) => a.kind !== 'mixer');
  const change = (id: number, to: Partial<Draft>) => setDraft((d) => d.map((x) => (x.id === id ? { ...x, ...to } : x)));
  const move = (i: number, by: number) =>
    setDraft((d) => {
      const out = [...d];
      const [x] = out.splice(i, 1);
      out.splice(i + by, 0, x!);
      return out;
    });
  return (
    <div className="apps-mixer">
      {draft.map((d, i) => {
        const l = lines[i]!;
        const used = can.find((a) => a.app === d.app);
        return (
          <div className="apps-line" key={d.id} data-line={i}>
            <div className="apps-line-head">
              <Caps>{air ? `air time ${share(air.lines[i]! / air.of)}` : `line ${i + 1}`}</Caps>
              <ButtonRow>
                <Button variant="quiet" disabled={i === 0} aria-label={`Line ${i + 1} up`} onClick={() => move(i, -1)}>
                  Up
                </Button>
                <Button variant="quiet" disabled={i === draft.length - 1} aria-label={`Line ${i + 1} down`} onClick={() => move(i, 1)}>
                  Down
                </Button>
                <Button variant="quiet" data-action="line-remove" onClick={() => setDraft((x) => x.filter((y) => y.id !== d.id))}>
                  Remove
                </Button>
              </ButtonRow>
            </div>
            <div className="apps-line-fields">
              <Select label="App" value={d.app} onChange={(v) => change(d.id, { app: v })} options={[...can.map((a) => ({ value: a.app, label: a.title })), ...(used ? [] : [{ value: d.app, label: d.app }])]} />
              <SpanField label="For" count={d.count} rung={d.unit} rungs={RUNGS} onChange={(count, unit) => change(d.id, { count, unit: unit as SpanUnit })} />
              <Select
                label="How often"
                value={d.once ? 'once' : 'turns'}
                onChange={(v) => change(d.id, { once: v === 'once' })}
                options={[
                  { value: 'turns', label: 'In turns with the others' },
                  { value: 'once', label: 'Once, as a phase begins' },
                ]}
              />
              <TextField label="Every … Helions" inputMode="numeric" value={d.every} onChange={(v) => change(d.id, { every: v, ...(Number(v) < Number(d.from) ? { from: '1' } : {}) })} />
              {Number(d.every) > 1 ? <TextField label={`The first, 1 to ${d.every}`} inputMode="numeric" value={d.from} onChange={(v) => change(d.id, { from: v })} /> : null}
            </div>
            <div className="apps-many">
              {MIX_PHASES.map((p) => (
                <Toggle key={p} label={PHASE_WORDS[p]} checked={d.phases.includes(p)} onChange={(yes) => change(d.id, { phases: MIX_PHASES.filter((x) => (x === p ? yes : d.phases.includes(x))) })} />
              ))}
            </div>
            {typeof l === 'string' ? (
              <p className="ui-field-error" role="alert">
                {l}
              </p>
            ) : used?.content && !used.content.found ? (
              <p className="ash">{used.title} has nothing to show yet: its turns go to the others.</p>
            ) : null}
          </div>
        );
      })}
      {air?.nobody ? <p className="ash">Nobody has {share(air.nobody / air.of)} of the time: the screen is dark then.</p> : null}
      <ButtonRow>
        <Button
          disabled={draft.length >= MIX_LINES_MAX}
          data-action="line-add"
          onClick={() => setDraft((d) => [...d, draftOf({ app: (can.find((a) => !d.some((x) => x.app === a.app)) ?? can[0]!).app, for: { n: 1, unit: 'λ' }, once: false, phases: [...MIX_PHASES], every: 1, from: 1 })])}
        >
          Add an app
        </Button>
        {touched ? (
          <>
            <Button variant="primary" disabled={text === null} busy={set.isPending} data-action="program-save" onClick={() => set.mutate({ app: app.app, name: 'program', value: text! }, { onSuccess: () => setBase(text!) })}>
              Save
            </Button>
            <Button
              variant="quiet"
              onClick={() => {
                setBase(is);
                setDraft(linesOf(is).map(draftOf));
              }}
            >
              Discard
            </Button>
          </>
        ) : null}
      </ButtonRow>
    </div>
  );
}
