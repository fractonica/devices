# HERON-1: a desk robot with a OnePlus 7 Pro for a face

> **2026-12-25.** The mechanics are designed and checked in the model (`hardware/enclosures/heron/`), with print plates, a face
> drawn in code, a parts list and this wiring plan. **Nothing is printed, wired or flashed, and no firmware is written.**
> The name and every decision below are proposals the owner can overturn. *Assumed* marks a size nobody has measured.
>
> Fixed by the owner (2026-12-25):
> - a spare **OnePlus 7 Pro** is the face: eye and mouth;
> - "a cute robot head on a long neck with wide range of observation freedom", able to look in any direction;
> - mounted on the desk, in Fractonica's style;
> - an **ESP32-S3** controls it; on hand are **3 NEMA 17, 2 MG996R, many MG90S, many WS2812**;
> - then: many **Drinkey Blue** switches, "we can add buttons as well".

## 1. The shape

**D1. Seven motions.**

| Motion | Motor | Travel |
|---|---|---|
| base turns | NEMA 17, belt 7.5 : 1 | −110° to 110° |
| lower link leans | NEMA 17, belt 7.5 : 1 | −30° back to 45° forward |
| upper link leans | NEMA 17, belt 7.5 : 1, then a 1 : 1 tendon | −23° to 120° from upright |
| head nods | MG996R | −25° to 100° against the upper link |
| head turns | MG996R | −80° to 80° |
| head tips | MG90S | −90° to 90°, so the phone can go to landscape |
| ears | 2 MG90S | about 180° each |

**D2. All three heavy motors stay low.** The elbow's motor sits at the shoulder and drives a small drum on the shoulder's axle; a
belt inside the lower link carries the motion up. The neck stays thin, and the shoulder does not have to lift a motor. It
also means the upper link keeps its angle to the desk when the lower one moves, which makes the arithmetic simple.

**D3. It is safe to cut the power.** The stop bars let the neck settle only where the head stays off the desk. From most poses it
folds back into its sleeping pose. From a forward lean it drops forward and stops with the head 14 mm over the desk. It
does drop, though: keep fingers out of the elbow.

**D4. Its look.** The base carries the clock's ring of 13 waves with a light at each, the cheeks the same ring, the elbow a
ring of five, the links and the key lip the plain wave. The ears are crescent moons: up when it is curious, folded when it sleeps.

**D5. The face is one eye.** The clock's arc ring surrounds an iris with 65 rays; the light in the pupil is a crescent. The mouth is a
wave that bends to smile and ripples to speak. Asleep, the ring goes dark. `face/face.html` runs it in a browser.
The chin's 13 slots let the phone's own speaker be the voice.

**D6. Five keys in front,** TERMINAL-1's one-stroke caps −2 to 2 in the switch's proved fit. Proposed meanings, left to right:

| −2 | −1 | 0 | 1 | 2 |
|---|---|---|---|---|
| sleep | mute: no camera, no microphone | wake, look at me | free | freeze; held, motors off |

"Motors off" lets the neck fold, so a short press only freezes it.

## 2. The electronics

The board and the phone share no wire. Both already reach the hub over Wi-Fi.

| Pins | What |
|---|---|
| GPIO4, 5 / 6, 7 / 15, 16 | STEP, DIR: base, shoulder, elbow |
| GPIO17 | EN of all three drivers, pulled up to 3.3 V, so motors are off until the firmware says otherwise |
| GPIO18 (through 1 kΩ), 8 | TMC2209 UART, one bus, addresses 0, 1, 2 |
| GPIO12, 13, 14 | servos: nod, turn, tip |
| GPIO21, 47 | servos: right and left ear |
| GPIO2 | 13 WS2812 |
| GPIO1, 39, 40, 41, 42 | the five keys, each to ground |
| GPIO9, 10, 11 | spare |

All of these are free on `esp32s3-devkitc1-n16r8`. Another S3 board needs this table checked again.

**D7. Three supplies from one 12 V brick.** 12 V goes to the drivers. One converter makes 5.0-5.5 V for the servos alone, because
two MG996R stalling draw 5 A and would reset the board. Another makes 5 V for the board and lights. All grounds meet at one point.
The phone has its own USB-C charger. The lights get their 5 V through a 1N4007, as in TERMINAL-1 (D11).

