# UNIFY-1: one network for devices, apps and records

> **As built: stage 1 (2026-12-21, commit `53a0668`), stage 2 (the same day, in `ios`), and the hub's side of stage 3
> (2026-12-22, [unify-u1-stage3.md](unify-u1-stage3.md)). Stages 4 to 6 are not.** The rest of this block is stage 1's.
> The owner approved it on 2026-12-21. The lab hub runs it since that day (and stage 3 since 2026-12-22); uriel still
> runs the registry before it, and the journal hub still serves port 8787 with its data. §11's questions keep their
> *assumed* answers.
>
> **What stage 1 added (devices only).**
> - `packages/hub/src/records/`: the store (`store.ts`, `record.ts`), files (`blobs.ts`), `fx` from the temporal core
>   (`fx.ts`), the client port (`server.ts`), the import (`import.ts`), the ops' handlers (`ops.ts`), the hub part
>   (`index.ts`). Data in `FR_HOME/records/`.
> - 14 ops, all `target: hub` (`packages/protocol/src/ops/records.ts`): `record_status`, `record_list`, `record_get`,
>   `record_put`, `record_delete`, `record_changes`, `record_kinds`, `record_search`, `record_retry`,
>   `record_import`, `client_list`, `client_update`, `client_revoke`, `pairing_make`. CLI `fr records …`, with its own
>   human output (`packages/cli/src/render-records.ts`); MCP tools by the registry.
> - Port 7424 (`--client-port`), its Bonjour advert `_fractonica-hub._tcp`, `hub_status.records`, the job kind
>   `records`.
> - Spec [12](../spec/12-records.md) and [13](../spec/13-clients.md); rows in spec 02, 08 and 09; README, AGENTS
>   (rule 11), GETTING-STARTED, the user manual (section 26), `plugin/AGENTS.md`.
>
> **Decided while building** (each differs from, or adds to, the text below):
> 1. **The ops write as the hub's own client, `c_local`** (kind `service`, every scope, no token, cannot be
>    revoked). A record made with `fr records put` has `source: c_local`.
> 2. **No `blob_*` ops.** Files travel over the client port only; `record_put --blobs` names files already uploaded.
>    `record_rule_*` (§7) belongs to stage 4's recorders and is not built.
> 3. **No op answers a token.** The journal hub's `hub pair --token` and its first-browser setup link are not
>    ported: a script redeems a code with one request (spec 13 §13.6).
> 4. **An `updated` more than one day ahead of the hub's clock is refused** (`400`, `details.reason:
>    updated_ahead`): §8's proposal, built. The journal hub accepts such a write.
> 5. **`GET /v1` gained `network {hub, name, net_id, node_port, node_http_port}`** (D3), and `fx` gained `helion
>    {number, name}` (D1). `fx` is recomputed for every stored record when the core's version changes.
> 6. **The client port has its own advert**, beside the nodes'. It is off when the nodes' is (`--no-advert`, a test
>    hub). That the Linux hosts run without it is *inferred* from the hosts repository's README, not tried.
> 7. **The import** (D13): an identity import into an empty store, `--merge` otherwise (with vectors since round 4), a
>    `--dry-run`, `--verify`. It is a job with one lock, so a second import waits for the first. It copies the
>    database and its write-ahead log before reading, and warns when there was a log (a running journal hub).
> 8. **An unexpected error answers `500 internal` with a fixed message**; the reason goes to the hub's log.
> 9. **`better-sqlite3`**, as `hub.db` uses, in place of `node:sqlite`. The tables are the journal hub's.
> 10. **Nothing was added to the event bus or to `config.json`.** No dashboard page (stage 4), no `devices` scope, no
>     `POST /v1/op/<name>`, no `node` block in the redeem call (stage 3).
> 11. **`REGISTRY_HASH` moved**: `e2741a9b831f` → `b732942b222e` (inputs `03204e7864ae` → `bb7edd363546`), and
>     once more in round 2 below, to `c60ed75aa906` (inputs `55e325893660`). Without the 14 ops both hashes are the
>     earlier ones, so no existing op changed. Both hubs and the CLI must be updated together (the owner's
>     restarts).
> 12. Small changes outside the new folder: `lan/advert.ts` takes a `service`; `paths.records()`; `JOB_KINDS` has
>     `records`; `packages/time/src/index.ts` exports `PentadForm` (the vendored files are untouched); the CLI's
>     generated `--wait` help says "the job" only for job ops.
>
> **Results (2026-12-21, this Mac; private test hubs only).**
> - Typecheck (`tsc -p tsconfig.json`, `tsc -p packages/dashboard`): clean. `fr gen --check`: 245 files, 0 stale.
> - vitest, one area at a time: hub 1,957 of 1,957 (150 files), protocol 544, cli 210, dashboard 352, time 45, sdk
>   35, host 33. codegen 313 of 314: the one failure is `board.test.ts` "c5m-thumper generates against the
>   committed slots.lock", a test of another round's uncommitted work that reads no file of this stage (*inferred*
>   from the files it reads; not looked into further).
> - New tests, 66: the store (14), the change feed (4), clients and pairing (7), files (4, thumbnails with `sips`
>   and `ffmpeg` present), the worker (6), the import against a journal folder the suite builds (7), the ops (9), one
>   through a real private hub process (the port, the ops over REST, pairing, a held change request, a restart), the
>   protocol pins (7), the CLI's output (7), and one for the second advert.
> - A bug the hub-process test found and this stage fixed: `GET /v1` named the node port the hub was asked for, not
>   the one it bound.
> - By hand, `fr` against a private hub process: every `fr records` command, including the refusals (`c_local`
>   cannot be revoked, an unknown id, a folder that is no journal).
> - The import as a **dry run on the journal hub's real folder**, into a scratch store: identity mode, 649 records,
>   1,242 files (9.07 GB by the journal's own sizes), 7 clients, 1,431 vectors, and the warning that the journal hub
>   is running; 0.1 s. The folder's database files had the same size and modification time before and after, and
>   the scratch store stayed empty. (§5's "256 files" counted the folders under `blobs/`, not the files.)
> - Not run: `node tools/host-test.mjs` (no C++ or schema changed).
>
> **Not verified.** The old iOS app, the embedding worker and the timelapse logger against this hub (task 7 of §10:
> the old app's hub checks run only inside that app's build); the client port on a real LAN from a phone; the advert
> on a running hub (its launch is tested with a fake `dns-sd`); the real import (only the dry run above); thumbnails
> on a hub without `sips` and `ffmpeg` beyond the `404` path; anything on uriel.
>
> **Open for the owner.** When to restart the hubs on the new registry; when to stop the journal hub and run the
> import; the cut-over leaves the journal without a web page until stage 4 (the old hub served one).
>
> **Round 2 (2026-12-21): four gaps in the API, found by stage 2** (`ios/docs/design/unify-u1-stage2.md` §10.4).
> The owner asked for the fix on 2026-12-21. Decided:
> 13. **A feed cursor has an epoch** (gap 1: a client could not see that the hub's store went back).
>     - The store begins a new epoch each time it is opened, and when the embedding model changes. An epoch is a row
>       of the store: a random id, and the newest change number and vector number at that moment.
>     - `GET /v1/changes` and `GET /v1/vectors` answer the current `epoch`. A client keeps it with its cursor and
>       sends both back (`?after=…&epoch=…`).
>     - The hub answers `410 gone` when that cursor cannot come from this store's history: the store does not know
>       the epoch, or the cursor is past the point where that epoch ended. The client then reads from 0 and sends
>       its own records again.
>     - `after=0`, and a request without `epoch`, are never refused: the journal hub's clients go on as before.
>     - Why it holds: a store goes back only when its file is replaced, and the replaced file is opened anew. The
>       copy carries its own list of epochs, which ends where the copy was made; the open that follows records that
>       point. A cursor past it, or from an epoch the copy never had, is refused. A power loss that drops the last
>       writes is caught the same way.
>     - A client never compares epochs itself: the id changes at every hub start. `GET /v1` therefore does not
>       carry it.
>     - What the API cannot do for a client: a record it sent is safe only once the feed has carried it. Spec 12
>       §12.6 gives this as the rule for keeping a copy (corrected in item 19).
> 14. **`DELETE /v1/me`** (gap 2): a client revokes its own token, whatever its scopes. It stays in the list as a
>     revoked client, so its records keep a name.
> 15. **A held request ends with its client's rights** (gap 3). A held `changes?wait=` or `worker/jobs?wait=`
>     answers `401` the moment its client is revoked. One step further than the gap: when an admin changes a
>     client's scopes or kinds, its open event streams end (they reconnect under the new rights) and its held
>     requests go on under the new rights. Before, an open stream kept the old kinds for as long as it lived.
> 16. **The shared vectors are `schema/vectors/records.json`** (gap 4), written by `fr gen` from a reference in
>     `packages/codegen/src/emit/records.ts` that shares no code with the hub. D16 named a folder,
>     `schema/vectors/records/`: `fr gen` owns `schema/vectors` and deletes what it did not write, so the file is
>     generated like the others. The hub's tests check `record.ts` against it; the Swift tests should read the same
>     file in place of the cases they carry by hand (an `ios` task).
> 17. **`record_changes` takes and answers `epoch`**, and `record_status` carries the current one, so
>     `REGISTRY_HASH` moved again: `b732942b222e` → `c60ed75aa906` (inputs `bb7edd363546` → `55e325893660`). No hub
>     ran the registry in between. The store's refusal reaches an op as `INVALID_ARGS` with `details.reason: gone`.
> 18. **Noticed, not changed.** A record may hold a string with an unpaired surrogate: JavaScript accepts one from
>     JSON, and makes one when it cuts a text in the middle of an emoji. Swift's parsers refuse JSON that carries it
>     (tried on this Mac: `JSONSerialization` and `JSONDecoder` both fail), so one such record would stop an app
>     from reading that page of the feed. The vectors hold none, and spec 12 §12.4 says not to write one. Refusing
>     such a record on write would close it; that changes what the hub accepts, so it is the owner's call.
> 19. **The waiting rule, corrected** (found by stage 2's own round 2 in `ios`, by a test that failed). Item 13 and
>     spec 12 §12.6 first said a sent record is safe once the feed's cursor has passed its `rev`. That loses a
>     record in one case: the hub answers a `PUT` with change 3; it is put back from a copy ending at 2, and the
>     client's cursor is from before the copy, so nothing is refused; another client's write becomes change 3; the
>     cursor reaches 3 without the record. The rule now: safe once the feed has carried the record itself, and one
>     that the feed, read to its end after the answer, did not carry is sent again. Two specs and one test changed
>     (`records-epoch.test.ts`, that case on a store); no hub code, so the hashes stand. The app works this way.
> 20. **After a `410` the apps send back every record the hub lacks**, also those other clients made (spec 12 §12.6
>     leaves this to the client and says the apps do). The hub then names the sending app as their `source`.
>     Sending only its own would leave the others on the phone and nowhere else. Left so; the owner may say
>     otherwise.
> 21. **Cases stage 2 keeps by hand that the shared vectors lack**: what the hub refuses (`400`, `413`), making a
>     tombstone and the next `updated` of an edit, the hub's own fields beside a record, searchable text, reading
>     JSON, and in `order` a first version with nothing stored. Not added. Of these the refusals are the one rule
>     two implementations must share; adding them means a second validator in the emitter and another round in
>     `ios`. A candidate for a later round.
>
> **Round 2 results (2026-12-21, this Mac; private test hubs only).**
> - Typecheck: clean (root and dashboard). `fr gen --check`: 246 files, 0 stale (the new one is
>   `schema/vectors/records.json`: 23 JSON values, 298 numbers, 57 records, 23 pairs).
> - vitest, one area at a time: hub 1,970 of 1,970 (153 files), protocol 544, cli 210, dashboard 352, time 45, sdk
>   35, host 33. codegen 316 of 317: the same failing test of another round as above.
> - New tests, 16: the epoch (4: one store; stops and starts; a store put back from a copy made between two runs,
>   also once it has moved past the cursor; a copy made while the hub ran), self-revoke and held requests (4), the
>   hub against the shared vectors (5, one through a store in both arrival orders), the emitter (3). Extended: the
>   worker's model change, the ops, the hub-process test (a restart keeps the cursor good; `DELETE /v1/me`), the
>   protocol pins, the CLI's output.
> - The journal hub's own code (`fractonica/clock`, `hub/lib/records.js`, read only) gives the same canonical text
>   and hash for every case of the vectors: 0 of 378 differ.
> - The Swift package as stage 2 left it (`ios/Tools/test-link.sh`, nothing edited there) against this hub: 40 of 40
>   pass, so the additions break no client that does not use them.
> - By hand, `fr` against a private hub process: `fr records changes` prints the epoch with the cursor, takes it
>   back with `--epoch`, and refuses a foreign one (`INVALID_ARGS`, `reason: gone`); a paired client's
>   `DELETE /v1/me` answered 200 and its token 401 after; `fr records clients` listed it as revoked.
> - Not run: `node tools/host-test.mjs` (no C++ changed; the new vector file is read by no C++).
> - **After stage 2's own round 2** (the same day; `ios` uncommitted, its note §10.5): the app sends the epoch,
>   starts over on `410`, holds a sent record until the feed carries it, revokes itself on unpair and reads the
>   shared vectors. Run from here: `ios/Tools/test-link.sh` against this hub, 49 of 49 (25 on records, 24 with a
>   private hub). Its builds, app tests and simulator runs are that session's report, not run again here. Here:
>   `records-epoch.test.ts` 5 of 5 with the case of item 19 (the hub suite is 1,971 tests with it; only that file
>   was run again), typecheck clean, `fr gen --check` 0 stale.
> - **Not verified.** Any real device, a real hub or uriel: everything ran against private test hubs. A real
>   power cut (the dropped-writes case is argued from how the rows are written, and tested only as a file put
>   back). A store folder replaced under a running hub.
>
> **On a real phone (2026-12-21).** Stage 1 with round 2 is commit `53a0668`, stage 2 `a1a7de3` in `ios`. The owner
> started the lab hub on it, paired an iPhone and wrote an entry with a photo ("it works"). Read from the hub
> afterwards: the store open, the client port on 7424 and its Bonjour advert registered, the client `iPhone` seen
> seconds before, one `journal.entry` with one file. uriel was not updated.
>
> **Round 3 (2026-12-21): the pairing link as a QR code**, asked for by the owner after that test ("lets make pairing
> with QR code"). The hub's side only; the app's scanner is `ios` work.
> 22. **`fr records pair` draws the link as a QR code on a terminal.** The code's text is the link `pairing_make`
>     already answers, so nothing changes in the op, the port or the registry hashes. A scan and a typed code redeem
>     the same thing.
> 23. **The encoder is the CLI's own** (`packages/cli/src/qr.ts`): byte mode, level M, the smallest version that
>     holds the text. No QR library was in the repository, and adding one means a download and a lockfile change
>     for 300 lines of a fixed standard.
> 24. **Black on white is set by the code itself**, with the fixed entries of the 256-colour table: a camera needs
>     dark on light, and a terminal's theme would otherwise decide. Two rows of modules to a line of half blocks.
> 25. **A terminal only.** Not into a pipe (a code in a log is a code leaked), not with `--json`, not for a link
>     that needs more than version 10 (57 modules), and one line of words in place of a wrapped picture when the
>     terminal is narrower than the code.
> - Results: Core Image's detector on this Mac read back 84 of 84 codes (versions 1 to 40 at levels L and M, each
>   filled to its capacity; the pairing link; UTF-8; one byte; the empty text). `fr records pair` on a
>   pseudo-terminal against a private hub: the picture, turned back from the printed text into modules, read as the
>   very link printed above it; in a pipe and with `--json` the output is as before. `qr.test.ts` (11 tests) reads
>   every code back with a reader of its own, which checks each block's Reed-Solomon code.
> - Not verified: a phone's camera on a real terminal window (size on screen, glare), and terminals without 256
>   colours. Not done: the code in the dashboard.
>
> **Round 4 (2026-12-22): the living journal, ready to move.** The owner: "lets now work on entries migration from
> fractonica/clock". The lab hub's store already holds entries of the new app, so the move is a merge, not the
> identity import D13 was written for: the store keeps its own id, and the paired phone stays paired.
> 26. **A merge takes the vectors along** where the record here has the text and files they were made from and both
>     stores use the same model (`takesVectorsOf`, `adoptVectors` in `store.ts`). Before, a merge left them all behind.
> 27. **Files are cloned on macOS now; before, they were copied.** Node's `copyFile` does not clone there: with
>     `COPYFILE_FICLONE` 200 MB took 1 to 2 s and as much space, `_FORCE` is `ENOSYS` (Node 24.22). D13 and spec 12
>     said "cloned" and nobody had measured it. `adopt` runs `cp -c` when both folders are on one APFS volume.
> 28. **No room, no import.** Where files must be copied and would not fit with 1 GiB to spare, it is refused before
>     the first one (`INVALID_ARGS`, `reason: no_space`); a dry run says so as a warning.
> - **Rehearsed on the real folder**, which was only read, into a private store with 4 made-up entries, deleted
>   afterwards: 657 records (33 of them deleted), 1,256 files (9.22 GB), 7 clients, 1,446 vector parts; 23 s, 18 MB of
>   disk. Compared with the journal: 657 records equal in every field, 1,446 vectors equal byte for byte, all 1,256
>   files hash to their names, the 4 entries kept, only those 4 left for the worker. A second merge wrote nothing.
> - Tests: `records-import.test.ts` 11 (4 new: vectors for a record that is here already, another model, a merge that
>   fails, no room).
> - **Not done, the owner's to start:** the merge into the lab hub (it runs the code of before and needs a restart
>   first), stopping the journal hub, pointing its embedding worker at port 7424. Not verified: that worker against
>   this hub, a phone pulling 657 records from it.
>
> The text from §1 on is the design as approved. §5 says what was tried before building; anything marked *inferred*
> was not read in code or tried.

## 1. What the owner asked for (2026-12-21)

- "Move it to fractonica-org, essentially adding journal functionality to the ios app."
- "Treat ios app as a fractonica device, and journal entries as data."
- "Fractonica hub should support data format used in fractonica/clock and it should be a part of fractonica
  infrastructure. I should be able to log data from both ios app and embed devices."
- "ios (and later android) apps should have same ability to sync with the hub and also BE the hub (like uriel)."
- Three things that must be possible:
  1. reach the ESP32s and other devices from the app as from the web hub or uriel;
  2. build an iOS app with a Fractonica SDK that makes it a device of the network, for example a separate journal app
     that syncs with a hub on a PC;
  3. build a native desktop app with the same abilities, for example a journal store that takes entries from several
     sources, makes embeddings and serves a web interface.
- "Robust, extendable, well documented."

## 2. What there is today (read in the code)

Three systems that do not know each other:

| | Where | What it is | Speaks |
|---|---|---|---|
| **The journal hub** | `fractonica/clock/hub` | A personal server for *records*: journal entries with photos, voice and video, and any other kind (`sensor.*`, `computer.usage`). Clients pair with a code and get a token; it searches by meaning through an embedding worker; a web page shows it. About 2,000 lines of Node with no dependencies and seven test files. **It is running now on port 8787 with 644 entries and 8.6 GB of media.** | HTTP, "API v1" (`hub/API.md`) |
| its clients | `clock/ios`, `hub/worker`, `loggers`, `dispatch` | The old iOS app (the journal, about 25 files of sync and store, far more of UI), the Python embedding worker, the timelapse logger (which already reads cameras from the *devices* hub and writes entries to *this* one), the call dispatch | API v1 |
| **The devices hub** | `fractonica-org/devices` | The registry of boards, their sessions, operations (`fr`, MCP, REST), the dashboard, apps a hub runs, and the link between the hubs of one network (the Mac's `lab`, the UNO Q's `uriel`) | the node protocol (7421), ops on loopback (7420), the hubs' link (7423) |
| **The new iOS app** | `fractonica-org/ios` | The clock on the C core. No networking, no storage beyond two preferences, no list, sheet or long text entry: every screen is drawn | nothing |

What already fits:

- **A machine that is no ESP32 can be a device.** `fr_posix` is the framework's node runtime on a POSIX host; `qonu-node`
  on the UNO Q is built on it and sits in the registry like any board (design uno-q-host). The hub has the registry
  half for such a node (`device_enroll`, `device_adopt`; HELLO chip `0xFF`).
- **The hubs of one network already pass operations, files and events to each other** (design multi-hub-m2), over TLS
  with the network key.
- **The journal hub's sync rule needs no coordinator**: the newest `updated` wins, and a tie goes to the greater hash of
  a canonical form, "so every hub and client agree" (API v1). Any two stores can sync in either direction.

What does not fit yet:

- The devices hub has nowhere to keep data that outlives an event: no records, no media.
- Nothing on the LAN can talk to the devices hub with a credential. The API is loopback only; the node ports ask for
  nothing.
- The hub side of a board's session (the router, the windows, the registry) exists only in TypeScript, so only a
  machine that runs Node can hold boards.

## 3. The shape

### 3.1 Two planes

- **The control plane** (exists): boards, their sessions, capabilities, operations, the registry.
- **The data plane** (new here): **records**. A record is something that happened, with a time, a kind, a small JSON
  body and files: a journal entry, a weight from the scale, a timelapse, a note an agent left. Records are kept, synced
  between every store that holds them, and searched.

They meet in two places: a device has an identity in both (§4 D4), and what a device does can be written down as
records (D11).

### 3.2 Three roles

Any program (the iOS app, a Mac app, a script, later an Android app) takes one or more of:

| Role | What it does | How |
|---|---|---|
| **device** | sits in the registry with instances a hub, an app or an agent can drive (a battery, a button, a camera) | the node protocol, with the framework's own C++ runtime |
| **client** | reads and writes records; lists the fleet, runs operations, watches events | HTTP and one WebSocket to a hub, with a token |
| **hub** | *data:* holds a record store others sync with. *control:* holds boards' sessions and is a member of the network | the same API served from the program; for control, the hubs' link and the node ports |

The iOS app is a device and a client from the start, a data hub next, a control hub last (D10 says why last).

### 3.3 Picture

```
        iPhone / iPad / Mac app                    hub app            agent, script, worker
   FractonicaLink: Node · Client · Records     @fractonica/sdk          fr · MCP · curl
        │ node protocol      │ client port 7424: records, blobs, search, ops, events (token)
        │ 7421               │                         │                       │ loopback 7420
 ┌──────┴────────────────────┴─────────────────────────┴───────────────────────┴──────────────┐
 │ HUB   registry · sessions · ops · apps        +        records · blobs · vectors · clients   │
 └──────┬─────────────────────────┬────────────────────────────────────────────────────────────┘
        │ node protocol 7421      │ the hubs' link 7423: ops, registry, events — and records
     ESP32s, uriel's node      other hubs of the network (lab, uriel; later a Mac app or a phone)
