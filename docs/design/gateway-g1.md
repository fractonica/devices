# GATEWAY-1: hub apps as gateways for outside clients; first, quiz buzzers for a Family Feud game

> **Draft, 2026-11-30, revised after the owner's comments.** The name `buzzers` is approved. The owner asked for the app
> model first: APPS-1 (`hosts/uno-q/docs/design/apps-a1.md`: the front panel belongs to one app at a time, the clock is
> the first app, a default app). This app is built on it, after it. Nothing is built yet. Anything marked *inferred* was
> not read in code or tried on the bench.

## 1. What the owner asked for (2026-11-30)

"I want to build external app that will use fractonica as a gateway (high level api it uses) to read input from wireless
buttons, send sounds/audio commands, etc. The app I am working on is a simple Family Feud game. I need 2 buttons (each
running fractonica node and connected to the hub) that players will press. The button that was pressed first should
light up led strip and the result should then be read to a client that connects to fractonica hub."

In short:
- A hub app (on the UNO Q or a PC hub) exposes a socket. An outside client (the game) gets events (who pressed first)
  and sends commands (new round, lights, sounds). **The client knows nothing about ESP32s**: hardware buttons are one
  way to implement the API, not part of it.
- A web test client, to try the hardware logic.
- Each app isolated, with docs another agent can connect from.
- **Very important:** an obvious picture of whether client and hub are in sync, and an API for the 7-segment digits,
  the 8 LEDs, the ring and the display, so a client can show READY from across the room or show its choice.
- The scenario: deploy the app; enter it on the hub with the joystick; red with a QR code and a pair code while no client
  is connected, READY and green once one is and keeps pinging; the display shows whether the buttons are online, and
  the client is told too. The same is visible on the hub's website.

## 2. What there is today

- **Apps** (design uno-q-services, `apps/README.md`): a folder with `fractonica.app.json`, deployed with `fr app deploy`,
  run by systemd as `fr-app-<name>`, on Linux hubs only. A `web` app serves HTTP on its `PORT` and reaches devices
  through `@fractonica/sdk` (`FR_HUB_URL`, `FR_APP_TOKEN`). `qonu-web`'s landing page links every web app.
- **Buttons**: `fr.button` 1.0 is `ordered`; `down` is the low-latency edge. The SDK hands an app `tHubUs`: the device's
  own time through the hub's clock offset once the node is synced (else arrival), plus `late` and `replayed`.
- **Lights**: `fr.pixels` 1.0 on ESP32s (`pixels_ws2812`, any free pin) and on the UNO Q (`ring`, 3 LEDs on D7);
  `fr.led` for a single light (the pads' status LED).
- **The UNO Q's front panel** belongs to `qonu-dash` (hosts repository): the display (320 x 172, draw ops through
  `qonu-link`), the TM1638's 8 digits, 8 LEDs and 8 keys, the joystick, the buzzer, and the ring (set through the hub).
  The TIME panel (time-panel-t1) owns the digits, LEDs and ring outside typing. No app can reach any of it today.
- No profile has a button and a strip together. A C6 Super Mini on `c6-pad` already is a small buzzer: the boot button
  and the RGB LED on GPIO 8.

## 3. Decisions (proposed)

**D1. One hub app, `buzzers`, generic; Family Feud is its first client.** The app knows players, buzzers, rounds and
the panel, never the game. A Jeopardy or quiz client uses it unchanged. When a client connects it says its name
(`"Family Feud"`), and the hub shows that name as the app's title, so on the hub it reads as the Family Feud app.

**D2. The client API is a WebSocket of JSON messages** at `ws://<hub>:<port>/v1` (`port` fixed in the manifest, 8300,
so a client can keep the address). Plain JSON so any language works; no Fractonica words in it: buzzers, rounds,
presses, lights, sounds, a panel. It is documented in `apps/buzzers/API.md`, which the app also serves at `GET /v1/docs`
(and `GET /v1/info` says the name, version and socket address), so an agent can learn the API from the hub itself.

