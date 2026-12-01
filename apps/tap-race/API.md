# tap-race API (api 1)

tap-race finds who pressed a button first after a reference signal, and lights and sounds only the winner's device.
It knows players and rounds, never a game: a quiz, Family Feud or a reaction test is a client of it.
Design: `docs/design/tap-race-t1.md` in the devices repository.

## Connecting

- **WebSocket** `ws://<hub>:8310/v1`. One JSON object per message, both ways, with its kind in `t`.
- **Any number of clients.** All get the same events and the whole `state` after each change. Any of them may
  command.
- **No pairing.** Like the hub itself, it is for a home LAN.
- **A request may carry an `id`.** Its answer repeats it: `{"t":"ok","id":…}`, `{"t":"error","id":…,"code","message"}`,
  or a message of its own kind (`welcome`, `pong`, `devices`, `state`).
- **On connect** the app sends the `state`. Say `hello` to give the client a name, which the state lists.
- **When the link drops**, connect again and carry on. A round never depends on a client staying connected.
- A JavaScript client for a browser or Node 22+ is at `/client/tap-race-client.mjs`.

**HTTP, for scripts:**

| Request | Answer |
|---|---|
| `GET /v1/state` | The state |
| `GET /v1/devices` | The devices that could play |
| `GET /v1/info` | `{app, version, api, socket, docs}` |
| `GET /v1/docs` | This file |
| `POST /v1/<command>` | Runs that command; the JSON body is its fields (`curl -X POST hub:8310/v1/arm -d '{}'`). 200 with `ok`, 400 with `error` |

## Commands (client to app)

| `t` | Fields | Answer |
|---|---|---|
| `hello` | `api`: 1; `name`: shown in the state | `welcome {app, version, api, hub_us, state}` |
| `ping` | `seq` | `pong {seq, hub_us}`, at once |
| `state` | | `state` |
| `devices` | | `devices {devices: [{device, alias, online, profile, buttons, button, light, sound}]}`: every device on the hub with an `fr.button` |
| `players.set` | `players`: 1 to 8 of `{device, label?, color?, button?, light?, sound?}` | `ok {players}` |
| `test` | `player` | `ok {light, sound}`: lights and sounds that player for a second |
| `arm` | `players?`, `false_start?`, `window_ms?`, `timeout_ms?`, `light?`, `sound?` | `ok {round, players}` |
| `go` | `round` (optional, but use it) | `ok {round, go_us}` |
| `reset` | | `ok` |

**`players.set`.**
- `device` is an alias or a device id.
- The instances are found by capability: the first `fr.button` that is not `boot` (else `boot`), the first
  `fr.pixels` (else `fr.led`) and the first `fr.buzzer`. `button`, `light` and `sound` name others.
- `label` defaults to the alias (24 characters at most). `color` is `"#rrggbb"`. The default colours are red, blue,
  green, yellow, purple, orange, cyan and white.
- One device may be two players with two different buttons.
- Refused while a round is armed or live (`busy`). The players are kept across restarts.

**`arm`** opens a new round. It ends an open one first (`no_winner` with `why: "reset"`), and turns off any light the
app lit. Its fields:

| Field | Default | Meaning |
|---|---|---|
| `players` | all | The player numbers that may answer (a steal round: `[2]`). The others' presses are `not_eligible` |
| `false_start` | `"lockout"` | A press between `arm` and `go` locks its player out of the round. `"ignore"` only reports it |
| `window_ms` | 80 (0-1000) | How long the app waits after the first valid press for an earlier press that arrives later |
| `timeout_ms` | 0 (none, at most 600000) | No valid press this long after `go`: `no_winner` with `why: "timeout"` |
| `light` | `{effect: "solid", ms: 5000}` | The winner's light: `effect` is `solid`, `blink` or `breathe`; `ms` 0 keeps it on until the next `arm` or `reset`. `"none"` for no light |
| `sound` | `"buzz"` | The winner's sound: `buzz` (two rising notes), `beep`, `none`, or `{freq_hz: [...], ms: [...]}` (up to 32 notes, 0 Hz is a rest) |

**`go`** is the reference signal. Presses count from the moment the app gets it (`go_us`, hub µs). Send `go` first,
then show your own cue: the gap is half a round trip on the LAN (a few ms), far less than a human reaction.

## Events (app to every client)