```

### 3.4 The owner's three examples, in these terms

1. **Reach the boards from the app.** The app is a *client* with the `devices` scope: the hub's own operations and
   events, over the client port (D6). Stage 3.
2. **A separate journal app as a device.** *Records* + *Client* + *Node* of the Swift package: pair once, sync entries,
   show up in `fr devices ls`. Stages 2 and 3; the package ships it as an example.
3. **A desktop journal store.** *Records* + *Host* of the same package: a store that serves the API, takes entries
   from every paired source, hands embedding work to a worker and serves a page. Stage 5.

## 4. Decisions (proposed)

**D1. A record is the journal hub's record, unchanged.** Its fields (`id`, `kind`, `time`, `end`, `zone`, `data`,
`text`, `tags`, `blobs`, `created`, `updated`, `deleted`; set by the hub: `source`, `editor`, `rev`, `fx`), the
last-writer rule with its canonical-JSON tie-break, files addressed by their SHA-256, the change feed, the vector feed
and the worker protocol stay as `clock/hub/API.md` v1 says. That text moves here as `docs/spec/12-records.md`.
- Why: it is proven on the owner's own data; the worker, the timelapse logger, the dispatch, the MCP example and the
  old iOS app keep working against the new hub; nothing has to be invented.
- One thing changes: `fx` (the Fractonica reading of `time`) is computed by the temporal core (`packages/time`), so it
  reads in SPEC 3, and gains the Helion's name. `fx` is derived and never part of a record's version, so no stored
  record changes.
- Times on this API stay Unix seconds, as v1 has them. The Swift side hands out `Instant` (microseconds).

**D2. The store is a part of the devices hub.** `packages/hub/src/records/`, a port of `clock/hub/lib` to TypeScript
with its tests. Its data is its own folder, `FR_HOME/records/` (`records.db`, `blobs/`, `thumbs/`), not `hub.db`: it is
personal, it is gigabytes, it wants its own backup, and `hub.db` stays small.

**D3. A client port on the LAN: 7424.** It serves API v1 (`/v1/…`) to clients that hold a token. Clients, scopes
(`read`, `write`, `search`, `worker`, `admin`) and kinds are v1's. It is the first LAN port of the hub that asks for a
credential; the node ports stay as they are.
- On loopback (7420) the same things are operations (`record_put`, `record_list`, `record_changes`, `record_search`,
  `client_list`, `pairing_make`, …), so the CLI (`fr records …`), MCP and the dashboard get them as they get
  everything.
- `GET /v1` also says the hub's name, its network id and its node port. On a Mac the hub's Bonjour advert names the
  client port (and answers the old `_fractonica-hub._tcp` name, so the old app finds it); a Linux hub does not
  advertise today, so there the QR code or the address is the way.

**D4. Pairing is enrollment: one code, one step.** The owner makes a code on a hub (the dashboard, `fr records pair`,
later uriel's screen); the app scans `fractonica://pair?hub=…&code=…` or takes the typed code.
- The app's redeem call may carry a `node` block (its device id, board, profile). The hub then also enrols it as a
  device, as `device_enroll` does (the address from the registrar, an alias, the net), and answers with the identity a
  flash would write, plus the hub's node address. The client row and the device row point at each other.
