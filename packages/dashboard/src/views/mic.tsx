// The microphone's view (design phone-p1 D8): the level as a trace, and under it LISTEN and RECORD.
// - Every block of the sound comes here; LISTEN plays it (api/sound-player.ts; a browser starts sound only after a
//   press on the page).
// - RECORD keeps what this page hears and saves it as a WAV when it is stopped (state/sound.ts Take): it needs no length
//   beforehand and is a file on this computer at once. It lives on this page, so closing the page asks first. A
//   recording that needs no page is the hub's audio_record.
// - Hidden, the stream goes on only while somebody listens or records: a level nobody sees keeps no microphone open.

import { useEffect, useRef, useState } from 'react';

import { appToken } from '../api/app-token.ts';
import { type SoundContext, SoundPlayer } from '../api/sound-player.ts';
import { SoundClient, type StreamSocketLike, streamUrl } from '../api/stream.ts';
import { usePresence } from '../shell/link.ts';
import { keptWords, PaceMeter } from '../state/kept.ts';
import { levelsOf, Take } from '../state/sound.ts';
import { TraceBuffer } from '../state/trace.ts';
import { Button, Span, useMode } from '../ui/index.ts';
import { ViewFrame } from './frame.tsx';
import { fileWord, saveFile } from './save.ts';
import { Trace } from './trace.tsx';
import { isPhone, type ViewProps } from './types.ts';
import { isHidden, useKept } from './use-kept.ts';

/** The trace's length, and its values (one for each 40 ms of sound). */
const SPAN_MS = 30_000;
const LEVELS = 1200;
/** The trace's bottom and top, dBFS: a quiet room lies near the bottom. */
const RANGE = { low: -72, high: 0 };

