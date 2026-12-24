# PIXELS-1: addressable LED strips and rings (WS2812) as a capability

**As built** (2026-11-27; approved with the answers in §7; built and tested, not yet on the board):
- `schema/capabilities/pixels.cap.yaml`: `fr.pixels` 1.0 (0x0015). The commands are `configure`, `set`, `fill`,
  `pixels`, `bitmap` (a 1-bit picture over a matrix), `play` (the effect: a command cannot share the `effect`
  property's name) and `stop`; the properties `on`, `brightness`, `color`, `effect`, `count`, `order`, `layout`,
  `width`, `height`, `origin`; config `max_brightness` 255, `brightness` 64 (at boot), `count`. `CATALOG_HASH` is
  0x3c70369b; `REGISTRY_HASH` did not move (no new op).
- `fr_core`: `hal::PixelOutput` (`hal/pixels.hpp`) and `PixelsService`, which keeps the steady picture, maps (x, y) on a
  progressive or serpentine matrix from any corner, ends a counted effect with `effect_done`, and keeps the chain in
  `hal::Settings` (keys `pxc.p<port>`, `pxl.p<port>`). 14 host tests (`services_pixels_test.cpp`).
- Dashboard: `panels/pixels.tsx` (on/off quick control; a colour well; ten effect buttons and STOP; four 8 x 8
  pictures when the matrix is 8 x 8; the generic readings and forms under it), `state/pixels.ts`, words in
  `cap-words.ts` and `instruments.ts`, `test/pixels-panel.test.ts`.
- hosts/uno-q: link protocol v8 (`PixelSetup`, `PixelFrame`, `PixelPlay`), the effects in `link/proto/src/effects.rs`
  (12 host tests), firmware 0.6.0 (a 50 fps task, up to 64 LEDs, dark on the failsafe), `qonu-link pixels ...`, and
  `qonu-node`'s instance `ring` (port 3) on D7 with a file `settings` in its data directory.
- Round 2 (the ESP32, the owner's 8x8 matrix): `pixel_effects` in fr_core (the same frames as the STM32's, checked by
  a host test), PixelsService rendering effects for a frame-only driver, the `pixels_ws2812` driver (RMT), config
  `layout`, `width`, `height`, `origin`, and `matrix` on cam-esp32-2 (e32a-cam, GPIO13, 64 LEDs, serpentine from the top
  left). esp_power.cpp builds on the classic ESP32 again (no "any low" wake there).
- On the board (2026-11-27): the matrix on cam-esp32-2, flashed over USB (build 9204e7c253d7), lit from the dashboard
  (colours, a picture); the test pattern's white first LED is top left and the pictures are the right way round, so the
  profile's serpentine, top-left default is right for this matrix. Free heap with it 23.6 KB (33.8 KB without).
- Open: the same build, sent over Wi-Fi first, reset by the interrupt watchdog 6 s after boot (TG1WDT_SYS_RESET, the
  camera being read at that moment) and rolled back; flashed over USB it ran. Not reproduced since, so no cause named.
- RAM (2026-12-22): `PixelsService` held its picture, its effect frame and its levels for the schema's 1024 LEDs, 7 KB of
  static RAM on every board with a chain. It now makes them once, in `init`, for the driver's `max_count` (448 B for 64
  LEDs), and a chain whose `init` failed refuses every command. Why: camera-c1 §13.
- The UNO Q side was not tried on the ring yet (§6).

What there is today:
- `fr.led` 1.0 is one light (mono or RGB, dimmable, `blink`). On ESP32 boards a single WS2812 is an `fr.led` through
  the `led_ws2812` driver (RMT, `espressif/led_strip`, `max_brightness` 64). Nothing drives a chain of them.
- On the UNO Q, firmware 0.4.0 (link protocol v7) has `qonu-link rgb PIN r,g,b ...`: up to 32 LEDs on a free header
  pin, bit-banged from the STM32. A 3-LED ring (HW-335) on D7 at 3.3 V works, GRB (hosts/uno-q README). It is a
  bench tool: the hub cannot reach it.
