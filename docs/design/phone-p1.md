# PHONE-1: the iPhone's instruments, and a window for anything live

> **Stage A approved and built (2026-12-22): the `devices` side here, the app's side in the `ios` repository (its note
> `docs/design/phone-p1-stage-a.md`).** The sensors of stage B were approved and built on 2026-12-24 with the small app of
> the `ios` note `docs/design/device-app.md`, and the same day its vibration and flashlight (`haptic`, `torch`);
> **none of them was tried on a real phone.** The rest of stage B (`speaker`) and stages C and D are proposed. What was built here, and what was tried, is in "As built" below.
> The note follows [UNIFY-1 stage 3](unify-u1-stage3.md), which made the app a device of the fleet with one instrument,
> its battery. Measured facts are in §2 and say where they were measured. Anything marked *inferred* was not tried. The
> app's side is built in the `ios` repository from this note (§7). The session that builds the app read the note the same
> day; its eight points are in D1, D7, D13, D14, D16 and §7.

## As built: stage A, the `devices` side

**What there is**
- **Capabilities** (D1, D13). `fr.camera` 1.1: sizes `hd` and `fhd`, the end reason `interrupted`, `adapt`, and two
  properties: `access` (`open`, `off`, `taken`) and `less` (`none`, `network`, `heat`). `fr.audio_in` 1.2: `interrupted` and
  `access`. `REGISTRY_HASH` is `cc953a160833`, the catalog `0x2a739e69`.
- **The node in a program** (D3, D6). `fr_node.h` takes a table of cameras and microphones and runs the boards' own
  services over them. The pace control lowers quality, rate and size on a slow path or a hot device. The Swift example
  has a camera and a microphone made of nothing.
- **The hub** (D4, D7, D12). One table of stream kinds, live sound (`audio`, `pcm1`), `keep` with what it waits for, and
  photos and recordings taken from the stream somebody watches ([spec 08 §8.13](../spec/08-hub.md)).
- **The dashboard** (D8 to D10, D12). Views for camera and microphone, the capability's own panel or its readings for
  everything else, WINDOW, ON TOP, the wall.
- **Commands** (D11). `view_open`, and `fr view` on the computer it is typed at ([spec 08 §8.14](../spec/08-hub.md)).

**Where it differs from the text below**
- The camera's page under its device keeps its larger panel, with the sensor's settings and the card. It gained WINDOW
  and ON THE WALL. The view of D8 is used in windows and on the wall.
- RECORD in a camera's view makes a folder of JPEGs on the hub, not a film. RECORD in a microphone's view is a WAV the
  browser saves, of what that page heard.
- The window of a light or a motor shows its controls, not traces.
- An exception to the rule that an existing op's input does not change (`AGENTS.md`): `frame_size` of `camera_snap`,
  `camera_stream` and `camera_set` takes `hd` and `fhd` too, because the ops spell the capability's own list of sizes (D1).
  It only adds; the test of the registry's checkpoints says so (`packages/protocol/test/before-phone.ts`).
- Closing a window ends its stream at once. A picture nobody sees for 60 s is let go too, and comes back.
- Known and left: cancelling a recording's job that a window had joined shows STOPPED in that window.
- Known and left: when the app is left, a window says so up to 2 s later, since the hub still waits for the stream's own
  end. An app opened again within that time has its picture back after it.
- Found by the ios session, fixed the same day: an instrument that was off at the start and switched on within the first
  second stayed off for the hub.