- The app then connects on 7421 as a provisioned node. No `fr.adopt` step and no tag `new`: the code was the owner's
  consent.
- A machine without a factory MAC makes its device id once and keeps it (Keychain): 12 hex digits, random, marked
  locally administered and unicast, which `checkDeviceId` accepts as it is.
- Such a node says chip `0xFF` (the value `fr_posix` already uses for "no ESP32"), a `board` such as `apple-iphone`,
  and the app's name as its `profile`. The hub refuses flash and OTA for it, as for uriel.
- A client without a `node` block (the worker, a script, the old app) is a client only, as today.

**D5. The device role is the framework's C++ node runtime inside the app.** The same sources `qonu-node` runs
(`fr_proto`, `fr_caps`, the `fr_core` services, the `fr_net` core, `fr_posix`), built as a Swift package target from
this repository (`devices/Package.swift`, product `FractonicaNodeCore`, as `core/Package.swift` gives `CFractonica`),
behind a small C header. Swift never sees the envelope.
- Why not write the protocol again in Swift: one runtime per protocol (spec 02 P2, P3). The UNO Q note chose the same
  for the same reason (A2). Android gets the same core through the NDK.
- Tried: it compiles for iOS (§5).
- The node runs on its own thread in the app. When iOS suspends the app the session ends with a BYE (sleep) and comes
  back when the app does: the hub shows it as it shows a sleepy board.
