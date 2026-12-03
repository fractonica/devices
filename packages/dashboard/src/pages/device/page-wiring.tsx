// /devices/$id/wiring (design wiring-w2 D3): which GPIO each instrument of the device uses, from device_pins. First
// where the pins come from (the firmware it runs, else its profile as the checkout has it now, with the hub's note and
// the instruments that differ), then the instruments with their pins, every GPIO in use, the board's header rows with
// what sits on each position (pin 1 first), the free pins left for a new part, and the wiring guides that are about
// the device. Builder PAGE owns it.

import { Link } from '@tanstack/react-router';

import { opMissing } from '../../api/rest.ts';
import type { DeviceDetail, OpOutput } from '../../api/types.ts';
import { useOp } from '../../hooks.ts';
import { benchSearch } from '../../state/bench-view.ts';
import { capWord } from '../../state/instruments.ts';
import { byGpio, guidesFor, headerSlots, offHeader, sourceWords, userText } from '../../state/pins.ts';
import { Bead, Caps, EmptyState, engrave, ErrorLine, Pending, Row, Section, useHubText } from '../../ui/index.ts';
import { DeviceFrame } from './frame.tsx';
import { PinList } from './pins.tsx';
import { NOT_INSTRUMENTS } from './use-instruments.ts';
import { useDevicePins } from './use-pins.ts';

type PinsAnswer = OpOutput<'device_pins'>;

