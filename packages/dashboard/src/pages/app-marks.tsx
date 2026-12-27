// The two settings that are moments (design device-apps-d3): the period of a Slide Show or a Reader, with how many photos
// or texts it comes to, and the wake schedule of any app. Both are saved with a button: a period half chosen would make
// the devices drop photos and fetch them again.

import { type ReactNode, useState } from 'react';

import {
  type DeviceAppInfo,
  formatMarks,
  formatSpan,
  formatWake,
  MARK_MOMENTS,
  MARK_UNITS,
  markCount,
  type MarkMoment,
  markName,
  type MarkRound,
  type Marks,
  marksOf,
  type MarkUnit,
  markUnit,
  parseMarks,
  parseSpan,
  roundsFor,
  type Setting,
  SPAN_UNITS,
  type SpanUnit,
  unitsIn,
  WAKE_LINES_MAX,
  type WakeLine,
  wakesOf,
} from '@fractonica/protocol/client';

import { useAct } from '../hooks.ts';
import { APPS_REFRESH, ordinal } from '../state/device-apps.ts';
import { Button, ButtonRow, Caps, Select, SpanField, TextField, Toggle } from '../ui/index.ts';

const MOMENT_WORDS: Readonly<Record<MarkMoment, string>> = { ascent: 'Ascent', peak: 'Peak', descent: 'Descent', valley: 'Valley' };
const RUNGS = SPAN_UNITS.map((u) => ({ value: u.letter, label: `${u.letter} · ${u.title}` }));

interface Draft {
  unit: MarkUnit;
  moments: MarkMoment[];
  which: 'each' | 'every' | 'at';
  every: string;
  from: string;
  at: string;
  round: MarkRound;
}
const draftOf = (m: Marks): Draft => ({
  unit: m.unit,
  moments: m.moments,
  which: m.at.length ? 'at' : m.every > 1 ? 'every' : 'each',
  every: String(m.every > 1 ? m.every : 2),
  from: String(m.from),
  at: m.at.join(', '),
  round: m.round,
});
/** As it is written, or what is wrong with it: the one who reads it on the hub reads it here. */
function readDraft(d: Draft): Marks | string {
  if (!d.moments.length) {
    return 'at least one moment';
  }
  const which = d.which === 'at' ? `at ${d.at.replace(/,/g, ' ')}` : d.which === 'every' ? `every ${d.every.trim() || '?'} from ${d.from.trim() || '?'}` : '';
  const p = parseMarks(`${d.unit} ${d.moments.join(' ')} ${which} in ${d.round}`);
  return 'problem' in p ? p.problem : p.marks;
}

function MarksFields({ d, change }: { d: Draft; change: (to: Partial<Draft>) => void }) {
  const unit = markUnit(d.unit);
  const rounds = roundsFor(d.unit);
  const round = rounds.find((r) => r.round === d.round)!;
  const units = unitsIn(d.unit, d.round);
  const first = /^\d+/.exec(d.at.trim())?.[0];
  return (
    <>
      <div className="apps-line-fields">
        <Select
          label="Unit"
          value={d.unit}
          onChange={(v) => {
            const u = markUnit(v as MarkUnit);
            change({ unit: u.unit, round: u.round, moments: u.quarters ? d.moments : ['ascent'], which: 'each', at: '', from: '1', every: '2' });
          }}
          options={MARK_UNITS.map((u) => ({ value: u.unit, label: `${u.letter} · ${u.title}` }))}
        />
        <Select
          label="Which"
          value={d.which}
          onChange={(v) => change({ which: v as Draft['which'] })}
          options={[
            { value: 'each', label: `Each ${unit.title}` },
            { value: 'every', label: 'Every second, third …' },
            { value: 'at', label: 'Only these' },
          ]}
        />
        {d.which === 'every' ? (
          <>
            <TextField label={`Every … ${unit.title}s`} inputMode="numeric" value={d.every} onChange={(every) => change({ every, ...(Number(every) < Number(d.from) ? { from: '1' } : {}) })} />
            <TextField label="The first" inputMode="numeric" value={d.from} onChange={(from) => change({ from })} />
          </>
        ) : null}
        {d.which === 'at' ? (
          <TextField
            label={`Numbers, 1 to ${units}`}
            value={d.at}
            onChange={(at) => change({ at })}
            placeholder="35"
            note={d.unit === 'helion' && d.round === 'nuclide' && first && Number(first) >= 1 ? `The ${ordinal(Number(first))} is the one a clock shows as ${Number(first) - 1}η.` : undefined}
          />
        ) : null}
        {rounds.length > 1 ? (
          <Select label="Counted in a" value={d.round} onChange={(v) => change({ round: v as MarkRound })} options={rounds.map((r) => ({ value: r.round, label: `${r.letter} · ${r.title}` }))} />
        ) : (
          <div className="ui-field">
            <Caps>Counted in a</Caps>
            <span className="apps-fixed">{`${round.letter} · ${round.title}`}</span>
          </div>
        )}
      </div>
      {unit.quarters ? (
        <div className="apps-many">
          {MARK_MOMENTS.map((p) => (
            <Toggle key={p} label={MOMENT_WORDS[p]} checked={d.moments.includes(p)} onChange={(yes) => change({ moments: MARK_MOMENTS.filter((x) => (x === p ? yes : d.moments.includes(x))) })} />
          ))}
        </div>
      ) : null}
    </>
  );
}

