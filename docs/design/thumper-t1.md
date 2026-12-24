# THUMPER-1: a resonance speaker on an 18650 (ESP32-C5 Mini, PCM5102A, HW-715B, a 4 Ω exciter)

> **Components stage, 2026-12-14.** The board manifest, the parts, the `pcm5102a` driver, the `c5m-thumper` profile
> and the wiring guide `thumper-c5` exist. The host suite passes and the profile builds for the C5. Not yet on the
> bench: nothing has been flashed or wired. The bench steps are in the guide; §7 lists what they should record.
> **Case stage, 2026-12-15:** the case is designed in SolidCraft and exported (§9, `hardware/enclosures/thumper/`),
> with its assembly steps as the guide's last section; not printed yet. Asked for: a new device, a resonance speaker
> called **thumper**, "with STL and schematics and assembly instructions baked into it, so I could easily pick this
> up", starting with the components. Decisions here are proposals the owner can overturn. Anything marked *inferred*
> was not read in a datasheet, in code or on the bench.
>
> Fixed by the owner (2026-12-14):
> - the name, **thumper**;
> - the **parts**, from their photos: a purple **PCM5102A** I2S DAC module (GY-PCM5102 style), an **MT3608** boost
>   module, an **HW-715B** amplifier board and a **4 Ω 25 W** resonance exciter (red and black leads);
> - the **power**: one ordinary **18650** Li-ion cell on a **TP4056** charging module;
> - the **MCU**: the **DIYMall ESP32-C5 Mini** (silkscreen "ESP32-C5_MINI_V1.0", www.diymalls.com);
> - the order of work: the components first, working; then the case.
> - the case (2026-12-15): **mountable**, "on the table for example", the cell in a **standard holder**, designed in
>   **SolidCraft**; screwed **under the tabletop** (chosen over an edge clamp); the HW-715B taken as **about 60 x 31 mm**
>   (the smaller of two readings of its photo).
>
> Read from the owner's photos and measurements (2026-12-14, later the same day): the DAC module's back (its pin
> names and four open jumpers H1L–H4L), the amplifier's back (**DC 12–24 V**, input R_IN_L, outputs +ROUT− and +LOUT−,
> the pots' names) and the exciter's size (50 mm across, 21.5 mm tall, an 11 mm thread). The amplifier's 12 V floor
> moved the boost from 10 V to **12 V** (D3).
>
> Nothing in this work flashes a board, opens a serial port or starts a hub without the owner's go-ahead. The owner
> flashes and pushes.

## 0. The parts

- **The board: DIYMall ESP32-C5 Mini** (part `esp32c5-mini-board`, board `diymall-esp32c5-mini`). The same board is
  sold as the NiceMCU ESP32-C5 Mini. Read from its published schematic and pinout (cnx-software, linked in the
  manifest):
  - an **ESP32-C5HF4**: 4 MB of in-package flash, **no PSRAM**, 2.4 and 5 GHz Wi-Fi 6;
  - USB-C to the chip's own USB Serial/JTAG (GPIO13/14); no USB-UART bridge;
  - **VUSB → a series diode → the 5V net → an ME6211 LDO → 3.3 V**. The 5V pin is on the board's side of that diode
    (it matters in D3);
  - a user LED from 3.3 V through 1 kΩ to **GPIO23** (lit when low), BOOT on **GPIO28** (10 kΩ pull-up), RST on EN;
  - two 9-pin rows. H1, pin 1 at the USB end: 5V, GND, 3V3, EN, IO4, IO3, IO2, IO1, IO0. H2: IO5, IO6, IO7, IO8, IO9,
    IO10, RXD (12), TXD (11), IO15.
