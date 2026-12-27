"""HERON-1's parts. Each function writes one body in the frame it moves with (mech.py says where the frames are).

Neck parts: x forward, y up along the link, z the robot's right. Head parts: x the viewer's right, y up, z out of the
glass. Everything else: x forward, y the robot's left, z up. An angle `al` is measured from up, + forward.
"""
from cad import *
from params import *


def up(al, r, c=(0, 0)): return (c[0] + r * sind(al), c[1] + r * cosd(al))


def slab(s, name, segs, a, b, op="new", B=None):
    lo, hi = sorted((a, b))
    s.sketch(name, offset=lo); s.path(segs); s.finish(); s.extrude(name, hi - lo, op, B)


def rod(s, name, c, d, a, b, op="new", B=None):
    lo, hi = sorted((a, b))
    s.cyl(name, (*c, lo), d, hi - lo, op, B)


def poly(pts): return [("l", pts[i], pts[(i + 1) % len(pts)]) for i in range(len(pts))]
def hexagon(af, c=(0, 0)): return poly([polar(c, af / math.sqrt(3), 60 * k + 30) for k in range(6)])


def turned(pts, ang, c=(0, 0)):
    """Points given as (radial, sideways) at a math angle."""
    return [(c[0] + r * cosd(ang) - t * sind(ang), c[1] + r * sind(ang) + t * cosd(ang)) for r, t in pts]


def stadium(L, r): return [("a", (0, 0), (-r, 0), (r, 0), "ccw"), ("l", (r, 0), (r, L)), ("a", (0, L), (r, L), (-r, L), "ccw"), ("l", (-r, L), (-r, 0))]