- The dashboard draws a capability from its schema (`panels/generic.tsx`: properties, and a form per command), and a
  capability can have a purpose-built panel (`panels/led.tsx`, `stepper.tsx`, `buzzer.tsx`, …). `fr send`, the MCP
  tools and the SDK all come from the schema.

## 1. What the owner asked for

"WS2812 capability with dynamic amount of LEDs and handy controls from the hub; add some cool animations they usually
do with those."

## 2. Decisions

- **D1. A new capability, `fr.pixels` 1.0** (id 0x0015), not more of `fr.led`: a chain has a length, per-pixel
  colours and effects across the chain, which `fr.led`'s one light has no room for. A board can carry both (a status
  `fr.led` and a `fr.pixels` ring).
- **D2. State and settings.**
  - Config (stored on the device, so it survives a restart): `count` (1 to the board's `max_count`), `order` (GRB, RGB;
    RGBW later), `max_brightness` (default 64, as `led_ws2812`).
  - Traits: `max_count` (what the board can drive, §4), `rgbw: false`.
  - Properties: `on`, `brightness`, `color` (the solid colour), `effect`, `count`.
- **D3. Commands.**
  - `configure {count, order?}`: the chain's length and colour order, stored; reliable. The dynamic count.
  - `set {on?, brightness?, color?}`: on/off, brightness, and a solid colour over the whole chain (stops an effect).
  - `fill {start, len, color}`: part of the chain.
  - `pixels {start, data}`: raw colours (`bytes`, 3 per pixel, up to 64 pixels), shown at once: for apps that stream
    frames (about 20 frames a second of 64 pixels; BULK like `display.bitmap`).
  - `effect {effect, color?, color2?, period_ms?, size?, density?, reverse?}`: start an animation that runs on the
    device (D4).
  - `stop`: the effect stops, and the last steady colour is shown again.
  - Event `effect_done {effect}` for effects that end by themselves (a wipe that runs once).
- **D4. Animations run on the device**, at 50 frames a second (the STM32 here, ESP32 RMT elsewhere). The hub sends an
  effect and its parameters, never frames, so they stay smooth through Wi-Fi hiccups and cost the network nothing.
  The `pixels` command is there for anything the list does not do.
- **D5. The effects** (the classic ones; `color` and `color2` are the main and second colour, `period_ms` one cycle):
  | Effect | What it does |
  |---|---|
  | `solid` | one colour (what `set` shows) |
  | `breathe` | fades in and out |
  | `rainbow` | the whole chain cycles through the hues together |
  | `rainbow_chase` | a rainbow spread along the chain, moving |
  | `wipe` | fills pixel by pixel, once (then `effect_done`) |
  | `theater` | every third pixel lit, stepping (marquee) |
  | `comet` | a head with a fading tail running round (`size` = tail) |
  | `scanner` | a dot bouncing end to end with a tail (Larson) |
  | `twinkle` | random pixels flash and fade (`density`) |
  | `fire` | flickering warm colours |
  | `gradient` | a still blend from `color` to `color2` |
  The maths is plain integer colour maths in the effect engine (hue, fades), not time arithmetic. A Fractonica effect
  (a pulse on each Blink, say) needs the instant a reading changes, which only the core computes: it is left for a
  later round, done by asking the core (claude-project-instructions, rule 7).
- **D6. Brightness and power.** Every frame is scaled by `brightness` and capped at `max_brightness` (default 64 of
  255). One WS2812 at full white draws about 60 mA (*inferred* from the usual datasheet figure); the UNO Q's 3.3 V
  rail is not meant for many of them. The note on the panel and in the docs: beyond about 10 LEDs, a separate 5 V
  supply with a common GND, and a level shifter on the data line.
- **D7. Hub controls.**
  - A purpose-built dashboard panel (`panels/pixels.tsx`): on/off, brightness, a colour, the effect list with its
    speed and colours, the LED count; a row of dots showing the steady colour or the effect's name. The overview row's
    quick control is on/off (as `fr.led`).
  - The rest comes from the schema: `fr send uriel ring.play '{"effect":"rainbow","period_ms":4000}'`, the MCP tools, the SDK.
