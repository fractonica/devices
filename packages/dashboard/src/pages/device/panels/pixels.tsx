// The fr.pixels panel (design pixels-p1 D7): a Pixels block over the generic readings and actions.
// - Headline: on or off, the solid colour, and the effect that runs ("as last seen" while the device is away).
// - Quick: the on/off ring (`set {on}`), as fr.led's.
// - Lens: the Pixels block over GenericBody: what shows now and the chain in words; a colour well (`set {color}`); the
//   effects (state/pixels.ts) and STOP; on an 8 x 8 matrix, four pictures (`bitmap`). Brightness is the generic
//   Readings' slider (brightness is linked to set), and configure, fill, pixels and a play with every field are the
//   generic Actions' forms. No button says "Send".

import './pixels.css';

import { useState } from 'react';

import { useAct } from '../../../hooks.ts';
import { commandDoes } from '../../../state/cap-words.ts';
import { chainWords, EFFECTS, effectWords, PICTURES, pictureData, picturesFit } from '../../../state/pixels.ts';
import { Button, ButtonRow, engrave, Section } from '../../../ui/index.ts';
import { ColourDisc, ColourWell, OnOff } from '../bits.tsx';
import { PropSwitch } from '../controls.tsx';
import type { CapPanel, CapPanelProps } from '../panels.ts';
import { GenericBody, isAway } from './generic.tsx';

const CAP = 'fr.pixels';
/** The commands this page runs (the block, and the generic forms under it); Engineering says so for them. */
const COVERS = ['configure', 'set', 'fill', 'pixels', 'bitmap', 'play', 'stop'] as const;
/** What the block runs itself and the generic Actions leave out: STOP (a button with no fields). */
const SKIP = ['stop'] as const;

/** command_send on this chain; an answer other than OK is a toast (the LED panel's way). */
function usePixelsAct(inst: string) {
  return useAct('command_send', {
    done: (r) => (r.results[0]?.status === 'ok' ? undefined : { tone: 'warn', title: `${inst}: ${r.results[0]?.status.replace(/_/g, ' ') ?? 'no answer'}`, ...(r.results[0]?.error ? { body: r.results[0].error } : {}) }),
  });
}

function PixelsHeadline({ detail, mirror }: CapPanelProps) {
  if (typeof mirror.on !== 'boolean') {
    return <span className="ash">not reported yet</span>;
  }
  const away = isAway(detail.presence);
  const effect = effectWords(mirror.effect);
  return (
    <span className={away ? 'dev-headline ash' : 'dev-headline'} data-stale={away ? 'true' : undefined}>
      <OnOff value={mirror.on} />
      {mirror.on && !away && !effect && typeof mirror.color === 'number' ? <ColourDisc value={mirror.color} size={10} /> : null}
      {mirror.on && effect ? <span className={away ? 'ash' : 'pixels-effect-word'}>{effect}</span> : null}
      {away ? <span className="dev-headline-note">as last seen</span> : null}
    </span>
  );
}

/** The Overview row's one control: on/off. */
function PixelsQuick({ detail, inst, mirror }: CapPanelProps) {
  const act = usePixelsAct(inst.name);
  return (
    <PropSwitch
      bare
      checked={typeof mirror.on === 'boolean' ? mirror.on : undefined}
      disabled={isAway(detail.presence) || act.isPending}
      label={`${inst.name} on`}
      onChange={(on) => act.mutate({ selector: `id:${detail.device_id}`, command: `${inst.name}.set`, args: { on } })}
    />
  );
}

function PixelsBlock({ detail, inst, mirror }: CapPanelProps) {
  const deviceId = detail.device_id;
  const name = inst.name;
  const away = isAway(detail.presence);
  const act = usePixelsAct(name);
  const [pressed, setPressed] = useState<string | null>(null);
  const effect = effectWords(mirror.effect);
  const chain = chainWords(mirror);
  const colour = typeof mirror.color === 'number' ? mirror.color : 0;

  const run = (key: string, command: string, args: Record<string, unknown> = {}) => {
    setPressed(key);
    act.mutate({ selector: `id:${deviceId}`, command: `${name}.${command}`, args });
  };
  const busy = (key: string) => act.isPending && pressed === key;

  return (
    <Section title="Pixels">
      <div className="pixels" data-pixels-block={name}>
        <p className="pixels-now">
          {typeof mirror.on === 'boolean' ? <OnOff value={mirror.on} /> : <span className="ash">not reported yet</span>}
          <span className={effect ? 'pixels-effect-word' : 'ash'} data-pixels="effect">
            {effect ?? 'steady'}
          </span>
          {chain ? <span className="ash" data-pixels="chain">{chain}</span> : null}
        </p>
        <div className="pixels-group" data-pixels-group="colour">
          <span className="pixels-label caps">{engrave('colour')}</span>
          <ColourWell value={colour} disabled={away} label={`Colour of ${name}`} onChange={(c) => run('colour', 'set', { on: true, color: c })} />
        </div>
        <div className="pixels-group" data-pixels-group="effects">
          <span className="pixels-label caps">{engrave('effects')}</span>
          <ButtonRow>
            {EFFECTS.map((e) => (
              <Button key={e.key} variant="quiet" busy={busy(e.key)} disabled={away} data-effect={e.key} title={commandDoes(CAP, 'play', name) ?? undefined} aria-label={`Play ${e.words} on ${name}`} onClick={() => run(e.key, 'play', e.args)}>
                {e.words}
              </Button>
            ))}
          </ButtonRow>
        </div>
        {picturesFit(mirror) ? (
          <div className="pixels-group" data-pixels-group="pictures">
            <span className="pixels-label caps">{engrave('pictures')}</span>
            <ButtonRow>
              {PICTURES.map((p) => (
                <Button key={p.key} variant="quiet" busy={busy(p.key)} disabled={away} data-picture={p.key} title={commandDoes(CAP, 'bitmap', name) ?? undefined} aria-label={`Draw a ${p.words} on ${name}`} onClick={() => run(p.key, 'bitmap', { data: pictureData(p), color: colour || 0xffffff })}>
                  {p.words}
                </Button>
              ))}
            </ButtonRow>
          </div>
        ) : null}
        <ButtonRow>
          <Button busy={busy('stop')} disabled={away} data-pixels="stop" title={commandDoes(CAP, 'stop', name) ?? undefined} aria-label={`Stop the effect on ${name}`} onClick={() => run('stop', 'stop')}>
            stop
          </Button>
        </ButtonRow>
      </div>
    </Section>
  );
}

function PixelsLens(props: CapPanelProps) {
  return (
    <div className="pixels-lens">
      <PixelsBlock {...props} />
      <GenericBody {...props} skip={SKIP} />
    </div>
  );
}

export const PIXELS_PANEL: CapPanel = { Lens: PixelsLens, Headline: PixelsHeadline, Quick: PixelsQuick, covers: COVERS };
