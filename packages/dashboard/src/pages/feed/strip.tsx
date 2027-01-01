// The Feed as one continuous wave, left to right: the entries on the wave of the Helion, the longer periods' waves over
// it, and above them a ruler line for each period that says which quarter is in sight. Its labels stay in view while the
// strip is scrolled. The strip scrolls as any page does; the zoom goes from a few Helions to a Gamma. Close, an entry's
// picture hangs under its quadrant; farther out only its emoji (or how many there are) is on the wave. Where things fall
// is state/feed-wave.ts; time and words are the core's.

import { type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { feedWords, type RecordView } from '@fractonica/protocol/client';
import { type Core, isoLocal, Unit } from '@fractonica/time/browser';

import { type FeedBlock, type FeedHelion, feedUs } from '../../state/feed-helions.ts';
import { blobUrl, entryWords, mediaOf } from '../../state/feed-view.ts';
import { clustersOf, cyclesIn, entriesOf, heightAt, lengthAt, periodsOf, rulerOf, type Scale, timeAt, waveLine, xOf } from '../../state/feed-wave.ts';
import { toggled } from '../../state/live-view.ts';
import { Button, ButtonRow, Caps, Chip, ChipRow, Earth, engrave, Reading, useHubText } from '../../ui/index.ts';

/** The waves' band over the pictures, and the pictures', px; far out, with no pictures, the waves have more of the room. */
const WAVES = 230;
const CARDS = 330;
const WAVES_ALONE = 440;
/** A quadrant this wide has room for a picture; a card is this wide, and two stand over each other. */
const ROOM = 78;
const CARD = 76;
/** A cycle narrower than this is not drawn: the next longer period carries the entries. */
const FINE = 24;
/** The widest strip a browser lays out safely. */
const WIDEST = 8_000_000;

const emojiOf = (r: RecordView): string => (typeof r.data.emoji === 'string' ? r.data.emoji.trim() : '');

/** One entry under its quadrant: its picture and its name; pressed, it opens under the strip. */
function Card({ r, chosen, choose }: { r: RecordView; chosen: boolean; choose: () => void }) {
  const say = useHubText();
  const media = mediaOf(r).find((m) => m.still);
  const { title, text } = entryWords(r);
  const words = say(title) || say(text) || say(feedWords({ kind: r.kind, data: r.data })) || 'an entry';
  return (
    <button type="button" className="feed-card" aria-pressed={chosen} onClick={choose}>
      <span className="feed-card-words" data-alone={media ? undefined : ''}>
        {words}
      </span>
      {media ? <img src={blobUrl(media.still!, 320)} alt="" loading="lazy" draggable={false} /> : null}
    </button>
  );
}

export interface StripProps {
  core: Core;
  blocks: FeedBlock[];
  now: bigint | null;
  /** Earlier entries are at the hub, and how to read them. */
  more: boolean;
  busy: boolean;
  earlier: () => void;
  /** Draws the chosen entries in full. */
  detail: (records: RecordView[]) => ReactNode;
}

export function Strip({ core, blocks, now, more, busy, earlier, detail }: StripProps) {
  const periods = useMemo(() => periodsOf(core), [core]);
  const helion = core.frc.unitLevel(Unit.HELION)!;
  const nuclide = core.frc.unitLevel(Unit.NUCLIDE)!;
  const entries = useMemo(() => entriesOf(blocks), [blocks]);
  const present = now ?? (entries.length ? feedUs(entries.at(-1)!.time) : core.frc.now());
  const lengths = useMemo(() => periods.map((p) => lengthAt(core, p.level, present)), [core, periods, present]);

  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  /** The zoom: a period that fills the strip, whatever its width is, or px for one Helion. */
  const [zoom, setZoom] = useState<{ level: number } | { px: number }>({ level: helion });
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set([0, 1]));
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [left, setLeft] = useState(0);

  const close = Math.max(340, width / 2.5);
  const preset = (level: number) => (level === helion ? close : (width * lengths[helion]!) / (lengths[level]! * 1.15));
  const presets = [helion, nuclide, nuclide - 1, nuclide - 2];
  const [least, most] = [preset(nuclide - 2) / 2, close * 3];
  const px = 'px' in zoom ? zoom.px : preset(zoom.level);
  const usPerPx = lengths[helion]! / px;

  // From half a view before the oldest entry read to a quarter of a view after now.
  const last = xAdd(present, 0.25 * width * usPerPx);
  const oldest = entries.length ? feedUs(entries[0]!.time) : present;
  const first = xAdd(oldest, -0.5 * width * usPerPx);
  const cut = xAdd(last, -WIDEST * usPerPx);
  const t0 = first > cut ? first : cut;
  const s: Scale = useMemo(() => ({ t0, usPerPx }), [t0, usPerPx]);
  const total = Math.max(width, xOf(s, last));

  // What is in the middle stays there when the strip grows to the left or the zoom changes.
  // (`at` is a share of the width, so it holds on a strip of any width)
  const anchor = useRef<{ t: bigint; at: number } | null>(null);
  /** Where this component itself scrolled to: the event of that is not a person's scroll. */
  const placed = useRef(-1);
  useLayoutEffect(() => {
    const el = box.current;
    if (el) {
      const a = anchor.current ?? { t: present, at: 0.8 };
      el.scrollLeft = xOf(s, a.t) - a.at * width;
      anchor.current = a;
      placed.current = el.scrollLeft;
      setLeft(el.scrollLeft);
    }
    // only the scale moves the strip; time passing does not
  }, [s, width]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) {
      return;
    }
    setWidth(el.clientWidth || 1000);
    const see = new ResizeObserver(() => setWidth(el.clientWidth || 1000));
    see.observe(el);
    return () => see.disconnect();
  }, []);

  const onScroll = () => {
    const el = box.current!;
    if (Math.abs(el.scrollLeft - placed.current) < 1) {
      return;
    }
    placed.current = -1;
    anchor.current = { t: timeAt(s, el.scrollLeft + width / 2), at: 0.5 };
    // drawn a view ahead on both sides, so it is drawn again only every half view
    if (Math.abs(el.scrollLeft - left) > width / 2) {
      setLeft(el.scrollLeft);
    }
  };
  /** Zooms to a period, or to `next` px a Helion, with `t` kept where it is, or brought to `x`. */
  const zoomTo = (next: { level: number } | number, t: bigint, x = xOf(s, t) - box.current!.scrollLeft) => {
    anchor.current = { t, at: x / width };
    setZoom(typeof next === 'number' ? { px: Math.min(most, Math.max(least, next)) } : next);
  };
  const middle = () => {
    const el = box.current!;
    const at = xOf(s, present) - el.scrollLeft;
    return at >= 0 && at <= width ? present : timeAt(s, el.scrollLeft + width / 2);
  };
  const toNow = () => {
    anchor.current = { t: present, at: 0.8 };
    box.current!.scrollLeft = xOf(s, present) - width * 0.8;
    setLeft(box.current!.scrollLeft);
  };

  // A pinch, or the wheel with Control: zooms about the pointer. React's own wheel listener cannot hold the page back.
  const pinch = useRef<(e: WheelEvent) => void>(() => {});
  pinch.current = (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const x = e.clientX - box.current!.getBoundingClientRect().left;
      zoomTo(px * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.008), timeAt(s, box.current!.scrollLeft + x), x);
    }
  };
  useEffect(() => {
    const el = box.current;
    const on = (e: WheelEvent) => pinch.current(e);
    el?.addEventListener('wheel', on, { passive: false });
    return () => el?.removeEventListener('wheel', on);
  }, []);

  // A mouse drags the strip; a finger scrolls it anyway.
  const drag = useRef<{ x: number; from: number; moved: boolean } | null>(null);
  const onDown = (e: PointerEvent) => {
    drag.current = e.pointerType === 'mouse' && e.button === 0 ? { x: e.clientX, from: box.current!.scrollLeft, moved: false } : null;
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (d && e.buttons === 1 && (d.moved || Math.abs(e.clientX - d.x) > 4)) {
      d.moved = true;
      box.current!.scrollLeft = d.from - (e.clientX - d.x);
    }
  };

  // Earlier entries are read before the strip is scrolled to its end.
  useEffect(() => {
    if (more && !busy && left - width < xOf(s, oldest)) {
      earlier();
    }
  }, [more, busy, left, width, s, oldest, earlier]);

  // What is drawn: a view on either side of what is seen.
  // (just after a zoom `left` is still the old strip's: held inside the new one)
  const held = Math.min(Math.max(0, left), total - width);
  const [a, b] = [Math.max(0, held - width), Math.min(total, held + 2 * width)];
  const near = px / 4 >= ROOM;
  const waves = near ? WAVES : WAVES_ALONE;
  const mid = waves / 2;
  const drawn = useMemo(() => {
    const seen = periods.filter((p) => (lengths[p.level]! * px) / lengths[helion]! >= FINE && (p.level === helion || !hidden.has(p.level)));
    return seen.map((p, i) => {
      const cycles = cyclesIn(core, p.level, timeAt(s, a), timeAt(s, b));
      // the finest is the lowest; each longer one stands a step over it, the longest nearly at the edge
      const step = seen.length > 1 ? Math.min(mid * 0.24, (mid * 0.92 - mid * 0.3) / (seen.length - 1)) : 0;
      const amp = mid * 0.3 + (seen.length - 1 - i) * step;
      return { period: p, cycles, amp, line: waveLine(cycles, s, a, b, mid, amp), ruler: rulerOf(core, p, cycles, s) };
    });
  }, [core, periods, lengths, helion, hidden, s, a, b, px, mid]);
  const carrier = drawn.at(-1);
  const inSight = useMemo(() => entries.filter((r) => { const x = xOf(s, feedUs(r.time)); return x >= a - 40 && x <= b + 40; }), [entries, s, a, b]);
  const clusters = useMemo(() => clustersOf(inSight, s, near ? 1 : 26), [inSight, s, near]);
  const helions = blocks.filter((h): h is FeedHelion => h.sort === 'helion' && xOf(s, h.end) >= a && xOf(s, h.start) <= b);
  const nowX = now === null ? null : xOf(s, now);
  const picked = entries.filter((r) => chosen.includes(r.id));
  const across = Math.max(1, Math.floor((px / 4 - 8) / CARD));

  // What is chosen opens under the strip: it is brought into sight, no farther than needed.
  const opened = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (chosen.length) {
      opened.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [chosen]);

  return (
    <div className="feed-strip">
      <div className="feed-strip-bar">
        <ChipRow label="In sight">
          {presets.map((level) => (
            <Chip key={level} pressed={Math.abs(px / preset(level) - 1) < 0.02} onToggle={() => zoomTo({ level }, middle())}>
              {level === helion ? 'Helions' : `a ${periods[level]!.name}`}
            </Chip>
          ))}
        </ChipRow>
        <ButtonRow>
          <Button variant="quiet" onClick={() => zoomTo(px / 1.8, middle())} disabled={px <= least * 1.01}>
            Wider
          </Button>
          <Button variant="quiet" onClick={() => zoomTo(px * 1.8, middle())} disabled={px >= most * 0.99}>
            Closer
          </Button>
          <Button variant="quiet" onClick={toNow}>
            Now
          </Button>
        </ButtonRow>
      </div>
      <div className="feed-periods">
        <span className="feed-filter-label caps">{engrave('waves')}</span>
        <div className="feed-period-keys" role="group" aria-label="Waves shown">
          {periods
            .filter((p) => p.level !== helion)
            .reverse()
            .map((p) => (
              <button key={p.level} type="button" className="feed-period-key" data-level={p.level} aria-pressed={!hidden.has(p.level)} onClick={() => setHidden((h) => toggled(h, p.level))}>
                <i aria-hidden="true" />
                <Caps tone={hidden.has(p.level) ? 'ash' : 'bone'}>{p.name}</Caps>
              </button>
            ))}
        </div>
      </div>
      <div
        className="feed-scroll"
        ref={box}
        tabIndex={0}
        role="region"
        aria-label="The Feed on its wave"
        onScroll={onScroll}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onClickCapture={(e) => {
          if (drag.current?.moved) {
            e.stopPropagation();
            drag.current = null;
          }
        }}
      >
        <div className="feed-strip-inner" style={{ width: total }}>
          {drawn.map(({ period, ruler }) => (
            <div key={period.level} className="feed-ruler" data-level={period.level}>
              {ruler.map((r) => (
                <div key={r.key} className="feed-ruler-part" data-quarter={r.quarter ?? undefined} style={{ left: r.x, width: r.width }}>
                  {r.text ? (
                    <span>
                      <Reading text={r.text} />
                      {r.width > 330 ? <Earth>{isoLocal(core, r.start).slice(0, period.level === helion ? 16 : 10).replace('T', ' ')}</Earth> : null}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
          <div className="feed-waves" style={{ height: waves }}>
            <svg style={{ left: a, width: b - a }} viewBox={`0 0 ${b - a} ${waves}`} aria-hidden="true">
              <line className="base" x1={0} x2={b - a} y1={mid} y2={mid} />
              {drawn.slice(0, -1).flatMap(({ period, ruler }) => ruler.filter((r) => r.quarter !== null && r.x >= a).map((r) => <line key={`${period.level}.${r.key}`} className="mark" x1={r.x - a} x2={r.x - a} y1={0} y2={waves} />))}
              {drawn.map(({ period, line }) => (
                <path key={period.level} data-level={period.level} d={line} style={{ clipPath: nowX === null ? undefined : `inset(-10px ${Math.max(0, b - nowX)}px -10px 0)` }} />
              ))}
              {nowX !== null && nowX < b ? drawn.map(({ period, line }) => <path key={`ahead.${period.level}`} data-level={period.level} data-ahead="" d={line} style={{ clipPath: `inset(-10px 0 -10px ${Math.max(0, nowX - a)}px)` }} />) : null}
            </svg>
            {nowX !== null ? (
              <span className="feed-now" style={{ left: nowX }}>
                <Caps tone="lumen">now</Caps>
              </span>
            ) : null}
            {clusters.map((c) => {
              const y = mid - (carrier ? heightAt(carrier.cycles, c.time) * carrier.amp : 0);
              const face = c.records.map(emojiOf).find(Boolean) ?? '';
              const ids = c.records.map((r) => r.id);
              const many = c.records.length > 1;
              return (
                <button
                  key={c.key}
                  type="button"
                  className="feed-on-wave"
                  data-face={face ? '' : undefined}
                  aria-pressed={ids.some((id) => chosen.includes(id))}
                  aria-label={many ? `${c.records.length} entries` : entryWords(c.records[0]!).title || 'an entry'}
                  style={{ left: xOf(s, c.time), top: y }}
                  onClick={() => (many && !near ? zoomTo({ level: px < preset(nuclide) * 0.9 ? nuclide : helion }, c.time, width / 2) : setChosen(ids))}
                >
                  {face}
                  {many ? <span className="feed-on-wave-count">{c.records.length}</span> : null}
                </button>
              );
            })}
          </div>
          {near ? (
            <div className="feed-cards" style={{ height: CARDS }}>
              {helions.flatMap((h) =>
                h.quadrants.map((q, i) => {
                  const records = [...h.across.filter((x) => x.from >= i / 4 && x.from < (i + 1) / 4).map((x) => x.record), ...q.records.map((p) => p.record)];
                  const x = xOf(s, q.start);
                  // two rows of them; what has no room is counted
                  const shown = records.length > across * 2 ? records.slice(0, across * 2 - 1) : records;
                  return (
                    <div key={`${h.key}.${i}`} className="feed-slot" data-lit={records.length ? '' : undefined} style={{ left: x, width: xOf(s, h.quadrants[i + 1]?.start ?? h.end) - x }}>
                      <Caps tone={records.length ? 'bone' : 'ash'}>{q.word || 'begins'}</Caps>
                      <div className="feed-slot-cards">
                        {shown.map((r) => (
                          <Card key={r.id} r={r} chosen={chosen.includes(r.id)} choose={() => setChosen([r.id])} />
                        ))}
                        {shown.length < records.length ? (
                          <button type="button" className="feed-card feed-card-rest" onClick={() => setChosen(records.map((r) => r.id))}>
                            {`${records.length - shown.length} more`}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                }),
              )}
            </div>
          ) : null}
        </div>
      </div>
      {picked.length ? (
        <div className="feed-chosen" ref={opened}>
          <div className="feed-chosen-head">
            <Caps>{picked.length > 1 ? `${picked.length} entries` : 'the entry'}</Caps>
            <Button variant="quiet" onClick={() => setChosen([])}>
              Close
            </Button>
          </div>
          {detail(picked)}
        </div>
      ) : null}
    </div>
  );
}

/** An instant `us` later (a fraction of a µs is dropped). */
function xAdd(t: bigint, us: number): bigint {
  return t + BigInt(Math.round(us));
}
