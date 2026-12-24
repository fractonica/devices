// SHOW, on the page of a screen that is a page itself (fr.display trait `page`: a browser or a phone that is a device;
// designs web-device-w1 D4 and screen-s1): what to put there. A text, a question, one of the clock's faces, another
// device's camera, microphone or values live, or an address: the ops screen_show and widget_show, as `fr screen` and
// `fr ask`. Under it what was asked there last, with the answers. A file of this computer goes by `fr screen`, which has
// the disk; its line is there to copy.

import './show.css';

import { useState } from 'react';

import { useAct, useOp } from '../../../hooks.ts';
import { byPresenceThenAlias } from '../../../state/device-link.ts';
import { answerText, askWidget, FACES, type Said, SHOW_WHAT, showInput, type ShowWhat, showWhy, WIDGET_WORDS, widgetName } from '../../../state/screen-show.ts';
import { Button, ButtonRow, Chip, ChipRow, Code, CopyButton, ErrorLine, Pending, Row, Section, Select, TextField, useHubText } from '../../../ui/index.ts';
import { ColourWell } from '../bits.tsx';
import type { CapPanelProps } from '../panels.ts';
import { useInstrumentRows } from '../use-instruments.ts';
import { isAway } from './generic.tsx';

/** A device of the fleet and one of its instruments, as `<device>/<instance>`. */
function PickView({ self, value, onChange }: { self: string; value: string; onChange: (v: string) => void }) {
  const q = useOp('device_list', {});
  const devices = (q.data?.devices ?? []).filter((d) => d.device_id !== self).sort(byPresenceThenAlias);
  const [chosen, setChosen] = useState<string | null>(null);
  const id = chosen ?? devices[0]?.device_id;
  const detail = useOp('device_get', { device: `id:${id ?? ''}` }, { enabled: !!id });
  const { instruments, pending } = useInstrumentRows(detail.data);
  if (!q.data) {
    return q.error ? <ErrorLine error={q.error} what="The device list" /> : <Pending what="the registry" />;
  }
  if (!devices.length) {
    return <p className="ash">The hub knows no other device yet.</p>;
  }
  const alias = detail.data?.alias ?? '';
  return (
    <>
      <Select
        label="Device"
        value={id ?? ''}
        onChange={(next) => {
          setChosen(next);
          onChange('');
        }}
        options={devices.map((d) => ({ value: d.device_id, label: d.presence === 'online' ? d.alias : `${d.alias} · ${d.presence === 'offline' ? 'offline' : 'not known'}` }))}
      />
      {!detail.data || pending ? (
        <Pending what="its instruments" />
      ) : (
        <ChipRow label={`Instruments of ${alias}`}>
          {instruments.map(({ inst }) => (
            <Chip key={inst.name} pressed={value === `${alias}/${inst.name}`} onToggle={() => onChange(`${alias}/${inst.name}`)}>
              {inst.name}
            </Chip>
          ))}
        </ChipRow>
      )}
    </>
  );
}

const ASKED = 5;

/** One that was asked: how it stands, and what was answered. */
function AskedRow({ id }: { id: string }) {
  const q = useOp('widget_get', { widget_id: id, spec: true });
  const end = useAct('widget_end', { refresh: ['widget_get'] });
  const words = useHubText();
  const w = q.data;
  if (!w) {
    return q.error ? <ErrorLine error={q.error} what="A question" /> : null;
  }
  const answers = Object.entries(w.answers ?? {});
  const open = w.state === 'waiting' || w.state === 'shown';
  return (
    <Row
      id={`widget-${id}`}
      name={words(widgetName(w))}
      sub={`${WIDGET_WORDS[w.state]}${w.quiz ? ` · ${w.quiz.right} of ${w.quiz.of} right` : ''}${w.state === 'waiting' && w.why ? ` · ${words(w.why)}` : ''}`}
      actions={
        open ? (
          <Button variant="quiet" busy={end.isPending} onClick={() => end.mutate({ widget_id: id })} data-action="widget-end">
            Take it off
          </Button>
        ) : (
          <CopyButton text={`fr widget get ${id}`} what="the fr command that prints the answers" />
        )
      }
    >
      {answers.length ? (
        <span className="show-answers">
          {answers.map(([name, v]) => (
            <span key={name}>
              {answers.length > 1 ? <span className="ash">{words(name)} </span> : null}
              {words(answerText(v))}
            </span>
          ))}
        </span>
      ) : null}
    </Row>
  );
}

