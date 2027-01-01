// How an entry of the Feed is drawn (design flow-f1 D3). Every entry a capture or a flow sends has a type of its owner's
// (`feed.<type>`) and a medium: what it is made of. A type with a look of its own is one line in TYPES; any other is
// drawn as its medium, so a new type shows at once. The row around it (when, which board, title and text) is the page's.

import { createContext, type ReactNode, useContext, useState } from 'react';

import { feedMedium, type FeedMedium, feedType, feedWords, type RecordView } from '@fractonica/protocol/client';

import { memberValueText, memberWords } from '../../state/cap-words.ts';
import { blobUrl, levelStrokes, mediaOf } from '../../state/feed-view.ts';
import { Button, Earth, engrave, Reading, Span, useFractonica, useHubText } from '../../ui/index.ts';
import { Curve } from './curve.tsx';

/** One entry: its record, and its title as the page shows it (for labels). */
export type Draw = (p: { r: RecordView; title: string }) => ReactNode;

/** Whether an entry is shown opened: what plays begins at once (the one entry a person chose on the wave). */
export const Opened = createContext(false);

/** A record's files: photos, videos behind their poster, sounds; anything else by its name. */
export function Files({ r, title }: { r: RecordView; title: string }) {
  const media = mediaOf(r);
  const opened = useContext(Opened);
  const [open, setOpen] = useState<string | null>(() => (opened ? (media[0]?.play?.hash ?? media[0]?.photo ?? null) : null));
  if (!media.length) {
    return null;
  }
  return (
    <div className="feed-media">
      {media.map((m, i) => {
        const id = m.play?.hash ?? m.photo ?? `${i}`;
        const label = [title, m.name].filter(Boolean).join(', ');
        if (m.play?.what === 'audio') {
          return <audio key={id} controls preload="none" src={blobUrl(m.play.hash)} aria-label={label} />;
        }
        if (m.play && open === id) {
          return (
            <div key={id} className="feed-playing" data-open="">
              <video controls autoPlay playsInline src={blobUrl(m.play.hash)} poster={m.still ? blobUrl(m.still, 640) : undefined} aria-label={label} />
              <Button variant="quiet" onClick={() => setOpen(null)}>
                Close
              </Button>
            </div>
          );
        }
        if (m.play || m.photo) {
          return (
            <button key={id} type="button" className="feed-still" data-open={open === id ? '' : undefined} aria-pressed={open === id} aria-label={m.play ? `Play ${label}` : label} onClick={() => setOpen((o) => (o === id ? null : id))}>
              {m.still ? <img src={blobUrl(m.still, open === id ? 1280 : 320)} alt="" loading="lazy" style={m.ratio ? { aspectRatio: m.ratio } : undefined} /> : null}
              {m.play ? <span className="feed-still-word caps">{engrave('play')}</span> : null}
            </button>
          );
        }
        return (
          <span key={id} className="feed-file">
            {m.name}
          </span>
        );
      })}
    </div>
  );
}

/** A video or a timelapse, with how long the camera filmed. */
function Film({ r, title }: { r: RecordView; title: string }) {
  const say = useHubText();
  return (
    <>
      <p className="feed-said">
        {say(feedWords({ kind: r.kind, data: r.data }))}
        {r.end !== null && r.end > r.time ? (
          <>
            {', filmed for '}
            <Span us={Math.round((r.end - r.time) * 1e6)} />
          </>
        ) : null}
      </p>
      <Files r={r} title={title} />
    </>
  );
}

/** A recording: how loud it was over its length, how long it is, and the player. */
function Sound({ r, title }: { r: RecordView; title: string }) {
  const say = useHubText();
  const strokes = levelStrokes(r, 288, 36);
  return (
    <>
      <p className="feed-said">
        {say(feedWords({ kind: r.kind, data: r.data }))}
        {r.end !== null && r.end > r.time ? (
          <>
            {' of '}
            <Span us={Math.round((r.end - r.time) * 1e6)} />
          </>
        ) : null}
      </p>
      {strokes ? (
        <svg className="feed-levels" viewBox="0 0 288 36" preserveAspectRatio="none" aria-hidden="true">
          <path d={strokes} />
        </svg>
      ) : null}
      <Files r={r} title={title} />
    </>
  );
}

/** One value as it was. */
function Value({ r }: { r: RecordView }) {
  const core = useFractonica();
  const d = r.data;
  const cap = String(d.cap ?? '');
  const member = { name: String(d.member ?? ''), ...(typeof d.unit === 'string' ? { unit: d.unit } : {}) };
  if (typeof d.value !== 'number') {
    return null;
  }
  const { text, earth } = memberValueText(core, cap, member, d.value);
  return (
    <p className="feed-value">
      <span className="feed-value-what">{typeof d.measures === 'string' ? d.measures : memberWords(cap, member).words}</span>
      <Reading text={text || '—'} />
      {earth ? <Earth>{earth}</Earth> : null}
    </p>
  );
}

const MEDIA: Readonly<Record<FeedMedium, Draw>> = {
  photo: Files,
  timelapse: Film,
  video: Film,
  audio: Sound,
  value: Value,
  curve: ({ r }) => <Curve record={r} />,
  note: Files,
};

/** Types with a look of their own, by name: `moon: MoonPhoto` draws every entry of the type `moon`. */
const TYPES: Readonly<Record<string, Draw>> = {};

export const drawOf = (r: RecordView): Draw => TYPES[feedType(r.kind) ?? ''] ?? MEDIA[feedMedium(r.data)];
