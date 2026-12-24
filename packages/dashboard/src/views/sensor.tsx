// A sensor's view (design phone-p1 D8, device-app D9): a row a channel with its last moments and its value, a needle for
// a heading, a horizon for an attitude (state/sensor.ts has what is not drawing).
// - Point at the traces and every row says what it was at that moment. HOLD keeps the moment on the page while the
//   stream goes on; what is held is dimmed and says so.
// - RECORD keeps what this page sees and saves it as a CSV when it is stopped, as the microphone's view does with sound.
//   A recording that needs no page is the hub's sensor_record.
// - A quiet sensor (a phone's place) says something only when it is asked: its view opens with READ and START, and
//   starts nothing by itself, also not in a window or on the wall.
// - Before anything streams the values are the ones the device reports by itself, about one a second.

import { type PointerEvent, type RefObject, useEffect, useRef, useState } from 'react';

import { appToken } from '../api/app-token.ts';
import { SampleClient, type StreamSocketLike, streamUrl } from '../api/stream.ts';
import { useAct } from '../hooks.ts';
import { usePresence } from '../shell/link.ts';
import { keptWords, PaceMeter } from '../state/kept.ts';
import { channelsOf, dialsOf, gapMsAt, groupRanges, groupsOf, mirrorValues, readingText, type SensorChannel, SensorTake, SensorTraces, spanMsAt, unitOfChannel, unrolled, valuesAt, viewRate } from '../state/sensor.ts';
import type { TracePoint } from '../state/trace.ts';
import { Button, Earth, engrave, FTime, Reading, Span, useHubText, useMode } from '../ui/index.ts';
import { ViewFrame } from './frame.tsx';
import { fileWord, saveFile } from './save.ts';
import { Trace } from './trace.tsx';
import { isPhone, type ViewProps } from './types.ts';
import { isHidden, useKept } from './use-kept.ts';

/** How often the numbers change: fast enough to follow, slow enough to read. */
const SAY_MS = 250;

/** A channel's value: the number, and its unit in Earth mode. */
export function ChannelValue({ channel, value, unit = true }: { channel: Pick<SensorChannel, 'quantity'>; value: number | null; unit?: boolean }) {
  const u = unitOfChannel(channel);
  return (
    <span className="view-value">
      <Reading text={readingText(value, channel.quantity)} />
      {unit && u && value !== null ? <Earth className="view-unit">{u}</Earth> : null}
    </span>
  );
}

type Draw = RefObject<(() => void) | null>;
type Values = () => readonly (number | null)[];

/** Sets a dial's hands whenever something came, at most once a frame of the screen it is on (views/trace.tsx). */
function useHands(draw: Draw, hand: RefObject<SVGElement | null>, set: () => void): void {
  const latest = useRef(set);
  latest.current = set;
  useEffect(() => {
    let asked = 0;
    const win = () => hand.current?.ownerDocument.defaultView ?? window;
    draw.current = () => {
      asked ||= win().requestAnimationFrame(() => {
        asked = 0;
        latest.current();
      });
    };
    latest.current();
    return () => {
      draw.current = null;
    };
  }, [draw, hand]);
  // whatever else changed: the values the device reports by itself, an answer
  useEffect(() => latest.current());
}

const TICKS = Array.from({ length: 24 }, (_, i) => i * 15);

/** Which way it points: north is up, the needle is the device. */
function Compass({ at, values, draw }: { at: number; values: Values; draw: Draw }) {
  const needle = useRef<SVGGElement>(null);
  useHands(draw, needle, () => {
    const v = values()[at];
    needle.current?.setAttribute('transform', `rotate(${v ?? 0})`);
    needle.current?.toggleAttribute('data-none', v === null || v === undefined);
  });
  return (
    <svg className="view-dial" viewBox="-50 -56 100 106" role="img" aria-label="a compass: the needle is where the device points">
      <circle r="44" className="view-dial-ring" />
      {TICKS.map((t) => (
        <line key={t} y1="-44" y2={t % 90 ? -40.5 : -36} transform={`rotate(${t})`} className="view-dial-tick" />
      ))}
      <text y="-48" className="view-dial-word">
        N
      </text>
      <g ref={needle} className="view-dial-hand">
        <line y1="12" y2="-33" />
        <path d="M-3.4 -28 L0 -36 L3.4 -28" />
      </g>
    </svg>
  );
}

