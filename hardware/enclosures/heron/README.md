# HERON-1: a desk robot with a OnePlus 7 Pro for a face

![HERON-1 awake](heron.jpg)

A phone on a long neck. It turns to look at you, tips its head, moves two crescent-moon ears, and folds up to sleep.
The design, its reasons and its open questions: [`docs/design/heron-h1.md`](../../../docs/design/heron-h1.md).

> **Nothing here has been printed, wired or run.** The model is checked on the computer only. Several sizes are assumed:
> print plate `00-gauge` first and try your own motors, servos, bearings and phone in it.

| | |
|---|---|
| ![](heron-curious.jpg) | ![](heron-asleep.jpg) |
| ![](heron-back.jpg) | ![](heron-keys.jpg) |

| Path | What |
|---|---|
| `heron.step`, `heron.sc` | every printed part in place; `.sc` is the editable SolidCraft design |
| `print/*.stl` | the parts, each lying as it prints |
| `print/plates/*.3mf` | Bambu Studio projects for an A1 mini |
| `face/` | the face: `face.js` draws it on a canvas, `face.html` lets it live in a browser |
| `source/` | the generator. Every size is in `params.py`; `all.sh` rebuilds and checks everything in about five minutes. It borrows the caps and beads from `../terminal/source/build`, so run the terminal's `build.py` first |

## Print

A1 mini, 0.4 nozzle, 0.20 layers. Times and weights are Bambu Studio's trial slices with its stock PLA profile: **about 41 hours
and 1.13 kg** in all. Plates marked S have tree supports switched on.

| Plate | Time | Filament | |
|---|---|---|---|
| `00-gauge` | 1 h 08 | 33 g | print and try this first |
| `01-foot` | 1 h 50 | 60 g | S |
| `02-bowl` | 4 h 24 | 181 g | S |
| `03-deck` | 4 h 36 | 85 g | S, dark |
| `04-turntable-clamp` | 4 h 36 | 133 g | S |
| `05-lip-keys-drums` | 4 h 05 | 103 g | S |
| `06-cheek-right`, `07-cheek-left` | 1 h 44 each | 52 g each | S |
| `08-link1-right`, `09-link1-left` | 1 h 21, 1 h 33 | 53, 57 g | diagonal on the bed |
| `10-link2-atlas` | 3 h 38 | 96 g | S |
| `11-caps-drum` | 3 h 56 | 111 g | S, dark |
| `12-head` | 4 h 54 | 92 g | S |
| `13-chin-ears` | 0 h 49 | 16 g | S; the ears look best in a translucent or pale filament |
| `14-caps` | 0 h 18 | 4 g | five of TERMINAL-1's caps, dark |
| `15-light-beads-white` | 0 h 12 | 2 g | TERMINAL-1's beads, white; two to spare |

**Use PETG for `03`, `06`, `07` and `11`.** A NEMA 17 at full current gets hot enough to soften PLA, and those parts hold the
motors. Choose the PETG profile in Bambu Studio; the plates are saved with PLA.

## Buy

| n | What | Where |
|---|---|---|
| 3 | TMC2209 driver modules, with heat sinks | base |
| 1 | 12 V, 6 A supply | under the desk |
| 1 | step-down converter to 5.0-5.5 V, 8 A or more | servos only |
| 1 | step-down converter to 5 V, 3 A | board and lights |
| 5 | 6806-2RS bearing, 30 x 42 x 7 | turntable 2, shoulder, elbow, head's tip |
| 5 | 608-2RS bearing | shoulder 4, elbow 1 |
| 3 | GT2 pulley, 16 teeth, 5 mm bore, for 6 mm belt | motors |
| 2 m | GT2 belt, 6 mm, open | cut 3 x 300 mm (drums) and 2 x 265 mm (tendon) |
| 2 | aluminium round servo horn, 25 teeth, M3 holes on 14 mm | the two MG996R |
| 1 | USB-C cable, 2 m, thin, right-angled at the phone | up the neck |
| 1 m | braided sleeve, 8 mm | up the neck |
| 41 | M3 heat-set insert, 4.0 mm hole, up to 5 mm long | |
| 8, 20, 20, 21, 5 | M3 x 6, 8, 10, 12, 16; 8 M3 nuts | |
| 10, 2 | M2.5 x 6 and x 8 for plastic (boards, hood), and 2 of x 16 (chin) | |
| 2, 1 | M4 x 80, M4 x 50, with locknuts | stop bars |
| 2, 1 | M8 x 80 (shoulder, clamp), M8 x 50 (elbow), with nuts | axles |
| 1 | 1N4007, 1000 uF 16 V, 2200 uF 10 V, 100 nF | lights, drivers, servos |