| `t` | Fields |
|---|---|
| `armed` | `round`, `players`, `options` |
| `go` | `round`, `go_us` |
| `press` | `round`, `player`, `t_us` (the press's own time on the hub's clock), `arrival_us`, `reaction_ms` (from `go`; null before it), `counted`, and `why` when it does not count; `replayed`, `late` and `earlier_than_winner` when true |
| `false_start` | `round`, `player`, `locked_out`, `t_us`, `reaction_ms` |
| `winner` | `round`, `player`, `t_us`, `reaction_ms`, `margin_ms` (to the second valid press, null if none), `second`, `decided_ms` (from its press's arrival to the decision), `order` (`[{player, reaction_ms}]`) |
| `feedback` | `round`, `player`, `light`, `sound` (each `ok`, `none` or `failed: …`), `ms` (from the decision until both were acknowledged) |
| `no_winner` | `round`, `why`: `timeout`, `false_starts` (every eligible player is locked out) or `reset` |
| `idle` | After a `reset` |
| `state` | The whole state (below) |

A press's `why`:

| `why` | Meaning |
|---|---|
| `false_start` | Made before `go`, by its own time, even when it arrived after `go` |
| `locked_out` | Its player false-started earlier in this round |
| `not_eligible` | Its player is not in this round's `players` |
| `repeat` | Its player already has a press in this round; only the earliest counts |
| `after_decision` | The round was already decided (or ended). With `earlier_than_winner: true` it was made before the winner's press, so a client can show the call as disputed |
| `not_armed` | No round is open |

## The rules

1. **Device time decides.** A press's `t_us` is its own time, through the hub's clock sync with the device. Wi-Fi can
   deliver two presses in the wrong order, but their times are right.
2. **The window.** At the first valid press, the app waits `window_ms` for an earlier press arriving later. Then the
   valid press with the smallest `t_us` wins.
   - It decides at once when every eligible player still in the race has pressed.
   - Two presses at the same `t_us`: the earlier arrival wins.
3. **The decision is final.** Presses after it are reported and never change it.
4. **Only the winner's device lights and sounds.** No other device does anything during a round, except that `arm`
   and `reset` turn off a light the app lit.
5. **A margin under about 5 ms** is within the clocks' uncertainty.
6. **Ready.** A player is ready when its device is online and has been for 3 s, which gives the hub time to sync its
   clock. A round runs with whoever is online. `ready` and `why` say who is not.

## The state

```json
{
  "t": "state", "rev": 42, "app": "tap-race", "version": "0.1.0", "hub_us": 1764500000000000,
  "players": [
    {"id": 1, "label": "Smiths", "color": "#ff3b30", "device": "02aa00000001", "alias": "tap-a", "online": true,
     "ready": true, "why": null, "button": "button", "light": "strip", "light_cap": "fr.pixels", "sound": "buzzer"}
  ],
  "ready": true, "why": null,
  "round": {
    "id": 7, "phase": "decided", "players": [1, 2], "options": {"window_ms": 80, "...": "..."},
    "armed_us": 0, "go_us": 0, "decided_us": 0, "false_starts": [], "locked_out": [], "presses": [],
    "winner": {"player": 1, "reaction_ms": 231.4, "margin_ms": 12.0, "light": "ok", "sound": "ok", "feedback_ms": 14.2},
    "why": null
  },
  "clients": ["Family Feud", "test page"],
  "panel": {"shown": false}
}
```

- `round` is null before the first `arm` and after a `reset`.
- `phase` is `armed`, `live`, `decided` or `no_winner`.
- `presses` holds the round's last 64 presses.
- `panel.shown`: the app is on the UNO Q's display now.

## Errors

`invalid_args`, `invalid_json`, `not_found` (no such device), `no_players`, `busy`, `not_armed`, `wrong_round` (a
`go` for a round that is not the current one), `unsupported` (another `api`), `unknown` (no such command), `offline`
(the client library has no link), `timeout`, `internal`.

## A whole client in Node

```js
import { TapRaceClient } from './tap-race-client.mjs'; // from http://<hub>:8310/client/tap-race-client.mjs

const race = new TapRaceClient('ws://uriel:8310/v1', { name: 'quiz' });
race.on('false_start', (f) => console.log(`player ${f.player} jumped the gun`));
race.on('winner', (w) => console.log(`player ${w.player} in ${w.reaction_ms} ms`));
await race.ready();
await race.setPlayers([{ device: 'tap-a', label: 'Smiths' }, { device: 'tap-b', label: 'Joneses' }]);
const { round } = await race.arm({ timeout_ms: 10000 });
setTimeout(() => race.go(round), 2000 + Math.random() * 3000); // the cue: show it as you send go
```