def bite(s, B, ang, r, a, b, depth=12.0):
    """A slit for the belt's end, straight in from the rim, with the belt's own 2 mm teeth. ang is a math angle."""
    lo, hi = sorted((a, b))
    slab(s, "Belt slit", poly(turned([(r - depth, -0.55), (r + 3, -0.55), (r + 3, 0.55), (r - depth, 0.55)], ang)), lo, hi, "cut", B)
    s.sketch("Belt teeth", offset=lo)
    for k in range(int(depth // 2)): s.circle(turned([(r - depth + 1 + 2 * k, 0.55)], ang)[0], 1.3)
    s.finish(); s.extrude("Belt teeth", hi - lo, "cut", B)


def wave_ring(s, B, c, R, whole, z0, z1, op="cut"):
    """The clock's arc ring: half cycles bulging out and in by turns, closed."""
    n = 2 * whole; d = 360 / n; rr = R * math.tan(math.radians(d / 2))
    s.sketch("Arc ring", offset=min(z0, z1))
    for k in range(n):
        mid = (k + 0.5) * d; o = k % 2 == 0
        half, centre = (90 + d / 2, mid) if o else (90 - d / 2, mid + 180)
        s.arcslot(polar(c, R / cosd(d / 2), mid), rr, centre - half, centre + half, INK_W)
    s.finish(); s.extrude("Arc ring", abs(z1 - z0), op, B)


def drum(s, B, w0, w1, mid, r, fl):
    rod(s, "Drum", (0, 0), 2 * r, w0, w1, body(B), B)
    g = BELT_W / 2 + 0.3
    for a, b in ((min(w0, w1), mid - g), (mid + g, max(w0, w1))): rod(s, "Flange", (0, 0), 2 * fl, a, b, "join", B)


_made = set()
def body(B):
    """'new' the first time a script names a body, 'join' after."""
    if B in _made: return "join"
    _made.add(B); return "new"


# ------------------------------------------------------------------------------------------------------- lower link
POSTS = [(0.0, 75.0)] + [(x, y) for y in (45.0, 105.0) for x in (-11.0, 11.0)]
TIE_AT = (A1[0] - math.degrees(math.asin((HALF + TIE_R) / TIE_RHO)), A1[1] + math.degrees(math.asin((HALF + TIE_R) / TIE_RHO)))
TOOTH = TIE_AT[1] - math.degrees(math.asin((TIE_R + 4) / TIE_RHO)) - A2[1]
S_BOLTS = [polar((0, 0), 19.0, 45 + 90 * k) for k in range(4)]


def link1(s, B, right):
    g = 1 if right else -1
    slab(s, "Link", stadium(L1, HALF), 0, g * W1, "new", B)
    s.chamfer("Link edge", B, [(HALF, L1 / 2, g * W1)], 1.2)
    slab(s, "Belt room", stadium(L1, HALF - RIM), 0, g * (W1 - SKIN), "cut", B)
    for y in (0, L1):
        big = right or y == 0
        rod(s, "Boss", (0, y), 50 if big else 30, g * IN1, g * (W1 - 1), "join", B)
        d, bore = (B68[1], 38.0) if right else (B60[1], 16.0)
        rod(s, "Bearing seat", (0, y), d + FIT, g * (IN1 - 1), g * (IN1 + 7.0), "cut", B)
        rod(s, "Bore", (0, y), bore, 0, g * 20, "cut", B)
    for p in POSTS:
        rod(s, "Post", p, 9.0, 0, g * (W1 - 1), "join", B)
        if right: rod(s, "Insert", p, INS_D, -1, INS_L + 1, "cut", B)
        else:
            rod(s, "Screw", p, M3, 1, -20, "cut", B); rod(s, "Head", p, M3_HEAD, -W1 + 4, -20, "cut", B)
    if not right:
        for p in S_BOLTS: rod(s, "Drum insert", p, INS_D, -W1 + INS_L, -20, "cut", B)
    # a key reaches the tendon's two tension screws through the far end's rim
    for t in TONGUES:
        slab(s, "Key hole", poly(turned([(24, T_SCREW - 2.2), (40, T_SCREW - 2.2), (40, T_SCREW + 2.2), (24, T_SCREW + 2.2)], 90 - t - FOLD_MID, (0, L1))), *((-1, 2.2) if right else (-2.2, 1)), "cut", B)
    # engraved: the link's own wave, thirteen half cycles from joint to joint
    s.sketch("Link wave", offset=g * (W1 - INK_D) if right else -W1 - 1)
    n, y0 = 13, 32.0; d = (L1 - 2 * y0) / n
    for k in range(n): s.arcslot((0, y0 + (k + 0.5) * d), d / 2, *((-90, 90) if k % 2 == 0 else (90, 270)), INK_W)
    s.finish(); s.extrude("Link wave", 1 + INK_D, "cut", B)


def shoulder_drum(s, B="Shoulder drum"):
    drum(s, B, -W1, -27.5, -MID, DRUM, DRUM_FL)
    rod(s, "Bearing seat", (0, 0), B60[1] + FIT, -20.5, -30, "cut", B); rod(s, "Bore", (0, 0), 16, 0, -30, "cut", B)
    for p in S_BOLTS:
        rod(s, "Screw", p, M3, 0, -30, "cut", B); rod(s, "Head", p, M3_HEAD, -W1 - 4, -30, "cut", B)
    for e in (-9, 9): bite(s, B, 90 - (-(A1[0] + A1[1]) / 2 + e), DRUM, -MID - 3.3, -MID + 3.3)


HEX = 24.6                              # over flats: the idler's two halves, and the elbow's


def idler_hub(s, B="Idler hub"):
    """The small drum in the lower link, with the hollow shaft that carries the big one outside it."""
    drum(s, B, -4.5, 4.5, 0, TEND, TEND_FL)
    rod(s, "Race step", (0, 0), 34, 4.5, IN1, "join", B); rod(s, "Shaft", (0, 0), B68[0] - 0.05, IN1, IN1 + 7.0, "join", B)
    slab(s, "Hex", hexagon(HEX), IN1 + 7.0, 27.0, "join", B)
    rod(s, "Bore", (0, 0), 16, -10, 30, "cut", B)
    rod(s, "Bearing seat", (0, 0), B60[1] + FIT, -10, 2.5, "cut", B); rod(s, "Bearing seat", (0, 0), B60[1] + FIT, 18, 30, "cut", B)
    far = 180 - FOLD_MID
    for e in (-10, 10): bite(s, B, 90 - (far + e), TEND, -3.3, 3.3, 10.0)


FOLD_MID = (FOLD[0] + FOLD[1]) / 2


def elbow_motor_drum(s, B="Elbow drum"):
    drum(s, B, 15.0, 27.5, MID, DRUM, DRUM_FL)
    rod(s, "Race step", (0, 0), 34, IN1 + 7.1, 15.5, "join", B)
    g = BELT_W / 2 + 0.3
    for a, b in ((15.0, MID - g), (MID + g, 27.5)):
        slab(s, "Stop fin", poly(turned([(30, -4), (47.5, -4), (47.5, 4), (30, 4)], 90 - TOOTH)), a, b, "join", B)
    slab(s, "Hex", hexagon(HEX + 0.15), 5, 30, "cut", B)
    for e in (-9, 9): bite(s, B, 90 - (-(A2[0] + A2[1]) / 2 + e), DRUM, MID - 3.3, MID + 3.3)


TONGUES = [-FOLD_MID - 24, -FOLD_MID + 24]              # in the upper link's frame, from up
T_SCREW = 1.9                           # a tongue's screw is this far beside its middle


def tension_pilots(s, B):
    """The two tension screws (M3 x 12) cut their own thread here: through the drum's wall and on into the link's hexagon."""
    for al in TONGUES:
        x, y = turned([(6.3, T_SCREW)], 90 - al)[0]; s.cyl("Tension pilot", (x, y, 0), 2.7, 8.0, "cut", B, axis=[cosd(90 - al), sind(90 - al), 0.0])


def elbow_drum(s, B="Tendon drum"):
    """Turns with the upper link. The tendon's ends sit in two tongues that screws pull inward: that is its tension."""
    drum(s, B, -4.5, 4.5, 0, TEND, TEND_FL)
    rod(s, "Race step", (0, 0), 34, 4.5, IN1, "join", B); rod(s, "Race step", (0, 0), 14, -4.5, -IN1, "join", B)
    slab(s, "Hex", hexagon(HEX - 6 + 0.15), -3, 8, "cut", B); rod(s, "Axle", (0, 0), M8, -9, 9, "cut", B)
    for al in TONGUES:
        slab(s, "Tongue room", poly(turned([(13.0, -5.2), (28, -5.2), (28, 5.2), (13.0, 5.2)], 90 - al)), -3.3, 3.3, "cut", B)
    tension_pilots(s, B)


def tongue(s, B="Tongue"):
    """8.5 long along the radius (x), 10 across, 6.4 high. Slit on one side, the screw beside it."""
    s.box("Tongue", (0, -4.95, -3.1), (9.0, 4.95, 3.1), body=B)
    slab(s, "Slit", poly([(1.2, -3.3), (10, -3.3), (10, -2.2), (1.2, -2.2)]), -4, 4, "cut", B)
    s.sketch("Teeth", offset=-4)
    for k in range(4): s.circle((2.2 + 2 * k, -2.2), 1.3)
    s.finish(); s.extrude("Teeth", 8, "cut", B)
    s.cyl("Screw", (-1, T_SCREW, 0), M3, 12, "cut", B, axis="X"); s.cyl("Head", (6.0, T_SCREW, 0), 5.8, 5, "cut", B, axis="X")


def tie(s, B, half, bore=4.4):
    """The sleeve of a stop bar: both joints end on these. Stands along z."""
    rod(s, "Bar", (0, 0), 2 * TIE_R, -half, half, "new", B); rod(s, "Bolt", (0, 0), bore, -half - 1, half + 1, "cut", B)


# between the bearings' inner rings, along each axle, so that its nut can be tight: (from, to) toward the robot's right
SPACERS = {"spacer-1": [(-28.5, -27.5), (-5.5, -4.5)], "spacer-3": [(25.0, 28.5)], "spacer-8": [(-20.5, -12.5)], "spacer-15": [(2.5, 18.0)], "spacer-elbow": [(-13.5, -12.5)]}


def spacer(s, B, key):
    a, b = SPACERS[key][0]; rod(s, "Spacer", (0, 0), 11.6, a, b, "new", B); rod(s, "Bore", (0, 0), M8, a - 1, b + 1, "cut", B)


# ------------------------------------------------------------------------------------------------------- upper link
POST2 = 62.0                            # its cross bar is the fold's stop


def link2(s, B, right):
    g = 1 if right else -1
    a, b = g * W2, g * (W2 + T2)
    r, h, tip = 26.0, 14.0, L2 + 19.0
    # tangent lines from the elbow's round to the wrist's flat end
    y1 = L2 - 42.0; d = math.hypot(h, y1); t = math.degrees(math.atan2(y1, h)) - math.degrees(math.acos(r / d))
    p = (r * cosd(t), r * sind(t)); c = 6.0
    slab(s, "Link", [("a", (0, 0), (-p[0], p[1]), p, "ccw"), ("l", p, (h, y1)), ("l", (h, y1), (h, tip - c)), ("a", (h - c, tip - c), (h, tip - c), (h - c, tip), "ccw"),
                     ("l", (h - c, tip), (-h + c, tip)), ("a", (-h + c, tip - c), (-h + c, tip), (-h, tip - c), "ccw"), ("l", (-h, tip - c), (-h, y1)), ("l", (-h, y1), (-p[0], p[1]))], a, b, "new", B)
    s.chamfer("Link edge", B, [(0, -r, b)], 1.0)
    rod(s, "Bar bolt", (0, POST2), 4.4, 0, g * 30, "cut", B)
    if right:
        rod(s, "Race step", (0, 0), 34, IN1 + 7.1, 16, "join", B); rod(s, "Shaft", (0, 0), B68[0] - 0.05, IN1, 16, "join", B)
        slab(s, "Hex", hexagon(HEX - 6), -2.8, 7, "join", B); tension_pilots(s, B)
        yc = L2 - MG_AX; e = 0.25
        s.box("Servo window", (-MG_W / 2 - e, yc - MG_L / 2 - e, 10), (MG_W / 2 + e, yc + MG_L / 2 + e, 25), "cut", B)
        for i in (-1, 1):
            for j in (-1, 1): rod(s, "Servo screw", (i * MG_HY, yc + j * MG_HX), M3, 10, 25, "cut", B)
    else:
        rod(s, "Race step", (0, 0), 14, -13.5, -16, "join", B)
        rod(s, "Nod pivot", (0, L2), 10.3, 0, -30, "cut", B)
    rod(s, "Axle", (0, 0), M8, -30, 30, "cut", B)
    for y in (30.0, 46.0, 76.0) if not right else (30.0, 46.0): s.box("Tie slot", (-1.2 - 9, y, min(a, b) - 1), (1.2 - 9, y + 5, max(a, b) + 1), "cut", B)
    # engraved: a ring of five about the elbow
    wave_ring(s, B, (0, 0), 17.0, 5, *((b - INK_D, b + 1) if right else (b - 1, b + INK_D)))


def pivot(s, B="Pivot"):
    """The nod's other end: pushed through the atlas into the left plate."""
    rod(s, "Flange", (0, 0), 24, -30.0, -27.0, "new", B); rod(s, "Pin", (0, 0), 10.0, -27.5, -15.2, "join", B)
    for x in (-8, 8): rod(s, "Screw", (x, 0), M3, -31, -26, "cut", B)


# --------------------------------------------------------------------------------------------------------- shoulder
FEET = [(x, w) for x in (-30.0, -14.0, 14.0, 30.0) for w in (MID,)]


def cheek(s, B, right):
    g = 1 if right else -1
    rod(s, "Cheek", (0, 0), 2 * CK_R, g * CK0, g * CK1, "new", B)
    slab(s, "Trunk", rrect(-38, FOOT_Y, 38, 0, 0), g * CK0, g * CK1, "join", B)
    s.chamfer("Cheek edge", B, [(0, CK_R, g * CK1)], 1.0)
    slab(s, "Foot", rrect(-38, FOOT_Y, 38, FOOT_Y + 6, 0), g * 14.5, g * (CK0 + 1), "join", B)
    for x in (-38, 34): slab(s, "Rib", rrect(x, FOOT_Y + 5, x + 4, FOOT_Y + 18, 0), g * 21, g * (CK0 + 1), "join", B)
    for x, w in FEET:
        s.cmd("solid.cylinder", base=[x, FOOT_Y - 1, g * w], diameter=M3, height=9, axis="Y", operation="cut", name=s.uid("Foot screw"), targets=[B])
    rod(s, "Axle", (0, 0), M8, 0, g * 50, "cut", B)
    for al in TIE_AT: rod(s, "Bar bolt", up(al, TIE_RHO), 4.4, 0, g * 50, "cut", B)
    lo = min(g * CK0, g * CK1) - 1
    s.sketch("Motor", offset=lo); s.slot((0, -MOT - SLOT), (0, -MOT + SLOT), NEMA_BOSS + 1.0)
    for i in (-1, 1):
        for j in (-1, 1): s.slot((i * 15.5, -MOT + j * 15.5 - SLOT), (i * 15.5, -MOT + j * 15.5 + SLOT), M3)
    s.finish(); s.extrude("Motor", CK1 - CK0 + 2, "cut", B)
    face = (CK1 - INK_D, CK1 + 1) if right else (-CK1 - 1, -CK1 + INK_D)
    wave_ring(s, B, (0, 0), 25.0, 13, *face)
    s.sketch("Beads", offset=face[0])
    for k in range(13): s.circle(polar((0, 0), 34.0, 90 + k * 360 / 13), 2.0 if k else 3.2)
    s.finish(); s.extrude("Beads", 1 + INK_D, "cut", B)


def motor_cap(s, B, right):
    g = 1 if right else -1
    o, i, c, w = NEMA / 2 + 2.6, NEMA / 2 + 0.3, (0, -MOT), CK1 + NEMA_L + 1.0
    slab(s, "Cap", rrect(-o, c[1] - o, o, c[1] + o, 7), g * CK1, g * (w + 2.5), "new", B)
    s.chamfer("Cap edge", B, [(0, c[1] + o, g * (w + 2.5))], 1.6)
    slab(s, "Motor", rrect(-i, c[1] - i, i, c[1] + i, 3), g * (CK1 - 1), g * w, "cut", B)
    slab(s, "Plug", rrect(-o - 1, c[1] - 8, -i + 1, c[1] + 8, 0), g * (w - 14), g * w, "cut", B)
    s.sketch("Vents", offset=min(g * (w - 1), g * (w + 4)))
    for r in (9.0, 13.0, 17.0):
        for a in (20, 200): s.arcslot(c, r, a, a + 140, 1.6)
    s.finish(); s.extrude("Vents", 5, "cut", B)


# ------------------------------------------------------------------------------------------------------------ base
def turntable(s, B="Turntable"):
    g = BELT_W / 2 + 0.3
    rod(s, "Disc", (0, 0), 2 * TURN_R, TURN0, TURN1, "new", B); s.chamfer("Disc edge", B, [(TURN_R, 0, TURN1)], 1.0)
    rod(s, "Upper flange", (0, 0), 2 * DRUM_FL, YMID + g, TURN0 + 1, "join", B); rod(s, "Drum", (0, 0), 2 * DRUM, YMID - g - 1, YMID + g + 1, "join", B)
    lo = DECK1 + 1.5
    rod(s, "Lower flange", (0, 0), 2 * DRUM_FL, lo, YMID - g, "join", B)
    rod(s, "Race step", (0, 0), 34, DECK1 + 0.1, lo + 1, "join", B); rod(s, "Spindle", (0, 0), B68[0] - 0.05, HUB0 + 0.5, DECK1 + 1, "join", B)
    slab(s, "Stop fin", poly(turned([(30, -4), (47, -4), (47, 4), (30, 4)], YAW_A + 180)), lo, YMID - g, "join", B)
    rod(s, "Cable bore", (0, 0), SPIN, 0, 100, "cut", B); s.chamfer("Bore edge", B, [(SPIN / 2, 0, TURN1)], 1.5)
    for x, w in FEET:
        for i in (-1, 1): rod(s, "Insert", (x, i * w), INS_D, TURN1 - INS_L, TURN1 + 1, "cut", B)
    for k in range(3): rod(s, "Clip screw", polar((0, 0), 12.5, 90 + 120 * k), 2.6, 0, HUB0 + 10, "cut", B)
    for e in (-9, 9): bite(s, B, YAW_A + 180 + e, DRUM, YMID - 3.3, YMID + 3.3)


HUB0 = DECK0 - 24.0


def clip(s, B="Clip"):
    rod(s, "Clip", (0, 0), 35, HUB0 - 3.0, HUB0 + 0.4, "new", B); rod(s, "Bore", (0, 0), SPIN, 0, 60, "cut", B)
    for k in range(3): rod(s, "Screw", polar((0, 0), 12.5, 90 + 120 * k), M3, 0, 60, "cut", B)


def deck(s, B="Deck"):
    rod(s, "Deck", (0, 0), 161, DECK0, DECK1, "new", B); rod(s, "Hub", (0, 0), 50, HUB0, DECK1, "join", B)
    rod(s, "Bore", (0, 0), 38, 0, 90, "cut", B)
    rod(s, "Upper seat", (0, 0), B68[1] + FIT, DECK1 - 7, 90, "cut", B); rod(s, "Lower seat", (0, 0), B68[1] + FIT, 0, HUB0 + 8, "cut", B)
    for a in LONG: rod(s, "Post room", polar((0, 0), POST_R, a), 12.4, 0, 90, "cut", B)
    for a in SHORT: rod(s, "Screw", polar((0, 0), POST_R, a), M3, 0, 90, "cut", B)
    M = lambda r, t: turned([(r, t)], YAW_A)[0]
    s.sketch("Motor", offset=DECK0 - 1); s.slot(M(YMOT - SLOT, 0), M(YMOT + SLOT, 0), NEMA_BOSS + 1.0)
    for i in (-1, 1):
        for j in (-1, 1): s.slot(M(YMOT + i * 15.5 - SLOT, j * 15.5), M(YMOT + i * 15.5 + SLOT, j * 15.5), M3)
    s.finish(); s.extrude("Motor", 6, "cut", B)
    h = math.degrees((4 + 3.5) / 45)
    for i in (-1, 1): rod(s, "Yaw stop", polar((0, 0), 45, YAW_A + 180 + i * (YAW[1] + h)), 7, DECK1 - 1, DECK1 + 3.6, "join", B)
    for a in (20, 200, 235, 300, 340): rod(s, "Wires", polar((0, 0), 62, a), 13, 0, 90, "cut", B)


def bead_at(k): return polar((0, 0), BEAD_R, k * 360 / BEADS)


def bowl(s, B="Bowl"):
    rod(s, "Bowl", (0, 0), 2 * BR, 0, RING1, "new", B); s.chamfer("Bowl edge", B, [(BR, 0, RING1)], 2.0)
    rod(s, "Room", (0, 0), 2 * (BR - BW), -1, RING0, "cut", B); rod(s, "Opening", (0, 0), 2 * RING_R, 0, 90, "cut", B)
    for a in LONG:
        p = polar((0, 0), POST_R, a); rod(s, "Post", p, 11.4, FLOOR + 0.2, RING0 + 1, "join", B); rod(s, "Insert", p, INS_D, 0, FLOOR + 0.2 + INS_L, "cut", B)
    for a in SHORT:
        p = polar((0, 0), POST_R, a); rod(s, "Post", p, 11.4, DECK1 + 0.1, RING0 + 1, "join", B); rod(s, "Insert", p, INS_D, 40, DECK1 + 0.1 + INS_L, "cut", B)
    for k in range(BEADS):
        rod(s, "Light pocket", bead_at(k), LED_POCKET, RING0 - 1, RING1 - LED_SKIN, "cut", B); rod(s, "Light", bead_at(k), LED_WIN, 0, 90, "cut", B)
    for y in (-30, 30): s.cyl("Lip screw", (60, y, 9), M3, 40, "cut", B, axis="X")
    s.cyl("Key wires", (60, 0, 9), 10, 40, "cut", B, axis="X")
    s.box("Cables out", (-100, -14, 17), (-70, 14, 29), "cut", B); s.box("Clamp's way in", (-100, -ARM[1] - 0.3, -1), (-70, ARM[1] + 0.3, ARM[2] + 0.2), "cut", B)
    for k, a in enumerate((60, 66, 72, 78, 84, 90, 96, 102, 108, 252, 258, 264, 276, 282, 288, 294, 300)):
        T = f"Vent {k}"
        slab(s, T, poly(turned([(78, -1.2), (90, -1.2), (90, 1.2), (78, 1.2)], a)), 14, 36, "new", T); s.combine("Vent", B, [T], "cut")
    wave_ring(s, B, (0, 0), 73.5, 13, RING1 - INK_D, RING1 + 1)


ARM = (-41.0, 17.0, 7.0)                # the clamp's arm: inner end, half width, height
ARM_SCREWS = [(-50.0, -9.0), (-50.0, 9.0), (-70.0, 0.0)]
BOARDS = [(45.0, 0.0, 0), (-7.0, -45.0, 1)]              # two 70 x 30 perfboards: middle, turned


def foot(s, B="Foot"):
    rod(s, "Foot", (0, 0), 2 * (BR - BW) - 0.6, 0, FLOOR, "new", B)
    x, w, h = ARM
    rod(s, "Tongue", (0, 0), 2 * (BR - BW) - 0.6, 0, h + 3, "new", "Tongue"); slab(s, "Tongue limit", rrect(-90, -w - 2.4, x + 2.4, w + 2.4, 0), 0, 30, "new", "Limit")
    s.combine("Clamp's room", "Tongue", ["Limit"], "intersect"); s.combine("Clamp's room", B, ["Tongue"], "join")
    for p in ARM_SCREWS: rod(s, "Boss", p, 9, h, h + 7.5, "join", B)
    s.box("Clamp's room", (-90, -w - 0.3, -1), (x + 0.3, w + 0.3, h + 0.2), "cut", B)
    for p in ARM_SCREWS: rod(s, "Insert", p, INS_D, 0, h + 0.2 + INS_L, "cut", B)
    for a in LONG:
        p = polar((0, 0), POST_R, a); rod(s, "Screw", p, M3, -1, 10, "cut", B); rod(s, "Head", p, M3_HEAD, -1, 2.0, "cut", B)
        if a in (145, 220): pass
    for cx, cy, t in BOARDS:
        for i in (-1, 1):
            for j in (-1, 1):
                q = (cx + i * 13, cy + j * 33) if not t else (cx + j * 33, cy + i * 13)
                rod(s, "Standoff", q, 6, 1, FLOOR + 6, "join", B); rod(s, "Pilot", q, 2.0, FLOOR - 1, FLOOR + 7, "cut", B)


def clamp(s, B="Clamp"):
    """Drawn in its own plane, x and z of the base, 34 wide: it prints on its side, so the layers run along the hook."""
    x, w, h = ARM; b, t = -BR, 13.0
    pts = [(x, 0), (x, h), (b - t, h), (b - t, -DESK - 13 - 14), (b + 44, -DESK - 13 - 14), (b + 44, -DESK - 13), (b, -DESK - 13), (b, 0)]
    s.sketch("Clamp", offset=-w); s.path(poly(pts)); s.finish(); s.extrude("Clamp", 2 * w, body=B)
    s.fillet("Inner corner", B, [(b, -DESK - 13, 0)], 8.0); s.fillet("Outer corner", B, [(b - t, -DESK - 27, 0)], 12.0); s.fillet("Upper corner", B, [(b - t, h, 0)], 5.0)
    for px, py in ARM_SCREWS:
        s.cyl("Screw", (px, -1, py), M3, 20, "cut", B, axis="Y"); s.cyl("Head", (px, -1, py), M3_HEAD, 3.4, "cut", B, axis="Y")
    s.cyl("Screw M8", (b + 26, -DESK - 40, 0), 8.6, 40, "cut", B, axis="Y")
    s.box("M8 nut", (b + 26 - 6.65, -DESK - 13 - 11, -6.65 * 1.155), (b + 60, -DESK - 13 - 4, 6.65 * 1.155), "cut", B)


def clamp_pad(s, B="Clamp pad"):
    rod(s, "Pad", (0, 0), 30, 0, 7, "new", B); rod(s, "Socket", (0, 0), 14.8, 3, 9, "cut", B); s.chamfer("Pad edge", B, [(15, 0, 0)], 1.0)


def clamp_knob(s, B="Clamp knob"):
    rod(s, "Knob", (0, 0), 26, 0, 12, "new", B)
    for k in range(5): rod(s, "Lobe", polar((0, 0), 13, 72 * k), 11, 0, 12, "join", B)
    slab(s, "Bolt head", hexagon(13.2), 6, 13, "cut", B); rod(s, "Bolt", (0, 0), M8, -1, 13, "cut", B)


# ------------------------------------------------------------------------------------------------------------- keys
KEY_AT = [(LIP_X, (2 - k) * -KEY) for k in range(5)]    # left to right for somebody who faces the robot
PILLARS = [(LIP_X + i * 6.5, j * 48.6) for i in (-1, 1) for j in (-1, 1)]


def lip(s, B="Lip"):
    slab(s, "Lip", rrect(50, -LIP_Y, LIP_X1, LIP_Y, (0, 14, 14, 0)), 0, LIP_H, "new", B)
    s.chamfer("Lip edge", B, [(LIP_X1, 0, LIP_H)], 1.6)
    slab(s, "Room", rrect(40, -LIP_Y + 2.4, LIP_X1 - 2.4, LIP_Y - 2.4, (0, 11.6, 11.6, 0)), -1, LIP_H - LIP_ROOF, "cut", B)
    for y in (-30, 30): s.box("Block", (70, y - 5.5, 3.5), (86, y + 5.5, LIP_H - LIP_ROOF + 1), "join", B)
    for p in PILLARS: rod(s, "Pillar", p, 8.4, LIP_H - SEAT, LIP_H - LIP_ROOF + 1, "join", B); rod(s, "Insert", p, INS_D, LIP_H - SEAT - 1, LIP_H - SEAT + INS_L, "cut", B)
    s.box("Well", (LIP_X - KEY / 2 - 0.6, -2.5 * KEY - 0.6, 10), (LIP_X + KEY / 2 + 0.6, 2.5 * KEY + 0.6, 40), "cut", B)
    s.cyl("Base", (0, 0, -1), 2 * BR + 0.3, 60, "cut", B)
    for y in (-30, 30): s.cyl("Insert", (60, y, 9), INS_D, math.sqrt((BR + .15) ** 2 - 900) - 60 + INS_L, "cut", B, axis="X")
    s.sketch("Lip wave", offset=LIP_H - INK_D); n = 25; d = 5 * KEY / n
    for k in range(n): s.arcslot((LIP_X + 13.4, -2.5 * KEY + (k + 0.5) * d), d / 2, *((-90, 90) if k % 2 == 0 else (90, 270)), INK_W)
    s.finish(); s.extrude("Lip wave", 2, "cut", B)


def key_plate(s, B="Key plate"):
    z1 = LIP_H - SEAT; z0 = z1 - PLATE_T
    slab(s, "Plate", rrect(LIP_X - 11.2, -51, LIP_X + 11.2, 51, 3), z0, z1, "new", B)
    for i in (-1, 1): s.box("Rib", (LIP_X + i * 10.2 - 1, -44, z0 - 5), (LIP_X + i * 10.2 + 1, 44, z0 + 0.5), "join", B)
    a = OPENING / 2
    for x, y in KEY_AT:
        s.box("Switch opening", (x - a, y - a, z0 - 1), (x + a, y + a, z1 + 1), "cut", B)
        s.chamfer("Entry", B, [(x + i * a, y, z1) for i in (-1, 1)] + [(x, y + i * a, z1) for i in (-1, 1)], ENTRY)
    for p in PILLARS: rod(s, "Screw", p, M3, 0, 30, "cut", B)


# ------------------------------------------------------------------------------------------------------------ head
SIDE_TABS = (-14.0, 64.0)


def bezel(s, B="Bezel"):
    slab(s, "Bezel", rrect(-HO, -VO, HO, VO, (1.5, 1.5, HR, HR)), BACK, HSKIN, "new", B); s.chamfer("Front edge", B, [(0, VO, HSKIN)], 1.4)
    slab(s, "Phone", rrect(-HX, -HY, HX, HY, PH_R), BACK - 1, 0, "cut", B)
    slab(s, "Window", rrect(-HX + LIP, -HY + LIP, HX - LIP, HY - LIP, 8.0), -1, 5, "cut", B)
    s.box("Pop-up camera", (-28, VO - 5, BACK - 1), (28, VO + 5, -0.4), "cut", B)
    s.box("Plug and speaker", (-29, -VO - 5, BACK - 1), (29, -VO + 5, -0.4), "cut", B)
    for g in (-1, 1): s.box("Ear servo's neck", (min(g * 30, g * 50), EAR_Y - 6.6, BACK - 1), (max(g * 30, g * 50), EAR_Y + 6.6, -10.4), "cut", B)
    for g in (-1, 1): s.box("Side keys", (min(g * 30, g * 50), 8, -7.4), (max(g * 30, g * 50), 58, -1.4), "cut", B)
    for g in (-1, 1):
        for y in SIDE_TABS:
            s.box("Tab", (min(g * HX, g * HO), y - 6, HUMP + 5), (max(g * HX, g * HO), y + 6, BACK + 1), "join", B)
            s.cyl("Tab screw", (-60, y, -16.8), M3, 120, "cut", B, axis="X")


def head_back(s, B="Head back"):
    c = 0.25                                            # it slips into the bezel from behind
    slab(s, "Back", rrect(-HX + c, -HY + c, HX - c, HY - c, PH_R - c), BACK, BACK + 2.2, "new", B)
    slab(s, "Hump", rrect(-HUMP_X, HUMP_Y0, HUMP_X, HUMP_Y1, 12), HUMP, BACK + 1, "join", B); s.chamfer("Hump edge", B, [(0, HUMP_Y1, HUMP)], 3.0)
    slab(s, "Hump room", rrect(-HUMP_X + 2.4, HUMP_Y0 + 2.4, HUMP_X - 2.4, HUMP_Y1 - 2.4, 9.6), HUMP + HUMP_T, 0, "cut", B)
    rod(s, "Roll step", (0, 0), 34, HUMP - 2.0, HUMP + 1, "join", B); rod(s, "Roll shaft", (0, 0), B68[0] - 0.05, HUMP - 9.2, HUMP + 1, "join", B)
    rod(s, "Horn room", (0, 0), 23.5, HUMP - 10, HUMP - 0.6, "cut", B)
    s.sketch("Horn seat", offset=HUMP - 1); s.slot((-8.2, 0), (8.2, 0), 7.0); s.finish(); s.extrude("Horn seat", 1.6, "cut", B)
    rod(s, "Horn screw", (0, 0), 6.0, HUMP - 10, 0, "cut", B)
    for x in (-7.0, 7.0): rod(s, "Horn screws", (x, 0), 1.8, HUMP - 10, 0, "cut", B)
    rod(s, "Cable out", (0, 33), 13, HUMP - 10, HUMP + 6, "cut", B)
    for g in (-1, 1):
        for y in SIDE_TABS:
            s.box("Block", (min(g * 28.5, g * (HUMP_X - 1)), y - 5, HUMP + 1), (max(g * 28.5, g * (HUMP_X - 1)), y + 5, -12.6), "join", B)
            s.cyl("Insert", (g * HUMP_X - (0 if g < 0 else INS_L), y, -16.8), INS_D, INS_L, "cut", B, axis="X")
        # an ear servo lies across, its shaft out through the side
        x0, x1 = sorted((g * 25.9, g * 28.4)); yc = EAR_Y - SG_AX
        s.box("Ear rib", (x0, yc - 17, HUMP + 1), (x1, yc + 17, -10.6), "join", B)
        s.box("Ear servo", (x0 - 1, yc - SG_L / 2 - 0.2, EAR_Z - SG_W / 2 - 0.2), (x1 + 1, yc + SG_L / 2 + 0.2, 0), "cut", B)
        for j in (-1, 1): s.cyl("Ear screw", (x0 - 1, yc + j * SG_HX, EAR_Z), 1.8, 5, "cut", B, axis="X")
        s.box("Ear shaft", (min(g * 34, g * 40), EAR_Y - 6.6, EAR_Z - 6.4), (max(g * 34, g * 40), EAR_Y + 6.6, 0), "cut", B)
        s.cyl("Ear light", (min(g * 33, g * 40), EAR_Y - 22, EAR_Z), LED_WIN, 7, "cut", B, axis="X")
    # the cable climbs from the chin at the viewer's right and joins the wires in the hump
    x = 33.0
    s.box("Cable ridge", (x - 6, -HY + 12, BACK - 5.5), (x + 4.3, HUMP_Y0 + 6, BACK + 1), "join", B); s.box("Cable ridge", (x - 6, -HY + c, BACK - 5.5), (x + 4.3, -HY + 13, BACK - 0.1), "join", B)
    s.box("Cable", (x - 4, -HY - 1, BACK - 3.5), (x + 2.3, HUMP_Y0 + 10, 0), "cut", B)
    for y in (-60, -45): s.box("Vent", (-22, y, BACK - 1), (22, y + 2.4, 0), "cut", B)
    for g in (-1, 1): s.box("Chin block", (g * 14 - 4.5, -HY + c, BACK - 5.5), (g * 14 + 4.5, -HY + 9, BACK + 1), "join", B); s.cyl("Chin pilot", (g * 14, -HY - 1, BACK - 1.9), 2.1, 9.6, "cut", B, axis="Y")


def chin(s, B="Chin"):
    y0, y1, zb = -VO - CHIN, -VO - 0.2, BACK - 5.5
    slab(s, "Chin", rrect(-HO, y0, HO, y1, (CHIN - 0.4, CHIN - 0.4, 0, 0)), zb, HSKIN, "new", B); s.chamfer("Front edge", B, [(0, y0, HSKIN)], 1.4)
    slab(s, "Room", rrect(-HO + 2.2, y0 + 2.2, HO - 2.2, y1 + 1, (CHIN - 2.6, CHIN - 2.6, 0, 0)), zb + 2.0, 0, "cut", B)
    for g in (-1, 1): s.box("Screw boss", (g * 14 - 4.5, y0 + 1, zb), (g * 14 + 4.5, -HY + 0.1, BACK + 2.4), "join", B)
    # the mouth: the phone's own speaker talks through it. Thirteen slots under a half cycle
    for k in range(-6, 7):
        h = 5.6 * cosd(k * 11.5)
        s.sketch("Mouth", offset=-1); s.slot((k * 3.4, y0 + 7.4 - h / 2 + 0.7), (k * 3.4, y0 + 7.4 + h / 2 - 0.7), 1.4); s.finish(); s.extrude("Mouth", 5, "cut", B)
    for g in (-1, 1): s.cyl("Screw", (g * 14, y0 - 1, BACK - 1.9), 2.6, 30, "cut", B, axis="Y"); s.cyl("Head", (g * 14, y0 - 1, BACK - 1.9), 5.2, 9, "cut", B, axis="Y")


def ear(s, B, g):
    """A crescent moon on the servo's arm. g: +1 is the viewer's right. Drawn at the servo's axis, x outward."""
    a, b = sorted((g * 42.6, g * 46.0))
    s.sketch("Moon", offset=0); s.circle((0, 17.0), 40.0); s.finish(); s.extrude("Moon", b - a, body=B)
    s.cyl("Dark side", (0, 27.5, -1), 34.0, 20, "cut", B)
    s.cyl("Hub", (0, 0, 0), 15.0, b - a, "join", B); s.cyl("Shaft hub", (0, 0, -3.0), 9.0, 4.0, "join", B)
    s.cyl("Shaft", (0, 0, -4), 4.7, 4.2, "cut", B); s.cyl("Shaft screw", (0, 0, -5), 2.4, 20, "cut", B)


# ------------------------------------------------------------------------------------------------- atlas and skull
def atlas(s, B="Atlas"):
    """The nod's fork with the turn servo hanging in it. Wrist at the origin; x forward, y the robot's left."""
    top1 = YS_Z + MG_TAB0; top0 = top1 - 5.0
    xc = YAW_X - MG_AX; L, R = ATLAS_L, ATLAS_R
    slab(s, "Top", rrect(xc - 30, -R[1], YAW_X + 20.0, L[1], 7), top0, top1, "new", B)
    for (a, b), g in ((L, 1), (R, -1)):
        y0, y1 = sorted((g * a, g * b))
        s.box("Arm", (-13, y0, 0), (10, y1, top0 + 1), "join", B)
        s.cyl("Arm end", (0, y0, 0), 26, y1 - y0, "join", B, axis="Y")
        s.chamfer("Arm edge", B, [(0, g * b, -13), (10, g * b, 30)], 2.2)
        s.box("Shoulder", (-17, min(g * (a - 4), g * (a + 1)), top0 - 4), (12, max(g * (a - 4), g * (a + 1)), top0 + 1), "join", B)
    s.box("Turn servo", (xc - MG_L / 2 - 0.25, -MG_W / 2 - 0.25, 0), (xc + MG_L / 2 + 0.25, MG_W / 2 + 0.25, 90), "cut", B)
    for i in (-1, 1):
        for j in (-1, 1): rod(s, "Servo screw", (xc + i * MG_HX, j * MG_HY), M3, 0, 90, "cut", B)
    s.cyl("Pivot", (0, 0, 0), 10.2, 60, "cut", B, axis="Y")
    for x in (-8, 8): s.cyl("Pivot insert", (x, L[1] - 5.2, 0), INS_D, 10, "cut", B, axis="Y")
    s.cyl("Horn room", (0, -(R[0] + 5.0), 0), 21.6, 20, "cut", B, axis="Y"); s.cyl("Horn screw", (0, -60, 0), 8, 40, "cut", B, axis="Y")
    for x in (-7.0, 7.0): s.cyl("Horn screws", (x, -60, 0), M3, 40, "cut", B, axis="Y"); s.cyl("Horn screws", (0, -60, x), M3, 40, "cut", B, axis="Y")


SK0 = YS_Z + MG_TOP + 1.0               # the skull sits on the turn servo's horn


def skull(s, B="Skull"):
    """Turn axis at the origin's x and y; heights from the wrist."""
    rx0, rx1 = GLASS + HUMP - 9.4, GLASS + HUMP - 2.0   # the roll bearing's ring, back and front
    xf = rx0 - ROLL_PLATE                                      # the roll servo's ears lie against this plate's back
    yc = -SG_AX                                         # its shaft is off its middle
    s.sketch("Floor", offset=SK0); s.path(rrect(-14, -21, xf + 2, 21, (12, 0, 0, 12))); s.finish(); s.extrude("Floor", 4.0, body=B)
    s.box("Front plate", (xf, -24, SK0), (rx0 + 0.5, 24, ROLL_Z), "join", B)
    s.cyl("Ring", (xf, 0, ROLL_Z), 49, rx1 - xf, "join", B, axis="X")
    s.cyl("Bearing seat", (rx0 + 0.2, 0, ROLL_Z), B68[1] + FIT, 20, "cut", B, axis="X"); s.cyl("Shaft room", (xf - 1, 0, ROLL_Z), 25, 10, "cut", B, axis="X")
    s.box("Roll servo", (xf - 1, yc - SG_L / 2 - 0.2, ROLL_Z - SG_W / 2 - 0.2), (rx0 + 0.3, yc + SG_L / 2 + 0.2, ROLL_Z + SG_W / 2 + 0.2), "cut", B)
    for j in (-1, 1): s.cyl("Roll servo screw", (xf - 1, yc + j * SG_HX, ROLL_Z), 1.8, 5, "cut", B, axis="X")
    for g in (-1, 1): s.box("Cheekbone", (-5, min(g * 17, g * 28), SK0), (xf + 1, max(g * 17, g * 28), SK0 + 7.4), "join", B); s.cyl("Hood screw", (0, min(g * 16.5, g * 28), SK0 + 4.4), 2.0, 11.5, "cut", B, axis="Y")
    r = HOOD[0] - HOOD[1] - 0.3                         # the cheekbones end in the hood's own curve, so it can be screwed tight
    s.cyl("Trim", (-30, 0, ROLL_Z), 90, 30 + xf, "new", "Trim", axis="X"); s.cyl("Trim room", (-31, 0, ROLL_Z), 2 * r, 32 + xf, "cut", "Trim", axis="X"); s.combine("Trim", B, ["Trim"], "cut")
    rod(s, "Horn screw", (0, 0), 9, 0, 78, "cut", B)
    for a in (0, 90, 180, 270): rod(s, "Horn screws", polar((0, 0), 7.0, a), 3.2, 0, SK0 + 5, "cut", B)


HOOD = (28.4, 1.7, -18.0)               # radius, wall, back end


def hood(s, B="Hood"):
    """The back of the head: a round cap over the roll servo, screwed to the skull's two cheekbones."""
    r, w, x0 = HOOD; x1 = GLASS + HUMP - 9.4 - ROLL_PLATE - 0.3; z0 = YS_Z + MG_CASE + 0.9
    s.cyl("Hood", (x0, 0, ROLL_Z), 2 * r, x1 - x0, "new", B, axis="X"); s.chamfer("Hood back", B, [(x0, 0, ROLL_Z + r)], 10.0)
    s.cyl("Room", (x0 + w, 0, ROLL_Z), 2 * (r - w), x1 - x0, "new", "Room", axis="X"); s.chamfer("Room back", "Room", [(x0 + w, 0, ROLL_Z + r - w)], 9.3)
    s.combine("Room", B, ["Room"], "cut")
    s.box("Under", (-60, -60, 0), (60, 60, z0), "cut", B)
    s.cyl("Side screws", (0, -60, SK0 + 4.4), 2.6, 120, "cut", B, axis="Y")
    for a in (0, 120, 240):                             # it breathes, and the servo's wire leaves, through three arcs
        s.sketch("Back arcs", plane="YZ", offset=x0 - 1); s.arcslot((0, ROLL_Z), 10.5, a + 40, a + 140, 2.4); s.finish(); s.extrude("Back arcs", 5, "cut", B)


def gauge(s, B="Gauge"):
    """Printed first: every size that was not measured, in one flat plate, with the same allowances as the real parts."""
    t = 4.0
    s.box("Plate", (-76, -44, 0), (76, 44, t), "new", B)
    s.box("Phone notch", (-HX, 34, -1), (HX, 45, t + 1), "cut", B)
    x, y, e = -50.0, 16.0, 0.25                         # MG996R: its case, and its four screws
    s.box("MG996R", (x - MG_L / 2 - e + 5, y - MG_W / 2 - e, -1), (x + MG_L / 2 + e + 5, y + MG_W / 2 + e, t + 1), "cut", B)
    for i in (-1, 1):
        for j in (-1, 1): rod(s, "MG996R screw", (x + 5 + i * MG_HX, y + j * MG_HY), M3, -1, t + 1, "cut", B)
    x, e = 30.0, 0.2                                    # MG90S
    s.box("MG90S", (x - SG_L / 2 - e, y - SG_W / 2 - e, -1), (x + SG_L / 2 + e, y + SG_W / 2 + e, t + 1), "cut", B)
    for i in (-1, 1): rod(s, "MG90S screw", (x + i * SG_HX, y), 1.8, -1, t + 1, "cut", B)
    x, a = 62.0, OPENING / 2                            # one switch, in the key plate's own thickness
    s.box("Switch room", (x - 9.5, y - 9.5, -1), (x + 9.5, y + 9.5, t - PLATE_T), "cut", B); s.box("Switch opening", (x - a, y - a, 0), (x + a, y + a, t + 1), "cut", B)
    s.chamfer("Entry", B, [(x + i * a, y, t) for i in (-1, 1)] + [(x, y + i * a, t) for i in (-1, 1)], ENTRY)
    rod(s, "6806 seat", (-46, -20), B68[1] + FIT, -1, 3, "cut", B); rod(s, "6806 through", (-46, -20), 36, -1, t + 1, "cut", B)
    rod(s, "6806 spigot", (4, -20), B68[0] - 0.05, -5, 1, "join", B); rod(s, "608 seat", (4, -20), B60[1] + FIT, -6, 2, "cut", B); rod(s, "608 through", (4, -20), 16, -6, t + 1, "cut", B)
    rod(s, "Insert", (30, -20), INS_D, -1, t + 1, "cut", B); rod(s, "M3", (40, -20), M3, -1, t + 1, "cut", B); rod(s, "M8", (55, -20), M8, -1, t + 1, "cut", B)
    rod(s, "LED", (30, -34), LED_WIN, -1, t + 1, "cut", B)