You have: the phone, 3 NEMA 17, 2 MG996R, 3 MG90S, 13 WS2812 on 11 mm round boards, 5 Drinkey Blue switches, an ESP32-S3 board.

## Before the long prints: the gauge

| Try | It should |
|---|---|
| the phone's short edge in the wide notch | go in with a little play |
| an MG996R and an MG90S in their windows | drop in; the screw holes line up |
| a 6806 and a 608 in their seats, a 6806 over the ring | press in by hand, without a hammer |
| a switch in the small square | click, as in TERMINAL-1 |
| an M3 insert, an M3 screw, an M8 bolt | melt in; pass; pass |
| a belt's end in a `tongue` | slide in from the side and not pull out |

If one does not fit, change its line in `source/params.py` and run `source/all.sh`.

## Assemble

1. **Inserts:** 5 in the right lower link, 4 in the left one, 8 in the turntable, 9 in the bowl's posts, 3 in the foot, 6 in the
   lip, 4 in the head's back, 2 in the atlas.
2. **Base.** Press two 6806 into the deck. Put the turntable's spindle through them and hold it from below with the clip
   (3 M3 x 12). Fix the yaw motor under the deck, its belt round the turntable's drum, both ends in the toothed slits. Slide
   the motor outward until the belt is tight.
3. **Lower link.** A 6806 in each end of the right half; a 608 in each end of the left. Screw the shoulder drum to the left half
   (4 M3 x 10), a 608 in its outer side. Two 608 go in the idler hub.
4. **Tendon.** Screw both tongues loosely into the small drum (M3 x 12). The tendon is two
   belts, one along each side: each runs from a slit in the idler hub to a tongue. Close the link over them (5 M3 x 16). Bend the elbow to the middle of its travel: a 2.5 mm key
   now reaches both tension screws through the rim. Tighten them equally until the belt hums.
5. **Upper link.** Push the right plate's hexagon into the small drum. Add the left plate, the fold bar (M4 x 50) and the elbow
   axle (M8 x 50) with the 1 mm `spacer-elbow`.
6. **Shoulder.** Push the elbow drum on the idler's hexagon. Set the link between the cheeks with the spacers in this
   order from the robot's left: 1, bearing, 8, bearing, 1, bearing, 15.5, bearing, 3.5. Then the axle (M8 x 80) and the two stop bars
   (M4 x 80). Screw the cheeks to the turntable (8 M3 x 12). Fit both motors and belts; slide the motors down to tighten.
   Push the caps over the motors.
7. **Head.** Nod servo in the upper link, turn servo in the atlas (M3 x 12 with nuts). **Set every servo to its middle
   before you put its horn on.** Hang the atlas on the nod horn and the pivot. The skull goes on the turn horn, the tip servo and
   the last 6806 in the skull, the head's back in the bearing, then the hood.
8. **Phone.** Phone into the bezel from behind, cable in, back on (4 M3 x 8 from the sides), chin on (2 M2.5 x 16).
9. **Clamp.** Three screws from below, then the M8 with its pad and knob. It takes a desk up to 45 mm thick.

Lead the cable and the servo wires up through the turntable, behind the neck and into the hump, with a loose loop at each joint. Turn
every joint through its whole travel by hand before any power.
