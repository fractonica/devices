# 14. Captures, triggers and flows

Design: [FLOW-1](../design/flow-f1.md). Code: `packages/hub/src/flow/`; the forms are `packages/protocol/src/flow-spec.ts`,
the ops `packages/protocol/src/ops/flow.ts`.

A **trigger** says when, a **condition** whether to go on, a **capture** what to take from a board and how its entry in
the Feed looks. A **flow** joins them, and any command of any board, into a graph. All of it runs on the hub it was made
on; with that hub off, nothing runs. The [bindings](07-capabilities-sdk.md) between boards stay as they are: they need no hub.

## 14.1 Names

| Written | Means |
|---|---|
| `<device>.<instance>.<name>` | an event, a value or a command: `big-button-one.button.click`, `desk.battery.mv`, `desk.buzzer.beep` |
| `<device>.online`, `<device>.offline` | the board came or went (14.2) |
| `<device>/<capture>` | a capture: `cam-esp32-2/photo` |
| `<block>.<output>` | in a flow, what a block comes after; the block alone means its first output |
| `{<block>.<field>}` | in a text or an argument, what an earlier block gave |

What there is to name comes from the capability catalog and the board's firmware, so a new capability can be used without
a change here. `flow_blocks` lists all of it. A device is kept by its id: a renamed board stays connected, and one that
is gone makes the flow say so (`problem`), never fail in silence. Boards of the other hubs of the network count too: what
they have is asked of their hub when a flow is set, and kept (`peers/instances.ts`).

## 14.2 Triggers

Exactly one of these, in `trigger_set` or written out in a flow's block:

| Field | Fires | With it |
|---|---|---|
| `event` | when a board says it | `where`: field values it must carry |
| `schedule` | at the moments of a period of the clock (`Helion`, `η` or a depth) | `at`: `ascent` (where it begins; the default), `peak`, `descent` (its Node), `valley`; `every` n-th period; `offset` (`-2 Flavon`, `30 s`); `missed` |
| `time` | once, at one moment (Unix seconds, a stamp, an ISO date) | `missed` |
| `value` | when a number goes past a limit, not while it stays there | `above`, `below`, or both: leaving the range; `hold_s`: only when it stays there so long; `back`: how far it must return before it can fire again. In the property's own unit |
| `api` | when `trigger_fire` is called | the call's `data` goes to the flows |

- `once`: fires once, then is spent until it is set again. Any trigger with a name can also be fired by `trigger_fire`; a
  `time` fired so before it comes still comes.
- A board has come or gone when that differs from what was last known of it, through a restart too. A session that only
  recovered, moved to another hub or began again with the hub is neither. One that went while the hub was off has gone
  about three minutes after the hub is back.
- All moments are the temporal core's.
- `missed`: a moment that passed while the hub was off is skipped, or with `once` made up for, one time however many
  passed. A moment within the last minute is not missed: a restart over it loses nothing. What passed while a flow was
  switched off is not made up for.