- First instances: `node` (`fr.node`; identify taps the phone and marks the HUB screen) and `battery` (`fr.battery`:
  per cent and charger state; a phone does not tell millivolts, so `mv` stays 0; *to check* that nothing on the hub
  reads that as an empty cell). Next: buttons, the camera and the microphone as `fr.camera` and `fr.audio_in`, haptics.
- A capability's Swift side is written by hand for those two. After that `fr gen` gets a `swift` backend (the C
  interface and Swift protocols for every capability, held to the golden vectors like C++ and TS), so adding an
  instance in an app is a few lines.

**D6. The client role is plain Swift over the client port.** `URLSession`, no C++.
- Records: pair, push, pull, long-poll the change feed, files up and down, vectors and search.
- The fleet, for a token with a new scope **`devices`**: `POST /v1/op/<name>` reaches the hub's one dispatch point
  (`runOp`), so naming a hub (`at`), passing an op to the hub that holds a board, jobs and cursors behave as for the
  CLI; `GET /v1/app` is the app socket (`fr-app/1`: the directory, events, commands, live streams) with the token.
  That is "as from the web hub": the same operations and the same events.
- An op marked `destructive`, and the ops that act on a USB port or the hub itself (flash, provision, build, restart),
  need `admin`.

**D7. One Swift package, `FractonicaLink`, in `ios/FractonicaLink`, beside FractonicaKit.** Four modules, one per
concern; an app links what it needs.

