# WATCH-1: a board's camera and microphone in the app, and capturing from there

> **Approved and the hub's side built 2026-12-23**; the app's side is the `ios` session's. *As built* is §7.
> The PAIR button (§8) was asked for with the approval and is built. Asked for by the owner the same day: "lets add ability to ios app to see
> video/audio stream from esp32 or other devices that support it, with ability to capture as well". It is the part of
> [PHONE-1](phone-p1.md)'s stage D called "streams for a paired app". It stands on PHONE-1 stage A (live pictures and
> sound), [UNIFY-1 stage 3](unify-u1-stage3.md) (the boards in the app) and [FLOW-1](flow-f1.md) (captures). *Inferred*
> marks what was neither read in the code nor tried.

## 1. What you get

1. BOARDS, a board, its camera: **the live picture is there**. Tap it and it fills the screen.
2. A microphone's page shows its level as a trace. **LISTEN** plays it on the phone.
3. **PHOTO** and **RECORD** under both (a microphone has only RECORD). What you take is in JOURNAL a moment later, with
   a random emoji, like the photos your button takes.
4. The same for every device with a camera or a microphone, also one held by another hub, and another phone that lends
   its own.

```
 ┌ ‹ cam-esp32-2 ───────────┐   ┌ ‹ mic-s3 ────────────────┐
 │ cam               CAMERA │   │ mic           MICROPHONE │
 │ ┌──────────────────────┐ │   │                          │
 │ │                      │ │   │   ▁▂▅▇▅▂▁▁▂▃▅▂▁▁▂▅▃▁     │
 │ │       picture        │ │   │                          │
 │ │                      │ │   │ LIVE                     │
 │ └──────────────────────┘ │   │  ( LISTEN )   ( RECORD ) │
 │ LIVE                     │   │                          │
 │  ( PHOTO )    ( RECORD ) │   │ … its values as today …  │
 │  photo · IN JOURNAL    › │   └──────────────────────────┘
 │ … its values as today …  │
 └──────────────────────────┘
```

**Which boards can do it** (read in the registry and the profiles, 2026-12-23):

| Device | Has | Now |
|---|---|---|
| `cam-esp32-2` | camera | online |
| `cam-esp32` | camera | last heard 2026-11-13 |
| `mic-s3` | microphone, and a radio input | last heard 2026-12-01: needs power |
| `iphone` | two cameras and a microphone, when switched on | your phone itself |

No board here has both a camera and a microphone, so none gives a picture with its sound yet.

## 2. What exists, and what is missing (read in the code)

| Needed | Today |
|---|---|
| One stream for any number of viewers, also through another hub | there: `apps/stream.ts`, `streams/live.ts` |
| A view that comes back by itself after lost Wi-Fi or a hub restart | there: `keep` (PHONE-1 D7) |
| A photo or a recording taken **from the stream that is being watched** | there, for camera and microphone, at the size and rate that run |
| An entry in the Feed that the phone shows | there: captures (FLOW-1), JOURNAL in the app |
| New firmware | **none needed** |
| A way for a paired app to reach a stream | **missing**: only the hub's own computer may (PHONE-1 D15) |
| Taking something without making a named capture first; stopping a film and keeping it | **missing**: a film has a fixed length, and a cancelled capture leaves nothing |
| A recording from a microphone as an entry | **missing** (planned in FLOW-1 stage 3) |
| Picture, sound and buttons in the app | **missing** |

## 3. Decisions: the hub

**D1. One new door: `GET /v1/stream`, a WebSocket on the client port.** It speaks what `/app/stream` speaks today, with
the app's own token in the first frame. It is the same class behind another gate, as `/v1/app` is for `/app`. The API
only grows: no route changes.

**D2. Who may watch: an app with the right `devices`.** Your phone has it, so it need not be paired again. The check
stands in `records/fleet.ts`, with the others. Cameras and microphones only; the Wi-Fi sensing stream (`fr.csi`) stays
closed. A revoked app loses its picture at once.
- **This widens who can see a lent phone.** Until now only the hub's own pages showed your iPhone's cameras. From now on
  any app that may drive boards can. The phone's switches stay the consent, start off, and their page will say so.
