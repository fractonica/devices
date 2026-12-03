// The pins of an instrument in a line (design wiring-w2 D3): PinList (each GPIO and the driver's word for it), and
// WiredLine, what an instrument page says under its caption: WIRED TO GPIO 13 · WIRING ›. Shared by the Wiring page
// (page-wiring.tsx) and the instrument pages (page-lens.tsx); the Overview's rows carry the short form (state/pins.ts
// pinsShort).

import './wiring.css';

import { Link } from '@tanstack/react-router';

import { pinNote, type PinView } from '../../state/pins.ts';
import { engrave } from '../../ui/index.ts';

/** Past this many a stacked list stands in two columns (a camera's 18) rather than one long one. */
const STACK_COLUMN_MAX = 6;

/**
 * An instrument's pins, each its GPIO in bone and the driver's word for it in ash; they wrap, or with `stack` stand one
 * under another (in two columns past STACK_COLUMN_MAX).
 */
export function PinList({ pins, stack = false }: { pins: readonly PinView[]; stack?: boolean }) {
  return (
    <span className="dev-wiring-pins" data-stack={stack ? (pins.length > STACK_COLUMN_MAX ? 'two' : 'one') : undefined}>
      {pins.map((p, i) => {
        const note = pinNote(p);
        return (
          <span key={`${p.gpio}:${p.role}:${i}`} className="dev-wiring-pin" data-gpio={p.gpio}>
            <span className="dev-wiring-gpio">GPIO {p.gpio}</span>
            {p.role && p.role !== 'gpio' ? <span className="dev-wiring-role"> {p.role}</span> : null}
            {note ? <span className="dev-wiring-role"> ({note})</span> : null}
          </span>
        );
      })}
    </span>
  );
}

/**
 * Under an instrument page's caption: the GPIOs it is wired to, `from its profile` when the hub read them there and not
 * in the build it runs, and the way to the device's Wiring page. Nothing for an instrument without pins.
 */
export function WiredLine({ alias, instance, pins, fromProfile }: { alias: string; instance: string; pins: readonly PinView[] | undefined; fromProfile: boolean }) {
  if (!pins?.length) {
    return null;
  }
  return (
    <p className="dev-wired" data-wired={instance}>
      <span className="caps">{engrave('wired to')}</span>
      <PinList pins={pins} />
      {fromProfile ? <span className="dev-wiring-role">from its profile</span> : null}
      <Link to="/devices/$id/wiring" params={{ id: alias }} className="dev-wired-more caps" data-link="wiring">
        {engrave('wiring ›')}
      </Link>
    </p>
  );
}
