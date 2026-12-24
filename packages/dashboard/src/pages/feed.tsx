// FEED, route `/feed` (designs feed-f1, flow-f1): one timeline of everything the hub's record store holds, newest first.
// What a person wrote with its pictures and stories; what a board was asked for by a capture or a flow: a photo, a
// timelapse, a video, a value, a curve, a note; and between them the clock's own moments, where a Helion begins, peaks,
// crosses its Node and lies lowest. Nothing a board does comes here by itself. All of it can be narrowed: by type, by
// board, by capability, by how far back, by words.
//
// Times are the core's. A record's own words are shown as written; the hub's are said in the mode's units. An entry is
// drawn by its type (feed/draw.tsx); the rules of the page are in state/feed-view.ts.

import './feed.css';

import { type InfiniteData, useInfiniteQuery } from '@tanstack/react-query';
import { memo, useDeferredValue, useMemo, useState } from 'react';

import { feedMedium, type FeedMoment, feedType, type RecordView } from '@fractonica/protocol/client';
import { type Core, Unit } from '@fractonica/time/browser';

import type { OpError } from '../api/rest.ts';
import type { OpInput, OpOutput } from '../api/types.ts';
import { useOp } from '../hooks.ts';
import { rest } from '../runtime.ts';
import { capWord, entryWords, type FeedFilter, feedFilterIsEmpty, type FeedItem, feedItems, feedQuery, type FeedSince, momentWords, NO_FEED_FILTER, typeWord } from '../state/feed-view.ts';
import { toggled } from '../state/live-view.ts';
import { Button, ButtonRow, Caps, Chip, ChipRow, EmptyState, engrave, ErrorLine, FTime, Page, Pending, Section, TextField, useFractonica, useHubText } from '../ui/index.ts';
import { drawOf, Files } from './feed/draw.tsx';

type FeedPage = OpOutput<'feed_list'>;
type Sources = OpOutput<'feed_sources'>;

const PAGE = 60;
/** The newest pages are read again this often (ms); a timeline scrolled far down less often. */
const FRESH_MS = 10_000;
const FAR_MS = 60_000;

/** A record's time as Unix µs: to the µs, or a moment on a boundary would read as the Preon before it. */
const at = (seconds: number) => Math.round(seconds * 1e6);

/** Where the running cycle of the chosen unit began, for the "how far back" filter. */
function sinceOf(core: Core | null, since: FeedSince): bigint | null {
  if (!core || since === 'all') {
    return null;
  }
  const unit = { helion: Unit.HELION, nuclide: Unit.NUCLIDE, delta: Unit.DELTA }[since];
  return core.cat.cycleAt(core.frc.now(), core.frc.unitLevel(unit)!).start;
}

/** The clock's own moment: an engraved line across the page, like Live's thresholds. */
function MomentLine({ m }: { m: FeedMoment }) {
  return (
    <div className="feed-moment" data-quarter={m.quarter}>
      <span className="feed-time">
        <FTime at={at(m.time)} form="short" finest={Unit.PREON} earth="date-time" stack />
      </span>
      <span className="feed-moment-rule" aria-hidden="true" />
      <Caps>{momentWords(m)}</Caps>
      <span className="feed-moment-rule" aria-hidden="true" />
    </div>
  );
}

/** What a person wrote, or a record of another app: its title and text as written, its files under them. */
function Written({ r }: { r: RecordView }) {
  const { title, text } = entryWords(r);
  return (
    <div className="feed-entry">
      {title ? <p className="feed-title">{title}</p> : null}
      {text ? <p className="feed-text">{text}</p> : null}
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
      {say(text) ? <p className="feed-text">{say(text)}</p> : null}
      <Drawn r={r} title={say(title)} />
    </div>
  );
}

const Item = memo(function Item({ item }: { item: FeedItem }) {
  if (item.sort === 'moment') {
    return <MomentLine m={item.moment} />;
  }
  const r = item.record;
  const type = feedType(r.kind);
  const sent = type !== null && type !== 'journal';
  const who = sent ? String(r.data.alias ?? r.data.flow ?? '') : '';
  // A type that only repeats the medium is seen in the picture itself.
  const named = sent && type !== feedMedium(r.data) ? typeWord(type) : '';
  return (
    <div className="feed-row" data-sort={sent ? 'sent' : 'entry'} data-kind={r.kind}>
      <span className="feed-time">
        <FTime at={at(r.time)} form="short" finest={Unit.FLAVON} earth="date-time" stack />
      </span>
      <span className="feed-who">
        {who || (sent ? null : <Caps>{type ?? r.kind.replaceAll('.', ' ')}</Caps>)}
        {named ? (
          <span className="feed-type">
            <Caps>{named}</Caps>
          </span>
        ) : null}
      </span>
      {sent ? <Sent r={r} /> : <Written r={r} />}
    </div>
  );
});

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
  const items = useMemo(() => feedItems(list.data?.pages ?? []), [list.data]);
  const records = useMemo(() => (list.data?.pages ?? []).reduce((n, p) => n + p.records.length, 0), [list.data]);
  let body;
  if (list.error && !list.data) {
    body = <ErrorLine error={list.error} what="The Feed" fix={{ label: 'Try again', onClick: () => void list.refetch(), busy: list.isFetching }} />;
  } else if (!list.data) {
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
        <div className="feed-list" data-list="feed">
          {items.map((i) => (
            <Item key={i.key} item={i} />
          ))}
        </div>
        {list.hasNextPage ? (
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
      <Section title="Timeline" aside={records ? <Caps>{`${records} shown`}</Caps> : undefined}>
        {body}
      </Section>
    </Page>
  );
}