- An event more than 30 s old when it arrives (a board's backlog) sets nothing off.
- A value not known (the board is away) is neither above nor below; a board that leaves ends a `hold_s`. What a board of
  another hub said while the way there was broken is caught up with inside two minutes.
- A sensor's channel is a number property under its name: `phone.air.pressure`, `phone.motion.roll`, in the unit people
  read (`hPa`, `°`), which `flow_blocks` names. It is what the device reports by itself, about once a second at most. A
  quiet sensor (a phone's place) reports nothing, so it cannot be a value here.

## 14.3 Conditions

`{"device": "cam", "is": "online"}`; `{"period": "Helion", "from": "peak", "to": "descent"}` or `"numbers": [1, 34]`;
`{"value": "desk.battery.mv", "above": 3500}` (`below`, `equals`); `{"all": […]}`, `{"any": […]}`, `{"not": …}`. One that
cannot be answered (a value nobody has said yet) gives `no`, and so does its `not`; the run says why.

## 14.4 Captures

| `take` | From | Fields |
|---|---|---|
| `photo` | a camera | `size`, `quality`, `flash` |
| `timelapse` | a camera | `every_s`, `length_s`, `fps` of the film (12), `size`, `quality` |
| `video` | a camera | `length_s` (at most 600), `fps` to ask for, `size`, `quality` |
| `audio` | a microphone | `length_s` (at most 600) |
| `value` | a number property (`from: battery.mv`) | |
| `curve` | a number property | `length_s` back from now, or `over`: the whole period that runs or has just ended |

- A film is an MP4 (H.264) made by the hub's ffmpeg, with a still. Its speed is the time it really took: a frame rate is a
  wish. No sound. `fr doctor` says whether ffmpeg is there.
- A timelapse with 10 s or more between pictures takes them one by one, and skips one that fails; closer ones come from one
  stream. At most 7200 pictures. It runs as long as it films: **a hub restart ends it and leaves no entry.**
- A curve has 36 parts (a Helion's Preons), each `[least, mean, greatest, reports]` or null while the board was away. It
  is read back from the hub's event ring (7 days), so nothing has to run meanwhile. It is made at the hub that has the board.
- A recording is an M4A (AAC, one channel, 64 kbit/s) made by ffmpeg, or the WAV itself where there is none. The entry
  says how loud it was: `peak_dbfs`, `rms_dbfs`, and `levels`, the loudest of each of up to 96 equal parts from 0
  (−60 dBFS or less) to 100 (full scale), for a page to draw. Sound lost on the way is silence, counted in
  `dropped_samples`.
- **Taken from what runs.** A camera or a microphone somebody watches is captured from that stream, at its size and rate;
  asking for another `size` or `quality` meanwhile is refused (`DEVICE_BUSY`). The picture does not stop for it.
- **Ended early.** `job_finish` ends a film, a timelapse or a recording as if its time were up, and keeps it; `job_cancel`
  throws it away. A photo, a value and a curve have nothing to end.
- A capture is a job of kind `capture`. Two of one camera wait for each other. The way to a camera of another hub may
  break for two minutes without ending it.

**The entry** is a record of kind `feed.<type>` ([12 §12.14](12-records.md)). `type` is the owner's word, or the medium when
none is given; `data.medium` is always there, so a type nobody draws yet is drawn as its medium. `emoji` (`random` picks
from the list the app's calls use), `title` and `text` with `{device}`, `{value}`, `{unit}`, `{reading}` (the value as
people write it), `{raw}`, `{measures}`, `{helion}`, `{number}`, `{stamp}`, `{count}`; `tags`; `keep`: beyond so many, those
made longest ago are deleted when a new one comes, counted from when the capture (or its flow) was first set: the entries
of an earlier one of the same name stay.

## 14.5 Flows

```json
{ "press": { "trigger": { "event": "big-button-one.button.click" } },
  "there": { "if": { "device": "cam-esp32-2", "is": "online" }, "after": "press" },
  "shot":  { "capture": "cam-esp32-2/photo", "after": "there.yes" },
  "good":  { "command": "big-button-one.buzzer.beep", "args": { "count": 1 }, "after": "shot" },
  "bad":   { "command": "big-button-one.buzzer.beep", "args": { "count": 3 }, "after": ["there.no", "shot.failed"] } }
```

| Block | Does | Outputs |
|---|---|---|
| `trigger` | begins the flow: a trigger's name, or one written out | `fired` |
| `if` | a condition | `yes`, `no` |
| `capture` | a capture's name, or one written out with its `device`; the block ends when its entry is there | `done`, `failed` |
| `command`, `args` | any command a client with the scope `devices` may send ([13a](13a-lan-ops.md)): no erasing, rebooting, flashing, diagnostics or network | `done`, `failed` |
| `message` | `{to, topic, data?}` to a board | `done`, `failed` |
| `show` | puts something on a screen that is a page ([13 §13.11](13-clients.md)): `on` the device, and one of `text` (with `color`, `emoji`), `entry` (`{shot.entry}` is what the capture `shot` took), `view`, `page` (an address), `clock`; `for_s` | `done`, `failed` |
| `entry` | writes an entry of its own | `done`, `failed` |
| `wait_s` | waits, up to a day | `done` |
| `fire` | fires a trigger that has a name | `done`, `failed` |

- `after`: one output or several. Several: the block runs once, at the first that comes; with `"join": "all"` when all came.
- A failure nothing comes after fails the run; one that something does is dealt with.
- `busy`: set off while it runs, a flow skips it (the default, counted), `wait`s its turn (at most 16) or `restart`s.
  `min_gap_s`: the shortest time from one start to the next, for those that wait too; set off sooner, it skips.
- An argument that is one place and nothing else keeps its type: `{"count": "{press.count}"}` sends a number.

**What can be relied on.** A flow is checked when it is set (every name, argument and place; no circles) and again when it
is shown. A firing is remembered before anything it sets off begins, so a restart repeats nothing; the run it cut off is
`interrupted`. The last 200 runs are kept with each block's outcome. A flow that goes through 8 others stops there, and
one that would run more than 300 times in a minute switches itself off and says so. A disk that takes nothing for a while
stops no trigger and no flow; what they could not write down is missing from the runs.

## 14.6 The ops

| Op | CLI | |
|---|---|---|
| `capture_set`, `capture_list`, `capture_remove`, `capture_run` | `fr capture set\|ls\|rm\|run <device> <name>` | `capture_run` answers the job, or its end with `wait_s` |
| `capture_take` | `fr capture take <device> <take>` | takes something now, without a capture of its own: the same fields, but no `keep`. A `video` or `audio` without `length_s` runs until it is finished, 10 minutes at most. A random emoji unless one is given |
| `job_finish` | `fr jobs finish <job>` | ends a film or a recording now and keeps it; also `audio_record` and `camera_stream` |
| `trigger_set`, `trigger_list`, `trigger_remove`, `trigger_fire` | `fr trigger set\|ls\|rm\|fire <name>` | `turn: on\|off`. The fields given make the trigger anew |
| `flow_set`, `flow_list`, `flow_remove` | `fr flow set\|ls\|rm <name>` | `blocks`, `busy`, `min_gap_s`, `note`, `turn`; without `blocks` only what is named changes |
| `flow_run` | `fr flow run <name>` | sets it off by hand, from the trigger block `from` |
| `flow_test` | `fr flow test <name>`, or `--blocks` | says what it would do now, block by block, and does none of it |
| `flow_runs` | `fr flow runs [name]` | the runs, newest first |
| `flow_blocks` | `fr flow blocks [device]` | everything a flow can be made of here and now, and whole examples |

All are this hub's own (`target: hub`). On the client port `capture_take`, `job_finish`, `capture_list`, `capture_run` and
`trigger_fire` are open, with the scope `devices`: a paired app takes what it sees, and sets off what its owner has made;
it makes no capture, trigger or flow. An entry of `capture_take` belongs to the client that asked
([13 §13.9](13-clients.md)); one of `capture_run` or a flow is the hub's. A capture or a trigger a flow uses is not removed.

**Events** (they stay at their hub): `trigger.fired {trigger, by: itself | call | flow, flows}` for a trigger with a name;
`flow.run {flow, run, from, state, entries, error?}` when a run begins and ends. The text of an entry is in neither.

**Kept** in `hub.db`: `flow_captures`, `flow_triggers`, `flows`, `flow_state` (what a trigger remembers through a restart),
`flow_runs`. Entries are records, never there.

## 14.7 Not built

A film with sound; a trigger on loudness (a microphone says its level only while it runs); a plain sensor capability; pages to
make flows on, the Feed in the app: FLOW-1's stages 2 to 4.
