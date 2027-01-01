// FEED, route `/feed` (designs feed-f1, flow-f1): one timeline of everything the hub's record store holds: what
// a person wrote with its pictures and stories; what a board was asked for by a capture or a flow: a photo, a timelapse,
// a video, a value, a curve, a note. It is read by Helion, newest first: each is its wave, and what came in a quadrant
// stands under that quarter of it (state/feed-helions.ts). Nothing a board does comes here by itself. All of it can be narrowed: by type, by
// board, by capability, by how far back, by words.
//
// Times are the core's. A record's own words are shown as written; the hub's are said in the mode's units. An entry is
// drawn by its type (feed/draw.tsx); the rules of the page are in state/feed-view.ts.

import './feed.css';

import { type InfiniteData, useInfiniteQuery } from '@tanstack/react-query';
import { Fragment, memo, type ReactNode, useDeferredValue, useMemo, useState } from 'react';

import { feedMedium, feedType, type RecordView } from '@fractonica/protocol/client';
import { type Core, dateLine, isoLocal, Unit } from '@fractonica/time/browser';

import type { OpError } from '../api/rest.ts';
import type { OpInput, OpOutput } from '../api/types.ts';
import { useOp } from '../hooks.ts';
import { rest } from '../runtime.ts';
import { type FeedBlock, type FeedHelion, feedHelions, feedUs, placeIn, quadrantOf, WAVE_QUARTERS, waveY } from '../state/feed-helions.ts';
import { capWord, entryWords, type FeedFilter, feedFilterIsEmpty, feedQuery, type FeedSince, NO_FEED_FILTER, typeWord } from '../state/feed-view.ts';
import { toggled } from '../state/live-view.ts';
import { Button, ButtonRow, Caps, Chip, ChipRow, Earth, EmptyState, engrave, ErrorLine, FTime, Page, Pending, Reading, Section, TextField, useFractonica, useHubText, useReading } from '../ui/index.ts';
import { drawOf, Files, Opened } from './feed/draw.tsx';
import { Strip } from './feed/strip.tsx';

type FeedPage = OpOutput<'feed_list'>;
type Sources = OpOutput<'feed_sources'>;

const PAGE = 60;
/** The newest pages are read again this often (ms); a timeline scrolled far down less often. */
const FRESH_MS = 10_000;
const FAR_MS = 60_000;

/** Where the running cycle of the chosen unit began, for the "how far back" filter. */
function sinceOf(core: Core | null, since: FeedSince): bigint | null {
  if (!core || since === 'all') {
    return null;
  }
  const unit = { helion: Unit.HELION, nuclide: Unit.NUCLIDE, delta: Unit.DELTA }[since];
  return core.cat.cycleAt(core.frc.now(), core.frc.unitLevel(unit)!).start;
}

/** More than this many characters are folded to the first lines. */
const LONG = 220;