**D3. Pairing.** While no client is live the hub shows a 4-digit pair code on the digits (`PAIr 4821`) and on the
display with a QR code of `http://<hub ip>:<port>/client/?pair=4821` (the test client, paired at once). A client's first
message is `hello {name, pair}`; the answer `welcome` carries a session `token`, which a reconnect sends instead of the
code (it survives an app restart: kept in `DATA_DIR`). The code changes after each use. One controlling client at a
time: a new pairing replaces the old one, which gets `bye {reason: "replaced"}`. `PAIRING=off` (an app setting) lets any
client in, for development. Security: a home LAN (anyone who can read the code, or the hub's own status page, can pair).

**D4. Sync is a heartbeat both sides can see.**
- The client sends `ping {seq}` every second; the hub answers `pong {seq, hub_ms}` at once.
- The hub calls the client **live** (last ping under 2.5 s ago), **late** (2.5-6 s) or **lost** (over 6 s, or the
  socket closed).
- On the hub: the ring is green (live), amber and breathing (late), red (lost or none); the display's top bar has a dot
  that blinks with every ping, the client's name and the round-trip time. On the client: the same dot, blinking with every
  pong.
- **The mirror**: every change on the hub's panel goes to the client as the panel's state (digits, LEDs, ring, screen),
  and the hub's display, when it is the UNO Q, also says which version it has drawn. The test client draws that mirror,
  so what the client shows is what the hub confirmed, never what the client assumed. When nobody has the app open on the
  UNO Q, the mirror says so ("not on the hub's screen").

**D5. Buzzers are slots 1-8; what feeds a slot is the hub's business.** The client sees
`{id, label, color, online}` and `ready` (every slot online, at least one slot), with `why` in words when not ready
("buzzer 2 is offline"). A slot is fed by one of:
- a device's `fr.button` (its light: the device's `fr.pixels`, else its `fr.led`, else none);
- a key of the UNO Q's panel (while the app is open there), for trying the game with no nodes at all;
- the test client's simulated presses (marked `sim: true`), for building a client with no hardware.

Slots are set up by **learning**: "press the button for buzzer 1", from the status page, the UNO Q panel or the client
(`buzzers.learn {buzzer: 1}`); the next button pressed anywhere on the hub is bound. Kept in `DATA_DIR/buzzers.json`.
Labels and colours ("The Smiths", red) can be set by the client.

**D6. Rounds.** `round.start` arms (optionally `exclude: [1]`, so the other team can steal); the first press decides;
`round.reset` disarms. The winner is the press with the smallest `tHubUs` among those that arrive within **80 ms** of the
first arrival (Wi-Fi delivers out of order; 80 ms covers it and nobody notices it). Presses with `replayed` or `late`
never count. The client gets `buzz {round, buzzer}` for the winner and `press {round, buzzer, order, behind_ms, armed}`
for every press, early ones included (`armed: false`), so a game can punish jumping the gun.

**D7. Lights and sounds the hub does by itself, and the client can take over.** By default: armed, each buzzer glows in
its colour (breathing); the winner lights solid and bright, the others go dark; the hub plays a buzz. `hello {auto:
{lights: false, sound: false}}` turns either off so the client does it all with `buzzer.light {buzzer, color, effect}`
and `sound.play {sound | tones, at}`. Effects in the API: `solid`, `breathe`, `blink`, `chase`, `rainbow`, `off`; named
sounds `buzz`, `correct`, `wrong`, `tick`, `fanfare`, or raw tones. The app never changes a light's brightness (the ring
stays at the owner's 1).

**D8. The panel API: layers.** The client sets `panel.set {digits, leds, ring, screen}` (any subset; `null` gives an
element back to the hub). The hub composes:

| Element | Hub's default | The client's layer | Always the hub's |
|---|---|---|---|
| 8 digits | `PAIr 4821` with no client; `rEAdY` when live; the winner's number and label on a buzz | any text the 7-segment font can show (8 characters, `.` joins the one before) | |
| 8 LEDs | LED *n* lit while buzzer *n* is online; the winner's blinks | 8 on/off | |
| ring | red / amber / green as in D4 | a colour and an effect | goes back to the status colour the moment the client is not live |
| screen body | the QR code and pair code with no client; else READY or the round (PRESS! when armed, the winner big in its colour) | `{text, color, lines}`: one big line and up to 3 small ones | |
| screen top bar | | | the client's name, the ping dot, the round trip |
| screen bottom strip | | | each buzzer: number, label, online or not |
| sounds | D7 | `sound.play` | |

The client's layer lives with its session: dropped the moment the client is lost (so a stale READY can never hide a lost
client), put back when it resumes. The client never draws pixels: the screen model stays the same on any hub, and the
hub decides how to lay it out.

