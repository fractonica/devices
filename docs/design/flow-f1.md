# FLOW-1: triggers, conditions and actions, and a Feed that holds only what was sent to it

> **Stage 1 is built, 2026-12-22** (the owner: "Build stage 1"), with simulated boards only: §8 says how, and what was
> tried. How it works today is in [spec 14](../spec/14-flows.md), which wins over §3 where they differ. Stages 2 to 4 are
> not started. Asked for by the owner the same day (§1). It replaces the automatic recorder of [FEED-1](feed-f1.md) (F2,
> F4); FEED-1's page, filters and list stay. *Inferred* marks what was not read in the code or measured.

## 1. What the owner asked for

- The Feed shows **only what was explicitly submitted** to it, for example by a device set to log something at certain
  intervals.
- Anything that has an input (camera, microphone, a sensor) can **stream to the Feed at chosen moments**: "every Helion
  descent and ascent". One chooses the emoji (or random), the medium (photo, video of a size and frame rate, sound, a
  value) and how the entry is written. Each entry has a **type**, so it can be drawn in its own way.
- **Several stream templates for each device** (a photo, a timelapse, a video), started by hand, by a button on another
  board, or by themselves.
- One generic **trigger** for the whole system: a button, a schedule, a threshold, an API call; once or repeating.
- A trigger starts a capture **or any other capability**: a sound, a light.
- **Conditions**: a device online or offline, a period being active.
- All of it plugs into a **graph** that agents can build easily.
- First test: `cam-esp32-2` and `big-button-one`.

## 2. Is what we have generic enough? (read in the code)

**Already generic: the catalog describes every capability in one form, so blocks can be made from it.**

| Needed | Today |
|---|---|
| Any event of any board as a trigger | One event bus, with the other hub's boards on it too |
| Any command as an action | `command_send` checks any command's arguments against the catalog and returns its result |
| Clock moments | `time.threshold` events come from the temporal core at each quarter of each period |
| Conditions | The hub knows which boards are online and holds the last value of every property |
| Entries with a type | The record store takes any kind |
| Long work | Jobs with a queue, cancel and a result |

**Not generic yet:**

| | Gap | Answer |
|---|---|---|
| G1 | Capturing has a separate op for each capability (`camera_snap`, `camera_stream`, `audio_record`, …). Each writes a file to a folder, none makes an entry | One capture interface, one adapter for each medium (D3) |
| G2 | No video: a camera stream is a folder of JPEGs | The hub makes an MP4 with ffmpeg. This Mac has it, and `fr doctor` will check for it |
| G3 | Thresholds exist only for `fr.analog_in`, four at most, fixed when the firmware is built | The hub watches any value (D2) |
| G4 | A microphone tells its level only while it runs | `fr.audio_in` gets a "listen" command. New firmware, stage 3 |
| G5 | No capability for a temperature sensor, or for any plain sensor. Only the clock chip's own temperature is known | One capability `fr.sensor`: what it measures, its unit, its value. A new sensor then needs only a driver. Stage 3 |
| G6 | Nothing says which property is a measurement and which a setting, or how to write it (`temp_c10`, `weight_mg`) | A few words for each property in `schema/capabilities`, kept out of the hash the boards carry, so **no board needs new firmware for it** |
| G7 | The Feed's recorder has hand-written lists of events and values | Removed (D6) |
| G8 | A binding (board to board) has no condition, no media and one fixed action | It stays as it is, for speed. Flows run on the hub (D7) |

## 3. The parts

Four things, each with a name. A flow connects them.

**D1. Four words.**

| Word | What it is |
|---|---|
| **Trigger** | when something happens |
| **Condition** | whether to go on |
| **Capture** | the owner's *stream template*: what to take from one device, and how its entry looks. "Stream" already means a running transfer in the code and the specs, so the template needs a word of its own |
| **Flow** | the graph that connects triggers, conditions and actions |

**D2. Triggers.** Named, so one trigger can serve several flows. Each is repeating, or fires **once** and is then spent.

| Kind | Example | Settings |
|---|---|---|
| **event** | `big-button-one`, `button.click` | any event of any capability; which field values count |
| **schedule** | the Helion's ascent and descent | period; ascent, peak, descent, valley; every n-th; so much before or after; what to do about one missed while the hub was off (skip, or fire once) |
| **threshold** | microphone level above a value | any measured value; above, below, or leaving a range; how long it must hold; how far it must come back before it can fire again |
| **api** | a program calls the hub | a name and optional data; on the network only with a token that allows it |