- **The DAC: a PCM5102A module** (part `pcm5102a-module`). Read in TI's PCM5102A datasheet (SLAS859C):
  - In **3-wire mode** (SCK tied low) the chip makes its own system clock from BCK with its PLL. The PLL starts once
    SCK has stayed low for 16 LRCK periods.
  - Table 11 lists the rates the PLL accepts in that mode: **8 kHz not at all; 16 kHz only at 64 fs; 32, 44.1 and
    48 kHz at 32 or 64 fs; 22.05 kHz is not listed**. TI recommends 64 fs.
  - The control pins: FLT low = normal filter, DEMP low = de-emphasis off, **XSMT high = playing** (low mutes softly),
    FMT low = I2S. After 1,024 LRCK periods of zeros the chip mutes itself.
  - Line out: 2.1 V RMS full scale into 1–10 kΩ. Supplies: AVDD 3.0–3.46 V, DVDD and CPVDD 3.1–3.46 V. The module's
    own 3.3 V regulator feeds them from its VIN (*inferred* from the GY-PCM5102 layout).
  - The owner's module (silkscreen "V1328") has a 6-pin edge **SCK, BCK, DIN, LRCK, GND, VIN** and a 9-pin edge
    **LROUT, AGND, ROUT, AGND, A3V3, FMT, XSMT, DEMP, FLT**, plus the jack. FLT, DEMP, XSMT and FMT are also set by
    four solder jumpers on the back, **H1L, H2L, H3L, H4L**, three pads each (the middle one the pin, H on the left, L
    on the right), **all open as sold**. H1L = FLT, H2L = DEMP, H3L = XSMT, H4L = FMT is the sellers' usual table and
    the traces on the photo run that way (*inferred*); the guide's step `dac-pads` checks with a meter which side is
    GND before anything is bridged. Thumper bridges H1L, H2L and H4L to L and H3L to H, and leaves the four header pins
    unconnected.
- **The amplifier: HW-715B** (part `hw-715b-amp`): an NE5532 preamp with three pots, a class-D power stage under a
  green heatsink, a 3-pin input and two bridge-tied speaker outputs. Its back reads: power **+ −, "DC:12-24V"**;
  input **R_IN_L** (R nearest the power pads, L on the square pad, ground in the middle, *inferred*: the guide beeps it
  to power −); outputs **+ROUT−** and **+LOUT−**; pots **低音** (bass), **高音** (treble), **音量** (volume, the one
  with the knob). No datasheet for the board was found; its nearest relative, the HW-714, is a TPA3110D2 board. The
  power chip is still not seen: a **TPA3116D2** or **TPA3110D2** (*inferred*). The TPA3110D2 needs at least 8 V, the
  TPA3116D2 at least 4.5 V; the board's 12 V floor is likely its preamp's (*inferred*). Neither speaker terminal is
  ground.
- **The exciter** (part `exciter-4ohm-25w`): 4 Ω, 25 W rated, **50 mm across and 21.5 mm tall** (the owner's
  measure), with an **outside thread 11 mm tall, 11 turns** (about 1 mm pitch, about 1 mm deep by eye): something
  screws onto it to hold it, which the case can use (§9). It drives whatever surface its face presses on.
- **The boost: MT3608 module** (part `mt3608-module`): 2–24 V in, up to 28 V out, a **4 A switch current limit**,
  1.2 MHz. Its output is set with a multi-turn trimmer and is anywhere when bought.
- **The charger: a protected TP4056 module** (part `tp4056-protected`, already in the repo): TP4056 + DW01 + 8205A,
  pads IN, B+/B−, OUT+/OUT−, LEDs on CHRG and STDBY. The DW01's over-current cut on these modules sits near 3 A
  (*inferred* from the DW01A's 150 mV threshold over a dual 8205A's ~50 mΩ).
- **The cell:** one 18650 Li-ion (part `cell-18650`), 4.2 V full.
- **The switch:** a KCD1-style rocker (part `rocker-switch`) on the charger's OUT+.

## 1. Scope

In:
1. A **board manifest** for the C5 Mini (D2).
2. **Power and battery** on the cell (D3).
3. A **`pcm5102a` driver**: `hal::AudioSink` on the DAC at 64 fs (D4). `fr.audio_out` is unchanged: `fr audio tone`,
   `fr audio play` and the dashboard's audio panel work on thumper as on `mic-s3`.