| Module | Holds | Needs |
|---|---|---|
| `FractonicaRecords` | the record types, canonical JSON and its hash, the store, the last-writer rule | nothing |
| `FractonicaClient` | pairing, the token in the Keychain, the API, the sync engine, finding hubs, the fleet (ops, events) | Records |
| `FractonicaNode` | the device role | `FractonicaNodeCore` from `devices` |
| `FractonicaHost` | the hub role (D9, D10) | Records |

iOS 17 and macOS 14 as the kit, Swift 6 with strict concurrency, no third-party package. FractonicaKit stays the clock;
an app that shows Fractonica time links both.

**D8. The store on an Apple device is SQLite** (the system's library) and a folder of files, behind one `RecordStore`
protocol, for a device and for a hub alike. The old app kept one JSON file a record; that is fine for 644 entries and
not for a store that also takes a board's readings and serves a change feed.

**D9. Hub role, data: any store can serve.** `FractonicaHost` serves the same API v1 from the app (pairing codes, the
change feed, files, the worker protocol, a Bonjour advert). A Mac app is then a place the phone, a script and a worker
sync to: the owner's third example.
- Two stores sync as clients of each other. The rule of D1 makes the order irrelevant and a repeated write a no-op, so
  nothing ping-pongs.
- The hubs of one network (lab, uriel) keep each other's records over their link: each asks the other's
  `record_changes` (ops already cross the link) and fetches files by hash over a data channel, as firmware is fetched.
  `rev` is each store's own count; a store keeps one cursor per store it follows.
- A hub may keep records without their big files (`blobs: all | small | none` per hub): uriel has 16 GB.
- Embeddings: the worker protocol as it is. The Python worker moves to `tools/embed-worker`. A worker is just a client,
  so a Swift app with an on-device model can be one later.

**D10. Hub role, control (boards connect to a phone; the phone is a member of the network): its own design,
UNIFY-2.** It is the largest piece and nothing above waits for it.
- Known now: an Apple device can open the hubs' link as it is (§5).
- What it needs: the hub side of a board's session, which exists only in TypeScript (the router is about 3,500 lines,
  plus windows, links and the registry), the link's messages, and a registry.
