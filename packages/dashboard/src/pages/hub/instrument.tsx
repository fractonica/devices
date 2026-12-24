// The present as the iOS app's NOW shows it (state/hub-instrument.ts, state/hub-earth.ts): the running Helion's name and
// what it means between the two discs of the mirrored Earth, and under them the Helion's ring with the Earth as the Moon
// sees it in its middle. The ring is SVG, the Earth lies in three canvases over it, placed in percent of the same box, so
// that all of it scales as one.
//
// It redraws at the instant the core says something next changes, or when its fastest ink has moved half a unit
// (nextDraw: seconds apart), never on a poll; the Earth once a Flavon. Outside the catalogue (or while the core loads)
// it stays engraved.

import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from 'react';

import type { Core } from '@fractonica/time/browser';

import { theme } from '../../design/hub-tokens.ts';
import { paintEarths } from '../../state/hub-earth.ts';
import { createFace, REFERENCE, type Square } from '../../state/hub-instrument.ts';

/** The core's present, redrawn at `wake` (a timer to that instant on the core's clock). */
function usePresent(core: Core | null, wake: bigint | null, at?: bigint): bigint | null {
  const [t, setT] = useState<bigint | null>(() => at ?? (core ? core.frc.now() : null));
  const read = () => {
    if (core && at === undefined) {
      setT(core.frc.now());
    }
  };
  const ref = useRef(read);
  ref.current = read;
  useEffect(() => {
    ref.current();
  }, [core]);
  useEffect(() => {
    if (!core || wake === null) {
      return;
    }
    const ms = Number(wake - core.frc.now()) / 1000;
    const timer = setTimeout(() => ref.current(), Math.max(0, Math.min(ms + 1, 2 ** 31 - 1)));
    return () => clearTimeout(timer);
  }, [core, wake]);
  // a hidden tab's timers are throttled: catch up when it is shown again
  useEffect(() => {
    const show = () => document.visibilityState === 'visible' && ref.current();
    document.addEventListener('visibilitychange', show);
    return () => document.removeEventListener('visibilitychange', show);
  }, []);
  return t;
}

/** The engraved plate shown while the core loads: carrier and bezel, nothing lit. */
export function InstrumentPlaceholder({ label = 'The present: the temporal core is loading' }: { label?: string }) {
  return (
    <figure className="hub-inst" role="img" aria-label={label} data-state="loading">
      <svg viewBox="-135 -197 270 332" aria-hidden="true">
        <circle className="i-etch2" r={REFERENCE.R} strokeWidth={0.75} />
        <circle className="i-etch2" r={REFERENCE.R * 0.71} strokeWidth={0.75} />
      </svg>
    </figure>
  );
}

const place = (s: Square): CSSProperties => ({ left: `${s.left}%`, top: `${s.top}%`, width: `${s.width}%` });

/** `at` freezes the instrument at an instant (a test, a specimen); without it, it shows the present. A canvas starts as one square dot, so that it is a square before it is painted. */
export function Instrument({ core, at }: { core: Core; at?: bigint }) {
  const glowId = useId().replace(/:/g, '');
  const face = useMemo(() => createFace(core), [core]);
  const g = face.geometry;
  const [wake, setWake] = useState<bigint | null>(null);
  const t = usePresent(core, wake, at);
  const reading = useMemo(() => (t === null ? null : face.read(t)), [face, t]);
  useEffect(() => {
    setWake(reading ? face.next(reading) : null);
  }, [face, reading]);

  const whole = useRef<HTMLCanvasElement>(null);
  const left = useRef<HTMLCanvasElement>(null);
  const right = useRef<HTMLCanvasElement>(null);
  const flavon = reading?.flavon ?? null;
  useEffect(() => {
    const paint = () => {
      if (whole.current && left.current && right.current) {
        paintEarths(core, flavon, [whole.current]);
        paintEarths(core, flavon, [left.current, right.current]);
      }
    };
    paint();
    if (!whole.current || typeof ResizeObserver === 'undefined') {
      return;
    }
    const seen = new ResizeObserver(paint);
    seen.observe(whole.current);
    return () => seen.disconnect();
  }, [core, flavon, reading === null]);

  if (!reading) {
    return <InstrumentPlaceholder />;
  }
  const { glow } = theme();
  const title = face.title(reading);
  const filter = `url(#${glowId})`;
  return (
    <figure className="hub-inst" role="img" aria-label={reading.label} data-state={reading.lit ? 'lit' : 'engraved'} data-helion={reading.helion?.number}>
      <svg viewBox={g.box.join(' ')} aria-hidden="true">
        <defs>
          <filter id={glowId} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur in="SourceGraphic" stdDeviation={glow.sigmaPhone} result="blur" />
            <feComponentTransfer in="blur" result="soft">
              <feFuncA type="linear" slope={glow.arc} />
            </feComponentTransfer>
            <feMerge>
              <feMergeNode in="soft" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {face.marks(reading, theme()).map((m) => {
          const props = { className: m.cls.replace(/\S+/, 'i-$&'), strokeWidth: m.w, opacity: m.o, filter: m.glow ? filter : undefined };
          return m.d === undefined ? <circle key={m.id} {...props} cx={m.cx} cy={m.cy} r={m.r} /> : <path key={m.id} {...props} d={m.d} />;
        })}
        {title ? (
          <>
            <text className="i-name" y={title.name.y} fontSize={title.name.size}>
              {title.name.text}
            </text>
            <text className="i-meaning" y={title.meaning.y} fontSize={title.meaning.size}>
              {title.meaning.text}
            </text>
          </>
        ) : null}
      </svg>
      <canvas ref={whole} width={1} height={1} style={place(g.earth)} aria-hidden="true" />
      <canvas ref={left} width={1} height={1} style={place(g.pair[0])} aria-hidden="true" />
      <canvas ref={right} width={1} height={1} style={place(g.pair[1])} aria-hidden="true" />
    </figure>
  );
}
