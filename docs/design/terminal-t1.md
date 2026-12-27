# TERMINAL-1: a desk terminal round an iPhone 7, with a keyboard of scalar glyphs

> **2026-12-24.** The case, the 33 keycaps and the print plates are designed and checked in the model
> (`hardware/enclosures/terminal/`); the keyboard's firmware (`fr.keys`, profile `c6m-terminal`) is built and tested on
> the host, and the wiring guide is written (`hardware/wiring/terminal-c6/`). **Nothing is printed, wired or flashed.**
> Decisions here are proposals the owner can overturn. *Assumed* marks a size nobody has measured.
>
> Fixed by the owner (2026-12-24):
> - a spare **iPhone 7** is the screen; loose **Drinkey Blue** switches, no caps, are the keys;
> - guides for the speaker and the microphone, holes for the camera and the home button, special levers for the volume
>   and power buttons;
> - under the screen **25 scalar glyphs in a 5 x 5 matrix**, on keys wide enough that five fit under the screen;
> - over them a row of **8 smaller square keys**, the one-stroke glyph with its derivative (8 values);
> - "sleek alien feel", in the project's style, with its imagery;
> - the phone is **always plugged in**, "with nice cable management";
> - the printer is a **Bambu Lab A1 mini** (180 x 180 x 180 mm);
> - then, the same day: **PCF8574T** expanders to save GPIO lines; **8 WS2812B** on round 11 mm boards with 4 mm LEDs at
>   the top key strip; a **housing for a 1.28 inch round GC9A01**.

## 1. The shape

**D1. The phone lies in landscape, home button on the right.** Five keys of 27.2 mm and eight of 17 mm both make
136 mm, the phone's length within 2 mm. The volume buttons then face the keys and the power button faces up.

**D2. The right end is a dial.** The pod's end is a half circle about the home button. Round it runs the clock's arc
ring, 13 half cycles with a bead at every whole one. The sound slots are arcs about the same centre; across the plug
they go on as engraving, so each reads as one line. The vents on the back are the same rings carried further. The deck's
front edge carries the plain wave, 25 half cycles, one for each two-stroke glyph.

**D3. The glyphs are the SPEC's quinary glyphs** (§4, §9.3), drawn by `source/glyphs.py`. The 5 x 5 follows the web
GLYPHS chart: value = top + 5 x bottom, −12 at the top left, 12 at the bottom right. The top row is the one-stroke
cycle: 0, 1, 2, 1•, 0•, −1•, −2, −1.

**D4. Two slopes.** The deck leans 6° to the hand and the screen stands at 56° to the table.

## 2. The parts

| Part | mm | What |
|---|---|---|
| `face` | 176.3 x 81.7 x 12.8 | the front: window, eye, home hole, grilles, lever notches |
| `back` | 176.3 x 81.7 x 12.8 | the phone's bed, the cable's turn, the sound ramps, the camera eye, the vents |
| `neck` | 84 x 32 x 41 | holds the pod, and hides the cable |
| `deck` | 150.3 x 170 x 17 | the upper shell |
| `plate` | 144.9 x 116.8 x 11.5 | 33 switch openings, ribs, twelve pillars down to the tray |
| `tray` | 150.3 x 170 x 21 | the floor, bevelled to float: bobbin, clamp saddle, board cradle |
| `moon-back`, `moon-face` | 54 across | the round display's housing and its arm (D12) |
| 8 `bead` | 9 across | the lights' windows, printed white (D11) |
| `foot`, `clamp`, 3 levers, 33 caps | | |

