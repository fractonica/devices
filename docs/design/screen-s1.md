# SCREEN-1: the phone's screen, widgets that take answers, clock faces

> **Stages 1 and 2 approved by the owner on 2026-12-24** ("cool, lets proceed"), with one more wish: "lets update clock face - hub uses old
> one, we need to use the one from ios app (with Helion names and Mirror Earths)". Stages 3 and 4 are not approved.
> **Stage 1 (devices) built the same day**: see §8. **Stage 2 (ios) built the same day**:
> `ios/docs/design/screen-s1.md` §6. The lab hub runs stage 1 since 18:28 that day.
> Asked for by the owner: "lets add the ability to dynamically show custom
> widgets on the fly to take inputs (like we did with web based device) and add clock face as a preset we can display as well (and
> in general screen controls - ability to display images, videos, custom widgets, etc)".
> It joins two plans: the screen of [PHONE-1](phone-p1.md) (stage C) and the toolbox of [ASK-1](ask-a1.md). ASK-1 stays the
> description of the parts; what changes in it is said here (D5). *Inferred* marks what was neither read in the code nor tried.

## 1. Where things stand

| | A browser as a device | Fractonica, Fractonica Device |
|---|---|---|
| text, picture, film, sound, another device live, your own page | yes | **no screen yet** |
| the clock | yes, one face | **no** |
| widgets that take answers | **no**: planned in ASK-1, never built | **no** |

So this is two pieces of work: widgets, and a screen for the phones. They meet in one place, the page the hub already has.

## 2. What you get

```
fr ask iphone "What shall we cook?" --options "soup,risotto,tacos"     # waits, prints the answer
fr widget iphone dinner.json                                           # a form, a quiz, a chart, a photo, a voice answer
fr screen iphone video holiday.mp4
fr screen iphone clock earth-phase
fr screen iphone view cam-esp32-2/cam                                  # another board's camera, live
```

The same words work for a tablet's browser. An agent has them as tools: *"ask my iPhone for a photo of the fridge"*.

## 3. Decisions

**D1. The apps show the hub's own page.** The page that makes a browser a device already draws all this. In an app it runs as
the screen, and the rest of the app (cameras, sensors, vibration) stays as it is.

| | How | For | Against |
|---|---|---|---|
| **A (recommended)** | the app shows the hub's page | written once for browser and both apps; a new part or face needs no new app; the small app gets a clock although it has none of its own | needs the hub to start |
| B | each app draws every part in Swift | the app's own drawing | everything twice, and a new install for each new part; the small app would need the clock core, which wants iOS 16 |
| C | A, and the big app draws only the clock itself | the finest clock in the big app | two clocks to keep alike |