/** An entry's text; a long one shows its first lines and opens. */
function Words({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG || text.split('\n').length > 6;
  return (
    <div className="feed-words" data-open={open ? '' : undefined}>
      <p className="feed-text" data-folded={long && !open ? '' : undefined}>
        {text}
      </p>
      {long ? (
        <Button variant="quiet" onClick={() => setOpen((o) => !o)}>
          {open ? 'Less' : 'More'}
        </Button>
      ) : null}
    </div>
  );
}

/** What a person wrote, or a record of another app: its title and text as written, its files under them. */
function Written({ r }: { r: RecordView }) {
  const { title, text } = entryWords(r);
  return (
    <div className="feed-entry">
      {title ? <p className="feed-title">{title}</p> : null}
      {text ? <Words text={text} /> : null}
      <Files r={r} title={title} />
      {!title && !text && !r.blobs.length ? <p className="feed-text ash">No words.</p> : null}
    </div>
  );
}

/** What a capture or a flow sent: its words, filled in by the hub, and the entry drawn by its type. */
function Sent({ r }: { r: RecordView }) {
  const say = useHubText();
  const { title, text } = entryWords(r);
  const Drawn = drawOf(r);
  return (
    <div className="feed-entry">
      {say(title) ? <p className="feed-title">{say(title)}</p> : null}
      {say(text) ? <Words text={say(text)} /> : null}
      <Drawn r={r} title={say(title)} />
    </div>
  );
}

/** One entry: its own time when it is not the quadrant's, who sent it, and what it is. */
function Entry({ r, time }: { r: RecordView; time: ReactNode }) {
  const type = feedType(r.kind);
  const sent = type !== null && type !== 'journal';
  const who = sent ? String(r.data.alias ?? r.data.flow ?? '') : '';
  // A type that only repeats the medium is seen in the picture itself; the journal is what is there unless said.
  const named = sent ? (type !== feedMedium(r.data) ? typeWord(type) : '') : type === null ? r.kind.replaceAll('.', ' ') : r.kind === 'journal.entry' ? '' : r.kind.slice('journal.'.length);
  return (
    <article className="feed-item" data-sort={sent ? 'sent' : 'entry'} data-kind={r.kind} data-words={entryWords(r).text ? '' : undefined}>
      {time || who || named ? (
        <p className="feed-by">
          {time}
          {who ? <span className="feed-who">{who}</span> : null}
          {named ? <Caps>{named}</Caps> : null}
        </p>
      ) : null}
      {sent ? <Sent r={r} /> : <Written r={r} />}
    </article>
  );
}

/** "21:33": a moment on the civil clock, for Earth mode. */
function civilMinute(core: Core, t: bigint): string {
  return /T(\d\d:\d\d)/.exec(isoLocal(core, t))?.[1] ?? '';
}

/** The whole wave, small, with one quarter lit: which quadrant this is, where the columns do not stand under the wave. */
function QuadrantMark({ index }: { index: number }) {
  return (
    <svg className="feed-mark" viewBox="0 0 400 100" preserveAspectRatio="none" aria-hidden="true">
      {WAVE_QUARTERS.map((d, i) => (
        <path key={i} d={d} transform={`translate(${i * 100} 0)`} data-lit={i === index ? '' : undefined} />
      ))}
    </svg>
  );
}

/**
 * One Helion: its wave from edge to edge, a bead on it for each entry, and under each quarter of the wave what came in
 * it. `now` (the running one only) leaves the wave after it unlit.
 */
const HelionBlock = memo(function HelionBlock({ h, now }: { h: FeedHelion; now: bigint | null }) {
  const core = useFractonica()!;
  const at = now === null ? 3 : quadrantOf(h, now);
  return (
    <section className="feed-helion" data-helion={h.number} data-running={now === null ? undefined : ''} aria-label={`Helion ${h.number} ${h.name}`}>
      <header className="feed-helion-head">
        <h3 className="feed-helion-name">
          <Reading text={`${h.number}η`} />
          <Caps tone="bone">{h.name}</Caps>
        </h3>
        <Earth>{dateLine(core, h.start)}</Earth>
        <span className="feed-helion-aside">{now === null ? null : <Caps tone="lumen">now</Caps>}</span>
      </header>
      <div className="feed-wave" aria-hidden="true">
        {h.quadrants.map((q) => (
          <div key={q.index} className="feed-wave-quarter" data-now={now !== null && q.index === at ? '' : undefined} data-state={q.records.length ? 'lit' : q.index > at ? 'ahead' : 'empty'}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              <path className="base" d="M0 50H100" />
              <path className="line" d={WAVE_QUARTERS[q.index]} />
            </svg>
            {now !== null && q.index === at ? (
              <svg className="feed-wave-done" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ clipPath: `inset(-4px ${100 - (placeIn(h, now) * 4 - q.index) * 100}% -4px 0)` }}>
                <path className="line" d={WAVE_QUARTERS[q.index]} />
              </svg>
            ) : null}
            {q.records.map(({ record, place }) => (
              <span key={record.id} className="feed-bead" style={{ left: `${(place * 4 - q.index) * 100}%`, top: `${waveY(place)}%` }} />
            ))}
            {now !== null && q.index === at ? <span className="feed-bead" data-now="" style={{ left: `${(placeIn(h, now) * 4 - q.index) * 100}%`, top: `${waveY(placeIn(h, now))}%` }} /> : null}
          </div>
        ))}
      </div>
      {h.across.length ? (
        <div className="feed-across">
          {h.across.map(({ record, from, to }) => (
            <div key={record.id} style={{ marginLeft: `${from * 100}%`, width: `${(to - from) * 100}%` }}>
              <Entry r={record} time={null} />
            </div>
          ))}
        </div>
      ) : null}
      <div className="feed-quadrants">
        {h.quadrants.map((q) => (
          <div key={q.index} className="feed-quadrant" role="group" data-quadrant={q.index + 1} data-state={q.records.length ? 'lit' : q.index > at ? 'ahead' : 'empty'} aria-label={`Quadrant ${q.index + 1}, from ${q.word ? `the ${q.word}` : 'the beginning'}`}>
            <p className="feed-quadrant-head">
              <QuadrantMark index={q.index} />
              <Caps tone={q.records.length ? 'bone' : 'ash'}>{q.word || 'begins'}</Caps>
              <span className="feed-quadrant-time">
                <Reading text={core.frc.formatDateTerm(core.cat.dateAt(q.start), Unit.PREON)} />
                <Earth>{civilMinute(core, q.start)}</Earth>
              </span>
            </p>
            {q.notes.map((n) => (
              <p key={n} className="feed-note">
                {n}
              </p>
            ))}
            {q.records.length ? (
              <div className="feed-items">
                {q.records.map(({ record, onset }) => (
                  <Entry key={record.id} r={record} time={onset ? null : <EntryTime core={core} t={feedUs(record.time)} />} />
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
});

/** When an entry came, counted in its Helion ("6ι 7λ"). */
function EntryTime({ core, t }: { core: Core; t: bigint }) {
  const date = core.cat.dateAt(t);
  return (
    <span className="feed-time">
      <Reading text={[Unit.PREON, Unit.FLAVON].map((u) => core.frc.formatDateTerm(date, u)).join(' ')} />
      <Earth>{civilMinute(core, t)}</Earth>
    </span>
  );
}

/** Helions with nothing to show between two that have something, in one quiet line. */
function Gap({ helions, notes, filtered }: { helions: number; notes: string[]; filtered: boolean }) {
  return (
    <p className="feed-gap">
      {`${helions === 1 ? 'one Helion' : `${helions} Helions`} with nothing${filtered ? ' that matches' : ''}`}
      {notes.length ? `: ${notes.join(', ')}` : ''}
    </p>
  );
}

/** The blocks under their Nuclides: a heading wherever the Nuclide changes. */
function Timeline({ blocks, now, filtered }: { blocks: FeedBlock[]; now: bigint | null; filtered: boolean }) {
  let nuclide: bigint | null = null;
  return (
    <div className="feed-list" data-list="feed">
      {blocks.map((b) => {
        if (b.sort === 'gap') {
          return <Gap key={b.key} helions={b.helions} notes={b.notes} filtered={filtered} />;
        }
        if (b.sort === 'outside') {
          return (
            <div key={b.key} className="feed-items feed-outside">
              {b.records.map((r) => (
                <Entry key={r.id} r={r} time={<FTime at={feedUs(r.time)} form="short" earth="date-time" />} />
              ))}
            </div>
          );
        }
        const heading = b.nuclide !== nuclide;
        nuclide = b.nuclide;
        return (
          <Fragment key={b.key}>
            {heading ? (
              <h2 className="feed-nuclide">
                <Caps>Nuclide</Caps>
                <Reading text={b.nuclideText} />
              </h2>
            ) : null}
            <HelionBlock h={b} now={now !== null && now >= b.start && now < b.end ? now : null} />
          </Fragment>
        );
      })}
    </div>
  );
}

type Layout = 'helions' | 'wave';
const LAYOUT_KEY = 'fractonica.feed.layout';

/** How the Feed is laid out, kept in this browser. */
function useLayout(): [Layout, (l: Layout) => void] {
  const [layout, set] = useState<Layout>(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === 'wave' ? 'wave' : 'helions';
    } catch {
      return 'helions';
    }
  });
  return [
    layout,
    (l) => {
      set(l);
      try {
        localStorage.setItem(LAYOUT_KEY, l);
      } catch {
        // it is only not remembered
      }
    },
  ];
}

/** Entries in full, with their times: what was chosen on the wave. */
function Chosen({ records }: { records: RecordView[] }) {
  return (
    <Opened.Provider value={records.length === 1}>
      <div className="feed-items">
        {records.map((r) => (
          <Entry key={r.id} r={r} time={<FTime at={feedUs(r.time)} form="short" finest={Unit.FLAVON} earth="date-time" />} />
        ))}
      </div>
    </Opened.Provider>
  );
}

function Filters({ filter, set, sources }: { filter: FeedFilter; set: (f: (was: FeedFilter) => FeedFilter) => void; sources: Sources | undefined }) {
  const core = useFractonica();
  const boards = sources?.boards ?? [];
  const name = (u: number) => `this ${core?.frc.formatUnitName(u) ?? ''}`.trim();
  const sinces: [FeedSince, string][] = [
    ['all', 'everything'],
    ['helion', name(Unit.HELION)],
    ['nuclide', name(Unit.NUCLIDE)],
    ['delta', name(Unit.DELTA)],
  ];
  return (
    <section className="feed-filters" aria-label="Filters">
      {sources?.types.length ? (
        <div className="feed-filter">
          <span className="feed-filter-label caps">{engrave('types')}</span>
          <ChipRow label="Types">
            {sources.types.map(({ type }) => (
              <Chip key={type} pressed={filter.types.has(type)} onToggle={() => set((f) => ({ ...f, types: toggled(f.types, type) }))}>
                {typeWord(type)}
              </Chip>
            ))}
          </ChipRow>
        </div>
      ) : null}
      {boards.length ? (
        <div className="feed-filter">
          <span className="feed-filter-label caps">{engrave('boards')}</span>
          <ChipRow label="Boards">
            {boards.map((b) => (
              <Chip key={b.device} pressed={filter.boards.has(b.device)} onToggle={() => set((f) => ({ ...f, boards: toggled(f.boards, b.device) }))} title={b.alias}>
                {b.alias}
              </Chip>
            ))}
          </ChipRow>
        </div>
      ) : null}
      {sources?.caps.length ? (
        <div className="feed-filter">
          <span className="feed-filter-label caps">{engrave('parts')}</span>
          <ChipRow label="Parts">
            {sources.caps.map((c) => (
              <Chip key={c} pressed={filter.caps.has(c)} onToggle={() => set((f) => ({ ...f, caps: toggled(f.caps, c) }))}>
                {capWord(c)}
              </Chip>
            ))}
          </ChipRow>
        </div>
      ) : null}
      <div className="feed-filter">
        <span className="feed-filter-label caps">{engrave('since')}</span>
        <ChipRow label="How far back">
          {sinces.map(([since, word]) => (
            <Chip key={since} pressed={filter.since === since} onToggle={() => set((f) => ({ ...f, since }))}>
              {word}
            </Chip>
          ))}
        </ChipRow>
      </div>
      <TextField label="Words" type="search" value={filter.words} onChange={(words) => set((f) => ({ ...f, words }))} placeholder="all of them must be in it" />
      {!feedFilterIsEmpty(filter) ? (
        <ButtonRow>
          <Button variant="quiet" onClick={() => set(() => NO_FEED_FILTER)} data-action="clear">
            Clear filters
          </Button>
        </ButtonRow>
      ) : null}
    </section>
  );
}

export function FeedPage() {
  const core = useFractonica();
  const sources = useOp('feed_sources', {}, { refetchInterval: FRESH_MS });
  const [layout, setLayout] = useLayout();
  const [filter, setFilter] = useState<FeedFilter>(NO_FEED_FILTER);
  const words = useDeferredValue(filter.words);
  const start = sinceOf(core, filter.since);
  const query = useMemo(() => feedQuery({ ...filter, words }, start), [filter, words, start]);
  const list = useInfiniteQuery<FeedPage, OpError, InfiniteData<FeedPage>, [string, OpInput<'feed_list'>], string | null>({
    queryKey: ['feed_list', query],
    queryFn: ({ signal, pageParam }) => rest.op('feed_list', { ...query, limit: PAGE, ...(pageParam ? { cursor: pageParam } : {}) }, { signal }),
    initialPageParam: null,
    getNextPageParam: (last) => (last.more ? last.cursor : null),
    enabled: filter.since === 'all' || start !== null,
    refetchInterval: (q) => ((q.state.data?.pages.length ?? 1) > 3 ? FAR_MS : FRESH_MS),
    placeholderData: (was) => was,
  });
  // The present to a Preon: which Helion runs, and how far its wave is.
  const reading = useReading('pure', { grain: Unit.PREON });
  const now = reading ? BigInt(reading.unix_us) : null;
  const filtered = !feedFilterIsEmpty(filter);
  const blocks = useMemo(() => (core ? feedHelions(core, list.data?.pages ?? [], filtered ? null : now, list.hasNextPage) : []), [core, list.data, filtered, now, list.hasNextPage]);
  const records = (list.data?.pages ?? []).reduce((n, p) => n + p.records.length, 0);
  const shown = blocks.reduce((n, b) => n + (b.sort === 'helion' ? b.count : b.sort === 'outside' ? b.records.length : 0), 0);
  let body;
  if (list.error && !list.data) {
    body = <ErrorLine error={list.error} what="The Feed" fix={{ label: 'Try again', onClick: () => void list.refetch(), busy: list.isFetching }} />;
  } else if (!list.data || !core) {
    body = <Pending what="the Feed" />;
  } else if (!records && !feedFilterIsEmpty(filter)) {
    body = (
      <EmptyState
        title="Nothing matches"
        action={
          <Button onClick={() => setFilter(NO_FEED_FILTER)} data-action="clear">
            Show everything
          </Button>
        }
      >
        Nothing in the Feed passes these filters.
      </EmptyState>
    );
  } else if (!records) {
    body = (
      <EmptyState title="Nothing in the Feed yet">
        What you write in the app shows here, and what the boards are asked for: a photo at every Helion's peak, a value once a Nuclide, a video when a button is pressed. A capture says what to take, a flow says when.
      </EmptyState>
    );
  } else {
    body = (
      <>
        {layout === 'wave' ? (
          <Strip core={core} blocks={blocks} now={now} more={list.hasNextPage} busy={list.isFetching} earlier={list.fetchNextPage} detail={(chosen) => <Chosen key={chosen.map((r) => r.id).join()} records={chosen} />} />
        ) : null}
        <Timeline blocks={layout === 'wave' ? blocks.filter((b) => b.sort === 'outside') : blocks} now={now} filtered={filtered} />
        {layout === 'helions' && list.hasNextPage ? (
          <ButtonRow>
            <Button busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()} data-action="earlier">
              Earlier
            </Button>
          </ButtonRow>
        ) : null}
      </>
    );
  }

  return (
    <Page title="Feed" sub="the journal and the captures">
      <Filters filter={filter} set={setFilter} sources={sources.data} />
      {sources.error ? <ErrorLine error={sources.error} what="The filters" /> : null}
      <Section title="Timeline" aside={
          records ? (
            <>
              <Caps>{`${shown} shown`}</Caps>
              <ChipRow label="Layout">
                <Chip pressed={layout === 'helions'} onToggle={() => setLayout('helions')}>
                  by Helion
                </Chip>
                <Chip pressed={layout === 'wave'} onToggle={() => setLayout('wave')}>
                  on the wave
                </Chip>
              </ChipRow>
            </>
          ) : undefined
        }
      >
        {body}
      </Section>
    </Page>
  );
}