- **D8. The UNO Q** (hosts repository; the STM32 runs the effects):
  - Link protocol v8 adds `Pixels {pin, count, order}` (sets the chain up), `PixelEffect {effect, colors, period_ms,
    size, density, reverse, brightness}`, `PixelFrame {start, rgb}` and `PixelStop`; firmware 0.6.0 renders effects
    in a task at 50 fps into a buffer and sends it. The bench `rgb` request stays.
  - `qonu-node` gets an instance `ring` (`fr.pixels`) on D7, its count and order kept in its data directory
    (`/data/fractonica`), and maps the commands onto those requests.
  - The failsafe turns the chain off, as today.
- **D9. ESP32 boards** get `fr.pixels` through a new driver `pixels_ws2812` (RMT, `espressif/led_strip`, as
  `led_ws2812`), with an effect engine in `fr_core` (C++). The STM32's engine is Rust, so the two are not one code
  base: the effect list and its parameters are the contract (the capability's schema), and both engines are tested
  against the same vectors (a few frames of each effect at fixed times, in `schema/vectors`). Round 1 builds the
  UNO Q side; the ESP32 driver is round 2 (Q4).

## 3. Limits on the UNO Q

- **Bit-banged, the CPU holds the interrupts off** for 30 µs per LED: 3 LEDs 90 µs, 64 LEDs 1.9 ms, every frame (20 ms
  at 50 fps). Up to 64 the link (DMA) and the display are not disturbed (*inferred*; the matrix scan stretches a row).
  So: **`max_count` 64 on D7.**
- **More LEDs need DMA.** D7 (PB2) has no timer channel or SPI output that suits (only TIM8's CH4N and LPTIM1). A3
  (PA7) is SPI1's MOSI: WS2812 bits as SPI bytes with DMA, no interrupts held, hundreds of LEDs (RAM: 3 bytes per LED
  plus 9 for the SPI encoding). That means moving the ring's wire to A3 (Q2).
- RAM is not the limit (the STM32U585 has 786 KB).

## 4. Risks

- Interrupts held 1.9 ms at 64 LEDs and 50 fps: watch the link's counters and the matrix on the bench; drop to 30 fps
  or fewer LEDs if it shows.
- Power: a long strip on the 3.3 V rail browns the board out (the board rebooted once already while wiring the ring
  live). The brightness cap and the panel's note are the guard; the real fix is a 5 V supply.
- Two engines (Rust, C++) drifting apart: the shared vectors catch it.

## 5. Tasks (round 1)

1. devices: `schema/capabilities/pixels.cap.yaml` and `registry.yaml` (0x0015); `pnpm fr gen`; the protocol pins
   (`CATALOG_HASH`) in `packages/protocol/test`; `fr_caps` service `PixelsService` with a `hal::PixelOutput` (for
   qonu-node and later the ESP32 driver); the dashboard panel and its words in `state/cap-words.ts`; vectors.
2. hosts: link protocol v8 and firmware 0.6.0 (the effect engine, 50 fps); `qonu-link pixels ...` for the bench;
   `qonu-node`'s `ring` instance; README.
3. Push: devices gen check and tests; the lab hub and uriel restarted on the new devices (`make hub-push`,
   `node-push`), `mcu-flash`, `link-push`.

## 6. Bench test

1. `fr send uriel ring.configure '{"count":3}'`, then `ring.set '{"on":true,"color":2097152}'`: all three red.
2. Each effect from the dashboard panel, by eye; `wipe` ends with `ring.effect_done`.
3. `ring.pixels` from a small script at 20 fps for 10 s; the link counters stay at 0 errors.
4. Restart qonu-node: the count and colour order are kept.
5. Trip the failsafe (`qonu-link fault hang`): the ring goes dark.

## 7. The owner's answers (2026-11-27)

- **Q1.** A new capability, `fr.pixels`.
- **Q2.** Up to 64 LEDs for now: the ring stays on D7, bit-banged.
- **Q3.** The effects as listed. He has an 8 x 8 WS2812 matrix: a 2D layout (width, height, progressive or serpentine,
  the origin corner, kept with the count) and a 1-bit `bitmap` were added, and a `test` effect.
- **Q4.** Brightness adjustable, 64 by default. The ESP32 driver is the next round.