const Wrong = ({ children }: { children: ReactNode }) => (
  <p className="ui-field-error" role="alert">
    {children}
  </p>
);

/** What a period comes to: how many there are, and which moment the first few belong to. */
function comesTo(m: Marks, photos: boolean): string {
  const of = markCount(m);
  const round = roundsFor(m.unit).find((r) => r.round === m.round)!.title;
  const { title, quarters } = markUnit(m.unit);
  const names = Array.from({ length: Math.min(of, 3) }, (_, i) => {
    const x = markName(m, i);
    return `${i + 1}: ${ordinal(x.number)} ${title}${quarters ? `, ${x.moment}` : ''}`;
  });
  const lead = photos ? (of === 1 ? 'Needs one photo' : `Needs ${of} photos, numbered 1 to ${of}`) : `Has ${of === 1 ? 'one place' : `${of} places`} for texts`;
  return `${lead}: a whole ${round}. ${names.join(' · ')}${of > 3 ? ' …' : ''}`;
}

export function PeriodEditor({ app, s }: { app: DeviceAppInfo; s: Setting }) {
  const is = app.settings[s.name] ?? '';
  const [draft, setDraft] = useState<Draft>(() => draftOf(marksOf(is)));
  const [base, setBase] = useState(is);
  const set = useAct('device_app_set', { refresh: APPS_REFRESH });
  const m = readDraft(draft);
  const text = typeof m === 'string' ? null : formatMarks(m);
  if (is !== base && (text === base || text === is)) {
    setBase(is);
    if (text !== is) {
      setDraft(draftOf(marksOf(is))); // set somewhere else, and nothing begun here
    }
  }
  const touched = text !== is;
  return (
    <div className="apps-mixer" data-setting={s.name}>
      <Caps>{s.title}</Caps>
      <MarksFields d={draft} change={(to) => setDraft((x) => ({ ...x, ...to }))} />
      {typeof m === 'string' ? <Wrong>{m}</Wrong> : <p className="ash" data-count={markCount(m)}>{comesTo(m, app.kind === 'slide-show')}</p>}
      {touched ? (
        <ButtonRow>
          <Button variant="primary" disabled={text === null} busy={set.isPending} data-action="period-save" onClick={() => set.mutate({ app: app.app, name: s.name, value: text! })}>
            Save
          </Button>
          <Button variant="quiet" onClick={() => setDraft(draftOf(marksOf(is)))}>
            Discard
          </Button>
        </ButtonRow>
      ) : null}
    </div>
  );
}

