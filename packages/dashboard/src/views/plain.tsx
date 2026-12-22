// The view of an instrument that has none of its own (design phone-p1 D8): its readings from the catalog, a number with
// its last values as a trace, what a command sets with its control, and its other commands. So every instrument of
// every board opens in a window. Readings come over the live link as they change; no stream runs for them.

import type { CatalogProperty } from '@fractonica/protocol/gen';

import { useLive } from '../hooks.ts';
import { usePresence } from '../shell/link.ts';
import { memberWords } from '../state/cap-words.ts';
import { numericOf, type PropertyLink, propertyLink } from '../state/device-controls.ts';
import { lastInstanceEvent } from '../state/device-link.ts';
import { fieldWords } from '../state/device-units.ts';
import type { KeptWords } from '../state/kept.ts';
import type { PropPoint } from '../state/live.ts';
import { CommandForm, PlainAction } from '../pages/device/command-form.tsx';
import { panelFor } from '../pages/device/panels.ts';
import { actionCommands, isAway, PropertyControl, PropertyValue } from '../pages/device/panels/generic.tsx';
import { engrave, FTime } from '../ui/index.ts';
import { ViewFrame } from './frame.tsx';
import { Trace } from './trace.tsx';
import { isPhone, type ViewProps } from './types.ts';
import '../pages/device.css';

/** What the head says of a device whose readings are shown: whether they are current. */
export function presenceWords(presence: string | null | undefined, phone: boolean): KeptWords {
  const w = (word: string, bead: KeptWords['bead'], since = true): KeptWords => ({ word, bead, since, line: null, start: false });
  switch (presence) {
    case 'online':
      return w('live', 'online', false);
    case 'suspect':
      return w('gone quiet', 'waiting');
    case 'not_known':
      return w('the hub does not answer', 'offline', false);
    case 'offline':
      return w(phone ? 'not connected' : 'offline', 'offline');
    default:
      return w('not heard yet', 'idle', false);
  }
}

const NO_POINTS: readonly PropPoint[] = [];

function Reading({ props, prop, link }: { props: ViewProps; prop: CatalogProperty; link: PropertyLink | null }) {
  const { detail, inst, cap, mirror } = props;
  const key = `${inst.name}.${prop.name}`;
  const history = useLive((s) => s.history[detail.device_id]?.[key]) ?? NO_POINTS;
  const value = mirror[prop.name];
  const words = memberWords(cap.name, prop).words;
  const numeric = typeof value === 'number' && prop.type !== 'bool' && prop.type !== 'rgb' && !cap.types[prop.type];
  const points = numeric ? history.flatMap((p) => (numericOf(p.value) === null ? [] : [{ t: p.t_hub_us / 1000, v: numericOf(p.value)! }])) : [];
  // a trace of what changed: a setting that never moved says nothing as a line
  const span = points.some((p) => p.v !== points[0]!.v) ? Math.max(1000, points.at(-1)!.t - points[0]!.t) : 0;
  return (
    <div className="view-reading" data-property={key}>
      <span className="view-reading-line">
        <span className="caps label">{engrave(words)}</span>
        <span className="view-reading-value">
          {link ? (
            <PropertyControl deviceId={detail.device_id} inst={inst.name} cap={cap} prop={prop} link={link} value={value} mirror={mirror} disabled={isAway(detail.presence)} />
          ) : (
            <PropertyValue cap={cap} prop={prop} value={value} />
          )}
        </span>
      </span>
      {span ? <Trace points={() => points} spanMs={span} gapMs={Infinity} label={`${words}, its last ${points.length} values`} /> : null}
    </div>
  );
}

/** What an instrument's page draws for its capability (pages/device/panels.ts), whole, in a view's frame. */
export function PanelView(props: ViewProps) {
  const { detail, inst, cap, actions } = props;
  const presence = usePresence()(detail.presence);
  const { Lens } = panelFor(cap.name);
  return (
    <ViewFrame alias={detail.alias} instance={inst.name} kind="plain" words={presenceWords(presence, isPhone(detail))} since={detail.last_seen ? Date.parse(detail.last_seen) : null} actions={actions} over={false}>
      <div className="view-panel">
        <Lens {...props} />
      </div>
    </ViewFrame>
  );
}

export function PlainView(props: ViewProps) {
  const { detail, inst, cap, members, mirror, actions } = props;
  const presence = usePresence()(detail.presence);
  const away = isAway(detail.presence);
  const links = members.properties.map((p) => propertyLink(cap, members.commands, p));
  const { plain, forms } = actionCommands(
    cap,
    members.commands,
    links.filter((l): l is PropertyLink => l !== null),
  );
  const last = useLive((s) => lastInstanceEvent(s.events, detail.device_id, inst.name));
  return (
    <ViewFrame alias={detail.alias} instance={inst.name} kind="plain" words={presenceWords(presence, isPhone(detail))} since={detail.last_seen ? Date.parse(detail.last_seen) : null} actions={actions} over={false}>
      <div className="view-plain">
        {members.properties.map((p, i) => (
          <Reading key={p.name} props={props} prop={p} link={links[i] ?? null} />
        ))}
        {members.events.length ? (
          <div className="view-reading">
            <span className="view-reading-line">
              <span className="caps label">{engrave('last')}</span>
              <span className="view-reading-value">
                {last ? (
                  <>
                    <span>{fieldWords(last.member ?? last.type.slice(inst.name.length + 1))}</span> <FTime at={last.t_hub_us} form="relative" />
                  </>
                ) : (
                  <span className="ash">nothing has come yet</span>
                )}
              </span>
            </span>
          </div>
        ) : null}
        {plain.map((c) => (
          <PlainAction key={c.name} deviceId={detail.device_id} inst={inst.name} cap={cap.name} cmd={c} disabled={away} />
        ))}
        {forms.map((c) => (
          <CommandForm key={c.name} deviceId={detail.device_id} inst={inst.name} cap={cap} cmd={c} mirror={mirror} disabled={away} />
        ))}
      </div>
    </ViewFrame>
  );
}