- As before, nothing is encrypted on the Wi-Fi.

**D3. The hub takes the photo or the film, not the phone.** Two new operations, open to apps with `devices`:
- `capture_take`: from one device, a `photo`, a `video` or `audio`, without a named capture. The emoji is random
  unless one is given.
- `job_finish`: ends a running film or recording **and keeps it**. Cancelling still throws it away.

Why the hub: it gets every picture even when the phone's Wi-Fi does not; a film goes on when you leave the app; it is
the machinery your button already uses. The other way, the phone saving what it saw, would lose what its Wi-Fi lost and
end with the app.

**D4. An entry you took is yours.** It is written as the app's own record, not the hub's. So the phone may delete it,
which it cannot do with a board's entry today. It still arrives through the sync: the hub's list of changes leaves
nobody's own records out (read in `store.ts`). It is a `feed.photo`, `feed.video` or `feed.audio`, under BOARDS in
JOURNAL.

**D5. Sound becomes something a capture can take.** `audio` joins photo, timelapse, video, value and curve, for named
captures and flows as well. The hub makes an M4A of it with ffmpeg, and keeps a short line of levels for drawing it.
"Louder than" triggers stay in FLOW-1 stage 3, because those do need new firmware.

**D6. A length limit, so nothing runs for ever.** A film and a recording end by themselves after 10 minutes (today's
limits) and are kept. If the hub itself is stopped meanwhile, they are lost, as a timelapse is today.

**D7. The board's named captures get buttons too.** `capture_list` and `capture_run` open to apps with `devices`: a
capture you made for a board (`photo` on `cam-esp32-2`) can be run from its page. Making and changing them stays on the
hub.

## 4. Decisions: the app

**D8. A camera's picture starts when its page opens; sound waits for LISTEN.** Leaving the page or the app ends both,
and the board stops when nobody else watches. The screen stays on while a picture is live.

**D9. The newest picture wins.** One picture is decoded at a time, away from the main thread; one that comes meanwhile
is dropped. The hub drops for a slow phone too, so the delay does not grow.

**D10. Sound with a small reserve.** Playing begins when about 0.3 s have come. More than 1.5 s behind, it jumps to now.
(*Proposed numbers, to be set by ear.*) It goes through the app's one owner of sound, so a story or a node's call takes
over and gives it back.

**D11. It never lies.** The words are the dashboard's (`state/kept.ts`): OFFLINE, ASLEEP, OFF ON THE BOARD, BUSY, STOPPED, THE
HUB DOES NOT ANSWER. The last picture stays,
dimmed, and goes on by itself. An old picture is never called LIVE. Nothing blinks.

**D12. RECORD shows how long it has run, and STOP.** The app remembers the recording, so it still offers STOP when you
come back to it. In PURE mode the length is in the clock's own units.

**D13. Your own phone is left out.** On `iphone`'s page the phone itself shows no picture of its own cameras. Another
device does.

**Not in this round**
- A photo larger than the picture you watch: the camera runs at one size at a time. It would interrupt the picture for a
  moment; a good next step, since this camera can give 1600 × 1200 while you watch 800 × 600.
- Watching while the app is in the background, and picture in picture.
- Several cameras on one page. The dashboard has the wall.
- A film with sound, for a device that has both.

## 5. Risks

| Risk | What is done |
|---|---|
| **`cam-esp32-2` is nearly out of memory**: its log today says 196 bytes free at the lowest (firmware `81cd8f2e528c`) | the memory and crash fixes made in the other session are flashed first. Another viewer costs the board nothing, but the first one does |
| Pictures over Wi-Fi twice, board to hub and hub to phone | this camera gave 7 to 12 pictures a second at 800 × 600; a few Mbit/s (*inferred*) |
| The phone's microphone is lent while you listen to a board in the same room | it hears the speaker; said on the page, not solved here |
| **The capture code is new and uncommitted**, from the FLOW-1 session | only one session changes `flow/` at a time; that one keeps its hands off while this is built |

## 6. Tasks

