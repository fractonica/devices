# TERMINAL-1

A desk terminal round an iPhone 7 that stays plugged in: the phone in landscape as the screen, 25 wide keys with the
two-stroke glyphs (−12 to 12) in a 5 x 5 chart under it, and a top row of 8 square keys with the one-stroke glyphs. A
light stands behind each of the eight, and a round display sits on the dial like a moon.
The decisions, the assumptions and the checks are in `docs/design/terminal-t1.md`; the wiring, step by step, in
`hardware/wiring/terminal-c6/` (`fr wiring show terminal-c6`); the firmware is the profile `c6m-terminal`.

![The terminal](terminal.jpg)

**Not printed or wired yet.** The key socket and the switch opening are the owner's proved fits. The phone's buttons, cameras
and home button, the switch's height and travel, and the lights' and the display's boards are assumed: print `00-gauge`
first.

| File | What |
|---|---|
| `print/plates/*.3mf` | Bambu Studio projects for an A1 mini (0.4 nozzle, PLA), parts in place |
| `print/*.stl` | the parts one by one, each lying as it prints |
| `terminal.step`, `terminal.sc` | everything where it sits, for other CAD and for SolidCraft |
| `source/` | the generator: every size is in `source/params.py` |

## Print

No supports, no brim. Glyph faces go down on the bed. Times and weights are Bambu Studio's, with its stock profiles.

| Plate | Layer | Time | Filament |
|---|---|---|---|
| `00-gauge` | 0.20 | 0 h 43 | 14 g |
| `01-caps-…` | 0.15 | 2 h 06 | 37 g |
| `02-switch-plate-neck` | 0.20 | 2 h 15 | 56 g |
| `03-deck-…` | 0.20 | 2 h 00 | 65 g |
| `04-tray` | 0.20 | 1 h 50 | 72 g |
| `05-face-…` | 0.20 | 1 h 16 | 33 g |
| `06-back-foot-levers` | 0.20 | 1 h 54 | 55 g |
| `07-moon-…` | 0.20 | 1 h 01 | 25 g |
| `08-light-beads-white` | 0.20 | 0 h 10 | 1 g |

- **With an AMS lite:** the `two-colour` plates. Filament 1 is the body, filament 2 the glyphs and the waves.
- **Without one:** the `engraved` plates leave the glyphs 0.6 mm deep. In the slicer, add a filament change to the light
  colour at 0.6 mm and back to the dark one at 1.05 mm (caps) or 1.0 mm (deck, face). The grooves then show the light
  colour, and each part gets a thin line of it round its edge.
- **The beads** are the lights' windows: print them in white. Eight are needed, ten are on the plate.
- **The caps:** the filament and settings of the proved test caps.
- The face is 176.25 mm wide on a 180 mm bed: centred it has 1.9 mm a side, so leave the brim off.

## The gauge, first

Five small pieces, cut from the real parts:
1. **The phone tray.** Lay the phone in, screen down. It should drop in with a little air. Look from the front: the screen
   fills the window, the home button sits in the middle of its hole, the earpiece and the front camera show in the long
   eye. The notches in the rims should face the volume and power buttons.
2. **The deck corner and the plate corner.** Press a switch into the plate, screw the plate under the corner, put the cap
   on. At rest the cap's underside should stand 0.2 mm over the deck; pressed, its top should end 1.1 mm under it.
3. **The light corner.** Drop a white bead in, flange up, and one of the round boards on it, LED down. It should lie flat
   and lift out again. Its pocket is 11.5 mm for an 11 mm board.
4. Measure the round display's module: 38 mm across, 45.5 long with its tab, the tab under 24 wide, 4.5 thick. And the
   two expander modules: at most 35 x 26 and 36 x 27 mm, and 8.5 tall.
5. Measure how far the switch's pins reach below the plate's top: 8.3 mm is assumed, and 11.5 mm is the floor.

If something is off, change its number in `source/params.py` (the lines marked ASSUMED) and run `source/all.sh`.

## Hardware

| Count | What | Where |
|---|---|---|
| 28 | M3 heat-set inserts, 4.0 mm hole, up to 5.6 mm long | 4 face, 8 neck, 8 deck, 4 plate, 2 tray, 2 moon |
| 2 | M3 x 8 cap screws | the pod's back into its face, left |
| 2 | M3 x 12 cap screws | the moon's arm and the pod's back into the face, right |
| 2 | M3 x 10 cap screws | the moon's back into its face |
| 4 | M3 x 8 countersunk | from inside the back into the neck |
| 6 | M3 x 8 button head | 4 from inside the deck into the neck, 2 for the cable clamp |
| 6 | M3 x 6 button head | the switch plate under the deck |
| 4 | M3 x 8 countersunk | the tray into the plate's pillars |
| 2 | M3 x 16 cap screws | through the foot and the tray into the deck |
| 33 | switches, diodes (1N4148) | |
| 1 | ESP32-C6 Super Mini | the cradle in the rear bay |
| 2 | PCF8574T modules | under the bay's roof |
| 8 | round WS2812B boards, 11 mm, and one 1N4007 | behind the top row |
| 1 | GC9A01 round display, 1.28 inch, 7 pins | the moon |
| 2 | cables: Lightning, USB-C | 1 m is plenty |
| | 1.75 mm filament | the levers' two pins |
| | 12 mm foam pads, 1.5 mm; a little 1 mm foam | four behind the phone; behind the round display |
| | 2 mm rubber | two dots in front, a strip under each end of the foot |

## Assembly

Wire and try everything on the bench first, with the wiring guide. Then:

1. Set the inserts. Set the phone's ring switch: the case covers it.
2. Press the 33 switches into the plate from its bevelled side, clips toward the front and back. Wire the matrix.
3. Beads and lights into the deck from below, the first light at the leftmost key. The two expanders under the bay's roof.
4. Display into the moon's face, glass forward, foam behind it, its six wires out along the arm. Close it with its back.
5. Screw the neck onto the deck from below, then the pod's back onto the neck from the front.
6. Screw the switch plate under the deck. Seat the board in its cradle, its USB-C toward the middle.
7. Thread the **Lightning end** up: through the deck's roof, the neck, and the hole in the pod's back. Leave its USB end
   outside. Bring it behind the phone's place, round the rim of the dial, to the plug's corridor. The display's wires come
   the other way: through the small slot in the pod's back, behind the phone, down the same neck.
8. Join the last wires, try every key, the lights and the moon once more. Wind the slack round the bobbin, lay both cables
   in the saddle, screw the clamp down.
9. Put the tray on (four screws), then the foot (two long ones).
10. Pin the levers into the face with filament, pushed in from its left end. Check that they swing, then trim the
    filament and touch its end with a hot iron so it stays.
11. Stick the foam pads down, lay the phone on them, plug it in.
12. Set the face on 1 mm high and slide it down until its three hooks catch. Lay the moon's arm against the back: the two
    long screws go through it and the back into the face, the two short ones close the left side.
13. Press the caps on, the long side of the post left to right. Glyphs read from the front.

To take the phone out later: the four screws behind the pod. The moon then hangs on its wires, so hold it.

![The moon](terminal-moon.jpg)

![The lights behind the top row](terminal-lights.jpg)

![The cable behind the face](terminal-cable.jpg)

![The bobbin, the clamp and the exit, with the deck off](terminal-bay.jpg)