Every trigger can also be fired by hand. All clock moments come from the temporal core. The words are the clock's: ascent
is where a period begins, descent is its Node.

**D3. Captures.** They belong to a device, as many as wanted. What can be taken follows from the capability:

| Capability | Can take |
|---|---|
| camera | a photo; a timelapse (interval, length); a video (size, frame rate, length) |
| microphone | a recording (length, rate) |
| anything with a measured value | the value now; a curve over a time |

Each capture also says how its **entry** looks: emoji (one, none, or random from the list the app's calls use), title and text with places to fill in
(`{value} {unit}`, `{device}`), its **type**, and how many entries to keep. A frame rate is a wish: the file says what the
camera managed.

**D4. Types.** An entry is a record of kind `feed.<type>`. Without a choice the type is the medium: `feed.photo`,
`feed.timelapse`, `feed.video`, `feed.audio`, `feed.value`, `feed.curve`. One may name one's own, such as `feed.porch`.
The entry always says its medium too, so **a type nobody has drawn yet still shows** as its medium, and a drawing for it
can be added later in one place.

**D5. Flows.** Blocks with names, joined by `after`. Each block has outputs: a condition `yes` and `no`, an action
`done` and `failed`. A later block can use an earlier one's values.

```json
{ "flow": "photo on a press",
  "blocks": {
    "press": { "trigger": { "event": "big-button-one/button.click" } },
    "there": { "if": { "device": "cam-esp32-2", "is": "online" }, "after": "press" },
    "shot":  { "capture": "cam-esp32-2/photo", "after": "there.yes" },
    "good":  { "command": "big-button-one/buzzer.beep", "args": { "count": 1 }, "after": "shot.done" },
    "bad":   { "command": "big-button-one/buzzer.beep", "args": { "count": 3 }, "after": ["there.no", "shot.failed"] } } }
```

```json
{ "flow": "the turns of each Helion",
  "blocks": {
    "turn": { "trigger": { "schedule": "helion", "at": ["ascent", "descent"] } },
    "shot": { "capture": "cam-esp32-2/photo", "after": "turn" } } }
```

- **Conditions:** a device is online or offline; a period is active (a quarter, or a Helion by its number); a value is
  above or below; all of, any of, not.
- **Actions:** run a capture; send any command to any board; send a message; wait; fire another trigger.
- A trigger or a capture is given by its name, or written out in place.

**D6. The Feed.** The automatic recorder goes away, and its switches with it. It was never switched on, so nothing is
lost. In the Feed are journal entries, stories, and what a capture sent. Its curve code is kept for the curve capture.

**D7. Where flows run: on the hub.** They need the camera's files, the store and the clock, which are there. With the hub
off they do not run. A flow belongs to the hub it was made on and may use boards of the other one. Bindings go on working
between boards without a hub; a simple flow could later be turned into one.

## 4. What makes it dependable

- **Checked when saved.** Every device, event, command and argument is checked against the catalog; circles are refused.
  An error names the block and what would be right.
- **Each run is written down:** what fired, each block's outcome, how long it took, the entry it made. A run cut off by a
  restart is marked so and is never repeated by itself.
- **Limits.** What to do when it fires while still running (skip, wait, start over); a shortest time between runs; at most
  8 flows starting one another. One that fires far too often switches itself off and says so.
- **A renamed board** stays connected: a flow holds the device, not its name. A board that is gone makes the flow *broken*,
  with the reason, never silent.
- **Not from a flow:** erasing, rebooting, flashing, a change of network. The hub already has a table of what a client on
  the network may send; flows use the same one.
- **A phone's own switches win.** With its camera switched off on the phone, a capture there fails.

## 5. For agents

The same ops in `fr`, MCP and the dashboard:

- `flow_blocks`: every trigger, condition, action and capture possible right now, for each device, with its fields. It is
  made from the catalog, so a new capability appears by itself.
- `flow_test`: says what a flow would do now, block by block, without doing it.
- `flow_set`, `flow_list`, `flow_remove`, `flow_runs`; `capture_set`, `capture_list`, `capture_remove`, `capture_run`;
  `trigger_set`, `trigger_list`, `trigger_remove`, `trigger_fire`.

## 6. Stages

| Stage | What works afterwards | Boards |
|---|---|---|
| **1. The engine** | Triggers of all four kinds, conditions, flows, camera captures (photo, timelapse, video), values and curves, any command as an action. From `fr` and MCP; entries on the FEED page. **The test with `cam-esp32-2` and `big-button-one`** | no new firmware |
| **2. The pages** | Captures on each device's page; a FLOWS page to make, switch, test and read flows; drawings by type | no new firmware |
| **3. Sound and sensors** | Microphone recordings, "louder than" triggers, `fr.sensor` with a first temperature sensor | new firmware |
| **4. The graph and the phone** | Blocks and wires drawn as a graph; "run now" in the app (the Feed there: built 2026-12-23) | – |

Stage 1 is built in a copy, tested on private hubs with simulated boards and brought over when its tests pass. The owner
restarts the lab hub. `REGISTRY_HASH` moves, so the hub and the CLI update together.

**The test on the real boards** (the owner powers and presses, nothing is flashed):

1. `cam-esp32-2`: a photo, a timelapse and a video, each run by hand, each an entry in the Feed.
2. One click of `big-button-one` makes a photo entry and one beep. With the camera unplugged: three beeps and no entry.
3. A schedule on the **Preon's** peak (every 8 or so minutes), so one need not wait five hours. Then the Helion's ascent
   and descent.
4. A restart in the middle: the schedule goes on, nothing is taken twice.

**Known before it starts.** `big-button-one` was last heard on 2026-12-19 and is offline: it needs power. Held for 5 s it
goes to sleep, and the press that wakes it is not a click ([SLEEP-1](sleep-key-s1.md) D3), so that press takes no photo.
`cam-esp32-2` is online with no card. On this kind of camera a photo took 0.15 to 0.2 s, and a stream of 800 x 600 gave
7 to 12 frames a second ([CAMERA-1](camera-c1.md)). A video will be about that smooth.

## 7. Choices made here, open to change

1. **The word *capture*** for a stream template (D1).
2. **Entries of their own type, not journal entries** (D4). The phone shows them since 2026-12-23.
3. **Any entry is kept until its capture's limit**; without a limit, for good.

## 8. As built (stage 1)

**Where.** `packages/hub/src/flow/`: `engine.ts` (triggers, runs, the clock's timer), `check.ts`, `conditions.ts`,
`capture.ts` with `video.ts` and `curve.ts`, `entry.ts`, `clock.ts` (the only place that asks the core), `refs.ts` (names to
boards), `words.ts`, `store.ts`, `ops.ts`. The forms are `packages/protocol/src/flow-spec.ts`. In `fr`: `fr capture`,
`fr trigger`, `fr flow`.

**Differences from the design:**
- Everything on a board is written with dots, `big-button-one.button.click`; only a capture has a slash.
- A threshold is `value` with `above` or `below`. A plain moment, `time`, is a kind of its own, and an event may also be a
  board coming or going.
- Two more blocks: `entry` (a note of one's own in the Feed) and `message`.
- On and off is `turn`, for `fr` has no way to say no to a switch.
- What a property measures (G6) is `measure:` in `schema/capabilities`, generated apart from the catalog (`MEASURES`), so no
  hash a board carries moved.
- A curve needs no recording: it is read back from the seven days of events the hub has anyway.
- A hub knows what is on another hub's board only if it asks: it does when a flow is set, and keeps the answer.
- `fr doctor` checks for ffmpeg.

**Tried,** on private hubs with simulated boards: a photo, a video and a timelapse from the simulated camera, the film read
back with ffprobe; a press that takes a photo and beeps once, and three times with the camera away; a restart in the
middle of a timelapse; one flow over two hubs, both ways round; every kind of trigger, through restarts and over hours of
the test's own time; a film of a camera at another hub through a break of the link; a disk that takes nothing; the FEED
page, wide and at phone width, PURE and EARTH.

**Read once more by fresh eyes** before it was brought over: fifteen faults found and mended, each with a test. The worst:
one failed write stopped every clock trigger for good, or left a flow running for ever; `online` fired whenever a board's
Wi-Fi faltered; `keep` could delete the newest curve; a large offset never fired.

**Not tried:** any real board (§6's test is next), ffmpeg on the Linux hub, weeks of running.

**Know this.** A timelapse ends when the hub stops, and leaves no entry. A film has no sound. The app shows the
entries in JOURNAL since 2026-12-23 and cannot delete them.