/** What was asked on this screen last. */
function Asked({ device }: { device: string }) {
  const q = useOp('widget_list', { device, limit: ASKED });
  const all = q.data?.widgets ?? [];
  if (!all.length) {
    return null;
  }
  return (
    <Section title="Asked here">
      {all.map((w) => (
        <AskedRow key={w.widget_id} id={w.widget_id} />
      ))}
    </Section>
  );
}

export function ShowBlock({ detail, inst }: Pick<CapPanelProps, 'detail' | 'inst'>) {
  const show = useAct('screen_show', { quiet: () => true });
  const ask = useAct('widget_show', { quiet: () => true, refresh: ['widget_list'] });
  const [what, setWhat] = useState<ShowWhat>('text');
  const [said, setSaid] = useState<Said>({ text: '', ask: '', options: '', face: 'instrument', emoji: '', color: 0xffffff, view: '', url: '' });
  const set = (part: Partial<typeof said>) => setSaid((s) => ({ ...s, ...part }));
  const away = isAway(detail.presence);
  const why = showWhy(what, said);
  const on = { device: `id:${detail.device_id}`, instance: inst.name };
  const line = `fr screen ${detail.alias} image picture.jpg`;
  const error = what === 'question' ? ask.error : show.error;
  return (
    <>
      <Section title="Show" body="loose">
        <form
          className="show"
          data-show={inst.name}
          onSubmit={(e) => {
            e.preventDefault();
            if (why) {
              return;
            }
            if (what === 'question') {
              ask.mutate({ ...on, widget: askWidget(said) }); // a device that is away gets it when it is back
            } else if (!away) {
              show.mutate({ ...on, ...showInput(what, said) });
            }
          }}
        >
          <ChipRow label="What to show">
            {SHOW_WHAT.map((w) => (
              <Chip key={w.what} pressed={what === w.what} onToggle={() => setWhat(w.what)}>
                {w.label}
              </Chip>
            ))}
          </ChipRow>
          {what === 'text' ? (
            <>
              <TextField label="Words" value={said.text} onChange={(text) => set({ text })} placeholder="Dinner is ready" maxLength={1000} autoComplete="off" />
              <TextField label="Emoji" value={said.emoji} onChange={(emoji) => set({ emoji })} maxLength={16} autoComplete="off" />
              <ColourWell label="Colour of the words" value={said.color} onChange={(color) => set({ color })} />
            </>
          ) : what === 'question' ? (
            <>
              <TextField label="Question" value={said.ask} onChange={(v) => set({ ask: v })} placeholder="What shall we cook?" maxLength={300} autoComplete="off" />
              <TextField label="Answers to choose from" value={said.options} onChange={(options) => set({ options })} placeholder="Soup, Tacos" maxLength={1000} autoComplete="off" note="A comma between them. Without any, whoever answers types." />
            </>
          ) : what === 'clock' ? (
            <ChipRow label="The clock's face">
              {FACES.map((f) => (
                <Chip key={f.face} pressed={said.face === f.face} onToggle={() => set({ face: f.face })}>
                  {f.label}
                </Chip>
              ))}
            </ChipRow>
          ) : what === 'view' ? (
            <PickView self={detail.device_id} value={said.view} onChange={(view) => set({ view })} />
          ) : (
            <TextField label="Address" value={said.url} onChange={(url) => set({ url })} placeholder="https://" mono autoComplete="off" note="A site that forbids being shown inside another page stays empty." />
          )}
          <ButtonRow>
            <Button type="submit" busy={show.isPending || ask.isPending} disabled={(away && what !== 'question') || why !== null} data-action="show" title={why ?? undefined}>
              {what === 'question' ? 'Ask it' : 'Show it'}
            </Button>
            <Button variant="quiet" disabled={away || show.isPending} onClick={() => show.mutate({ ...on, what: 'clock' })} data-action="show-clock">
              Clock
            </Button>
          </ButtonRow>
          {error ? <ErrorLine error={error} what={what === 'question' ? 'The question' : 'Show'} /> : null}
          <div className="show-file">
            <span className="ash">A picture, a film, a sound or a page of your own, from the command line:</span>
            <Code>{line}</Code>
            <CopyButton text={line} what="the fr command that shows a picture" />
          </div>
        </form>
      </Section>
      <Asked device={on.device} />
    </>
  );
}