/** How it lies: the ground below the horizon, the two marks are the device. Flat on its back is level. */
function Horizon({ roll, pitch, values, draw }: { roll: number; pitch: number; values: Values; draw: Draw }) {
  const ground = useRef<SVGGElement>(null);
  useHands(draw, ground, () => {
    const v = values();
    const none = v[roll] == null || v[pitch] == null;
    const y = Math.max(-44, Math.min(44, ((v[pitch] ?? 0) / 90) * 44));
    ground.current?.setAttribute('transform', `rotate(${-(v[roll] ?? 0)}) translate(0 ${y})`);
    ground.current?.toggleAttribute('data-none', none);
  });
  return (
    <svg className="view-dial" viewBox="-50 -50 100 100" role="img" aria-label="a horizon: how the device is tilted">
      <clipPath id="view-horizon">
        <circle r="44" />
      </clipPath>
      <g clipPath="url(#view-horizon)">
        <g ref={ground} className="view-dial-hand">
          <rect x="-100" width="200" height="200" className="view-dial-ground" />
          <line x1="-100" x2="100" />
        </g>
      </g>
      <circle r="44" className="view-dial-ring" />
      <path d="M-30 0 H-14 M14 0 H30 M0 -1.6 V1.6" className="view-dial-mark" />
    </svg>
  );
}

