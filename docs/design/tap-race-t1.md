# TAP-1: tap-race, a hub app that finds the first to press

> **As built (2026-11-30): approved "build as designed" the same day, built and checked here (§9); no round on
> real boards yet. The first button exists (§11).** It takes the round part of GATEWAY-1 (the `buzzers` draft) and makes it an app of its own,
> small and generic; the rest of that draft (pairing, the client's panel layers) waits until a client needs it.
> Anything marked *inferred* was not read in code or measured.

## 1. What the owner asked for (2026-11-30)

- Choose 2 Fractonica devices that have a button, a buzzer and an LED strip as the players' inputs.
- Start a round, then wait for the winner: whoever presses first **after the reference signal** the client sends
  (no false starts).
- Only the first presser's device lights and sounds. A device pressed later does nothing.
- A self-contained app that does only this, robustly, so many apps and clients can reuse it.

## 2. What there is today

- `fr.button` is `ordered`. Its `down` event is the debounced leading edge, sent `realtime` (design m2-c3-inputs D8).
- Every event carries `tHubUs`: the press's own device time on the hub's clock, once the device's clock is synced
  (05 §5.12.4: a burst of 8 SYNC_REQs at connect, then every 60 s, every 10 s on the `game` link profile). Before the
  first sync it is the arrival time instead, and an app cannot tell which (`router/index.ts`).
- Arrival order is not press order: Wi-Fi can swap two presses, and an ordered port holds a press up to 50 ms behind a
  lost one. The T-LAT figures: press to hub p50 ≤ 10 ms, p99 ≤ 30 ms in router mode.
- `fr.pixels` (`set`, `fill`, `play`, `stop`), `fr.led` (`set`, `blink`) and `fr.buzzer` (`tone`, `beep`, `melody`)
  are the outputs. `fr.pixels.set` and `fr.led.set` are `fast` (never retried); the others are `reliable`.
- Hub apps (`fr app deploy`) get the SDK and a port. APPS-1 gives an app the UNO Q's front panel.
- **No profile has a button, a buzzer and a strip together.** `c6-pad` has a button and one RGB LED; `c3s-stepper` and
  `c6e-paper` have a button and a buzzer; only `e32a-cam` has pixels.

## 3. Decisions (proposed)

**D1. One app, `tap-race`, that knows players and rounds, never a game.**
- A round is: arm, the reference signal (`go`), the first valid press wins.
- The winner's device lights and sounds. Nothing else happens on any device.
- Family Feud, a quiz or a reaction test is a client of it. The app holds no scores and no questions.

**D2. Players are devices the client chooses.**
- `devices` lists every device on the hub with an `fr.button`, saying which light (`fr.pixels`, else `fr.led`) and
  sound (`fr.buzzer`) it has.
- `players.set` takes 2 to 8 players: `{device, label?, color?}`, the device by alias or id.
  - Instances are found by capability: the first `fr.button`, the first `fr.pixels` or else `fr.led`, the first
    `fr.buzzer`. A player may name them instead (`button: "key"`).
  - A device without a light or a sound can still play; the state says what it lacks.
- Players are kept in `DATA_DIR`, so a restart or another client finds them set.
- A player is **ready** once its device has been online for 3 s, which covers the sync at connect (*inferred* from
  05 §5.12.4; the bench test checks the first press after a reboot). The state says why it is not ready ("player 2 is
  offline").

**D3. A round, by the press's own time.**

```text
idle --arm--> armed --go--> live --first valid press + window--> decided
                 \             \--timeout_ms with no press------> no_winner
                  \--reset (any phase)---------------------------> idle
```

- **`arm`** opens round *n*: every player's light goes off. From now on a press is a false start.
- **`go`** is the reference signal. Its time, `go_us`, is when the app gets it, on the hub's clock. The answer says
  `go_us`, so a client shows its cue as it sends `go`; the gap is half a round trip on the LAN (a few ms), well under a
  human reaction (about 150 ms).
- **A press counts** when its `tHubUs` is after `go_us`, its player is eligible, and the round is not decided yet.
  - Only `down` counts. `click`, `up` and holds do nothing.
  - A press that left the device before `go` but arrived after it is still a false start, because the device's time
    decides.
- **The decision window.** At the first valid press, the app waits `window_ms` (default 80) for presses from the other
  eligible players that may have happened earlier and arrived later. Then the winner is the valid press with the
  smallest `tHubUs`.
  - It decides at once when every eligible player has pressed.
  - 80 ms covers the 50 ms ordered-port hold and Wi-Fi's p99 spread.
- **The decision is final.** A press that arrives after it is reported, never counted. If its time is earlier than the
  winner's, it is flagged `earlier_than_winner` so a client can show a disputed call (expected never; the bench counts
  them).
- **Reported with the winner:** its `reaction_ms` (press minus `go_us`), and `margin_ms` to the second valid press.
  Under about 5 ms the two are within the clocks' uncertainty (*inferred*: RTT_min / 2 per device).

**D4. False starts lock the player out of the round.**
- A press between `arm` and `go` makes its player a false starter. Its later presses in the round count for nothing,
  and the others can still win. Its device does nothing.
- Every client gets `false_start {round, player}`, so a game can punish it or re-arm.
- Why lockout is the default: with "ignore", a player who mashes the button wins on the first mash after `go`, which
  beats every honest reaction.
- `arm {false_start: "ignore"}` is there for a game that wants it.
- `arm {players: [1]}` limits who may answer (a steal round). The others' presses are reported as `not_eligible`.

**D5. Only the winner lights and sounds.**
- Default: the winner's whole light turns its colour for `light_ms` (default 5000; 0 keeps it on until the next `arm`
  or `reset`), and its buzzer plays a short buzz.
