// The camera's view (design phone-p1 D8): the picture, and under it PHOTO, RECORD and the other camera.
// - The stream is asked for with `keep`, as big as a phone gives it (hd) and as the board is set otherwise.
// - PHOTO and RECORD are the hub's jobs (camera_snap, camera_stream): while a view is open the hub takes them from its
//   stream, so nothing stops for them, and a recording goes on when this page is closed.

import { useEffect, useRef, useState } from 'react';

import { appToken } from '../api/app-token.ts';
import { asOpError } from '../api/rest.ts';
import { StreamClient, type StreamSocketLike, type StreamStart, streamUrl } from '../api/stream.ts';
import { type Job, TERMINAL_JOB_STATUSES } from '../api/types.ts';
import { useAct, useJob } from '../hooks.ts';
import { hubClock, rest } from '../runtime.ts';
import { usePresence } from '../shell/link.ts';
import { capturesUrl, frameUrl, sizeAllowed } from '../state/camera.ts';
import { countText } from '../state/device-units.ts';
import { blockDelayMs, keptWords, lessWords, PaceMeter } from '../state/kept.ts';
import { Button, ErrorLine, engrave, useFractonica, useMode } from '../ui/index.ts';
import { ViewFrame } from './frame.tsx';
import { isPhone, type ViewProps } from './types.ts';
import { isHidden, useKept } from './use-kept.ts';

/** A recording started here ends by itself after this long, if nobody stops it (half an hour). */
const RECORD_MAX_S = 1800;

/** What a photo or a recording left, in one line with its pictures' links. */
interface Made {
  line: string;
  links: { word: string; url: string }[];
}

const decode = (jpeg: Uint8Array): Promise<ImageBitmap> => createImageBitmap(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));