export function SensorView({ detail, inst, mirror, auto, actions }: ViewProps) {
  const { earth } = useMode();
  const say = useHubText();
  const presence = usePresence()(detail.presence);
  const quiet = inst.traits?.quiet === true;
  const box = useRef<HTMLDivElement>(null);
  const traces = useRef(new SensorTraces());
  const meter = useRef(new PaceMeter());
  const take = useRef<SensorTake | null>(null);
  const [recording, setRecording] = useState(false);
  const [saved, setSaved] = useState<{ us: number; samples: number; lost: number } | null>(null);

  const finish = () => {
    const t = take.current;
    take.current = null;
    setRecording(false);
    if (t && t.samples > 0) {
      saveFile(new TextEncoder().encode(t.csv()), 'text/csv', `${fileWord(detail.alias)}-${fileWord(inst.name)}-${Math.floor(Date.now() / 1000)}.csv`);
      setSaved({ us: t.seconds * 1e6, samples: t.samples, lost: t.lost });
    }
  };

  const redraw = useRef<() => void>(() => {});
  const { kept, start, stop } = useKept({
    deviceId: detail.device_id,
    // not before the device's traits are here: until then nobody knows whether it is a quiet one
    auto: auto && inst.traits !== null && !quiet,
    hidden: () => !take.current && isHidden(box.current),
    open: (on) =>
      new SampleClient({
        url: streamUrl(location),
        token: appToken() ?? '',
        device: detail.device_id,
        instance: inst.name,
        start: { rate_hz: viewRate(inst.traits) },
        keep: true,
        connect: (url) => new WebSocket(url) as unknown as StreamSocketLike,
        onSamples: (b) => {
          const now = performance.now();
          if (!traces.current.block(b, now)) {
            return;
          }
          meter.current.block(now, b.firstIndex, b.tUs.length);
          redraw.current();
          if (take.current && !take.current.add(b, Date.now())) {
            finish(); // as long as a page may keep, or it measures something else now
          }
          on.block();
        },
        onEvent: (e) => {
          if (e.type === 'welcome' || e.type === 'started') {
            if (e.stream) {
              traces.current.use(channelsOf(e.stream, {}));
            }
            traces.current.cut();
            meter.current.reset();
            take.current?.cut();
          }
          on.event(e);
        },
      }).start(),
  });
  const words = keptWords(kept, { phone: isPhone(detail), presence, of: 'readings' });
  const live = kept.phase === 'live';

  // the last stream's channels stay with its traces when it is over
  const streamed = useRef(kept.stream);
  streamed.current = kept.stream ?? streamed.current;
  const channels = channelsOf(streamed.current, mirror);
  const shape = channels.map((c) => `${c.name}:${c.quantity}`).join(' ');
  const rate = streamed.current?.rate_hz ?? viewRate(inst.traits);
  const spanMs = spanMsAt(rate);
  const gapMs = gapMsAt(rate);

  // ---- the moment shown: held, pointed at, or now ----
  const [held, setHeld] = useState<{ points: TracePoint[][]; at: number; since: number } | null>(null);
  const mark = useRef<number | null>(null);
  /** This drawing's points, lines and scales, made once for all the rows. */
  const frame = useRef<{ points: TracePoint[][]; lines: TracePoint[][]; end: number; ranges: Map<number, { low: number; high: number }> } | null>(null);
  const heldRef = useRef(held);
  heldRef.current = held;
  const groups = groupsOf(channels);
  const scene = () => {
    if (!frame.current) {
      const points = heldRef.current?.points ?? traces.current.points(spanMs);
      const lines = points.map((p, i) => (channels[i]?.quantity === 'angle' ? unrolled(p) : p));
      const ranges = new Map<number, { low: number; high: number }>();
      for (const g of groups) {
        groupRanges(g.quantity, g.rows.map((c) => lines[c.index] ?? [])).forEach((r, i) => ranges.set(g.rows[i]!.index, r));
      }
      frame.current = { points, lines, end: heldRef.current?.at ?? traces.current.last ?? 0, ranges };
    }
    return frame.current;
  };
  const draws = useRef<Draw[]>([]);
  const drawOf = (i: number): Draw => (draws.current[i] ??= { current: null });
  redraw.current = () => {
    if (!heldRef.current) {
      frame.current = null;
      draws.current.forEach((d) => d.current?.());
    }
  };
  const repaint = () => {
    frame.current = null;
    draws.current.forEach((d) => d.current?.());
  };
  const repaintRef = useRef(repaint);
  repaintRef.current = repaint;
  useEffect(() => repaintRef.current(), [held, shape, spanMs]);

  const [answer, setAnswer] = useState<{ values: (number | null)[]; at: number } | null>(null);
  const ask = useAct('sensor_read', {
    done: (r) => {
      setAnswer({ values: channels.map((c) => r.channels.find((x) => x.name === c.name)?.value ?? null), at: Date.now() - r.age_ms });
      return undefined;
    },
  });
  const streaming = traces.current.last !== null && (live || held !== null || kept.phase !== 'off');
  const reported = mirrorValues(channels, mirror);
  const current: Values = () => {
    if (streaming || held) {
      if (mark.current !== null || held) {
        const s = scene();
        return valuesAt(s.points, s.end - (mark.current === null ? 0 : (1 - mark.current) * spanMs), gapMs);
      }
      return traces.current.now;
    }
    return quiet ? (answer?.values ?? channels.map(() => null)) : reported;
  };
  const values = current();
  // current: what stands there is what it measures now, or was read when the note says
  const fresh = held === null && (live || (kept.phase === 'off' && presence === 'online' && (quiet ? answer !== null : mirror.access === 'open')));

  // the numbers follow the stream at a pace a person can read
  const [, tick] = useState(0);
  useEffect(() => {
    if (!live && !recording) {
      return;
    }
    const t = setInterval(() => tick((n) => n + 1), SAY_MS);
    return () => clearInterval(t);
  }, [live, recording]);
  const [pace, setPace] = useState<string | null>(null);
  useEffect(() => {
    if (!earth || !live) {
      setPace(null);
      return;
    }
    const told = () => setPace(`${rate} Hz · ${meter.current.get(performance.now()).lost} samples lost`);
    told();
    const t = setInterval(told, 1000);
    return () => clearInterval(t);
  }, [earth, live, rate]);

  const hold = () => setHeld(held ? null : { points: traces.current.points(spanMs), at: traces.current.last ?? 0, since: Date.now() });
  const record = () => {
    if (take.current) {
      finish();
      return;
    }
    setSaved(null);
    take.current = new SensorTake(channels);
    setRecording(true);
  };
  useEffect(() => {
    if (!recording) {
      return;
    }
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', stay);
    return () => removeEventListener('beforeunload', stay);
  }, [recording]);
  // the view goes (another page of the dashboard, a tile taken off): what was recorded is saved, not lost
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => () => finishRef.current(), []);

  const point = (e: PointerEvent<HTMLElement>) => {
    const row = (e.target as Element).closest<HTMLElement>('.view-channel-trace');
    const r = row?.getBoundingClientRect();
    mark.current = r && r.width > 3 && streaming ? Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width - 3))) : null;
    repaint();
    tick((n) => n + 1);
  };
  const leave = () => {
    if (mark.current !== null) {
      mark.current = null;
      repaint();
      tick((n) => n + 1);
    }
  };

  const dials = dialsOf(channels);
  const note =
    recording || saved || held || (quiet && kept.phase === 'off' && answer) || (!live && words.line) ? (
      <p className="view-made" role="status">
        {!live && words.line ? <span>{say(words.line)}</span> : null}
        {held ? (
          <span>
            held <FTime at={new Date(held.since)} form="relative" />
          </span>
        ) : null}
        {quiet && kept.phase === 'off' && answer ? (
          <span>
            read <FTime at={new Date(answer.at)} form="relative" />
          </span>
        ) : null}
        {recording ? (
          <span>
            recording <Span us={(take.current?.seconds ?? 0) * 1e6} />
          </span>
        ) : saved ? (
          <span>
            saved as a file <Span us={saved.us} />, {saved.samples} samples{saved.lost ? `, ${saved.lost} lost` : ''}
          </span>
        ) : null}
      </p>
    ) : null;
  return (
    <ViewFrame
      alias={detail.alias}
      instance={inst.name}
      kind="sensor"
      words={words}
      since={kept.since}
      pace={pace}
      actions={actions}
      over={false}
      note={note}
      controls={
        <>
          {words.start ? (
            <Button variant={auto ? 'default' : 'primary'} onClick={start} data-action="start">
              Start
            </Button>
          ) : null}
          {quiet && words.start ? (
            <Button variant="quiet" busy={ask.isPending} disabled={presence === 'offline'} onClick={() => ask.mutate({ device: `id:${detail.device_id}`, instance: inst.name })} data-action="read">
              Read
            </Button>
          ) : null}
          <Button variant="quiet" onClick={hold} disabled={!held && !live} aria-pressed={held !== null} data-action="hold">
            {held ? 'Go on' : 'Hold'}
          </Button>
          <Button variant="quiet" onClick={record} disabled={!recording && !live} aria-pressed={recording} data-action={recording ? 'record-stop' : 'record'}>
            {recording ? 'Stop recording' : 'Record'}
          </Button>
          {words.start ? null : (
            <Button variant="quiet" onClick={stop} data-action="stop">
              Stop
            </Button>
          )}
        </>
      }
    >
      <div ref={box} className="view-sensor" data-fresh={fresh ? '' : undefined} data-held={held ? '' : undefined}>
        {dials.heading !== null || dials.attitude ? (
          <div className="view-dials">
            {dials.heading !== null ? <Compass at={dials.heading} values={current} draw={drawOf(channels.length)} /> : null}
            {dials.attitude ? <Horizon {...dials.attitude} values={current} draw={drawOf(channels.length + 1)} /> : null}
          </div>
        ) : null}
        {channels.length ? (
          <div className="view-channels" onPointerMove={point} onPointerDown={point} onPointerLeave={leave}>
            {groups.map((g) => (
              <div key={`${g.quantity}-${g.rows[0]!.name}`} className="view-group">
                {g.rows.length > 1 ? (
                  <p className="view-group-head">
                    <span className="caps">{engrave(g.words)}</span>
                    {g.unit ? <Earth>{g.unit}</Earth> : null}
                  </p>
                ) : null}
                {g.rows.map((c) => (
                  <div key={c.name} className="view-channel" data-channel={c.name}>
                    <span className="view-channel-name">{c.name.replaceAll('_', ' ')}</span>
                    <span className="view-channel-trace">
                      <Trace
                        points={() => scene().lines[c.index] ?? []}
                        spanMs={spanMs}
                        gapMs={gapMs}
                        range={() => scene().ranges.get(c.index) ?? { low: 0, high: 1 }}
                        mark={() => mark.current}
                        label={`${c.name}, its last moments`}
                        draw={drawOf(c.index)}
                      />
                    </span>
                    <ChannelValue channel={c} value={values[c.index] ?? null} unit={g.rows.length === 1} />
                  </div>
                ))}
              </div>
            ))}
            {streaming ? (
              <p className="view-span">
                <span aria-hidden="true" />
                <span>
                  <Span us={(mark.current === null ? 1 : 1 - mark.current) * spanMs * 1000} /> {held ? 'before it was held' : 'ago'}
                </span>
              </p>
            ) : null}
          </div>
        ) : (
          <p className="ash">It has not said yet what it measures.</p>
        )}
      </div>
    </ViewFrame>
  );
}
