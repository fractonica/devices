# tap-race

Who pressed first after the signal. You choose devices with a button as the players. A client arms a round, then
sends `go`, the reference signal. The first press after it wins. Only the winner's device lights up and sounds; the
others do nothing. A press before `go` is a false start and locks that player out of the round.

It knows players and rounds, never a game, so any client can use it: a quiz, Family Feud, a reaction test.
Design: [docs/design/tap-race-t1.md](../../docs/design/tap-race-t1.md). The client API: [API.md](API.md).

## Running it

```bash
fr app dev apps/tap-race                    # work on it: runs here against this machine's hub, restarts on a save
fr app deploy apps/tap-race                 # run it on this machine's hub as a service
fr --at uriel app deploy apps/tap-race      # run it on the UNO Q's hub (no tunnel)
```

Then open `http://<hub>:8310/`, the test page:
1. **Choose players:** tick the devices, give them labels and colours, then **Save players**.
2. **Test** lights and sounds one player, to tell the buttons apart.
3. **Arm**, then **Go** (or the space bar). **Random go** arms and sends go after 2 to 5 s, with the page as the cue.
4. The log shows every press with its time from go, the false starts, the winner, its margin, and whether its light
   and sound were acknowledged.

**On the UNO Q** the app is TAP RACE on the shell's APPS page (submit opens the menu).
- In front, it shows:
  - the display: the round and the players;
  - the digits: `READY`, `ARMED`, `GO`, then the winner and its time (`P1 0.231`);
  - one LED per player online;
  - the ring: the round's state, then the winner's colour.
- **S1** runs a round with no client: it arms, and after 2 to 5 s the hub beeps as the cue.
- **S2** opens PLAYERS, the hub's devices that have a button:
  - up and down move; center chooses or unchooses (the player number is the order chosen);
  - pressing a device's own button moves the cursor to its row, to tell identical buttons apart;
  - S2 (or left) saves and goes back, S8 goes back without saving;
  - the digits show the device under the cursor (`P1 tap-a`), the LEDs one per chosen player.
- **S8** resets.
- The list is the network's devices that have a button, whichever hub holds each. A press from a board on another
  hub is timed with that link's delay added, so run the app on the hub that holds the buttons.
- The panel is on the board (`127.0.0.1:7530` there). Run on a Mac, the app reaches it through an SSH forward of that
  port, or leaves it alone with `PANEL=off fr app dev`.

## Which devices

Any device with an `fr.button` can play. The light and the sound are optional, and the page says what each device
has.
- **Light:** the device's `fr.pixels` (a strip, ring or matrix), else its `fr.led`.
- **Sound:** its `fr.buzzer`.
- **Button:** a named button before the board's `boot`.

| Profile | Button | Light | Sound |
|---|---|---|---|
| `c6-pad` | boot | the onboard RGB LED | none |
| `c3s-stepper` | boot | status LED | buzzer |
| `c6e-paper` | key, left, right, boot | status LED | buzzer |
| `c6t-tap` (planned) | an arcade button | a WS2812 strip | a passive buzzer |

**Timing:**
- The winner is decided by each press's own time on the device, which the hub keeps in sync. Wi-Fi delivering two
  presses in the wrong order does not change who wins.
- The app waits up to 80 ms after the first press for an earlier one arriving late. It decides at once when everyone
  has pressed.
- A device counts as ready 3 s after it comes online, once its clock has been synced.

## Settings

`fr app env tap-race --set NAME=value` for the deployed app, `NAME=value fr app dev` while working on it:
- `PANEL=off` leaves the UNO Q's front panel alone.
- `QONU_PANEL=host:port` points it at another panel shell.

## Files

| Path | What |
|---|---|
| `server.mjs` | HTTP and the WebSocket, on `startApp()` (the hub connection, the port, the data folder) |
| `lib/race.mjs` | The round: pure, no I/O, tested with exact times |
| `lib/players.mjs` | Players, their devices, lights and sounds |
| `lib/app.mjs` | Ties the round, the players, the clients and the panel together |
| `lib/panel.mjs` | The UNO Q's front panel (the APPS-1 panel API) |
| `lib/ws.mjs` | A small WebSocket server (no npm dependencies, so a deploy needs no internet) |
| `client/tap-race-client.mjs` | A client for a browser or Node 22+ |
| `public/index.html` | The test page |
| `test/` | `node --test apps/tap-race/test/*.test.mjs` |
