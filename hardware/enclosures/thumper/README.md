# THUMPER-1's case

A printed body and lid that hang under a tabletop on four wood screws. The exciter's face presses on the wood
through a round pocket in the mounting plate, and a foam disc behind it keeps it pressed. Its body floats, with 1 mm
of air all round, so the table moves and the case does not. Parts, wiring and assembly are in the wiring guide
`hardware/wiring/thumper-c5`: its last section, "Into the case", with the drawing `case.svg`. The design and its
parameters are in `docs/design/thumper-t1.md` §9.

| File | What |
|---|---|
| `thumper-case.stl` | the body: print as it lies, on its mounting face |
| `thumper-lid.stl` | the lid: print as it lies, on its outer face |
| `thumper.step` | the body and the lid where they sit closed, for other CAD |
| `thumper.solidcraft.json` | the parametric source (SolidCraft) |
| `thumper-inside.png` | the body from above with the lid off, the parts' stand-ins in colour |
| `thumper-table-side.png` | the side that meets the table: the plate, the exciter's face, the ears |

**Print:** PETG (PLA away from heat), 0.2 mm layers, 4 walls, 25 % infill, no supports. The body is 172.8 x 100.8 x
29 mm; the lid is 3 mm thick, 6 mm with its lip and seat.

**Hardware:** 5 M3 heat-set inserts (4.0 mm holes, 6 mm deep), 5 M3 x 8 countersunk screws, 4 countersunk wood
screws of 3.5 mm (at most 4 mm plus the tabletop's thickness, less 3 mm, long), a foam disc of 40 mm x 6 mm, and
double-sided tape.

**Measure before printing.** The sizes of the HW-715B (60 x 31 mm, its pots 15 mm apart), the PCM5102A, the holder
and the TP4056 were read from photos or are typical sizes. If yours differ:
1. Open `thumper.solidcraft.json` in SolidCraft and change the parameter (`amp_l`, `amp_w`, `pot1`, `pot_pitch`,
   `dac_l`, ...; §9 lists them all).
2. Run Inspect → Interference over the `Ref …` stand-ins.
3. Export the body `Case` and the body `Lid Print` as STL here, and `Case` with `Lid` as `thumper.step`.
