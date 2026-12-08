# SLEEP-1: hold a button to put a node to sleep

> **As built (2026-12-01): approved as light sleep the same day, built and checked here (§6); not on a board yet,
> nothing committed.** For `c3t-tap` (big-button-one and big-button-two). Anything marked *inferred* was not read in
> code or measured.

## 1. What the owner asked for (2026-12-01)

"lets add deep sleep mode: when I hold the button for 5 seconds - enter deep sleep with beep sound. After next button
press - awake. flash it over the air." Then, when the C3's limits were on the table: "lets make it light sleep then".

## 2. Why light sleep

- **GPIO7 cannot wake a C3 from deep sleep**, only GPIO0 to GPIO5 (ESP-IDF v6.1,
  `SOC_GPIO_HP_PERIPH_PD_SLEEP_WAKEABLE_MASK`). Any GPIO wakes it from light sleep, so no wire moves.
- **The difference is small on this board.** About 130 µA against 5 µA for the chip (datasheet, *inferred*), while the 6
  dark WS2812 draw roughly 1 mA each and the power LED stays on (*inferred*). Cutting the strip's 5 V would need a
  transistor; that, and deep sleep with the button on GPIO5, are for a battery version.

## 3. What it does

**D1. Going to sleep.** The button is held for 5 s: two falling notes, and the strip goes off. It then waits for the
release (the wake is the button's low level), 100 ms of rest and the notes' end, says BYE `sleep`, and sleeps. A press
meanwhile starts the wait again. Let go before 5 s and nothing happens. The `down`, `up`, `click` and `long_press`
events are unchanged.

**D2. Not during a firmware update**, or while one is unconfirmed: one low note instead. It is asked at the hold and
again just before the sleep.

**D3. Waking.** A press wakes the chip and restarts it: one pair of rising notes, then Wi-Fi and the hub, about 6 s in
all (measured for a normal boot). That press is nobody's: a button held through a boot sends no `down` or `click`, and
does not count towards the next 5 s. A power cut or RESET while asleep is a normal start.

**D4. On the hub** a sleeping button is offline, with the reason `sleep`. It cannot be commanded, updated or flashed
until it is pressed.

**D5. A `sleep` section in the profile**, not a capability, so nothing of it is on the wire and no hub changes:
`sleep: { button: button, hold_ms: 5000, buzzer: buzzer, light: strip }`. The buzzer and the light are optional.
Codegen refuses a button that does not read low when pressed, or that is already another service's key.

## 4. Where it is

- `fr/services/sleep_key.hpp`, `src/services/sleep_key.cpp`: the rules, with no IDF in them.
- `fr/hal/standby.hpp`: the platform: woken, busy, enter.
- `core.cpp` (BYE, then the existing 250 ms delayed restart, which sleeps first) and `esp_power.cpp` (`standby_sleep`):
  Wi-Fi stopped, the key's edge interrupt off (its level one would fire without end while pressed), the buzzer's and the
  strip's pins held, light sleep, the pins released, a marker in RTC memory, restart.
- If the chip cannot sleep, it logs why and restarts, so it never stays stuck.

## 5. Risks

- **A button stuck or shorted to GND** never releases: it beeps once and stays awake.
- **USB** goes away while it sleeps, and the hub's serial port with it. It comes back with the wake (*inferred*).
- **Not tried on a board:** that light sleep keeps the pull-up on GPIO7, that the held pins stay quiet, and what it draws.

## 6. Checked here

- The host C++ suite: 1,168 pass, 8 of them new (the hold, an early release, the release, a press while it settles, a
  light lit meanwhile, an update at both moments, the wake, no buzzer or light).
- Codegen: 306 pass, 3 of them new. `fr gen --check` 0 stale, typecheck.
- Builds through the hub: `c3t-tap` (`b79757a63bd9`, 70 % of its slot), and `c3s-stepper`, `c6e-paper`, `e32a-cam` and
  `s3t-pad`, since `fr_core` changed.

## 7. Bench test (with the owner)

1. `fr ota big-button-one --via wifi` (the owner runs it).
2. Press: an event. Hold 4 s: nothing. Hold 5 s: two notes, the strip off; let go: offline on the hub, reason `sleep`.
3. Press: two rising notes, online within about 10 s, no `click` logged. Ten times.
4. Leave it asleep for an hour; one press wakes it.
5. Then big-button-two.