**D9. Where the panel is shown.**
- **UNO Q:** the app is an APPS-1 app: it connects to the shell (`127.0.0.1:7530`) as `buzzers`, and the owner brings it
  to the front from the menu's APPS page (or makes it the default). In front it draws its screen as draw ops, the 8 digits
  as segment bytes, the LEDs, the ring and the buzzer's tones through the shell; the keys and the joystick come to it
  (submit stays the shell's menu button). In the background it keeps its client, buzzers and rounds going, and tells the
  client the panel is not showing (`panel.visible: false`). Its APPS status line says "no client" or the client's name.
- **The website:** the app's own page at `http://<hub>:<port>/` is the hub's view of it: the same panel drawn in the
  page from the same data, the pairing code and QR, the client and its sync, the buzzers and learning, the round and a
  log. On a PC hub, which has no front panel, this page *is* the panel. `qonu-web` already links it.
- **The test client** at `/client/` uses only the public API (it would work from any other host).

**D10. Isolation.** The app is one folder, `apps/buzzers`, with no npm dependencies (its WebSocket server and QR encoder
are small files of its own, so a deploy needs no internet), its own process, port, data and docs. The part every gateway
app will share (sessions, pairing, sync, the panel layers, the socket) lives in `apps/buzzers/lib/gateway/` behind a
clear line; when a second app wants it, it becomes `@fractonica/gateway`, linked by the hub as the SDK is (a hub push
then, not now). On a PC hub the app runs by hand (`node server.mjs` with the hub's URL and app token; the README says
how), since apps as services need systemd.

**D11. Buzzer hardware.** Round 1 works with any board that has a button: two C6 Super Minis on `c6-pad` are two
buzzers (boot button, RGB LED). A real buzzer (a big arcade button and a strip) gets a profile once the owner says
which board and pins (Q2): for example `c6b-buzzer` on a C6 Super Mini, `button` (`button_pin`, a free GPIO to GND),
`strip` (`fr.pixels`, `pixels_ws2812`, a free GPIO, its own 5 V for more than a few LEDs) and the onboard `status`.

## 4. The client API in one screen (the full text goes in API.md)

```text
client -> hub                                   hub -> client
hello {api:1, name, pair | token, auto?}        welcome {session, token, app, hub:{name, panel}, state}
ping {seq}                         every 1 s    pong {seq, hub_ms}
round.start {exclude?} / round.reset            state {rev, client, buzzers, ready, why, round, panel}   on any change
buzzers.set {buzzers:[{id,label,color}]}        buzz {round, buzzer, label, color}                     the winner
buzzers.learn {buzzer}                          press {round, buzzer, order, behind_ms, armed, sim?}   every press
buzzer.light {buzzer, color, effect}            ok {id, ...} / error {id, code, message}               answers
panel.set {digits, leds, ring, screen}          bye {reason}
sound.play {sound | tones, at}
sim.press {buzzer}
```

Every request may carry an `id`; its answer carries the same one.

## 5. Risks

- **Wi-Fi order.** Two presses a few ms apart can arrive the wrong way round; the 80 ms window and the devices' synced
  time handle it as long as both nodes are synced (*inferred* from the SDK's `tHubUs`; the bench test checks it with
  presses close together).
- **Two renderers of the screen** (the UNO Q's fonts, the page's canvas): the app writes the layout once as draw ops and
  both draw those, so only the fonts differ.
- **The ring at brightness 1:** red, amber and green should still tell apart (*inferred*; the bench test looks).
- **The app's own WebSocket server** instead of the `ws` package (D10): the RFC 6455 subset a browser and Node use (text,
  ping, close, fragments), tested against Node's and Chromium's clients.
- **qonu-dash and the TIME panel**: the app view must hand everything back on leaving (digits, LEDs, the ring's Delta
  colour, clicks).

## 6. Tasks

1. devices, `apps/buzzers`: the socket and HTTP server, gateway (sessions, pairing, sync, panel layers), buzzers
   (sources, learning, rounds, lights, sounds), the panel's draw ops and segment bytes, the QR encoder, the status page,
   the test client, a small JS client library for games (`client/buzzers-client.mjs`), `API.md`, `README.md`, unit
   tests (`node --test`). `apps/README.md` lists it.
2. The panel side comes from APPS-1 (the shell, the panel API); this app only speaks it.
3. Checked here: the unit tests; the app against a private hub with simulated pads (presses through `input_simulate`,
   close together); the test client and the status page in headless Chromium; the app against the APPS-1 shell, its
   screens through `qonu-shot`.
4. The owner runs: `fr app deploy apps/buzzers` (through `make hub-tunnel`).

## 7. Bench test (with the owner)

1. Deploy. On the UNO Q: submit opens the menu, APPS lists BUZZERS; Open: ring red, digits `PAIr xxxx`, a QR code.
2. Scan the QR with a phone: the test client opens paired; the hub's ring turns green, the digits say `rEAdY`, the top
   bar's dot blinks once a second with the client's.
3. Close the phone's browser: amber within 3 s, red within 7 s, the pair code is back.
4. Learn two buttons; the display's strip and the client show both online; switch one board off: both show it offline
   and the client says why it is not ready.
5. Rounds: start, press; the first lights solid, the other goes dark, `buzz` names it. Press both together twenty times
   and compare with a slow-motion phone video.
6. From the client: digits `HELLO`, LEDs, ring blue, screen text; each shows on the hub and comes back in the mirror.
   Open the clock from APPS: the client shows "not on the hub's screen", and the clock's digits, LEDs and ring come back.

## 8. Questions for the owner

- **Q1. Name**: `buzzers`. **Answered 2026-11-30: `buzzers`.**
- **Q2. Buzzer hardware**: which boards, which pins for the button and the strip, how many LEDs per strip? Until then:
  any board's boot button and LED.