- Three ways, to be chosen there: **(a)** port those parts to Swift; **(b)** write them once in portable C++ beside the
  node core, shared by iOS, Android and a desktop app; **(c)** run the TypeScript hub itself inside the app on an
  embedded JavaScript runtime, the only way that keeps one hub implementation (*inferred*: the known runtime for
  phones is a Node 18 line and the hub needs 24.12 and native SQLite; it wants a spike before anything is said).
- A limit whatever the way: iOS gives an app its sockets while it is in front (and a short while after). A phone hub
  holds boards while the app is open. A Mac has no such limit.

**D11. Boards' data becomes records in three ways**, all into the same store:
- **A recorder** in the hub: a rule "write this device's `<instance>.<member>` as records of kind X" (optionally one
  per span). It needs no firmware change, so the scale, the battery and the buttons can be logged with the boards as
  they are. The record's `source` is the device; its id is made from the rule, the device and the event's cursor, so a
  replay never writes twice.
- **A hub app** through `@fractonica/sdk`, which gains `hub.records`. The timelapse logger becomes `apps/timelapse`.
- Later, **a node that keeps its own records** while it is away (a logger with an SD card) and hands them over when it
  is back. Not in this design.

**D12. The iOS app gets two screens: JOURNAL and HUB.**
- **JOURNAL.** Entries under their Helion (its number, glyph and name), with Pentad and Nuclide bands. An entry shows
  its stamp from the core at its `time` (PURE: Fractonica only; EARTH: the ⊕ date beside it), its emoji, title, text
  and media tiles. A composer with a real text field while typing (the app's own rule: a text field is not a drawing).
  - Round A: text, emoji, photos; edit and delete; search by words; sync.
  - Round B: voice notes, video, files, search by meaning, the Markdown bar, the wave view, sky tags.
  - Not planned here: Moments and calls, kept dates and echoes, the dispatch.
- **HUB.** This device's place in the network: the hub's name, the link (session, last sync, how much waits), pairing
  by QR or code, hubs found nearby; then the fleet as beads with presence, and a device's instruments with controls
  made from the catalog (stage 3).
- The app's rule 3 fixes the screen words, so JOURNAL and HUB are a change to it (§11 Q3). Eight sigils do not fit the
  phone's row as it is spaced: a slot would be 49 design points, under the 44 view points a hit frame must keep on the
  smallest phone. The row has to be arranged anew, as the site's was for nine; how is the owner's to see and choose.
- It is the app's first scrolling content, long typing, photo picker and permission prompts. The picker and the
  prompts are the system's own surfaces, outside the drawn instrument.

**D13. The living journal moves by import, with its identity.** `fr records import <folder>` reads a copy of the old
hub's folder (the old folder is never written) and takes the records with their `rev`s, the files (cloned on APFS, not
copied), the vectors, the clients with their token hashes, and the hub id.
- So after the cut-over every token still works and no device pairs again: the old iOS app, the worker, the logger and
  the dispatch only need the new address (the hub can also listen on 8787 for them).
