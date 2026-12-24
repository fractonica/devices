# FEED-1: one timeline of everything, kept on the hub

> **Built 2026-12-22, then half of it taken out the same day.** The timeline, the filters and the page (F1, F5, F6) stand.
> **The automatic recorder (F2 to F4, F7) is removed**: it was never switched on in the lab hub, and the owner decided that
> the Feed holds only what was explicitly sent to it. What sends to it now is [FLOW-1](flow-f1.md); how the Feed is today
> is in [spec 12 §12.14](../spec/12-records.md). §§1 to 5 are kept as the design that was agreed first, §6 says what is left.
> Asked for by the owner: a "Feed" feature, "a local storage"; of two readings offered they chose **one timeline**. This
> was part of stage 4 of [UNIFY-1](unify-u1.md) (D11, recorders). Stage 3, the app, was built on 2026-12-23
> (`docs/design/feed.md` in the `ios` repository). *Inferred* marks what
> was not read in the code or measured.

## 1. What there is today (read in the code)

| What the timeline needs | Today |
|---|---|
| Journal entries and stories | In the hub's record store (`FR_HOME/records`), any kind, listed newest first with a cursor (`record_list`, `GET /v1/records`). Every paired app keeps its own copy and works without the hub |
| What boards did | In the event ring of `hub.db`: 7 days, then gone. Nothing copies it anywhere |
| Nodes, Peaks, Valleys | Stored nowhere, and need not be: the temporal core gives them for any time |
| A page | The app lists journal entries under their Helion. The dashboard has no page that reads records |
| Pictures on the dashboard | Record files are served on the client port only (7424, with a token). The dashboard's own port (7420) has no route for them |

So the timeline is mostly there. Missing: something that writes what boards did into the store, and the pages.

**A word that is taken.** Spec 12 calls the sync list of a store its *change feed*. The page is called FEED; the spec
keeps *change feed*, always with both words.

## 2. Decisions

**F1. The Feed is the record store, read by time.** No second store. What is in it stays on the hub's disk and on the
devices paired with it.

**F2. A recorder in the hub writes what boards did as records.** It folds: a row says what happened, not each frame.

| What | Kind | One record is |
|---|---|---|
| a board was there | `board.presence` | one stay, from coming to leaving (`time`, `end`). An absence shorter than a Preon does not end it |
| presses, gestures, a weight that settled, a fault, a finished move | `board.events` | one instrument in one Preon: which, how many, first and last, the last value |
| a measured value (battery, temperature, weight, analog input, motion in Wi-Fi) | `board.reading` | one value over one Helion: a point per Preon (36: least, mean, greatest) |
| new firmware | `board.update` | one update of one board, with how it ended |
| a photo taken from a board's camera | `board.photo` | the photo, as the record's file |

- Preons and Helions come from the core (`packages/time`), as `fx` does.
- A record's id is made of its kind, board, instrument and the moment its span begins. Writing it twice changes nothing.
- The recorder keeps its place in the event ring. After a restart it goes on from there, so up to 7 days without it
  leave no hole. Events that came from another hub are the exception: those are held for 10 minutes only.
- The records carry no text, so they give the embedding worker nothing to do. The pages make the words.

**F3. What it never records.** Sound, video or pictures nobody took. Log lines. Tests' own events (`hil.*`,
`diag.mark`). A phone or a Mac that is a device through the app: its coming and going would be a diary of when the
owner opens the app. It can be switched on per device.

**F4. Off until switched on.** A switch on the FEED page, and one per kind. Two new ops, `feed_rules` and `feed_set`,
so `REGISTRY_HASH` moves and the hub and the CLI update together.

**F5. One page, three sorts of rows,** newest first, under their Helion as the app's journal has them:
- **moments**, thin lines worked out on the spot: a Helion begins, its Peak, Node and Valley, and the longer periods;
- **entries and stories**, with their emoji, title and picture;
- **boards**, one quiet line each; a reading is a small curve.

A row of words chooses ALL, JOURNAL or BOARDS. PURE shows the core's stamps only; EARTH adds the date.

**F6. Pictures on the dashboard:** one read-only route for record files on 7420, loopback like the rest of that port.

**F7. Boards of the other hub.** The recorder also takes what the other hub relays, so the Feed is switched on at one
hub and holds the boards of both. Records do not yet travel between hubs (the rest of stage 4).

## 3. How much it is

A reading of one Helion is about 1.1 KB as JSON, 1.7 KB with room for `fx` and the index (*inferred*). A day has 4.75
Helions, so ten measured values make about 17,000 records and 30 MB a year. Kept for good; nothing is thinned.
A paired app that reads every kind (the default) copies them too.

## 4. Stages

| Stage | Where | What works afterwards |
|---|---|---|
| **1. The recorder** | devices | `board.*` records with `fr records ls`, in every paired app's copy; spec 12; tests on private hubs with made boards |
| **2. FEED on the dashboard** | devices | the page, the switches, pictures, live |
| **3. The Feed in the app** | ios | the same timeline on the phone, without the hub too |

**How it is built.** The lab hub runs from this checkout and other sessions have changes in `records/`. So the work is
done in a copy and brought over when its tests pass, in files of its own (`records/recorder.ts`) with small additions
elsewhere. The lab hub is restarted by the owner only; the import of the old journal needs one restart as well, and
one can serve both.

## 5. Questions

1. **What do boards put in it?** Answered: events, curves and the rest, and the page filters by device, type and more.
2. **Where is it in the app?** For stage 3: JOURNAL grows into the Feed with ALL / JOURNAL / BOARDS (*proposed*), or a
   tab of its own.

## 6. As built, without the recorder

**Where.** `packages/hub/src/feed/`: `spans.ts` (the moments between the rows, from the core), `ops.ts`. The words of an
entry are in `packages/protocol/src/feed-words.ts`, so the CLI, the page and later the app say the same. The page is
`packages/dashboard/src/pages/feed.tsx`, an entry's drawing `pages/feed/draw.tsx`.

**Filters** (the owner's answer). `feed_list` takes several boards, types (`journal`, `photo`, one's own), capabilities
(`fr.battery`), `since`, `until` and words. Within one filter any of the names will do; between filters all must hold. An
entry carries the tags `board:<id>` and `cap:<name>`, and the store has an index of tags by time: on 100,000 records a
filter that matches little took 0.1 ms with it and 34 ms without.

**Differences from the design:**
- Moments thin out: at most two for each row of a page. A page of few rows over many Helions gets the quarters of a
  longer period, so three journal entries are not lost among forty moments.
- The filters are chips for types, boards, parts (capabilities) and how far back (this Helion, this Nuclide, this Delta),
  and a field for words, not the three words of F5.
- PURE shows a voltage or a weight as its bare number, as every page of the dashboard does; EARTH adds the unit.

**Know this.** A paired app that reads every kind copies the entries of the Feed as well. Since 2026-12-23 the Fractonica
app shows them in JOURNAL, with ALL, JOURNAL and BOARDS over the list. It cannot delete one: a record outside `journal.*`
is its writer's, here the hub's ([12 §12.4](../spec/12-records.md)).