export function CameraView({ detail, inst, mirror, instances, auto, actions, onSwitch }: ViewProps) {
  const core = useFractonica();
  const { earth } = useMode();
  const presence = usePresence()(detail.presence);
  const phone = isPhone(detail);
  const device = `id:${detail.device_id}`;
  const canvas = useRef<HTMLCanvasElement>(null);
  const meter = useRef(new PaceMeter());
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const offset = useRef<number | null>(null);
  offset.current = (detail.router?.clock as { offset_us?: number } | null | undefined)?.offset_us ?? null;

  const max = typeof inst.traits?.max_frame_size === 'string' ? inst.traits.max_frame_size : null;
  const start: StreamStart = { interval_ms: 0, ...(sizeAllowed('hd', max) ? { frame_size: 'hd' as const } : {}) };

  const { kept, start: ask, stop } = useKept({
    deviceId: detail.device_id,
    auto,
    hidden: () => isHidden(canvas.current),
    open: (on) => {
      const client: StreamClient<ImageBitmap> = new StreamClient<ImageBitmap>({
        url: streamUrl(location),
        token: appToken() ?? '',
        device: detail.device_id,
        instance: inst.name,
        start,
        keep: true,
        connect: (url) => new WebSocket(url) as unknown as StreamSocketLike,
        awake: () => !isHidden(canvas.current),
        decode,
        dispose: (image) => image.close(),
        onBlock: (b) => {
          meter.current.block(performance.now(), b.index, 1, blockDelayMs(b.tUs, hubClock.hubNow(), offset.current));
          on.block();
        },
        onFrame: ({ image }) => {
          const el = canvas.current;
          if (el && !client.stopped) {
            if (el.width !== image.width || el.height !== image.height) {
              el.width = image.width;
              el.height = image.height;
              setSize({ width: image.width, height: image.height });
            }
            el.getContext('2d')?.drawImage(image, 0, 0);
          }
          image.close();
        },
        onEvent: (e) => {
          if (e.type === 'welcome' || e.type === 'started') {
            meter.current.reset();
          }
          on.event(e);
        },
      }).start();
      return client;
    },
  });
  const words = keptWords(kept, { phone, presence, of: 'picture' });
  const live = kept.phase === 'live';
  const [pace, setPace] = useState<string | null>(null);
  useEffect(() => {
    if (!earth || !live) {
      setPace(null);
      return;
    }
    const say = () => {
      const p = meter.current.get(performance.now());
      setPace([p.perS === null ? null : `${p.perS.toFixed(0)} pictures/s`, p.delayMs === null ? null : `${p.delayMs.toFixed(0)} ms`, `${p.lost} lost`, size ? `${size.width} × ${size.height}` : null].filter(Boolean).join(' · '));
    };
    say();
    const t = setInterval(say, 1000);
    return () => clearInterval(t);
  }, [earth, live, size]);

  // ---- photo, record ----
  const [made, setMade] = useState<Made | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState<'photo' | 'record' | null>(null);
  const [recording, setRecording] = useState<string | null>(null);
  const job = useJob(recording);
  const cancel = useAct('job_cancel');

  const photo = async () => {
    setBusy('photo');
    setFailed(null);
    setMade(null);
    try {
      const j = (await rest.op('camera_snap', { device, instance: inst.name, wait_s: 30 }, { long: true })) as unknown as Job;
      if (j.error) {
        setFailed(asOpError(j.error));
      } else {
        const url = capturesUrl((j.result as { path?: string } | undefined)?.path);
        setMade({ line: 'The photo is on the hub.', links: url ? [{ word: 'Save', url }] : [] });
      }
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(null);
    }
  };
  const record = async () => {
    setBusy('record');
    setFailed(null);
    setMade(null);
    try {
      const j = (await rest.op('camera_stream', { device, instance: inst.name, seconds: RECORD_MAX_S, interval_ms: 0, to: 'hub', live: true, wait_s: 0 })) as unknown as Job;
      setRecording(j.job_id);
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    if (!recording || !job || !TERMINAL_JOB_STATUSES.has(job.status)) {
      return;
    }
    setRecording(null);
    if (job.status === 'failed') {
      setFailed(asOpError(job.error));
      return;
    }
    const r = (job.result ?? {}) as { path?: string; frames?: number; first_index?: number; last_index?: number };
    const n = r.frames ?? 0;
    const link = (word: string, at: number | undefined) => {
      const url = r.path && at !== undefined ? frameUrl(r.path, at) : null;
      return url ? [{ word, url }] : [];
    };
    setMade({ line: `The recording is on the hub: ${countText(core, n)} picture${n === 1 ? '' : 's'}.`, links: [...link('First', r.first_index), ...link('Last', r.last_index)] });
  }, [recording, job, core]);

  const cameras = instances.filter((i) => i.cap === 'fr.camera');
  const other = cameras.length > 1 ? cameras[(cameras.findIndex((i) => i.name === inst.name) + 1) % cameras.length] : undefined;
  return (
    <ViewFrame
      alias={detail.alias}
      instance={inst.name}
      kind="camera"
      words={words}
      since={kept.since}
      less={lessWords(mirror.less, phone)}
      pace={pace}
      actions={actions}
      note={
        failed ? (
          <ErrorLine error={failed} />
        ) : made ? (
          <p className="view-made" role="status">
            <span>{made.line}</span>
            {made.links.map((l) => (
              <a key={l.word} className="ui-button" data-variant="quiet" href={l.url} target="_blank" rel="noreferrer" {...(l.word === 'Save' ? { download: '' } : {})}>
                <span className="ui-button-text">{engrave(l.word)}</span>
              </a>
            ))}
          </p>
        ) : null
      }
      controls={
        <>
          {words.start ? (
            <Button variant={auto ? 'default' : 'primary'} onClick={ask} data-action="start">
              Start
            </Button>
          ) : null}
          <Button variant="quiet" onClick={photo} disabled={!live} busy={busy === 'photo'} data-action="photo">
            Photo
          </Button>
          {recording ? (
            <Button variant="quiet" onClick={() => cancel.mutate({ job_id: recording })} busy={cancel.isPending} data-action="record-stop" aria-pressed>
              Stop recording
            </Button>
          ) : (
            <Button variant="quiet" onClick={record} disabled={!live} busy={busy === 'record'} data-action="record">
              Record
            </Button>
          )}
          {other && onSwitch ? (
            <Button variant="quiet" onClick={() => onSwitch(other.name)} disabled={recording !== null} aria-label={`Show ${other.name} here`} data-action="switch">
              {other.name}
            </Button>
          ) : null}
          {words.start ? null : (
            <Button variant="quiet" onClick={stop} data-action="stop">
              Stop
            </Button>
          )}
        </>
      }
    >
      <canvas ref={canvas} className="view-picture" role="img" aria-label={`the picture of ${detail.alias} ${inst.name}`} data-had={size ? '' : undefined} />
    </ViewFrame>
  );
}