interface WakeDraft extends Draft {
  id: number;
  stays: boolean;
  count: string;
  rung: SpanUnit;
}
let ids = 0;
const wakeDraft = (l: WakeLine): WakeDraft => ({ ...draftOf(l), id: ++ids, stays: !l.for, count: String(l.for?.n ?? 1), rung: l.for?.unit ?? 'ι' });
function readWake(d: WakeDraft): WakeLine | string {
  const m = readDraft(d);
  const span = d.stays ? null : parseSpan(`${d.count.trim()}${d.rung}`);
  return typeof m === 'string' ? m : !d.stays && (!span || span.n < 1) ? 'the time is a whole number' : { ...m, for: span };
}
/** In a sentence: "At the peak of each Helion, for 1ι." */
function says(l: WakeLine): string {
  const { title, quarters } = markUnit(l.unit);
  const list = (all: readonly string[]) => (all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0]!);
  const round = roundsFor(l.unit).find((r) => r.round === l.round)!.title;
  const which = l.at.length ? `the ${list(l.at.map(ordinal))} ${title} of each ${round}` : l.every > 1 ? `every ${ordinal(l.every)} ${title}, from the ${ordinal(l.from)} of a ${round}` : `each ${title}`;
  return `${quarters ? `At the ${list(l.moments)} of ${which}` : `At the start of ${which}`}, ${l.for ? `for ${formatSpan(l.for)}` : 'until it is closed'}.`;
}

export function WakeEditor({ app, s }: { app: DeviceAppInfo; s: Setting }) {
  const is = app.settings[s.name] ?? '';
  const [draft, setDraft] = useState<WakeDraft[]>(() => wakesOf(is).map(wakeDraft));
  const [base, setBase] = useState(is);
  const set = useAct('device_app_set', { refresh: APPS_REFRESH });
  const lines = draft.map(readWake);
  const good = lines.filter((l): l is WakeLine => typeof l !== 'string');
  const text = good.length === lines.length ? formatWake(good) : null;
  if (is !== base && (text === base || text === is)) {
    setBase(is);
    if (text !== is) {
      setDraft(wakesOf(is).map(wakeDraft));
    }
  }
  const change = (id: number, to: Partial<WakeDraft>) => setDraft((d) => d.map((x) => (x.id === id ? { ...x, ...to } : x)));
  return (
    <div className="apps-mixer" data-setting={s.name}>
      <p className="apps-about">{draft.length ? s.about : `It does not come by itself. ${s.about ?? ''}`}</p>
      {draft.map((d, i) => {
        const l = lines[i]!;
        return (
          <div className="apps-line" key={d.id} data-wake={i}>
            <div className="apps-line-head">
              <Caps>{`line ${i + 1}`}</Caps>
              <Button variant="quiet" data-action="wake-remove" onClick={() => setDraft((x) => x.filter((y) => y.id !== d.id))}>
                Remove
              </Button>
            </div>
            <MarksFields d={d} change={(to) => change(d.id, to)} />
            <div className="apps-line-fields">
              <Select
                label="Stays"
                value={d.stays ? 'closed' : 'time'}
                onChange={(v) => change(d.id, { stays: v === 'closed' })}
                options={[
                  { value: 'time', label: 'For a time' },
                  { value: 'closed', label: 'Until it is closed' },
                ]}
              />
              {d.stays ? null : <SpanField label="For" count={d.count} rung={d.rung} rungs={RUNGS} onChange={(count, rung) => change(d.id, { count, rung: rung as SpanUnit })} />}
            </div>
            {typeof l === 'string' ? <Wrong>{l}</Wrong> : <p className="ash">{says(l)}</p>}
          </div>
        );
      })}
      <ButtonRow>
        <Button disabled={draft.length >= WAKE_LINES_MAX} data-action="wake-add" onClick={() => setDraft((d) => [...d, wakeDraft(wakesOf('helion peak for 1ι')[0]!)])}>
          Add a time
        </Button>
        {text !== is ? (
          <>
            <Button variant="primary" disabled={text === null} busy={set.isPending} data-action="wake-save" onClick={() => set.mutate({ app: app.app, name: s.name, value: text! })}>
              Save
            </Button>
            <Button variant="quiet" onClick={() => setDraft(wakesOf(is).map(wakeDraft))}>
              Discard
            </Button>
          </>
        ) : null}
      </ButtonRow>
    </div>
  );
}