| Where | What |
|---|---|
| `devices` (this session) | the route and its gate; `capture_take`, `job_finish`; sound as a capture; the two opened operations; specs 13, 13a and 14, the manual; tests on private hubs with simulated boards |
| `ios` (its own session, its own note) | the stream client in `FractonicaLink`; the picture, the trace and the sound; PHOTO, RECORD, whole screen; Delete for one's own; tests with made-up streams |
| you | flash `cam-esp32-2`; one restart of the lab hub with a new dashboard, since the list of operations changes; the new app |

**Done when**, on your phone and Wi-Fi:
1. `cam-esp32-2` for ten minutes without a freeze that does not say why; Wi-Fi off for 30 s and it is back by itself.
2. A photo and a film of a minute while watching: both in JOURNAL, and both can be deleted there.
3. A film goes on while the app is left, and STOP is there on return.
4. `mic-s3` heard live and recorded, and the recording plays in JOURNAL.
5. The hub restarted while you watch: the picture is back by itself.

## 7. As built: the hub's side (2026-12-23)

**Different from the plan**
- **The op is `job_finish`, for any recording**, not `capture_finish`: `audio_record` and `camera_stream` can be ended and
  kept with it too, and a capture passes it on to the recording inside it, also at another hub.
- **A film that runs can be looked at.** It is published like any stream, so opening the camera's page during a film shows
  it, and leaving the page does not end the film.
- `/v1/stream` closes with a code of its own, **4403**, when the client may not have that stream. 4401 stays "you are
  signed out", so an app does not forget its pairing over a missing right.
- `capture_take` is refused before anything is taken when the app may not write the entry, and with `X-Fr-At`: an app has
  its records at the hub it paired with.
- A timelapse, a value and a curve can be taken this way too; the app needs only the three.

**Where**
- `apps/stream.ts` (`StreamGate`), `records/fleet.ts` (`stream`, `checkInput`), `records/server.ts`: the door.
- `flow/capture.ts` (`audio`, finishing), `flow/ops.ts` (`capture_take`), `flow/entry.ts` (whose entry it is), `jobs.ts`
  (`finish`), `audio/wav.ts` (`levelsOf`), `flow/video.ts` (`makeSound`).
- `ops/watch.ts` in the registry. REGISTRY_HASH `e16f6144d07e`. No new firmware.

**Tried**, on private hubs with simulated boards (`packages/hub/test/watch-w1.test.ts`, 13 tests, six clean runs): two hubs in one
network; picture and sound at once; a camera of the other hub; a revoked app and one whose rights changed; a photo, a
film and a recording taken while watching and without; ended, thrown away, ended twice; another app's job; wrong
wishes; the hub stopping. The M4As were read back with ffprobe. The Feed page draws a recording (looked at, 1440 px).
The hub's whole suite: 2123 of 2125 tests. One of the two passed alone (it is slow under load); the other needed
`fr_fleet` built again after the camera driver's changes, and passes since. Protocol, CLI and dashboard: all pass.

**Not tried:** a real board, a real microphone, the phone, and how it feels over Wi-Fi: §6 "Done when".

## 8. The PAIR button (2026-12-23)

Asked for with the approval: "I should be able to press button pair and it will give me QR code I can scan along with
pairing code, so I could easily add devices."

- **DEVICES › PAIR** makes a code (`pairing_make`, 10 minutes, the rights of a paired app) and shows the QR code, the code
  and the address. The phone's scanner is there already (Settings › Hub › Scan code).
- It says who paired within about 1.5 s and takes the code off the screen; an expired one too. PAIR ANOTHER makes the next.
- To know who used the code, a client now carries `paired`, when it last redeemed one: a phone that pairs again is no new
  client. The store gains a column by itself on the next start.
- The QR encoder moved from the CLI to `packages/protocol/src/qr.ts`; `fr records pair` draws from the same one.
- **The code is in no event and no log.** It is on the screen, and in the page's memory until it is closed.
- **Tried** in headless Chrome at 1440 and 390 px against a private hub: the QR code in the screenshot was read back by the
  Mac's own reader and gave the link, a made-up app paired with what was read, and the page said its name. *Not tried:* a
  phone's camera on a real screen.
