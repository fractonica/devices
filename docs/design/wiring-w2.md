# WIRING-2: which GPIO each instrument of a device uses

**As built** (2026-12-03; built and tested with simulated devices, not yet on a hub or board):
- codegen `board.ts`: each instance of `fr_manifest.json` carries `pins` (and `bind` when it names one) (D1).
- protocol `ops/wiring.ts`: `device_pins` (`DEVICE_PINS_OPS`, at the end of the registry; 139 ops, `REGISTRY_HASH`
  `699ed87a3209`, inputs hash `1ab334be6ddf`); `types.ts` `ManifestPinSchema` (D2).
- hub `wiring/pins.ts`, `artifacts.ts` `manifestByFwPrefix`; CLI `render-wiring.ts` (`fr devices pins <device>`).
- dashboard: the device page's **WIRING** tab (`pages/device/page-wiring.tsx`), the pins on each instrument row of the
  Overview and under each instrument page's caption (`pages/device/pins.tsx`), the logic in `state/pins.ts` (D3).
- Tests: codegen `board.test.ts` (WIRING-2 block), protocol `protocol-wiring-w2.test.ts`, hub `device-pins.test.ts`,
  CLI `render-wiring-w2.test.ts`, dashboard `pins-state.test.ts`.

Asked for: "lets add "wiring" tab for device page, it should show the pins used in current firmware, or simply inside
instruments. It should be very apparent which GPIO each instrument uses."

## D1. The build records its pins

The pins come from what the firmware was built with, not from a second copy. `fr gen firmware` already resolves every
instance's driver config (`ResolvedInstance.driverConfig`), where each field has a type; `buildManifest` now writes, per
instance in `fr_manifest.json` `caps`:
- `pins: [{gpio, role, of?, held?, shared?}]`, in the driver's field order: each `gpio` field with a value ≥ 0 (a
  `-1`, "none", is left out), and each bit of a `gpio_mask` field with `held: true` (pins only driven to a level, like
  a camera's PWDN pair).
  - `role` is the driver field's name (`gpio`, `ain1`, `sda`, `d0`).
  - `of: 'store'` marks the pins of the instance's store driver (the camera's SD card).
  - `shared: true` marks a field the driver declares `shared_bus` (an SPI clock several parts sit on).
- `bind` when the instance names one (`gpio.13`, `leds.red`, `cameras.main`).

An instance with no pins (a radio, a face) has `pins: []`, so "the build recorded its pins" is "every instance has a
`pins` array". The ingest copies `caps` as before, so the artifact manifest carries them too.

## D2. `device_pins {device}`

A query (`target: device`, tier read; CLI `fr devices pins <device>`): where the pins come from, and what sits where.
- **From the build** (`source: build`): the firmware the device runs is found as `capability_list` finds it (the
  router's `fw_id` prefix, else the registry's, else the last one heard), and its artifact manifest gives the pins when
  it recorded them.
- **Else from the profile** (`source: profile`): the device's profile in the hub's checkout, generated as
  `fr gen firmware` would without writing anything (cached 15 s), with a `note` that says so: "built before builds
  recorded their pins" when the hub has the build, "no build of the firmware it runs" when it does not. `drift` names
  the instances whose name, port, capability or driver differ between what the device runs and the profile now. A bind
  changed alone cannot be seen.
- **Else none** (`source: none`): a device without a profile, or whose profile the checkout lacks (a Linux node).
- The board file gives `headers` (its rows, pin 1 first), `headers_confidence`, `board_name` and `free` (its free
  pins no instance uses). `board_pins` are the pins the board itself takes: the test pin and the battery sense.

`@fractonica/codegen` is imported on first use, never at startup (hub-c2-build's rule).

## D3. The dashboard

- **WIRING** is the device page's second tab (`/devices/$id/wiring`). It opens with where the pins come from (a bead,
  the board's name, the hub's note and the drift), then two columns from 1000 px (one below):
  - **Instruments**: each instrument with its capability, the board entry it is bound to, and its pins (more than two
    stand in a column, more than six in two); a row leads to the instrument's page.
  - **By GPIO**: every GPIO in use with who uses it (`motor ain1`, `test pin`, a shared bus line with every user), and
    the free pins.
  - **On the board**: each header row as on the board, pin 1 first; a position in use is lit with who sits on it, a
    free one says so; the GPIOs no header reaches are listed under it, and an M or L confidence says to check the
    board before soldering.
  - **Wiring guides** about the device or its profile, leading to the bench app.
- **The Overview's instrument rows** say `light · GPIO 33` (past five GPIOs, `18 GPIOs`).
- **An instrument's page** says `WIRED TO GPIO 6 ain1 · GPIO 5 ain2 …` under its caption, `from its profile` when
  the pins were read there, and leads to the Wiring tab.
- A hub from before WIRING-2 has no `device_pins`: the tab says to restart it, and the rows show no pins.

## Rollout

`fr hub restart` for the op, a dashboard build for the tab. A device shows pins from its own build after its next
`fr build` and OTA; until then they come from its profile, with the note.