**D5. The caps use the proved socket unchanged** (the owner's switch spec): 5.60 x 4.10 post, 1.20 slots, 3.85 deep,
long side left to right. The plate's openings are the proved 13.80 in 1.50. No second clearance is added.

**D6. The face hooks on.** Its lower edge has three hooks and only its other edges have screws, because no driver
reaches the lower edge past the neck. Four screws from behind free the phone; the base stays closed.

**D7. The levers are one shape.** Pressing the front swings a pad behind the pivot into the phone's own button, and only
that. The marks are the glyph's arcs: bulge up is louder, bulge down is quieter, a ring is power. The ring switch has a
relief but no lever: set it before closing.

## 3. The cable (D8)

The Lightning plug goes in straight. The cable turns down inside the dial's rim, follows it, sinks behind the phone and
leaves through the back into the neck. In the deck's rear bay the slack winds round a bobbin; the roof is 1.5 mm over it,
so a loop cannot climb off. A clamp grips it beside the keyboard's own USB-C cable, and both leave through one opening in
the middle of the back. A pull stops at the clamp, not at the phone.

One pass takes 307 mm of cable; each further turn takes about 100 mm. The corridor accepts a plug housing up to
16 x 12 x 6.8 mm.

**Always plugged in** means warm and full. There is 5 mm of air behind the phone, open to the vents, and four small foam
pads hold it. Look at the phone now and then: a swelling battery lifts the screen. PLA softens near 55 °C, so keep the
terminal out of the sun or print the pod in PETG.

## 4. The electronics

An ESP32-C6 Super Mini in the tray, eight of its pins:

| Pins | What |
|---|---|
| GPIO20, 19, 18 | SDA, SCL, INT: the two expanders |
| GPIO14 | the eight lights |
| GPIO0, 1, 2, 3 | SCL, SDA, DC, CS of the round display |

GPIO6 and 7 stay free. The phone and the board share no wire: two cables, one sleeve, a charger with two ports. Keys
travel over Wi-Fi through the hub. Bluetooth could come later on the same wiring.

**D9. Two PCF8574T, not one.** Thirty-three keys need 7 rows and 5 columns, twelve lines, and one chip has eight. The
first, at 0x20, drives the rows; the second, at 0x21, reads the columns, so that its INT alone says a key went down. At
rest every row is low and the board does nothing until INT falls. While a key is down the matrix is scanned about every
8 ms: the chip is specified for 100 kHz, which makes one scan about 3 ms. Every key has its own 1N4148, so any number may
be held. A row low plus a diode leaves about 0.6 V at a column (*calculated*), under the 0.99 V the chip still reads as
low at 3.3 V. The expanders are stuck under the deck beside the matrix, so its twelve wires never cross to the tray.

**D10. A keyboard is one instrument, `fr.keys`** (0x0017): `down` and `up` with a key's number. Thirty-three `fr.button`
would take 33 ports and a gesture engine each. Keys 0 to 24 are the wide ones in reading order, the glyph's value plus
12; 25 to 32 are the top row from the left. What a key means belongs to whoever listens.

**D11. A light behind each top key.** *"On top of every top key strip"* is read as: one LED for each of the eight keys, in
the deck between the keys and the phone. Each round board lies in a pocket from below, its LED under a white bead flush
with the deck. Their 5 V comes through a 1N4007, about 4.3 V, which makes the board's 3.3 V a valid high for them
(0.7 x 4.3 = 3.0 V). Brightness is capped at 96 of 255: eight whites then stay under about 200 mA.

**D12. The round display is a moon.** Its place was not given. It stands off the dial's upper right on an arm that shares
two of the pod's screws, so the phone's face still comes off without it. Round its edge runs a wave of 13 half cycles. The
display's six wires go through the arm, a slot in the pod's back, behind the phone and down the neck. At about 35 cm they
are long for SPI, so the profile runs it at 20 MHz, half the driver's usual speed. Without the moon nothing else changes:
leave the arm off and use two shorter screws.

## 5. Checked

The case, in the model. `source/all.sh` rebuilds everything and runs all of this in about three minutes.

| Check | Result |
|---|---|
| Every body is a closed solid, 98 of them | pass |
| Socket cross-sections at 7 depths, against the owner's own test print | equal within 0.05 mm² |
| 33 openings, 13.80 square, plate 1.50 | exact |
| No overlap between parts, phone, plug, switches, lights, expanders, display (stand-ins) and board | pass |
| Cap to cap; pressed cap to deck | 1.20 mm; 1.20 mm |
| Levers: button flush at 7°, nothing else touched | pass |
| Face goes on 1 mm high, slides, hooks; a 6 mm driver reaches all four screws | pass |
| Moon to the pod | 1.5 mm all round, its arm flat on the back |
| Tightest cable bend (3.2 mm jacket) | 8.0 mm Lightning, 14 mm USB-C |
| Cable clearance; the clamp bites | 0.4 mm in the pod; 0.2 mm bite |
| Screws: thread in each insert | 3.0 to 5.5 mm |
| Overhangs over 46° | only short bridges, the longest 16 mm |
| Standing (about 700 g) | tips back at 3.1 N on the top of the screen, sideways at 7.5 N on the moon's edge; the foot slides at about 4 N |
| Trial slices, A1 mini 0.4, no supports | 13 plate files, no warning; one set 13 h 15, 360 g |

The checks found faults that are now fixed: switch flanges in the round corners of the key well, no room for the phone's
buttons in the pocket, lever feet that hit the phone's side, three screws no driver could reach, sound ramps in the way of
the closing face, and a paper-thin edge where the moon's arm met its cup. One wire is left to the hand: the top row's
second row wire (P6) would touch two screw heads if laid straight, so it is insulated and passes beside them.

The firmware, on the host and by the compiler. The matrix scan and the service run against a simulated matrix (every key,
held chords, bounce, a chip that vanishes). The profile builds for the ESP32-C6 without a warning and leaves 6 % of its
flash slot free.

**Not checked:** a print; the real phone, switches and cable in it; how it sounds; how the levers feel; heat; the
expanders, the lights and the display on real wires.

## 6. Assumed: check with the gauge

Only the phone's outside (138.3 x 67.1 x 7.1 mm) and the switch's two fits are known. These are not, and each is one line
in `source/params.py`:

| Name | Value | What the case allows |
|---|---|---|
| `VOL_UP`, `VOL_DN`, `POWER` | 34, 46, 34 mm from the top end | about 2 mm either way |
| `HOME_IN` | 8.9 mm from the bottom end | hole 12.5 mm |
| `CAM_IN` | 8.3 mm from the top end | an eye 9 x 30 mm |
| `RCAM_IN` | 11.5 mm from the top end | an eye 21 x 33 mm |
| `RING` | 22 mm from the top end | 11 mm of relief |
| `STEM_H`, `STROKE` | 10.2, 4.0 mm | 0.2 mm under a resting cap |
| `PIN_DROP` | 8.3 mm | 11.5 mm to the floor |
| `LED_H` | 3.0 mm, board and LED | the pocket is open below |
| `LCD_W`, `LCD_L`, `LCD_T` | 38, 45.5, 4.5 mm (a maker's drawing) | about 0.5 mm; 1 mm of foam behind |
| `LCD_TAB` | 24 mm, the display's connector tab | about 1 mm |
| `EXPANDERS` | 35 x 26 and 36 x 27 mm, 8.5 tall | that is all the room there is |

## 7. What it still needs

1. **Landscape.** Both iOS apps are portrait-only on an iPhone (`ios/project.yml`).
2. **Something that listens.** The keys reach the hub as events. No app turns them into glyphs yet, nothing draws on the
   moon and nothing decides what the eight lights show.
3. A print, the wiring, and the first press of a real key.