![The clock, a text, a picture, another device's camera, and a page that asks](screen-s1/trial.png)

*Tried today: the page as it is now, in the kind of view an app has, on this Mac at the size of an iPhone 7 (§6).*

**D2. `screen` is one more instrument** of a phone, after `torch`. It takes the command the browser's screen takes, so `fr screen`, SHOW on the
dashboard and the flow block `show` work on phones as they are.

**D3. What can be on it**

| | |
|---|---|
| there already | text, picture, film, sound, another device live, a page (yours, or an address), a Feed entry, the clock |
| new | **widgets** (D5), **clock faces** (D4) |
| with each | for how long, or until the next; the screen's brightness; the screen stays on while something is shown |

**D4. Clock faces.** `fr screen iphone clock <face>`:

| Face | |
|---|---|
| `instrument` | the clock of today, with the reading under it |
| `reading` | only the reading, as large as it fits: to be read across a room |
| `earth-phase` | the Earth from the Moon with its phase, and the reading: the diagram of your stories |

The core does all the reckoning. Pure by default; `earth` adds the Earth's date and time. A face is also a part of a widget: a clock with
three buttons under it is one small description. More faces can follow without a new app.

**D5. Widgets: ASK-1, with these changes**

1. **They are called widgets**, and one need not ask: a chart or a list is one too. `fr ask` is the short way to ask a single question.
2. The ops are `widget_show`, `widget_wait`, `widget_get`, `widget_list`, `widget_end`, `widget_remove`.
3. **Phones are in from the start**, not in a last stage.
4. New parts: `clock` (D4), and `switch`, on or off.

The rest holds: a box of parts instead of code; your own HTML page can answer too; the hub keeps the question, so it outlives a restart;
NOT NOW is always there; who asks is shown; answers go after 30 days and never into the Feed by themselves.

**D6. Where it shows**

- **Fractonica Device**: the screen *is* the app. It opens to the clock, over the whole phone; the page with the switches is one press away. An old
  iPhone on a shelf is a clock that can ask you something. Its switch is on from the start.
- **Fractonica**: it comes over what you are doing, and × puts it away. While you film, scan or write an entry, or when a node calls, it waits, and
  the hub says "in use on the device". Its switch, on DEVICE, is off at first, like everything you would notice.

**D7. The person decides.** × ends a widget as *declined*, and the hub learns it. Nothing is photographed or recorded for an answer without a press.

**D8. The page gets a key of its own.** The app's token never goes to the page. The page has a key that reads what this screen shows and brings back
its answers, nothing else. The trial found one hole: your own page, although in a closed frame, can call the app directly. The app
therefore listens only to the hub's page, not to anything inside it; it can tell them apart (tried).

**D9. Photos and films** for an answer are taken with the iPhone's own camera, opened by the page. **Voice** is recorded by the app: a page loaded without
`https` may not use a microphone, the app may. So neither needs the hub's certificate.

**D10. Old iPhones.** An iPhone 7 (iOS 15) probably refuses the clock's core under the rules the hub sends with the page: the word that allows it came to Safari
[in 2022](https://bugs.webkit.org/show_bug.cgi?id=235408), and before that only [a wider one](https://bugs.webkit.org/show_bug.cgi?id=197759) did. The hub will send the
wider word to those old browsers alone. All of this is *inferred*: there is no iOS 15 here to try, so your iPhone 7 is the test.

**D11. The hub says what happened.** `fr screen` answers when the thing is up, or says why not: a film the phone cannot play, the switch is off, the phone is away.

**D12. Not in this round:** waking a phone in a pocket (that needs Apple's push service, so the internet and a server); widgets on boards; the phone as a `speaker` for
tones and speech (PHONE-1 B; the sound of a film or a file does play).

## 4. Stages

| Stage | What | Then you can |
|---|---|---|
| **1** | in `devices`: widgets with all parts but the live ones, answers with files, quiz, `fr widget`, `fr ask`, the three faces, the skill for agents; the page as an app's screen | ask, quiz, get a photo or a voice answer from a **browser** |
| **2** | in `ios`: `screen` in both apps | all of it on your **iPhones** |
| 3 | panels that stay and move: a value or a chart that follows a board, a slider that turns a lamp by itself; `fr screen snap`: an agent sees what it made | a control panel on an old phone |
| 4 | the flow block `widget`, several devices at once, widgets saved by name | "water the plants?" at each Helion, without an agent |

Stages 1 and 2 can be built side by side, as with the sensors. Then: the page built, one restart of the lab hub, both apps installed again.

**Done when** (1 and 2), on your iPhone, the iPhone 7 and a browser: a question answered; a quiz of eight with its result; a photo, a film and a voice answer an agent
then describes; each face; the hub restarted in the middle and nothing lost.

## 5. Risks

| Risk | What is done |
|---|---|
| The hub is away when the app starts: no page | the app says so and tries again; a page that is there keeps its clock running |
| Playing a film stops the microphone that streams (*inferred*: both want the phone's one sound system) | tried first, on a phone; if so, sound waits for the stream, and the hub says so |
| Opening the camera from such a page [crashed for some](https://developer.apple.com/forums/thread/684439) | if it does here, the app takes the photo itself, as it records the voice |
| A phone that sleeps, or has another app open, is away | the hub keeps the question; it is there when the app is opened again |
| Something pops up at a bad moment | D6, D7: off at first, waits, × |
| A phone has room for 14 instruments; `screen` is the 13th | `speaker` still fits. Past that the limit has to grow |

## 6. What was tried (2026-12-24)

A private hub and the page as it is today, in macOS's version of the view an app uses (WebKit), 375 × 667, without a window on the desktop.

- Works: pairing, the clock, text, a picture, a film, another device's camera (a made-up one), a page of one's own with a slider, and its answer coming out of its frame to the page.
- Films and sound may play **without** START here. A browser cannot do that.
- A page in the closed frame reached the app's own door (D8). The app sees that it comes from a frame.
- The page takes under a second to load and be a device.
- Once, in the very first run, the page went offline right after the text and did not come back within the run. This Mac was very busy then. It was not seen
  again in the twelve runs since, four of them at the same time. **Not explained**; stage 1 looks for it.

**Not tried:** any iPhone or simulator; iOS 15; the camera and the microphone from such a page; sound together with a streaming microphone.

## 7. Tasks

| | |
|---|---|
| `schema`, `protocol` | `fr.display` 1.5 (`widget`, faces, `lent` and `access`, "it is up" or why not); the parts and their checks; six ops |
| `hub` | `src/widgets/`: keeps, checks, judges, files; the key of D8; the word of D10 |
| `device-page` | the parts, the faces, the page as an app's screen |
| `firmware/components/fr_embed` | the kind `screen` for the apps. Boards need no update |
| `cli`, dashboard, docs | `fr widget`, `fr ask`, SHOW with faces and a widget; the manual, the skill |
| `ios` (its own session) | the screen in `FractonicaInstruments`, once for both apps; switch, ×, voice answers |

## 8. As built: stage 1 (2026-12-24)

**The contract** for the apps is spec 13 §13.13, widgets are §13.14, `fr.display` 1.5 is in spec 07. For agents: `plugin/skills/screens`. For people: the
manual, "Ask something on a screen".

**The clock** (the owner's wish). `instrument` is now the clock of the iOS app's NOW: the Helion's name and meaning, the mirror Earths in the corners, the whole
Earth from the Moon at the centre of the ring, the reading under it. The dashboard's home and the device page draw it from the same modules
(`packages/dashboard/src/state/hub-instrument.ts`, `hub-earth.ts`; `packages/device-page/src/clock.ts`). The names' meanings were not in the core the hub has; a
shim in `packages/time` gives them. *The coastline is coarser than the app's:* the core as WebAssembly comes from the `web` repository and is older than the
core's finer coast. A new one there brings it here.

**Otherwise than planned**

| | |
|---|---|
| Names of parts | ASK-1 had `video` for asking and for showing. `film` asks for one, `video` shows one |
| A face is kept | the last face asked for is the clock from then on, also after a text went and after a restart |
| Resending | the hub alone keeps a widget and sends it again: when the device is back, when its switch is on again, when the hub was restarted. The page remembers none |
| One at a time | a second widget waits, and its `why` says for which |
| The answers | go to the hub as they are given, so a page loaded anew goes on where it was |
| Old WebKit | the wider word of D10 goes to WebKit before 16 only. *Inferred*: no such device was tried |
| Another hub's screen | works; files a description names are read on that hub, and answers' files stay there, with a warning that says so |
| A chart's colours | four, checked for colour-blind eyes on the dark ground (`SERIES` in `hub-tokens.ts`); so a chart has four series at most |
| `screen_show entry` | an older fault: an entry with words only showed its title. It shows its words now |

**Limits:** 40 parts a page and 40 pages; 500 values a series; a page of your own up to 900 kB; a file 2 GiB and 200 files a widget; 30 days.

**Tried**, on private hubs: `tools/widget-check.ts`, two devices in headless Chromes, a page and the page inside a made-up app, everything done with a mouse, a
keyboard and Chrome's made-up camera and microphone (question, form, pages, both quizzes, photo, voice, order, place, drawing, a page of one's own,
NOT NOW, the faces; the app's `show`, `close`, `voice`, `key`); `tools/device-page-check.ts`; every part looked at in pictures at 390, 375 and 1180 wide; the Swift example's
screen (`embed-node.test.ts`).

**On a real phone:** one question, shown and answered on the owner's iPhone through the lab hub (Fractonica Device, 18:30 that day).

**Not tried:** anything else on a real phone or tablet; iOS 15; Safari; a voice in a real browser.

**The device that went offline once** in the trial (§6) was not seen again. It is still not explained.

### 8.1 The recording counter (the owner, the same day: "Fix the counter")

The page counted from 0.3 s after the press, whatever the app did, since the app had no word for "it runs now". So it counted while iOS asked for the
microphone, went on after a no, and went on after the ten minutes or a call had ended the recording.

- **One word more in the contract** (§13.13): `recording(id, state)`, `wait`, `runs`, `over`. The page counts from `runs`. After `over` it fetches what there is and
  sends it, as if STOP had been pressed.
- **Old and new go together.** An app without the word is taken to record after 0.3 s, as before; a no that comes later ends the counter now. The app calls the
  word only where the page has it.
- **The same in a browser**: when the microphone goes (unplugged, no longer allowed) the counter stops and what was said is kept. Before, STOP lost it.
- **Found on the way:** a question that went away while the person was asked for the microphone would have left a recording running. It is dropped now. And DONE
  waits for a recording that is still on its way from the app.

Tried: `packages/device-page/test/record.test.ts`, and `tools/widget-check.ts` in Chrome (a made-up app; a browser's own microphone taken away). The apps' half is
with the ios session. The lab hub serves the page from before until it is built again.
