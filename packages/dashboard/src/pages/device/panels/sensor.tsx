// The fr.sensor panel (design device-app D9): the sensor's view, the same as in a window and on the wall. Its values
// stand there before anything streams (the device says them now and then by itself), so the generic readings, which have
// them as whole numbers of a small unit, are left out; the raw commands are in Engineering.

import { heldBack } from '../../../state/access.ts';
import { channelsOf, headlineOf, mirrorValues } from '../../../state/sensor.ts';
import { ChannelValue, SensorView } from '../../../views/sensor.tsx';
import type { CapPanel, CapPanelProps } from '../panels.ts';
import { DocText, isAway, LensFoot } from './generic.tsx';

function SensorLens(props: CapPanelProps) {
  return (
    <div className="dev-lens">
      <div className="dev-lens-main">
        <div className="view-inline" data-free="">
          <SensorView {...props} auto={false} />
        </div>
      </div>
      <div className="dev-lens-side">
        <DocText className="dev-summary" text={props.cap.summary} />
        <LensFoot alias={props.detail.alias} inst={props.inst.name} />
      </div>
    </div>
  );
}

/** What it measures now, in a row: a heading, an attitude, or its first two values. */
function SensorHeadline({ detail, inst, mirror }: CapPanelProps) {
  const note = heldBack(mirror.access) ?? (inst.traits?.quiet === true ? 'only when asked' : null);
  const channels = channelsOf(null, mirror);
  const values = mirrorValues(channels, mirror);
  const shown = headlineOf(channels).filter((c) => values[c.index] !== null);
  if (note || !shown.length) {
    return <span className="ash">{note ?? 'not reported yet'}</span>;
  }
  const away = isAway(detail.presence);
  return (
    <span className={away ? 'dev-headline ash' : 'dev-headline'} data-stale={away ? 'true' : undefined}>
      {shown.map((c) => (
        <span key={c.name}>
          {c.name === inst.name ? null : <span className="ash">{c.name} </span>}
          <ChannelValue channel={c} value={values[c.index]!} />
        </span>
      ))}
      {away ? <span className="dev-headline-note">as last seen</span> : null}
    </span>
  );
}

export const SENSOR_PANEL: CapPanel = { Lens: SensorLens, Headline: SensorHeadline, covers: ['read'] };