export function MicView({ detail, inst, auto, actions }: ViewProps) {
  const { earth } = useMode();
  const presence = usePresence()(detail.presence);
  const levels = useRef(new TraceBuffer(LEVELS));
  const draw = useRef<(() => void) | null>(null);
  const meter = useRef(new PaceMeter());
  const box = useRef<HTMLDivElement>(null);
  const rate = useRef<number>(typeof inst.config?.sample_hz === 'number' ? inst.config.sample_hz : 16_000);
  const lastDb = useRef<number | null>(null);
  /** The level's own clock, ms: the samples' where they follow one another, so a burst after a stall is drawn as it was. */
  const clock = useRef<{ next: number; at: number } | null>(null);

  const player = useRef<SoundPlayer | null>(null);
  const [listening, setListening] = useState(false);
  const take = useRef<{ take: Take; startedAt: number; lastAt: number; cut: boolean } | null>(null);
  const [recording, setRecording] = useState<number | null>(null);
  const [saved, setSaved] = useState<{ us: number; lostUs: number } | null>(null);

  const finish = () => {
    const t = take.current;
    take.current = null;
    setRecording(null);
    if (t && t.take.samples > 0) {
      saveFile(t.take.wav(), 'audio/wav', `${fileWord(detail.alias)}-${fileWord(inst.name)}-${Math.floor(t.startedAt / 1000)}.wav`);
      setSaved({ us: t.take.seconds * 1e6, lostUs: (t.take.lost / t.take.sampleHz) * 1e6 });
    }
  };

  const { kept, start, stop } = useKept({
    deviceId: detail.device_id,
    auto,
    hidden: () => !player.current && !take.current && isHidden(box.current),
    open: (on) =>
      new SoundClient({
        url: streamUrl(location),
        token: appToken() ?? '',
        device: detail.device_id,
        instance: inst.name,
        start: {},
        keep: true,
        connect: (url) => new WebSocket(url) as unknown as StreamSocketLike,
        onSound: (b) => {
          const now = performance.now();
          const ms = (b.samples.length * 1000) / b.sampleHz;
          rate.current = b.sampleHz;
          meter.current.block(now, b.firstSample, b.samples.length);
          const c = clock.current;
          const follows = c !== null && c.next === b.firstSample && Math.abs(now - ms - c.at) < 2000;
          const from = follows ? c.at : Math.max(now - ms, levels.current.last ?? 0);
          for (const l of levelsOf(b.samples, b.sampleHz)) {
            levels.current.push(from + l.atMs, l.dbfs);
            lastDb.current = l.dbfs;
          }
          clock.current = { next: (b.firstSample + b.samples.length) >>> 0, at: from + ms };
          draw.current?.();
          player.current?.push(b.samples, b.sampleHz);
          const t = take.current;
          if (t) {
            if (t.cut && t.take.samples > 0) {
              t.take.silence(Math.max(0, now - t.lastAt - ms) / 1000);
            }
            t.cut = false;
            t.lastAt = now;
            if (!t.take.add(b)) {
              finish(); // as long as a page may keep, or the sound's rate changed
            }
          }
          on.block();
        },
        onEvent: (e) => {
          if (e.type === 'welcome' || e.type === 'started') {
            meter.current.reset();
            clock.current = null;
            if (take.current) {
              take.current.take.cut();
              take.current.cut = true;
            }
          }
          on.event(e);
        },
      }).start(),
  });
  const words = keptWords(kept, { phone: isPhone(detail), presence, of: 'sound' });
  const live = kept.phase === 'live';

  useEffect(() => () => player.current?.close(), []);
  const listen = () => {
    if (player.current) {
      player.current.close();
      player.current = null;
      setListening(false);
      return;
    }
    const p = new SoundPlayer((hz) => new AudioContext({ sampleRate: hz, latencyHint: 'interactive' }) as unknown as SoundContext);
    p.resume(rate.current);
    player.current = p;
    setListening(true);
  };
  const record = () => {
    if (take.current) {
      finish();
      return;
    }
    setSaved(null);
    take.current = { take: new Take(), startedAt: Date.now(), lastAt: performance.now(), cut: false };
    setRecording(performance.now());
  };
  useEffect(() => {
    if (recording === null) {
      return;
    }
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', ask);
    return () => removeEventListener('beforeunload', ask);
  }, [recording]);
  // the view goes (another page of the dashboard, a tile taken off): what was recorded is saved, not lost
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => () => finishRef.current(), []);

  const [, tick] = useState(0);
  const [pace, setPace] = useState<string | null>(null);
  useEffect(() => {
    if (!(earth && live) && recording === null) {
      setPace(null);
      return;
    }
    const say = () => {
      const p = meter.current.get(performance.now());
      setPace(earth && live ? [lastDb.current === null ? null : `${lastDb.current.toFixed(0).replace('-', '−')} dBFS`, `${rate.current / 1000} kHz`, `${p.lost} samples lost`].filter(Boolean).join(' · ') : null);
      tick((n) => n + 1);
    };
    say();
    const t = setInterval(say, 500);
    return () => clearInterval(t);
  }, [earth, live, recording]);

  return (
    <ViewFrame
      alias={detail.alias}
      instance={inst.name}
      kind="microphone"
      words={words}
      since={kept.since}
      pace={pace}
      actions={actions}
      note={
        recording !== null ? (
          <p className="view-made" role="status">
            <span>recording</span> <Span us={(take.current?.take.seconds ?? 0) * 1e6} />
          </p>
        ) : saved ? (
          <p className="view-made" role="status">
            <span>saved as a file</span> <Span us={saved.us} />
            {saved.lostUs > 0 ? (
              <span>
                silence for <Span us={saved.lostUs} /> that never came
              </span>
            ) : null}
          </p>
        ) : null
      }
      controls={
        <>
          {words.start ? (
            <Button variant={auto ? 'default' : 'primary'} onClick={start} data-action="start">
              Start
            </Button>
          ) : null}
          <Button variant="quiet" onClick={listen} disabled={!listening && !live} aria-pressed={listening} data-action="listen">
            {listening ? 'Stop listening' : 'Listen'}
          </Button>
          <Button variant="quiet" onClick={record} disabled={recording === null && !live} aria-pressed={recording !== null} data-action={recording === null ? 'record' : 'record-stop'}>
            {recording === null ? 'Record' : 'Stop recording'}
          </Button>
          {words.start ? null : (
            <Button variant="quiet" onClick={stop} data-action="stop">
              Stop
            </Button>
          )}
        </>
      }
    >
      <div ref={box} className="view-level">
        <Trace points={() => levels.current.since((levels.current.last ?? 0) - SPAN_MS)} spanMs={SPAN_MS} gapMs={250} range={RANGE} label={`the level of ${detail.alias} ${inst.name}`} draw={draw} />
      </div>
    </ViewFrame>
  );
}