- Per round: `arm {light: {effect: "solid" | "blink" | "breathe", ms}, sound: "buzz" | "none" | {freq_hz: [...], ms:
  [...]}}`.
- The light is sent as a reliable command (`fill`, `play`, or `fr.led.blink`). After a fast `set` the app checks the
  device's mirrored `on` and `color` and sends again once. The winner's state says whether the light and the sound
  were acknowledged.
- The app never changes a light's brightness.
- `test {player}` lights and sounds one player for a second, for setting up ("which button is player 2?").
- Press to winner's light: arrival (about 10 ms) + window (up to 80 ms, less when all pressed) + the command (about
  10 ms), roughly 100 ms (*inferred*; the bench measures it).

**D6. The client API: a WebSocket of JSON at `ws://<hub>:8310/v1`.**
- Port 8310 is fixed in the manifest, so a client can keep the address.
- No pairing: like the hub, it is for a home LAN.
- Any number of clients may connect. All get the same `state` and events, and any of them may command. Commands that
  name a round (`go {round: 7}`) are refused when that round is not the current one, so a stale client cannot start
  someone else's round.
- `ping {seq}` gets `pong {seq, hub_us}`, so a client knows the link is alive and can turn hub times into its own.
- A client that drops and comes back gets the `state` and carries on. A round never depends on a client staying
  connected.
- The API is documented in `API.md`, which the app also serves at `GET /v1/docs`. `GET /v1/state` gives the state as
  JSON, for a script or `curl`.

**D7. The panel (UNO Q only).**
- An APPS-1 app titled `TAP RACE`, status line "2 of 2 ready".
- In front, it shows:
  - the display: the players (label in its colour, online, last reaction) and the round, big (READY, ARMED, GO, then
    the winner in its colour with its time);
  - the digits: the phase, then the winner and the time;
  - the 8 LEDs: one per player online.
- Keys, for trying it with no client: S1 arms and gives `go` after a random 2 to 5 s, with a beep from the hub as the
  cue; S8 resets.

**D8. The test page** at `http://<hub>:8310/`. It uses only the public API, so it works from any computer.
- Choose the devices, labels and colours. Test each player.
- Arm, Go (the space bar, too) and Reset. "Random go" arms and sends `go` after 2 to 5 s with a cue on the page.
- A log of every press: its time from `go`, valid or why not, false starts, the winner, the margin.

**D9. Isolation.**
- One folder, `apps/tap-race`, with no npm dependencies, so a deploy needs no internet. Its WebSocket server is a small
  file of its own (RFC 6455 text frames, ping, close).
- The round logic is one pure module, with no I/O and its clock passed in, so it is tested with exact times.
- `client/tap-race-client.mjs` is a small client for a browser or Node: connect, reconnect, `arm`, `go`, events.
- On a PC hub, the app runs by hand with the hub's URL and token; the README says how.