4. The profile **`c5m-thumper`** (D5, D6).
5. The wiring guide **`thumper-c5`**: four diagrams, the order of work, a check for every step (D7).
6. **The case** (D8, added 2026-12-15): a printed body and lid screwed under a tabletop, its STL, STEP and
   parametric source in `hardware/enclosures/thumper/`, and its assembly as the guide's last section (§9).

Out, for now:
- A **power gate** for the amplifier (the boost's EN pin or a MOSFET) and **XSMT on a GPIO**, for silent standby and
  pop-free on/off (§8).
- Stereo: the amplifier's right channel stays free.
- Sleep: thumper stays on Wi-Fi while switched on.

## 2. The chain (D1)

**D1. An I2S DAC, an analog amplifier, one exciter.** The C5 sends 16-bit mono PCM over I2S to the PCM5102A. Its
line out goes into the HW-715B's input; the amplifier's **left channel** drives the exciter. The DAC plays the same
sample in both slots (i2s_amp sends mono as left = right), so either channel would do; left is the one the guide names.

Loudness has two controls: the software volume (`fr.audio_out`'s `volume`, applied to the samples) and the
amplifier's knob. The knob sets the ceiling: at full knob a full-scale sample clips the amplifier and draws the
most from the cell (D3). The guide sets the knob by ear on the first tone.

## 3. The board (D2)

**D2. A manifest of its own: `diymall-esp32c5-mini`.** Its chip is the same as the DOIT ESPC5-32's
(`doit-espc5-32`), but its pins, its LED and its rows are not. The two manifests list each other under
`detection.ambiguous_with`: esptool cannot tell them apart, so the profile named at provisioning decides.

- **Reserved:** USB on 13/14, UART0 on 11/12 (the ROM's boot log goes out on GPIO11), the flash on 16–22.
- **Strapping:** 2, 7, 25, 27, 28. None of them carries a load in this design.
- **Free on the rows:** 0, 1, 3, 4, 5, 6, 8, 9, 10, 15. GPIO0 and 1 are the XTAL_32K pads; the board has no 32 kHz
  crystal (*inferred* from its schematic), so they are ordinary GPIOs. ADC1: 1–6.
- **The LED** (`leds.status`, GPIO23, active low) and **BOOT** (`buttons.boot`, GPIO28) are the board's own, as on
  every other manifest.

## 4. Power and the battery (D3)

**D3. The cell feeds everything through one switch; the amplifier gets 12 V from the boost; the C5 takes the cell
through a Schottky.**

```
18650 ─ B+/B− ─ TP4056 ─ OUT+ ─ switch ─ SW+ ─┬─ MT3608 (12.0 V) ─ 1000 µF 25 V ─ HW-715B power
                          OUT− (ground star)   ├─ 1N5819 ─▶ C5 5V pin ─ ME6211 ─ 3.3 V;  C5 5V pin ─ PCM5102A VIN
                                               └─ 1 MΩ ─ GPIO4 ─ 1 MΩ ∥ 100 nF ─ GND
```

- **Why a diode into the 5V pin.** The 5V pin is on the board's side of its USB diode. Wired straight to the cell,
  plugging the C5's USB in would charge the cell through that pin, past the TP4056, at whatever current the cell
  takes. The 1N5819 stops that: with USB in, the board runs from USB and the cell sees only the diode's leakage.
  The cell cannot go to the 3V3 pin instead: a full cell is 4.2 V and the C5's limit is 3.6 V.
- **The floor that diode sets.** Cell → 1N5819 (0.2–0.4 V) → ME6211 dropout (about 0.1 V at the C5's current,
  *inferred*) → 3.3 V: below a cell of about **3.4 V** the 3.3 V rail sags. The profile's thresholds sit above that:
  `low_mv` 3,600, `critical_mv` 3,450, `floor_mv` 3,350 (the chemistry's defaults are 3,500/3,300/3,000). A Li-ion
  cell has most of its charge above 3.5 V, so little is lost.
- **12 V for the amplifier.** The board's floor, printed beside its power pads (the first proposal, 10 V, was made
  before the owner's photo of its back). It works with either chip and gives the NE5532 room to swing. A board rated
  to 24 V has capacitors of 25 V or more (*inferred*), but a boost left near 28 V is above them all: the guide sets
  12 V with nothing connected. The 1000 µF on the boost's output is rated **25 V** for the same reason.
- **The current it can draw.** Bridge-tied on 12 V into 4 Ω the amplifier clips at about 16 W: through a boost at
  85–90 % (*inferred*) that would be **about 5 A from the cell at 3.7 V**, which neither the DW01 (its cut near 3 A)
  nor the MT3608 (4 A through its switch) passes. Near 3 A from the cell the boost gives about **9–10 W**, so that is
  thumper's real ceiling, whatever the knob says. Music averages far less than its peaks (10–20 dB of crest factor):
  about 1 W average takes 0.3 A. So a sustained loud bass note at a high knob trips the protection: thumper goes
  dark and comes back with the switch. The guide says so; the 音量 knob is the remedy. A cell with no protection is
  not an answer.
- **The idle current** (*inferred*, to be measured, §7): the C5 on Wi-Fi 80–100 mA, the DAC about 20 mA, the
  amplifier at idle 20–40 mA at 12 V (75–150 mA from the cell): about **0.2–0.25 A**, so **10–15 hours** switched
  on and silent on a 2,500–3,000 mAh cell.
- **Charging while it plays.** The TP4056's charge current and the load share the cell's node: while thumper plays,
  the charger sees part of its current go to the load, so it may never reach "charged", and its LEDs say what the
  charger sees, not what the cell holds. Charge it switched off for an honest "charged".
- **One ground star at OUT−.** The C5, the DAC, the boost's input and the divider each get their own wire to OUT−.
  Never B−: below it is the protection MOSFET, which cuts the load only if the load returns through it.
- **The cell is sensed after the switch** (`tp4056`'s `sense` on GPIO4: 1 MΩ / 1 MΩ, 100 nF across the lower one).
  With the switch off and the C5 on USB, GPIO4 reads only the diode's leakage; the guide says to ignore it.
- **No charger status** (changed 2026-12-15): the owner's TP4056 module brings out no CHRG or STDBY pad, so the
  `battery` instance binds only `sense`, reports no charger state, and GPIO1 and GPIO0 stay free. A module with the
  pads can have them back through 10 kΩ each (design power-p1), as `chrg` and `stdby` in the bind.

## 5. The DAC driver (D4)

**D4. `pcm5102a`: `hal::AudioSink` on i2s_amp's `I2sAmp`, with 64 fs slots and only the rates the DAC locks to.**

- **i2s_amp gains one config field, `slot_bits`** (`b16`, the default and what a MAX98357A gets today; `b32`): with
  b32 a simplex channel uses 32-bit slots and a 32-BCLK-wide WS, so BCLK runs at 64 × the rate, the 16-bit sample MSB
  first in each slot. A duplex channel already used 32-bit slots; nothing changes for it, and the MAX98357A builds
  keep their 32 fs.
- **The wrapper owns the rate table.** `Pcm5102a::start(hz)` refuses 8,000 and 22,050 Hz (and anything above
  48 kHz) with `INVALID_ARGS` before the channel is touched; 16, 32, 44.1 and 48 kHz start it. At 32 fs, or at
  8/22.05 kHz, the PLL never locks and the DAC is silent with no error anywhere: refusing is the honest answer.
  `max_sample_hz` 48,000 and `bits` 16 are its traits.
- **XSMT is an optional bind.** Bound, the driver raises it after the channel starts and lowers it before it stops
  (a soft mute instead of a click). Thumper straps XSMT high on the module for now (no bind); wiring it is part of
  §8's pop-free work.
- **A wrapper, not more i2s_amp config.** The rates are a property of the part; a profile naming `pcm5102a` cannot
  forget `slot_bits` or reach a rate the DAC does not play. The driver.yaml `uses: [i2s_amp]` and adds no I2S code.
- **Tested on the Mac.** `audio_drivers_sim_test.cpp` (`pcm5102a_64fs_slots_pll_rates_and_xsmt`) runs it on the I2S
  shim: 32-bit slots and WS, 16-bit data, both slots; 8k and 22.05k refused without enabling the channel or XSMT;
  96k refused; 16/32/44.1/48k start at the right clock and raise XSMT; stop lowers it and disables the channel; a
  second instance with no XSMT on port 1.
- **A fix on the way: i2s_amp had never been built for the C5.** Its `gpio_config_t` was a designated initializer
  that left out `hys_ctrl_mode`, a field the C5's IDF has; `-Werror=missing-field-initializers` stopped the build.
  It now zero-initialises and assigns fields, as the other drivers do. Nothing changes on the S3.

## 6. The profile and the pins (D5, D6)

**D5. 32 kHz, volume 50.** Without PSRAM the play ring is the internal 16 KB: 0.25 s at 32 kHz, 0.17 s at 48 kHz.
An exciter on a panel rolls off well below 16 kHz (*inferred*; it depends on the panel), so 32 kHz loses nothing it
can play and gives Wi-Fi more slack. The hub resamples a played file to the instance's `sample_hz`. `memory: small`,
as `c5d-csi` (one 384 KB SRAM for code, data and Wi-Fi).

**D6. The pins.** GPIO10, 9 and 8 sit in a row in the same order as the module's BCK, DIN and LCK, so the DAC lies
beside the C5's H2 row and the three I2S wires run straight. GPIO4 (ADC1) senses the cell. Left free for later: 0, 1,
3, 5, 6 (ADC1) and 15 (0 and 1 read CHRG and STDBY on a module that has the pads, §4).

| Instance | Capability | Driver | Pins | Slot |
| --- | --- | --- | --- | --- |
| `boot` | `fr.button` | `button_gpio` | GPIO28 (board) | 1 |
| `status` | `fr.led` | `led_gpio` | GPIO23 (board) | 2 |
| `spk` | `fr.audio_out` | `pcm5102a` | BCK 10, DIN 9, LCK 8 | 3 |
| `battery` | `fr.battery` | `tp4056` | sense 4 | 4 |

Built for the C5 (IDF v6.1, 2026-12-14): `fr_node.bin` 0x16fe20 bytes, 23 % of the app partition free.

## 7. The wiring guide (D7)

**D7. `hardware/wiring/thumper-c5`: the order of work is the order of risk.** The guide shows in the dashboard's
WIRING tab and with `fr wiring show thumper-c5`; `fr wiring done thumper-c5 <step>` ticks steps off. Its sections:

1. **Before wiring:** the cell's voltage, the exciter's resistance, the DAC's back jumpers (checked with a meter, then
   bridged), SCK to GND, the amplifier's labels and chip.
2. **Cell, charger and switch:** SW+ live and switched, the charger's LEDs.
3. **The boost at 12 V:** set with nothing on its output, then the 1000 µF.
4. **The C5 on the cell:** the 1N5819, USB blocked from the cell, provisioning (the owner).
5. **The DAC:** power, the three I2S wires, a tone in headphones before any amplifier.
6. **The amplifier and the exciter:** power with 音量 down, LROUT/AGND/ROUT twisted to L/IN/R, the exciter on
   +LOUT−, the first tone at volume 30.
7. **Cell sense:** the divider on GPIO4.
8. **Into the case** (§9): measure, print, inserts, the parts laid in, the rocker, the exciter on its foam, the lid,
   then under the table.

The diagrams: `map.svg` (the C5 with USB at the bottom, the DAC beside its right row, the taps), `power.svg` (cell
to amplifier, the diode, the divider, the ground star), `audio.svg` (DAC to amplifier to exciter) and `case.svg`
(the case from above with every part in its place, and a section through the exciter under a table).

### What the bench round should record

- The boost's output with the amplifier at idle, and at a loud tone: does it hold 12 V?
- The cell current at idle (switched on, silent) and at a loud tone; whether the protection trips, at what knob.
- Whether the jumpers' H and L sides were where the guide says (the meter check in `dac-pads`).
- Hum or whine that follows Wi-Fi traffic, and whether twisting or shortening the line-out wires cured it.
- The amplifier's and the boost's temperature after ten minutes of music.
- `battery.mv` against a meter, before and after `battery.calibrate`.

## 8. Open questions for the owner

1. ~~A photo of the DAC module's back~~: answered (§0); the guide names the jumpers.
2. **The chip under the HW-715B's heatsink** (TPA3116D2 or TPA3110D2). The input's order is answered (R_IN_L, §0).
   Nothing waits on the chip at 12 V.
3. ~~The exciter's size~~: answered (§0). The case no longer needs the thread (§9: the exciter floats in a 52 mm
   pocket); only its widest diameter matters, thread crest included: over 50 mm, raise `ex_d`.
4. **The amplifier's pop** at power-up and power-down: worth a power gate on the boost's EN (or a P-MOSFET on SW+ to
   the boost) and XSMT on a free GPIO, both driven by the C5? That would also give a silent standby with Wi-Fi up.
   Proposed as the step after the bench round.

## 9. The case (D8)

Designed 2026-12-15 in SolidCraft (the app, 0.65). It is parametric: every size and position below is a named
parameter of `hardware/enclosures/thumper/thumper.solidcraft.json`. The files, all in `hardware/enclosures/thumper/`:

| File | What |
|---|---|
| `thumper-case.stl` | the body, lying on its mounting face, as printed |
| `thumper-lid.stl` | the lid, turned onto its outer face, as printed |
| `thumper.step` | the body and the lid where they sit closed, for other CAD |
| `thumper.solidcraft.json` | the source: parameters and the 84-feature timeline (open it in SolidCraft) |
| `thumper-inside.png`, `thumper-table-side.png` | renders |
| `README.md` | the short version of this section |

The assembly is the guide's last section, "Into the case", with the drawing `case.svg`.

**How it mounts (D8).** The case hangs under a tabletop on four wood screws through two ears. The exciter's face must
press on the wood while its body stays free. The magnet is the exciter's reaction mass: a case that held the body while
screwed to the same table would push back on the wood with part of the force the coil makes. So:
- the exciter sits in a round pocket through the mounting plate: 52 mm across, so 1 mm of air around its 50 mm body,
  with a 10 mm sleeve that keeps wires off it;
- its face stands 1.5 mm proud of the plate;
- a 6 mm foam disc sits between its back and a seat on the lid.

Screwing the case flat to the wood pushes the exciter 1.5 mm in and squeezes the foam to 4.5 mm: that is the preload.
The exciter's own adhesive ring can stay on (it then sticks to the wood as well) or come off. This replaces the ring on
the thread that an earlier draft of this section proposed: a ring clamped to the case is exactly the coupling to avoid.

**Layout.** Inside it is 140 x 96 mm, and 26 mm from the floor to the lid; walls 2.4 mm, the plate 3 mm. The front wall
is at −Y, and the drawing `case.svg` shows it from above.
- Front row, left to right:
  - the HW-715B, its pots through three slots in the front wall; the slots are open at the rim, so the board drops in
    with its shafts;
  - the KCD1 rocker, in a 13.2 x 19.4 mm cutout, the wall thinned to 1.6 mm around it for its clips;
  - the TP4056 and the C5 Mini, their USB-C at two 12 x 7 mm openings.
- Behind: the exciter at the back-left, the cell holder along the back wall at the right, and the PCM5102A and the
  MT3608 between them and the front row.
- Each board sits in a fence 3 mm above its seat, on four corner posts: 4 mm under the amplifier, 2 mm under the small
  boards, so solder tails underneath touch nothing. The holder sits on the floor.
- The lid is 3 mm thick. It has:
  - a 1.6 mm lip inside the walls, cut back around the bosses;
  - the 40 mm foam seat;
  - nine vent slots over the amplifier;
  - five M3 countersunk screws into heat-set inserts in five bosses. Four corners would not do: the back-right corner
    is the holder's, so two bosses sit mid-wall.
- Outside it is 172.8 x 100.8 mm with the ears, and 32 mm tall closed. Under the table it hangs lid down, so seen from
  the front left and right swap: the knob is on the right.

**Checked in the model:**
- each stage's volume matched the value worked out by hand (body 89,069.6 mm³, lid 47,962.1 mm³);
- the positions of the holes, bosses and slots, read back from their cylinders;
- an interference check finds no overlap between the body, the lid and stand-ins for every part: the exciter, the
  foam, the holder, the boards, the amplifier's parts (13.4 mm over its board), its pot shafts and the rocker;
- the design rebuilds without errors with other sizes (a 62 x 33 mm amplifier, 30 mm inside, another pot spacing);
- both STLs are closed meshes.

**Not checked:** a print, and the real parts in it.

**Inferred, to measure before printing** (the guide's step `measure`):
- the HW-715B:
  - 60 x 31 mm is the smaller reading of the photo;
  - its pots' spacing (15 mm) and the first one's offset (15 mm from the board's left edge, pots toward you) come
    from the drawing;
  - the slots are 8 mm wide, round-bottomed and open toward the lid: any shaft whose centre is 4 mm or more over
    the board's top fits (the stand-in's is 6.5 mm), but the spacing only within ±1 mm;
  - its parts may stand 20 mm over the board in the middle, 17 mm along its edges (the lid's lip);
- the PCM5102A at 32 x 18 mm and the holder at 78 x 22 mm are typical sizes, not measured;
- the TP4056 module at 26 x 17.5 mm, with its USB-C centred on the short edge; the C5's USB-C is taken as centred too;
- the KCD1 cutout: the part file's 13 x 19 mm.

**Parameters.** Change them in SolidCraft's Parameters panel; the derived ones follow.

| Group | Names |
|---|---|
| Box | `Lin`, `Din` (inside), `Hin` (floor to lid), `w` (wall), `t` (plate), `tl` (lid), `rc` (corner), `ear`, `ear_t` |
| Exciter | `ex_d`, `ex_h`, `ex_clr` (air around it), `sl_w`, `sl_h` (sleeve), `ex_gap`, `proud`, `foam`, `seat_d` |
| Screws | `bs_d`, `bs_in`, `b4_x`, `b5_y` (bosses), `ins_d`, `ins_depth` (inserts), `sc_d`, `sc_cs`, `sc_in` (wood screws) |
| Amplifier | `amp_l`, `amp_w`, `amp_x0`, `amp_lift`, `pot1`, `pot_pitch`, `pot_z`, `pot_slot` |
| Front | `rk_x`, `rk_z`, `rk_w`, `rk_h`, `rk_panel` (rocker); `usb_w`, `usb_h`, `usb_z` |
| Small boards | `tp_*`, `c5_*`, `dac_*`, `mt_*` (`_l`, `_w`, `_x0`, and `_y0` for the DAC and the boost), `s_clr`, `sb_lift`, `pcb`, `fw`, `fh`, `post`, `post_s` |
| Holder | `bat_l`, `bat_w`, `bat_fh`, `b_clr` |
| Lid | `lip_clr`, `lip_w`, `lip_h`, `vent_n`, `vent_p`, `vent_w`, `vent_l` |

To change a size:
1. Open the JSON in SolidCraft and change the parameter.
2. Check that nothing collides: the bodies named `Ref …` are the parts' stand-ins (Inspect → Interference).
3. Export the body `Case` and the body `Lid Print` (the lid turned over for printing) as STL into this folder, and
   `Case` with `Lid` as STEP.