- Found while checking the ios session's note on unpairing, fixed the same day: a phone unpaired **from the hub** went on
  sending its cameras and microphone to whoever watched, and its node was let in again by its next HELLO. Now the hub
  cuts its streams at once and does not answer it until it is paired again (13 §13.10). The same holds when the app
  pairs again with a code that lacks `node`, which told nobody of the new rights before (the ios session's find).
- §9: question 1 was answered by the go-ahead for this stage. 2 and 3 are built as proposed: off at first, and the wall
  kept in the browser.

**Tried, all on one Mac, with pictures and sound made by programs**

| What | Result |
|---|---|
| ten windows opened and closed one after another | each live within 40 ms of its page being ready; afterwards nothing runs on the device |
| ten windows at once on three instruments | all live, on one stream for each instrument |
| the hub restarted under two views | they say THE HUB DOES NOT ANSWER, and are live 0.3 and 0.6 s after the device was back |
| the device away from the network for 30 s | the view says so and since when; live 0.35 s after it was back |
| switched off, taken, left, stopped, slow, hot | each is said in the view; each but STOPPED goes on by itself |
| the Swift example against a private hub | live pictures and sound, a photo and a WAV meanwhile, the switches, STOP, sleep and wake |
| widths 1440, 420, 390 and 280, PURE and EARTH | looked at in a browser without a window |

Host tests, hub, dashboard, CLI and protocol tests pass, but for these: the hub's test of a flood over a slow link
misses a time limit now and then on this busy Mac, with and without this change; and one test of the board files fails
because of the THUMPER-1 work that is open beside it.

**Not tried:** a real camera, microphone or phone; Wi-Fi, heat and battery; the delay a person sees; ON TOP outside a
test browser; a board's camera on the new firmware (no board was flashed). So "Done when" in §7 is open. The lab hub still
runs the registry of before and needs a restart for this one; until then it does not know what the app's new version
offers.

## As built: the sensors of stage B, the `devices` side (2026-12-24)

**What there is**
- **`fr.sensor` 1.0** (D2, id 0x0016; [spec 07](../spec/07-capabilities-sdk.md)): 1 to 16 channels on one clock, whole numbers in
  the quantity's own small unit, `read`, a stream of `smp1` blocks, `access` as the cameras have it. `REGISTRY_HASH` is
  `e73840c57c58`, the catalog `0xb8d70236` (`0x342e0257` since the vibration and the flashlight below). Two operations were added, none changed.
- **The node in a program** (D3): `fr_node.h` takes sensors and buttons beside cameras and microphones, 14 in all, and runs
  the boards' own services over them. The package's floor went from iOS 17 to iOS 15.
- **The hub** (D4): one more row in the table of stream kinds; `sensor_read`, `sensor_record` (a CSV), and a channel as a
  value of a trigger, a condition and a capture ([spec 14](../spec/14-flows.md)).
- **The dashboard** (D8): a view with a trace for each channel, a needle for a heading, a horizon for an attitude, HOLD,
  RECORD, READ, and what every channel was at the moment pointed at.
- **Commands**: `fr sensor read`, `fr sensor record`, `fr view <device> <sensor>`.

**What was decided while building**
- **`quiet`.** A sensor may say nothing by itself. A phone's place is one: it measures only when somebody reads or streams
  it, and the hub keeps nothing of it but a recording that was asked for. A window or the wall does not start it either.
- **A paired client gets no sensor**, neither its stream nor its `read`: where a phone is, is not a client's to ask for.
- The dashboard has one colour for all traces. What a line is stands beside it, so no legend is needed. Lines of one
  quantity share their scale, each around its own middle, so a phone at rest shows a flat line and not its noise.
- An angle that goes over the end of its circle is drawn on, not back.
- `steps` (D1) was not built: nobody asked for it.

**Tried, all on one Mac, with values made by programs**

| What | Result |
|---|---|
| the Swift example against a private hub | its motion live at 100 a second, a CSV meanwhile, a place that answers only when asked and is in no event, its switch, its button's click |
| the views in a browser without a window, 1440, 480 and 390 wide, PURE and EARTH | live; READ, HOLD, RECORD, pointing; switched off on the phone it says so and comes back |
| the same Swift example on a hub that does not know `fr.sensor` | pairs, is online, its cameras, microphone and switches work; only its sensors are refused |
| firmware of a board (`c6-pad`, ESP32-C6) built with the new service, not flashed | builds without a warning |
| the tests of the service, the protocol, the hub, the command line and the dashboard | pass; `THUMPER-1` in `packages/codegen` fails, as before this work |

**Not tried:** a real phone and its real sensors, Wi-Fi, a board (none has a driver for `fr.sensor` yet). The lab hub runs
the registry of before; it needs a restart to know what the new apps offer.

## As built: the vibration and the flashlight of stage B, the `devices` side (2026-12-24)

You asked for both as outputs beside the sensors.

**What there is**
- **`fr.led` 1.1 and `fr.haptic` 1.2** ([spec 07](../spec/07-capabilities-sdk.md)): the trait `lent` says that the device belongs to a
  person, and brings the property `access`. A board never has it, so nothing changes for one. No operation was added and
  no input changed; `REGISTRY_HASH` stays `e73840c57c58`, the catalog is `0x342e0257`.
- **The node in a program**: `fr_node.h` has the kinds `FR_NODE_LAMP` and `FR_NODE_VIBRATION`, run by the boards' own two
  services. So blinks, patterns and tap trains work, and so do the commands, bindings and flows that drive a board's.
- **The hub** says why a command was refused: `switched off on the device` or `in use on the device itself`.
- **The dashboard**: their pages say the same, with the controls disabled. A phone's vibration has the motor's panel.

**What was decided while building**
- **Both end by themselves**: at STOP on the phone, at its switch, when the app is left, and 10 s after the hub fell silent. A
  board's LED stays as it was when its hub is gone; a phone's lamp would only empty its battery.
- Nothing brings a lamp or a pattern back after `taken`. A stream comes back; a light nobody asked for again should not.
- `level` is the phone's own scale. A phone that can only tap taps, and the hub does not learn that.

**Tried, on one Mac**: the Swift example against a private hub (a pattern, a pulse, the lamp set and blinking, STOP, the two
switches), the host tests (1202 pass), and both pages in a browser without a window, 1440 and 390 wide, PURE and EARTH: open, off
and in use. The firmware of `c6w-scale` and `c3s-stepper`, the boards with a vibration, builds without a compiler warning; not flashed.

**Found by looking at the pages, fixed:** the node describes itself before its services start, and two of them knew their traits only
after. The hub was told that the phone's vibration is not lent and that its lamp has one brightness. For a board nothing was wrong
to see, since the hub knows its traits from the build. The Swift example's test now reads both.

**Not tried:** a real phone; whether iOS lets the lamp and a camera run at once, which is the app's side.

**What you asked for.** Stream both cameras and the sound of the iPhone, control its screen, play sounds and haptics, and
read every sensor it has. Present all of it so that it is handy, robust and reliable: open a window with a camera, or with
the accelerometer, and leave it there.

**The idea in one line.** Every instrument of every device has a **view**, and any view opens in a **window**. The phone is
the first device with many instruments; the boards get the same windows.

## 1. Scope

In: the phone's cameras, microphone, speaker, haptics, torch, screen and sensors as instruments; one new capability,
`fr.sensor`; live sound and live samples beside live pictures; windows, a wall of them, and the commands that open them.

Out: filming to a file with sound (stage D), streams to a paired app (stage D), depth and face tracking, headphone
motion, Bluetooth and NFC, anything while the app is not on screen (iOS stops the cameras then, and our node with them).

**Not possible for any app:** the ambient light sensor, the phone's temperature in degrees, Face ID data.

## 2. What was measured

All on the Mac with synthetic sources, never its camera or microphone. The phone itself was not part of it.

**The boards' own code can carry a phone's cameras.** A test node built like the app's (`fr_embed`), with two of the
firmware's `CameraService` and one `AudioInService`, all unchanged, on made-up pictures and a sine. A private hub, two
`/app/stream` clients, and a program between them that plays a slow link:

| Path | Each camera, 1280×720 | Delay, camera to client (median) | Lost |
|---|---|---|---|
| free (loopback) | 30 frames/s, 16.7 Mbit/s | 1 ms | 0 |
| a link of 60 Mbit/s | 30 frames/s | 15 and 48 ms | 0 |
| the same, standing still for 400 ms every 5 s | 29.5 frames/s | 15 and 44 ms, at worst 0.44 s | 0 |
| a link of 30 Mbit/s, less than both need | 27 frames/s | 0.41 s; **0.28 s** with small socket buffers | 0 |
| a link of 15 Mbit/s | 13.5 frames/s | 0.84 s; **0.60 s** with small socket buffers | 0 |

- The sound recorded beside both cameras lost no sample, at 60 and at 30 Mbit/s.
- On a link that is too slow the delay stays where it is; it does not grow. What helps is asking for less (D6).
- A cruder stand-in for the 30 Mbit/s link shared it badly: one camera kept 28 frames/s, the other had 18 to 19 and a
  delay of 1 to 1.3 s. So a fair share is not a given, and D6 has to watch each stream.
- The delay leaves out the camera, the JPEG encoder, real Wi-Fi and the browser's decoder.
- The third row was measured with the small buffers only.

**JPEG or H.264**, 1280×720 at 30 frames/s, a slow pan over a desktop picture with a little noise, this Mac's encoders:

| | One camera | Notes |
|---|---|---|
| JPEG, quality 0.4 / 0.6 / 0.8 | 7.8 / 16.7 / 37.9 Mbit/s | every picture stands alone |
| H.264, asked for 2 / 4 Mbit/s | 1.9 / 4.0 Mbit/s | a picture needs the ones before it |

The two were not compared by eye.

**Browsers.** Chrome 156 says it decodes H.264 in a page (WebCodecs; asked, not tried), and gives that only on an address
it calls secure. The dashboard always is on one: `127.0.0.1`, also for uriel through its tunnel. The Claude app's browser
pane has no "always on top" window; Chrome itself has had one since 116 (*inferred* for your version).

**What exists already.** `Package.swift` compiles the services. The hub takes any stream at one route and shares one
stream among any number of viewers, also through another hub. The dashboard's client reconnects and shows the newest
picture. **Three things are missing:** live sound (today it only records to a file), any capability for a sensor, and a
stream that starts again when a device returns after more than a moment (`FOLLOW_START_MS` in `apps/stream.ts`).

## 3. The phone's instruments

**D1. Existing capabilities where they fit, and one new one.** A device has at most 16 instruments; this is 14.

| Instrument | Capability | On the phone | Stage |
|---|---|---|---|
| `battery` | `fr.battery` | built | – |
| `back`, `front` | `fr.camera` 1.1 | AVFoundation, both at once where the phone can | A |
| `mic` | `fr.audio_in` | the microphone | A |
| `speaker` | `fr.audio_out` | tones, WAV files from the hub, volume | B |
| `haptic` | `fr.haptic` | Core Haptics: pulse, tap, pattern | B |
| `torch` | `fr.led` | the lamp | B |
| `motion` | **`fr.sensor`** | acceleration, turn rate, attitude; to 100 a second | B |
| `compass` | `fr.sensor` | magnetic field, heading | B |
| `air` | `fr.sensor` | pressure, change of height | B |
| `place` | `fr.sensor` | position, height, speed, accuracy | B |
| `steps` | `fr.sensor` | steps, distance, floors | B |
| `near` | `fr.sensor` | something close to the screen (iOS darkens the screen with it) | B |
| `screen` | `fr.display`, with `ui` | text, colour, pictures, buttons and sliders that report touches | C |

`fr.camera` 1.1 only adds: the sizes `hd` (1280×720) and `fhd` (1920×1080), the end reason `interrupted`, `adapt`, and the
properties `access` and `less`. `fr.audio_in` 1.2 gets `interrupted` and `access` too.

**Pictures arrive upright.** A size names a number of pixels that may be turned: `hd` from a phone held upright is
720×1280. The width and height that count are the ones each picture carries, as today, and they may change while a stream
runs. There is no rotation to apply afterwards. The hub names a size as if every picture lay on its side (`sizeOf` in
`camera/ops.ts` would call 720×1280 `uxga`), so that is changed with it.

**D2. `fr.sensor`: one instrument is one clock with several channels.** The phone measures acceleration, turn and attitude
in one sample with one time, so they are one instrument and not three. That also keeps the phone under 16.
- A **channel** has a quantity (acceleration, turn rate, field, pressure, …), an axis and a name. The quantity fixes the
  unit in the schema, and values are whole numbers of a small unit (as `fr.scale` has milligrams), so nothing is guessed.
- `channels` lists them, `read` answers the newest sample, `stream_start` and `stream_stop` give all samples at a rate.
- Between streams the newest values are reported slowly by themselves, so an overview is never empty.
- *As built: the channels are the properties `names` and `quantities`; there is no command `channels`.*
- An ESP32 with a motion or air sensor uses the same capability later and gets the views, recording and commands with it.

**D3. The phone is a board with other drivers.** `fr_node.h` gains a table of instruments: the app says what it has, and
gives pictures, sound and samples through C calls. The firmware's services do the rest: pacing, streams, counters, ends.
So a stream from a phone behaves as one from a board, and the Swift example gets a test picture, a sine and a fake
motion, which test the whole path without a phone.

## 4. Streams

**D4. One path for every kind of stream.** Today the hub's `/app/stream` knows two kinds by name. They become a table, with
two more kinds: `audio` (16-bit sound in blocks) and `samples` (rows of channel values, about 20 blocks a second, each
with its time and count). Boards with a microphone can then be listened to live with no new firmware.

**D5. JPEG first; H.264 when the real phone asks for it.** JPEG works today with the page, photos, recording and a second
hub. A lost picture costs one picture. Both cameras need about 34 Mbit/s, which a good home Wi-Fi carries (*inferred*).
H.264 needs a quarter of that, or less, but brings new code everywhere a picture is used. Stage A measures the phone's
Wi-Fi, heat and battery; stage D is decided on those numbers.

**D6. The newest picture wins, and the stream asks for less by itself.** Small socket buffers on the phone (§2). When
pictures take longer to send than to make, the phone lowers quality, then rate, then size, and climbs back slowly. The
view says so ("LESS DETAIL: SLOW NETWORK"). A stream keeps the settings you gave when you turn this off.

**D7. A view that is open stays alive.** A viewer can ask to `keep` its stream. The hub then starts it again whenever the
device is back: after lost Wi-Fi, a hub restart, or the app left and opened again. Leaving the last window still ends it.
- `keep` belongs to the viewer and the instrument, not to a session of the device: an app opened again is a **new boot**.
  After a hub restart the viewer's page asks again by itself.
- Lost Wi-Fi and a hub restart are the node's own reconnect. An app opened again first asks the hub three things
  (`/v1/info`, `/v1/me`, `/v1/me/node`), and today one try can hang for 20 s and the next wait up to 60 s. Stage A
  shortens that in the app.

## 5. Windows

**D8. One view, three places.** Each capability brings one view. It is used on the instrument's page, on the wall and in a
window, so there is one thing to learn and to test.

```
 ┌ iphone · back ──────────┐   ┌ iphone · motion ────────┐   ┌ iphone · mic ───────────┐
 │                         │   │ x ──╮╭──╮    ╭──        │   │   ▁▂▅▇▅▂▁▁▂▃▅▂▁         │
 │        picture          │   │ y ───╰╯ ╰────╯          │   │                         │
 │                         │   │ z ──────────────        │   │                         │
 ├─────────────────────────┤   ├─────────────────────────┤   ├─────────────────────────┤
 │ PHOTO  RECORD  FRONT/BACK│  │ HOLD  RECORD  CHANNELS  │   │ LISTEN  RECORD          │
 └─────────────────────────┘   └─────────────────────────┘   └─────────────────────────┘
```

| Instrument | Its view |
|---|---|
| camera | the picture; photo, record, torch, the other camera |
| microphone | the level as a trace; listen, record |
| motion, air, scale and other samples | traces, newest at the right; hold, record |
| compass, attitude | a needle; a horizon |
| speaker, haptic, torch, screen | their controls, with what is playing or shown now |
| anything without its own | its properties as traces and its commands, from the catalog |

The last row means every instrument of every board opens in a window from the first day.

**D9. A window is a real window.** WINDOW on an instrument opens `#/view/<device>/<instrument>` without the dashboard's
frame. Its size and place are remembered for each instrument. ON TOP keeps it above other programs where the browser
can; elsewhere the control is not shown.

**D10. The wall** (`#/wall`) shows several views on one page, for one screen or a phone at 390 px. You add, move and
remove them; the arrangement has a name and is kept in that browser.

**D11. From the terminal and by Claude.** `fr view iphone back` opens the window on this computer, `fr view iphone motion
mic` opens two. Claude has the same as an operation, which puts the view on your open wall, because a browser does not
let a page open windows without a click. Also `fr sensor read | stream | record` (a CSV file).

**D12. A view never lies and never goes blank.** Rules for all of them:
- When the stream stops, the last picture or trace stays, dimmed, with the reason and since when: LEFT THE APP, NO
  NETWORK, OFF ON THE PHONE, PAUSED BY A CALL. It goes on by itself (D7).
- Old data is never shown as live.
- Any number of windows on one instrument share one stream.
- A small line can be opened with pictures a second, delay and losses, in EARTH mode.
- In PURE mode a trace shows its shape, without a number of an Earth unit, as everywhere in the dashboard.

## 6. The phone's owner stays in charge

**D13. A switch for each instrument, in the app.** Cameras, microphone and place start **off**; the rest starts on. A
switched-on instrument can be started from the hub without asking again. One that is off stays in the list and says OFF
ON THE PHONE. *Assumed*: asking at every start is safer, but makes windows that come back by themselves impossible.
iOS asks for the camera and the microphone once per app, and you may have answered for stories and the pairing code. Then
the app's switch is the **only** consent to streaming, which is why it starts off. The app's texts for iOS's question
name stories and codes only, so they are rewritten.

**D14. The phone shows what is live.** While anything streams, the app has a line on every screen: which instrument, and
STOP. iOS adds its own dot for camera and microphone. STOP ends it for every window until someone starts it again, so
`keep` does not bring it back. The composer, the story camera and the code scanner cover the whole screen, so each of
them carries the line too.

**D15. Who can watch.** Whoever can use the hub's own computer, or that of another hub of the network. A paired app
cannot in this round. **The streams are not encrypted**: somebody on the same Wi-Fi who captures its traffic can see and
hear them. That is how the boards' cameras work today; with a phone it matters more.

**D16. Life of a stream.** Only while the app is on screen. Control Center, the app switcher and a call's banner leave the
node running; leaving the app ends it with SLEEP. A phone that cannot run both cameras refuses the second one and says
why. When iOS reports heat, the phone goes down as in D6 and says so.

The app itself comes first, and a stream it interrupts ends `interrupted` and comes back afterwards:

| What you do in the app | What it takes |
|---|---|
| film a story | both cameras and the microphone |
| scan a pairing code | the back camera |
| play a story | the microphone (*inferred*), unless the next rule keeps it |

**One owner for each thing the app shares**, where today each screen sets it for itself:
- the **audio session**: ready to record and play while `mic` or `speaker` is on, whatever a screen asks for. Camera
  sessions are told not to change it, which they do by default;
- **haptics while recording**: iOS mutes them, and identify's taps, unless the app allows them. It does;
- **the screen kept awake**: counted over all who need it. Today closing the story camera would let the phone sleep under
  a stream.

## 7. Stages

Each ends with a bench run on your phone. Each changes the registry, so the hubs restart once for each (your go-ahead).

**A. Windows, both cameras, live sound.** The hardest part first, on capabilities that exist.
- Schema: `fr.camera` 1.1, the end reason, the kind `audio`, what is switched off on a device.
- Hub: the table of kinds, live sound, `keep`. Firmware: the table in `fr_node.h`, small buffers, the slower pace.
- Dashboard: the view, WINDOW, ON TOP, the wall, the plain view for everything else. `fr view` and its operation.
- `ios`: cameras, microphone, the switches, the live line on every screen, the shared owners of D16, a quicker return
  (D7), the texts for iOS's questions.

**B. Sensors, sounds, haptics, torch.** `fr.sensor`, the kind `samples`, their views, `fr sensor`; the app's side.

**C. The screen.** A page of the app the hub draws on, in the app's own look. The layouts are the ones boards with a touch
display take, so one layout works on both. First a short survey: the boards draw with LVGL, the app should not.

**D. Decided after A's numbers.** H.264 and filming with sound to a file; streams for a paired app (built as [WATCH-1](watch-w1.md)), so the phone and the
Mac app can watch the boards' cameras.

**Done when**, for stage A, on your phone and Wi-Fi: both cameras at 1280×720 with sound for ten minutes at 25 pictures a
second or more; Wi-Fi off for 30 s and every window is back within 5 s; the app left and opened again, the same; the hub
restarted, the same; ten windows open and closed with nothing left running.

## 8. Risks

| Risk | What is done |
|---|---|
| Heat: two cameras, encoders and Wi-Fi at once | measured first in A; D6 and D16 step down; H.264 in D |
| One thread sends every stream of a node, so a camera that waits for its picture holds the other back (*inferred* from §2: 48 against 15 ms) | the phone hands over a picture only when it has one; a thread for each stream if that is not enough |
| iOS 27.2 has a permission status for plain motion data, new in its SDK; Apple's pages found do not explain it | the app has the usage text, and shows a refusal as OFF; tried on the phone in B |
| The microphone hears the speaker | iOS's voice mode removes it, but changes the sound; off unless asked for |
| Browsers slow down a hidden window | a hidden window keeps the newest picture only, and draws again when it is seen |
| Somebody forgets a running camera | the line in the app, the dot of iOS, the screen kept on, the end with the last window |

Read on the sensors: Apple's [`deviceMotionUpdateInterval`](https://developer.apple.com/documentation/coremotion/cmmotionmanager/devicemotionupdateinterval)
(the hardware caps the rate), Apple's forum on [the limit of about 100 a second](https://developer.apple.com/forums/thread/813136)
and on [when the motion text is needed](https://developer.apple.com/forums/thread/762886).

## 9. Questions for you, one at a time

1. **The order.** Cameras, sound and windows first (A), then sensors (B)? *Proposed*: it is what you named first, and the
   part most likely to surprise us. The other way round is easier, and leaves the hard part for later.
2. **The switches** (D13): off at first for cameras, microphone and place, then no question at each start? *Proposed: yes.*
3. **The wall's arrangement**: kept in the browser (*proposed*), or on the hub, the same on every computer?

2 and 3 can wait until their part is built.