**D10. Hardware.**
- The app works with any device that has a button. A light and a sound are optional.
- Until the real buttons exist, two `c6-pad` boards (boot button and RGB LED) can play, and a `c3s-stepper` adds a
  buzzer.
- For the real thing, a new profile, `c6t-tap`, on an ESP32-C6 Super Mini, once the owner says which board and pins
  (Q1):
  - `button`: an arcade button on a free GPIO to GND (`button_pin`);
  - `buzzer`: a passive buzzer (`ledc_buzzer`);
  - `strip`: a WS2812 strip (`pixels_ws2812`, from the board's 5 V);
  - the onboard `boot` and `status` as on `c6-pad`;
  - link profile `game` (heartbeat every 250 ms, clock synced every 10 s).
- A proposal for the pins: button GPIO 2, buzzer GPIO 3, strip GPIO 1, all on the left header with 5 V and GND nearby.

## 4. The client API in one screen

```text
client -> app                                 app -> client
hello {api:1, name}                           welcome {app, version, hub_us, state}
ping {seq}                                    pong {seq, hub_us}
devices                                       devices {devices:[{device, alias, online, light, sound}]}
players.set {players:[{device,label,color}]}  state {rev, players, ready, why, round}       on any change
test {player}                                 press {round, player, t_us, reaction_ms, counted, why?}
arm {players?, false_start?, window_ms?,      false_start {round, player}
     timeout_ms?, light?, sound?}             winner {round, player, reaction_ms, margin_ms, light, sound}
go {round}                                    no_winner {round, why: "timeout" | "reset" | "restarted"}
reset                                         ok {id, ...} / error {id, code, message}
```

Every request may carry an `id`, which its answer repeats. `why` on a press is one of `false_start`, `locked_out`,
`not_eligible`, `not_armed` or `after_decision`.

## 5. Risks

- **Unsynced clocks.** A press stamped with its arrival time instead of its device time is late by the link's delay.
  D2's 3 s rule covers the sync at connect (*inferred*). A hub-side flag on the event would make it certain, but that
  is a hub change and not part of this.
- **The device's own bindings.** A binding from a player's button to its own light or buzzer would fire on every press,
  and the app cannot stop it. `c6t-tap` ships none. The app reads a player's bindings, if the SDK shows them, and warns
  (*inferred*).
- **The cue's delay.** `go` takes effect when it reaches the hub. A client that shows its cue before sending `go`, over
  a slow link, could see a quick honest press called a false start. The client library sends `go` first.
- **Our own WebSocket server**: tested against Node's and Chromium's clients.

## 6. Tasks

1. devices, `apps/tap-race`:
   - the round logic (`lib/race.mjs`) and its tests (`node --test`): out-of-order arrival, false starts and lockout,
     the window and the early decision, presses after the decision, steal rounds, players going offline, timeouts;
   - the players and the outputs (`lib/players.mjs`);
   - the WebSocket and HTTP server, the panel client (APPS-1), the test page, the client library;
   - `API.md` and `README.md`; `apps/README.md` lists it.
2. After Q1: the `c6t-tap` profile (`firmware/profiles`, `pnpm fr gen`, a firmware build here). The owner flashes it.
3. Checked here:
   - the unit tests;
   - the app against a private hub with simulated button boards, presses close together;
   - the test page in headless Chromium;
   - the panel against the APPS-1 shell and a fake qonu-link, its screens shot.
4. The owner runs `fr app deploy apps/tap-race` (through `make hub-tunnel`).

## 7. Bench test (with the owner)

1. Deploy. Open `http://uriel:8310/`, choose two devices, and test each: only that one lights and buzzes.
2. Arm, then press one button before Go: a false start, nothing lights; after Go, that player's presses do nothing.
3. Twenty rounds pressing both together, filmed in slow motion on a phone: the light goes to the first press. The
   margins and any `earlier_than_winner` are in the log.
4. Switch one board off: it shows offline and the state says why; a round still runs with the other.
5. Reboot one board and play at once: the first press after the reboot is timed right (the 3 s rule).
6. On the UNO Q: open TAP RACE on APPS; S1 runs a round with the hub's beep as the cue.

## 8. Questions for the owner

- **Q1. The buttons' hardware:** which board for each player, which pins for the button, buzzer and strip, and how
  many LEDs on a strip? The proposal is D10's `c6t-tap`. The app is built and tested before this is answered.

## 9. As built (2026-11-30)

`apps/tap-race`, version 0.1.0: `server.mjs`, `lib/race.mjs` (the round), `lib/players.mjs`, `lib/app.mjs`,
`lib/panel.mjs`, `lib/ws.mjs`, `client/tap-race-client.mjs`, `public/index.html`, `API.md`, `README.md`, `test/`.
`apps/README.md` lists it. No hub, SDK or firmware change.

**Changes from the text above:**
- **Players:** 1 to 8, not 2 to 8, so one player can practise reaction times. One device may be two players with two
  different buttons. `players.set` is refused while a round is armed or live.
- **The button:** a device's named `fr.button` before its `boot`.
- **More reasons and events:**
  - A press can also be `repeat`: its player already has a press in the round, and only the earliest counts.
  - `no_winner` can say `false_starts`: every eligible player is locked out, decided at `go` or at the last lockout.
    `restarted` is gone: after a restart there is no round.
  - New events: `armed`, `go`, `idle` (after a reset) and `feedback` (the winner's light and sound acknowledged, and
    how long they took). The state's `winner` carries the same.
- **Round numbers** are kept in `DATA_DIR` with the players, so a stale `go` after a restart cannot match.
- **The light's commands.**
  - On `fr.pixels`: `set {on, color}` for solid; for blink and breathe, `set {on: true}`, then `play breathe` with a
    400 ms or 1,500 ms period (`fr.pixels` has no blink effect); off is `set {color: 0}`.
  - On `fr.led`: `set`, or `blink` for blink and breathe, with no colour on a mono LED.
  - Every command goes with `ack: result` (the hub retries it), one at a time per instance, and gets one more try if it
    fails. That replaces D5's check of the mirrored state.
- **Bindings are not read:** the SDK does not show a device's bindings. The risk in §5 stands, and `c6t-tap` will ship
  none.
- **The panel's ring:** amber breathing while armed, green when live, the winner's colour, off otherwise.
- **HTTP:** also `POST /v1/<command>`, for scripts.

**Checked here** (not on a board):
- **Unit tests: 39 pass** (`node --test apps/tap-race/test/*.test.mjs`). They cover:
  - the round with exact times: out-of-order arrival, false starts and lockout, the window and the early decision,
    the final decision, steal rounds, repeats, timeouts, stale `go`;
  - the players over a fake hub: choosing, readiness, the light and sound commands, retries, a restart;
  - the panel's screens for each phase;
  - the WebSocket server against Node's own client and a raw socket: fragments, pings, 64-bit lengths, the size limit.
- **A private hub with three fake tap boards: 40 of 40 checks.** The boards had a button, a strip and a buzzer, built
  on the hub's `FakeNode` with presses stamped at chosen device times. The checks:
  - only the winner's strip and buzzer got commands; the false starter's got only "off";
  - a press made 10 ms earlier but sent 20 ms later won;
  - one press alone was decided 80 ms after it arrived;
  - an earlier press arriving after the decision was flagged `earlier_than_winner`;
  - timeouts, steal rounds, the light turning itself off, a second client, HTTP;
  - a board going offline, then coming back "syncing its clock" for 3 s;
  - an app restart keeping the players and the round numbers.
  - On loopback the winner's light reached its board about 2 ms after the app saw the deciding press.
- **The panel through the real APPS-1 shell and a fake qonu-link: 8 of 8.**
  - TAP RACE came to the front as the default app.
  - S1 armed a round; `go` came 2 to 5 s later with the hub's 1 kHz beep.
  - The screen and the digits (`P1 0.209`) named the winner, and S8 reset.
  - The screens were drawn with `qonu-shot`.
- **The test page in headless Chromium, at phone and desktop widths: 8 of 8.** It chose the players in the order
  ticked, sent `go` with the space bar, and showed the winner, its margin and the log, with no console errors.

**Not checked:** a real board, real Wi-Fi timing, the UNO Q's own shell and ring, `fr app deploy`.

## 10. Choosing players on the panel (proposed 2026-11-30, built and checked here the same day)

The owner asked to run it from the UNO Q alone: open TAP RACE, see the state on the digits, choose the buttons from
the hub's devices, and start rounds.

**D11. A PLAYERS screen in TAP RACE.**
- **The main screen** keeps D7. Keys: S1 a round, **S2 the players**, S8 reset; a footer line names them. With no
  players it says "S2: choose them".
- **PLAYERS** lists the hub's devices that have a button: online first, then by name, 6 rows at a time, scrolling.
  Each row shows its player number in the player's colour when chosen, the name, online or off, and whether it has a
  light and a sound.
- **Keys:**
  - up and down move; center chooses or unchooses the row. A new choice becomes the next player; unchoosing one
    renumbers the rest.
  - Pressing a device's own button moves the cursor to its row, with a click from the hub. This is how to tell two
    identical buttons apart.
  - S2 (or left) saves and goes back; S8 goes back without saving. Saving with nobody chosen is refused with a low
    beep.
- **What a save keeps:** a player that stays keeps its label and button; colours follow the player number. Every
  client and the test page see the change at once (it is the same `players.set`).
- **The digits** show the device under the cursor (`P1 tap-a`, or its name alone); **the LEDs**, one per chosen
  player.
- **During a round:** S2 is refused with a low beep while a round is armed or live. A client that arms a round while
  PLAYERS is open closes it, unsaved.
- No API, hub or firmware change.

> **Since APPS-2 ([apps-a2.md](apps-a2.md), 2026-12-01)** this is one command each: `fr app dev apps/tap-race` on the
> Mac, `fr app deploy apps/tap-race` for the Mac's hub as a service, `fr --at uriel app deploy apps/tap-race` for the
> board, with no tunnel and no token to fetch. An app also sees the boards of the other hub; a press from there is
> timed with the link's delay added. What follows is how it was done when this was written.

**Where the app runs.** The list is the devices of the hub the app runs on, and only that hub delivers their presses
(a live event works only at the hub a board is on: user manual §13.2).
- **The app on the Mac,** where the buttons are now, with the board's panel reached through a tunnel:
  `ssh -N -L 7530:127.0.0.1:7530 root@uriel.local`, then start the app without `PANEL=off`.
- **The app on the board:** `fr app deploy` from the Mac (`make hub-tunnel`, then
  `FR_HUB=http://127.0.0.1:7520 fr app deploy apps/tap-race`). Nothing is built: the board's hub unpacks the folder
  and runs `node server.mjs` as `fr-app-tap-race`. The buttons must then be on the board's hub.

**As built (version 0.2.0):** as above, in `lib/panel.mjs` (`pickerView`, `pickerOps`, `pickerOutputs`, and the keys in
`Panel`) and `lib/players.mjs` (`entries()`, and `watchButtons()`, which listens to every candidate's buttons while
PLAYERS is open).
- Leaving PLAYERS with nothing changed saves nothing, so a device that a client made two players (two buttons) stays
  so. Once the list is changed, such a device comes back as one player.
- While PLAYERS is open it reads the hub's devices every second and redraws only on a change.
- **Checked here:**
  - unit tests: 44 pass;
  - through the real APPS-1 shell, a fake qonu-link and three fake tap boards on a private hub: 27 of 27. The 19 new
    checks cover opening PLAYERS, finding a device by pressing its button, choosing, unchoosing and renumbering,
    saving with a label kept, going back without saving, an empty save refused, a client's round closing it, S2
    refused during a round, and an S1 round won by the new player.
- **Not checked:** the board's own shell and keys, real buttons.

## 11. The first button (2026-12-01)

Q1's answer for one player: an ESP32-C3 Super Mini, not the C6 of D10, with the profile `c3t-tap`:
- **Button:** GPIO7 to GND.
- **Buzzer:** a bare passive buzzer, GPIO6 to GND.
- **Strip:** 6 WS2812, DIN on GPIO10, power from 5V.
- **GPIO8 and GPIO9 stay free:** the buzzer and the strip were first on them. They are the chip's strapping pins, and
  codegen refuses them. The onboard LED (GPIO8) is left out.
- **Link profile:** `default`. `game` generates the same firmware for this board.

**On the board** (flashed and provisioned over USB on the lab hub): presses, single and double clicks logged by the
hub; the owner saw the strip and heard the buzzer.

**Not checked:** a round of tap-race with it, its timing, a Wi-Fi update of it.

The C3 firmware did not compile before this: `esp_power.cpp` used the ext1 wake, which the C3 lacks. It uses the C3's
GPIO wake there now (compiled only: no C3 profile carries power save).