- The cut-over itself (stop the old hub, import, start) is the owner's to run.

**D14. Security: what the journal hub has today, said plainly.** Tokens of 256 random bits, stored as hashes; codes
that work once and expire; scopes and kinds. Plain HTTP: someone who can capture the Wi-Fi can read records and tokens.
The pairing link keeps a field for a TLS key fingerprint, so a pinned-TLS client port can come later without changing
how pairing looks (§11 Q4). README "Security" gets this text.

**D15. Documents, written with each stage, not after.**
- `docs/spec/12-records.md` (the contract) and `13-clients.md` (the client port, pairing, scopes, the fleet for a
  client).
- `ios/FractonicaLink/README.md` and `docs/GUIDE.md`: the roles, and the owner's three examples as programs that build
  (`Examples/`).
- `apps/README.md` (records from a hub app), a chapter in the manual, the two `AGENTS.md`, the top README's table.

**D16. Tests.**
- Hub: the journal hub's seven suites ported; the client port's tokens and scopes; the import against a fixture; the
  recorder.
- One set of vectors for the canonical form and its hash (`schema/vectors/records/`), checked by TypeScript and Swift.
- Swift: the store and the rule; the sync engine against a real private hub the test starts on a random port (as the
  devices tests do), including an old-app-sized pull, offline, a revoked token; the node role against the same hub
  (HELLO, describe, battery, identify).
- The app: kit, app and UI tests and the snapshots for the new screens.

## 5. What was tried (2026-12-21, this Mac)

| Question | Result |
|---|---|
| Does the node runtime build for iOS? | 80 of the 81 files of `fractonica-posix.cmake`'s source set compile for `arm64-apple-ios17.0` with Apple clang 21, C++23, no exceptions, no RTTI, `-Wall -Wextra`: no warning. The one that fails is `fr_posix/src/runner.cpp` (`::sigemptyset` is a macro on Darwin); it is the process loop with signals, which an app does not use. Compiled only: not linked, not run. |
| Can an Apple device open the hubs' link? | Yes. Network.framework connected to a Node listener set up as `peers/link.ts` is (TLS 1.2, `ECDHE-PSK-CHACHA20-POLY1305`, a 32-byte key, the `fr-net-<id>` identity) and exchanged bytes; a wrong key was refused at the handshake by both sides. Tried on macOS against a throwaway listener on loopback, not on a phone and not against a hub. |
| Can SwiftPM build that C++? | Its manifest has `cxx2b` (C++23) for a target. Not built as a package yet. |
| Is 7424 free in the code? | Yes: nothing in `devices` or `hosts` names it. |
| How big is the journal to move? | 644 entries (33 deleted), 2 dates, 3 service records; 256 files, 8.6 GB; 7 clients (3 devices, 2 workers, a service, a browser). Counted read-only. |

## 6. Stages