**D8. TMC2209, not the DRV8833 the repo already drives.** The motors work beside a microphone, and the TMC2209 is nearly
silent. It can also feel a motor stall, so the stop bars serve as the home position and no switches are needed.

**D9. Start at 1.2 A RMS moving and 0.8 A holding, and let the motors sleep in the rest pose.** At that moving current the elbow has roughly 1.7 times
what its worst pose needs, *calculated* for a 0.40 Nm motor rated 1.7 A. The holding current still carries that
pose, but with only a tenth to spare. Feel the motors after ten minutes.

## 3. Rules the firmware must keep

They are in `source/params.py` and `source/mech.py`, and the checks use the same code.

1. The travel in D1, and the elbow's fold between −15° and 145°.
2. **Tipped more than 15°, the head may turn only 20° right or 35° left.** Otherwise its back touches the fork. The base makes up the rest.
3. **No point of the head comes within 68 mm of the shoulder's axle, or 5 mm of the desk** (`head_clear`).
4. Motion is smoothed on the board, never sent step by step over Wi-Fi.
5. After power-up the neck may be in either of the two settled poses, or upright against the back stops. It finds the stops slowly before anything else.

## 4. Checked, in the model

`source/all.sh` runs all of this.

| Check | Result |
|---|---|
| Every printed part is one closed solid | pass |
| No overlap between parts, phone, motors, servos, bearings, boards and switches, in 5 poses | pass |
| The neck against itself, 370 poses | no contact |
| The whole robot, about 104 000 random poses inside the rules of section 3 | no contact |
| Where the face can look | every direction, from straight up to straight down, all the way round |
| Height; reach | glass centre 520 mm over the desk, top 604; reach 284 mm |
| Shoulder: most it must hold, against the motor's rating | 0.79 of 2.70 Nm |
| Elbow | 1.13 of 2.70 Nm |
| Nod servo | 0.39 of 0.92 Nm |
| A key reaches the two tendon screws | pass |
| Weight | 2.4 kg, of which 0.96 kg is printed |
| Standing free, leaned right out | just stands; a quick stop would tip it, so **use the clamp** |
| Trial slices, A1 mini 0.4 | 16 plates, no warning; 41 h, 1.13 kg with supports |

**Not checked:** a print; strength and stiffness; how much the neck sways when it stops; belts slipping in their slits; the cable's
bends at the joints (it is drawn, not measured); heat; noise; any real motor, servo or phone.

## 5. Assumed: check with the gauge

| Name | Value | Note |
|---|---|---|
| `NEMA_L`, `NEMA_NM` | 40 mm, 0.40 Nm, 1.7 A | read the motor's label. A shorter, weaker motor (0.26 Nm) leaves the elbow little to spare |
| `MG_*` | MG996R's ears, holes and axis | clones differ by up to a millimetre |
| `SG_*` | all of the MG90S | the same |
| `PH_R` | 10.5 mm, the phone's corner | the gauge does not test it; try the bezel |
| `LED_PCB` | WS2812 on 11 mm round boards, as in TERMINAL-1 | a strip or a ring needs another base top |
| `DESK` | up to 45 mm thick, with 60 mm free under the edge | |
| the pop-up camera | anywhere along the top edge | the whole edge is open |

## 6. What it still needs

1. **Firmware.** The repo has `fr.stepper`, `fr.keys` and `fr.pixels`, but no TMC2209 driver, no servo capability and nothing that moves
   several joints together. Proposed: `fr.servo`, and one capability for the whole neck: *look there*, *take this pose*, *sleep*, with the
   rules of section 3 on the board.
2. **The face in the Android app,** full screen, fed by the hub: where to look, what mood, how loud the voice is.
3. **Something that decides.** Only the front camera sees out, and it is the pop-up one. Finding a face in its picture and turning
   toward it can run on the phone. Whether the camera pulls itself in when the head moves quickly, as it does when the phone falls, must be tried.
4. **An always-charged phone** ages its battery. Limit the charge if its system allows, and look at it now and then.
5. A profile, a wiring guide and the parts files, once the gauge and the motors are confirmed.