/** A board-entry bind (leds.red, cameras.main) says the part is the board's own; a gpio.N or a pin map says nothing more. */
function bindWords(bind: string | null): string | null {
  return bind && !/^gpio\.|^\{/.test(bind) ? `the board’s ${bind}` : null;
}

function Source({ view }: { view: PinsAnswer }) {
  const said = useHubText();
  const bead = view.source === 'build' ? 'online' : view.source === 'profile' ? 'waiting' : 'idle';
  return (
    <div className="dev-wiring-source" data-pins-source={view.source}>
      <p className="dev-wiring-from">
        <Bead state={bead} label={sourceWords(view.source, view.profile)} />
        <span className="caps">{engrave(`pins ${sourceWords(view.source, view.profile)}`)}</span>
        {view.board_name || view.board ? <span className="dev-wiring-board">{said(view.board_name ?? view.board ?? '')}</span> : null}
      </p>
      {view.note ? <p className="dev-wiring-note">{said(view.note)}</p> : null}
      {view.drift.length ? (
        <p className="dev-wiring-note" data-drift="">
          Its profile and the firmware it runs differ in {view.drift.join(', ')}: the pins of {view.drift.length === 1 ? 'that one' : 'those'} may not be these.
        </p>
      ) : null}
    </div>
  );
}

function Instruments({ view, alias }: { view: PinsAnswer; alias: string }) {
  const wired = view.instances.filter((i) => i.pins.length > 0);
  return (
    <Section title="Instruments" aside={<Caps>{`${wired.length}`}</Caps>}>
      {wired.length ? (
        wired.map((i) => (
          <Row
            key={i.name}
            id={`pins:${i.name}`}
            name={i.name}
            sub={[capWord(i.cap), bindWords(i.bind)].filter(Boolean).join(' · ')}
            value={<PinList pins={i.pins} stack={i.pins.length > 2} />}
            {...(NOT_INSTRUMENTS.includes(i.cap) ? {} : { to: '/devices/$id/$instance', params: { id: alias, instance: i.name } })}
          />
        ))
      ) : (
        <Row label="None" value={<span className="ash">no instrument of it uses a GPIO</span>} />
      )}
    </Section>
  );
}

function ByGpio({ view }: { view: PinsAnswer }) {
  const rows = byGpio(view);
  return (
    <Section title="By GPIO" aside={<Caps>{`${rows.length} in use`}</Caps>}>
      {rows.map((r) => (
        <Row
          key={r.gpio}
          id={`gpio:${r.gpio}`}
          name={<span className="dev-wiring-gpio">GPIO {r.gpio}</span>}
          value={r.users.map(userText).join(', ')}
          extra={r.users.some((u) => u.note) ? r.users.map((u) => u.note).filter(Boolean).join(', ') : undefined}
        />
      ))}
      <Row
        label="Free"
        id="gpio:free"
        value={
          view.free.length ? (
            <span className="dev-wiring-pins">
              {view.free.map((g) => (
                <span key={g} className="dev-wiring-free dev-wiring-pin">{`GPIO ${g}`}</span>
              ))}
            </span>
          ) : (
            <span className="ash">none left</span>
          )
        }
        extra="the board’s free pins no instrument uses"
      />
    </Section>
  );
}

const CONFIDENCE: Record<string, string> = {
  M: 'The board file read these positions off a photo or a seller’s drawing: check them on the board before soldering.',
  L: 'The board file is not sure of these positions: check them on the board before soldering.',
};

function Headers({ view }: { view: PinsAnswer }) {
  const rows = headerSlots(view);
  if (!rows.length) {
    return null;
  }
  const off = offHeader(view);
  return (
    <Section title="On the board" aside={<Caps>pin 1 first</Caps>} body="loose">
      <div className="dev-wiring-headers">
        {rows.map((h) => (
          <div key={h.name} className="dev-wiring-header" data-header={h.name}>
            <p className="dev-wiring-header-name caps">{engrave(h.name)}</p>
            <ol className="dev-wiring-slots">
              {h.slots.map((s) => (
                <li key={s.pos} className="dev-wiring-slot" data-used={s.users.length ? '' : undefined} data-free={s.free ? '' : undefined}>
                  <span className="dev-wiring-pos">{s.pos}</span>
                  <span className="dev-wiring-label">{s.label}</span>
                  <span className="dev-wiring-who">{s.users.length ? s.users.map(userText).join(', ') : s.free ? 'free' : ''}</span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      {off.length ? <p className="dev-wiring-note">Not on a header: {off.map((g) => `GPIO ${g}`).join(', ')} (the module’s own, or the board’s parts).</p> : null}
      {view.headers_confidence && CONFIDENCE[view.headers_confidence] ? <p className="dev-wiring-note">{CONFIDENCE[view.headers_confidence]}</p> : null}
    </Section>
  );
}

function Guides({ alias, profile }: { alias: string; profile: string | null }) {
  const q = useOp('wiring_list', {});
  const guides = guidesFor(q.data?.guides ?? [], alias, profile);
  if (!guides.length) {
    return null;
  }
  return (
    <Section title="Wiring guides" aside={<Caps>{`${guides.length}`}</Caps>}>
      {guides.map((g) => (
        <Row
          key={g.id}
          id={`guide:${g.id}`}
          name={
            <Link to="/bench" search={benchSearch({ view: 'guide', id: g.id }) as never} className="dev-inline-link">
              {g.title}
            </Link>
          }
          sub={g.summary}
          value={`${g.done} of ${g.steps} steps`}
        />
      ))}
    </Section>
  );
}

export function WiringBody({ detail, view }: { detail: DeviceDetail; view: PinsAnswer }) {
  return (
    <div className="dev-wiring" aria-label={`${detail.alias} wiring`}>
      <Source view={view} />
      {view.source === 'none' ? null : (
        <div className="dev-wiring-grid">
          <div className="dev-wiring-col">
            <Instruments view={view} alias={detail.alias} />
            <ByGpio view={view} />
          </div>
          <div className="dev-wiring-col">
            <Headers view={view} />
            <Guides alias={detail.alias} profile={view.profile} />
          </div>
        </div>
      )}
    </div>
  );
}

function Wiring({ detail }: { detail: DeviceDetail }) {
  const { query, view } = useDevicePins(detail);
  if (view) {
    return <WiringBody detail={detail} view={view} />;
  }
  if (query.error && opMissing(query.error)) {
    return (
      <EmptyState title="This hub does not say which pins yet">
        It runs from before the Wiring page. Restart it (fr hub restart) to see which GPIO each instrument uses.
      </EmptyState>
    );
  }
  if (query.error) {
    return <ErrorLine error={query.error} what="Its pins" fix={{ label: 'Try again', onClick: () => void query.refetch(), busy: query.isFetching }} />;
  }
  return <Pending what="its pins" />;
}

export function DeviceWiringPage() {
  return <DeviceFrame section="wiring">{(d) => <Wiring detail={d} />}</DeviceFrame>;
}