Each ends usable, tested and documented. Hub stages move `REGISTRY_HASH` (new ops), so both hubs and the CLI update
together, with a go-ahead as always.

| Stage | Where | What works afterwards |
|---|---|---|
| **1. Records in the hub** | devices | the store, the client port, pairing, `fr records …`, `fx` from the core, the spec; the import (run when the owner says). The old app, the worker and the logger can use the new hub |
| **2. The journal on the phone** | ios | `FractonicaLink` Records and Client; JOURNAL round A and the HUB screen's pairing and sync; the mini journal example |
| **3. The app as a device; the fleet in the app** | devices, ios | `devices/Package.swift`, `FractonicaNode`, pairing that enrols; the phone in `fr devices ls` with its battery; the `devices` scope; the HUB screen's fleet |
| **4. Data everywhere** | devices | recorders, `hub.records` for apps, the timelapse as an app, the worker folded in, records between lab and uriel, a Journal page in the dashboard |
| **5. Hub role: data** | ios | `FractonicaHost`; a Mac example that stores, takes embeddings and serves a page; JOURNAL round B |
| **6. Hub role: control** | UNIFY-2 | boards on a phone or a Mac app; the app as a member of the network |

Android follows the same contract with the same C++ core; nothing here is Apple-only except the Swift.

## 7. What changes in the protocol and the ports

- **A new port, 7424/tcp on the LAN** (the client port). Spec 02 §2.5 and 08 §8.10 get its row.
- **New ops** (`record_*`, `blob_*`, `client_*`, `pairing_*`, `record_rule_*`): `REGISTRY_HASH` moves. Each declares
  its `target` (rule 8): the store's ops are `hub`.
- **The node protocol does not change.** A phone is a `0xFF` node with instances of existing capabilities. No new
  capability, so `CATALOG_HASH` stays.
- **The hubs' link** gains nothing in stage 1. Stage 4's replication uses `call` and a data channel, which exist.
- **API v1** gains fields, never changes one: `node` in the redeem call and its answer, the `devices` scope, the hub's
  name and net in `GET /v1`, `fx.helion`.

## 8. Risks

- **A writer with a wrong clock** wins or loses wrongly under last-writer-wins. v1 has the same. Proposed: the hub
  refuses an `updated` more than a day ahead of its own time.
- **Gigabyte uploads through the hub's process.** They stream to disk, as in the old hub; thumbnails are made by
  `sips` or `ffmpeg` in a child, and a hub without them answers 404 as v1 allows (uriel: *inferred*, not looked at).
- **iOS in the background.** Sync runs in front, on a background refresh, and in the grace time on leaving, as the
  old app did. The node session does not survive suspension (D5).
- **The C++ in a Swift package.** Flags such as `-fno-rtti` are allowed for a local package, not a remote one
  (*inferred* from SwiftPM's rule on unsafe flags). The code should build without them; the fallback is a prebuilt
  XCFramework from `fractonica-posix.cmake`.
- **Two revs, two cursors, several hubs.** Covered by the rule (D9), but it is where a mistake would duplicate or
  lose; the stage-4 tests run three stores in every order.
- **The journal's look.** The app is a drawn instrument; a timeline and a composer are a different kind of screen.
  The owner will want to steer it: round A is small on purpose.
- **The old hub is live.** The import reads a copy; nothing touches port 8787 or its folder without the owner.

## 9. Not in this design

Moments and calls, the dispatch, kept dates and echoes, the printable diary (the site has DIARY), widgets, a records
capability on a node, TLS on the client port, reaching a hub from outside the home network, Android.

## 10. Tasks of stage 1 (devices)

1. `packages/hub/src/records/`: the store (schema, canonical JSON, last-writer rule, tombstones, the change feed),
   files (streamed, verified, thumbnails, the grace sweep), clients and pairing, the worker's jobs and vectors, search.
2. `fx` from `packages/time`; `fx.helion`.
3. The client port (its listener, the `/v1` routes, tokens, scopes and kinds, rate limits on codes), and its row in
   `hub_status`.
4. The ops and the CLI: `fr records ls | get | put | rm | search | changes | kinds`, `fr records pair`,
   `fr records clients`, `fr records import`.
5. Tests: the seven suites ported, the port's auth, the import fixture, `protocol-targets`, the hash pins.
6. `docs/spec/12-records.md`, `13-clients.md`, README (ports, security), AGENTS (layout, a rule for the store).
7. Checked here: typecheck, vitest by area, `fr gen --check`; a private hub with the old iOS app's mock-hub checks run
   against it (*if* they run outside that app's build; else the Swift suite of stage 2 is the proof).

## 11. Questions for the owner

1. **The order.** Journal and data first, boards-on-a-phone last (D10, stage 6). *Assumed.* The other way round puts
   UNIFY-2 first and the journal after it.
2. **Where the Swift package lives and its name**: `ios/FractonicaLink` (*assumed*), or a repository of its own.
3. **The screen words**: JOURNAL and HUB (*assumed*).
4. **The client port's protection**: tokens over plain HTTP now, as the journal hub has (*assumed*), or pinned TLS
   from the first day (the old app, the worker and the logger would then need changes before they can use it).
5. **The old journal**: import it with its identity (*assumed*), or start empty and keep the old hub beside.
6. **JOURNAL round A**: text, emoji and photos (*assumed*); say if voice notes must be in the first round.
