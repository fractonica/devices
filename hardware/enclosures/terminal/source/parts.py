"""TERMINAL-1's parts. Each function writes one body in its own frame.

Pod parts (face, back): x right, y up the screen from the phone's middle, z toward the viewer from the glass.
Everything else, the deck frame: x right, y from the front edge back, z up from the deck's face.
"""
from cad import *
from glyphs import strokes
from params import *

HOME = (HX, 0.0)


# ---------------------------------------------------------------------------------------------------------- pod
def pod_outline(inset=0.0):
    """A bar whose right end is the dial: a half circle about the home button."""
    r, x0, c = DIAL_R - inset, -DK_HALF + inset, CORNER - inset
    return [("l", (x0 + c, -r), (HX, -r)), ("a", HOME, (HX, -r), (HX, r), "ccw"), ("l", (HX, r), (x0 + c, r)),
            ("a", (x0 + c, r - c), (x0 + c, r), (x0, r - c), "ccw"), ("l", (x0, r - c), (x0, -r + c)),
            ("a", (x0 + c, -r + c), (x0, -r + c), (x0 + c, -r), "ccw")]


PLUG_V = 6.5                            # half height of the plug's corridor
CH_V, CH_R, CH_DX = PLUG_V + 1.6, 30.0, PX - HX + 1.6       # the sound chambers: a sector of the dial
RIM = DIAL_R - WALL


def chamber(sign, inset=0.0):
    x, v, r = CH_DX + inset, CH_V + inset, CH_R - inset
    p = [(x, v), (math.sqrt(r * r - v * v), v), (x, math.sqrt(r * r - x * x))]
    p = [(HX + a, sign * b) for a, b in p]
    return [("l", p[0], p[1]), ("a", HOME, p[1], p[2], "ccw" if sign > 0 else "cw"), ("l", p[2], p[0])]


def corridor():
    """The plug goes straight out to the rim; the cable then follows the rim down and behind the phone."""
    i, dx, v = CH_R + 1.6, PX - HX - 0.2, PLUG_V
    a = (math.sqrt(RIM ** 2 - v * v), v)
    b = (dx, -math.sqrt(RIM ** 2 - dx * dx))
    c = (dx, -math.sqrt(i * i - dx * dx))
    d = (math.sqrt(i * i - v * v), -v)
    P = lambda p: (HX + p[0], p[1])
    return [("l", P((dx, v)), P(a)), ("a", HOME, P(a), P(b), "cw"), ("l", P(b), P(c)), ("a", HOME, P(c), P(d), "ccw"),
            ("l", P(d), P((dx, -v))), ("l", P((dx, -v)), P((dx, v)))]


LEVER_W = 9.0
LEVERS = {"Volume up": (-PH_L / 2 + VOL_UP, -1), "Volume down": (-PH_L / 2 + VOL_DN, -1), "Power": (-PH_L / 2 + POWER, 1)}
AXLE_V, AXLE_Z = 2.2, 0.1              # pivot: outward from the phone's side, and just behind the glass plane
POD_SCREWS = [(-55, 37.0), (-6, 37.0), (34, 37.0), polar(HOME, 35.4, 38)]    # all reachable from behind, pod on its neck
HOOKS = [(-62.0, -53.0), (-14.0, 0.0), (27.0, 41.0)]                       # the lower edge hooks: no driver gets there
NECK_V = (-26.0, -2.85)
NECK_X = 32.0
HOLE_X = (10.0, 26.5)                   # where the cable leaves the pod
SLOTS = [16.6, 19.2, 21.8, 24.4, 27.0]


def face(s, B="Face"):
    s.sketch("Pod outline", offset=SPLIT); s.path(pod_outline()); s.finish()
    s.extrude("Pod face", SKIN - SPLIT, body=B)
    s.chamfer("Front edge", B, [(0, DIAL_R, SKIN)], EDGE)
    s.sketch("Phone pocket", offset=SPLIT); s.path(rrect(-PX, -PV, PX, PV, PH_POCKET_R)); s.finish()
    s.extrude("Phone pocket", -SPLIT, "cut", B)
    # screen
    wx, wv = ACT_L / 2 + 0.35, ACT_W / 2 + 0.35
    s.sketch("Window", offset=-1); s.path(rrect(-wx, -wv, wx, wv, 1.0)); s.finish()
    s.extrude("Window", 5, "cut", B)
    # home button: the hole, opened out for the fingertip. A bevel, because this face prints on the bed
    s.cyl("Home hole", (*HOME, -1), 12.5, 5, "cut", B)
    s.chamfer("Home bevel", B, [(HX - 6.25, 0, SKIN)], 1.5)
    # earpiece, front camera and light sensors share one long eye
    cx = -PH_L / 2 + CAM_IN
    s.sketch("Eye", offset=-1); s.slot((cx, -10.5), (cx, 10.5), 9.0); s.finish()
    s.extrude("Eye", 5, "cut", B)
    s.chamfer("Eye bevel", B, [(cx - 4.5, 0, SKIN)], 0.9)
    # plug, cable, sound
    s.sketch("Cable corridor", offset=SPLIT); s.path(corridor()); s.finish()
    s.extrude("Cable corridor", -SPLIT, "cut", B)
    for sign, nm in ((1, "Speaker"), (-1, "Microphone")):
        s.sketch(nm + " chamber", offset=SPLIT); s.path(chamber(sign)); s.finish()
        s.extrude(nm + " chamber", -SPLIT, "cut", B)
        lo, hi = sorted((sign * 9.4, sign * 25.0))
        s.box(nm + " mouth", (PX - 0.5, lo, -6.4), (HX + CH_DX + 0.5, hi, -0.7), "cut", B)
        s.sketch(nm + " grille", offset=-1)
        for r in SLOTS:
            a0 = math.degrees(math.asin((CH_V + 1.2) / r))
            a1 = min(math.degrees(math.acos((CH_DX + 1.2) / r)), 62)
            s.arcslot(HOME, r, *((a0, a1) if sign > 0 else (-a1, -a0)), 1.3)
        s.finish()
        s.extrude(nm + " grille", 5, "cut", B)
    # levers: a notch each, and one long hole a side for the filament pin
    for nm, (x, sign) in LEVERS.items():
        lo, hi = sorted((sign * PH_W / 2, sign * (DIAL_R + 1)))
        s.box(nm + " notch", (x - LEVER_W / 2 - 0.3, lo, SPLIT - 1), (x + LEVER_W / 2 + 0.3, hi, SKIN + 1), "cut", B)
        # the phone's own button, wherever within 2 mm it really is, as the phone goes in from behind
        lo, hi = sorted((sign * (PH_W / 2 - 1), sign * (PH_W / 2 + 1.0)))
        s.box(nm + " button room", (x - 7.6, lo, SPLIT - 1), (x + 7.6, hi, -1.6), "cut", B)
    for sign, last in ((-1, LEVERS["Volume down"][0]), (1, LEVERS["Power"][0])):
        s.cyl("Lever pin hole", (-DK_HALF - 1, sign * (PH_W / 2 + AXLE_V), AXLE_Z), AXLE,
              last + LEVER_W / 2 + 6 + DK_HALF + 1, "cut", B, axis="X")
    s.box("Ring switch relief", (-PH_L / 2 + RING - 5.5, -PH_W / 2 - 1.6, SPLIT - 1), (-PH_L / 2 + RING + 5.5, -PH_W / 2 + 1, -1.8),
          "cut", B)
    for x, v in POD_SCREWS:
        s.cyl("Insert", (x, v, SPLIT - 1), INS_D, 5.6 + 1, "cut", B)      # stops 1.1 short of the lever pin
    # tongues with a nose toward the outside. Set the face on 1 mm high, slide it down, then the screws hold it there
    for x0, x1 in HOOKS:
        s.sketch("Hook", plane="YZ", offset=x0)
        p = [(-35.4, SPLIT + 0.2), (-37.4, SPLIT + 0.2), (-37.4, SPLIT - 0.8), (-38.6, SPLIT - 2.0), (-38.6, SPLIT - 2.6), (-38.0, SPLIT - 3.2), (-35.4, SPLIT - 3.2)]
        s.path([("l", p[i], p[(i + 1) % len(p)]) for i in range(len(p))]); s.finish()
        s.extrude("Hook", x1 - x0, "join", B)
    ornament_dial(s, B)


def ornament_dial(s, B, inlay=False):
    """The clock's arc ring, engraved: 13 half cycles round the dial, a bead where each whole one begins."""
    h, first, then = (INK_D, "new", "join") if inlay else (2, "cut", "cut")
    R, n = 34.0, 13
    d = 180 / n
    rr = R * math.tan(math.radians(d / 2))
    s.sketch("Dial ring", offset=SKIN - INK_D)
    for k in range(n):
        mid = -90 + (k + 0.5) * d
        c = polar(HOME, R / cosd(d / 2), mid)
        out = k % 2 == 0
        # an outward bulge runs round the far side of its small circle, an inward one round the near side
        half = 90 + d / 2 if out else 90 - d / 2
        centre = mid if out else mid + 180
        s.arcslot(c, rr, centre - half, centre + half, INK_W)
    s.finish()
    s.extrude("Dial ring", h, first, B)
    s.sketch("Beads", offset=SKIN - INK_D)
    for k in range(0, n + 1, 2):
        s.circle(polar(HOME, R, -90 + k * d), 2.2)
    s.finish()
    s.extrude("Beads", h, then, B)
    # the grille's arcs run on across the plug, engraved, so each ring reads as one line from end to end
    s.sketch("Grille rings", offset=SKIN - INK_D)
    for r in SLOTS:
        a = math.degrees(math.asin((CH_V + 1.2) / r)) - 6.5 * 16.6 / r
        s.arcslot(HOME, r, -a, a, INK_W)
    s.finish()
    s.extrude("Grille rings", h, first, B + " rings" if inlay else B)


def back(s, B="Back"):
    H = SPLIT - BACK
    floor = BACK + BACK_T
    s.sketch("Pod outline", offset=BACK); s.path(pod_outline()); s.finish()
    s.extrude("Pod back", H, body=B)
    s.chamfer("Rear edge", B, [(0, DIAL_R, BACK)], 2.4)
    s.sketch("Phone air", offset=floor); s.path(rrect(-66.5, -30.5, 66.0, 30.5, 6)); s.finish()
    s.extrude("Phone air", 6, "cut", B)
    s.sketch("Cable corridor", offset=floor); s.path(corridor()); s.finish()
    s.extrude("Cable corridor", 6, "cut", B)
    s.sketch("Cable turn", offset=floor); s.path(rrect(44, -37.6, PX + 1, -20, (3, 0.5, 0.5, 0.5))); s.finish()
    s.extrude("Cable turn", 6, "cut", B)
    # sound guides: a ramp in each chamber turns the phone's end-firing sound to the front
    for sign, nm in ((1, "Speaker"), (-1, "Microphone")):
        g = nm + " guide"
        s.sketch(g, offset=SPLIT - 0.2); s.path(chamber(sign, 1.4)); s.finish()         # the face slides 1 mm as it closes
        s.extrude(g, 6.2, body=g)
        x0, x1 = HX + CH_DX + 1.0, HX + 27.0
        s.sketch(g + " slope", plane="XZ", offset=sign * 20.0 - 20)             # XZ sketches have y = -z
        s.path([("l", (x0 - 5, -SPLIT - 0.0), (x0, -SPLIT - 0.0)), ("l", (x0, -SPLIT), (x1, -SPLIT - 5.8)),
                ("l", (x1, -SPLIT - 5.8), (x1 + 9, -SPLIT - 5.8)), ("l", (x1 + 9, -SPLIT - 5.8), (x1 + 9, -SPLIT - 9)),
                ("l", (x1 + 9, -SPLIT - 9), (x0 - 5, -SPLIT - 9)), ("l", (x0 - 5, -SPLIT - 9), (x0 - 5, -SPLIT))])
        s.finish()
        s.extrude(g + " slope", 40, "cut", g)
        s.combine(g, B, [g], "join")
    # foam pads under the phone; its battery side keeps the full air gap
    for x, v in ((-46, -22), (-12, 4), (46, 24), (46, 2)):
        s.cyl("Foam pad seat", (x, v, floor - 0.2), 12, 4.5, "join", B)
    # rear camera, microphone and flash
    cx = -PH_L / 2 + RCAM_IN
    s.sketch("Camera collar", offset=floor - 0.2); s.slot((cx, 8), (cx, 20), 24.4); s.finish()
    s.extrude("Camera collar", 4.5, "join", B)
    s.sketch("Camera eye", offset=BACK - 1); s.slot((cx, 8), (cx, 20), 21.4); s.finish()
    s.extrude("Camera eye", 9, "cut", B)
    s.chamfer("Camera bevel", B, [(cx - 10.7, 14, BACK)], 1.0)
    # vents: the dial's rings, carried on across the back
    s.sketch("Vents", offset=BACK - 1)
    for r in (42, 50, 58, 66, 74, 82, 90):
        a0, a1 = math.degrees(math.asin(14.5 / r)), math.degrees(math.asin(28.5 / r))
        s.arcslot(HOME, r, 180 - a1, 180 - a0, 2.2)
    s.finish()
    s.extrude("Vents", 4, "cut", B)
    for x, v in POD_SCREWS:
        s.cyl("Screw", (x, v, BACK - 1), M3, 10, "cut", B)
        s.cyl("Screw head", (x, v, BACK - 1), 5.9, 4.2, "cut", B)         # M3 x 8 cap screw, 3.2 deep
        # its ceiling prints as two short bridges, one across the other, so it needs no support
        s.box("Screw bridge", (x - M3 / 2, v - 2.4, BACK + 3.1), (x + M3 / 2, v + 2.4, BACK + 3.4), "cut", B)
        s.box("Screw bridge", (x - M3 / 2, v - M3 / 2, BACK + 3.3), (x + M3 / 2, v + M3 / 2, BACK + 3.6), "cut", B)
    for x0, x1 in HOOKS:                    # the face's tongues: room to drop in 1 mm high, and a 45 degree ledge over the nose
        s.sketch("Hook slot", plane="YZ", offset=x0 - 0.4)
        p = [(-34.1, SPLIT + 1), (-37.65, SPLIT + 1), (-37.65, SPLIT - 0.65), (-38.85, SPLIT - 1.85), (-38.85, SPLIT - 3.5), (-34.1, SPLIT - 3.5)]
        s.path([("l", p[i], p[(i + 1) % len(p)]) for i in range(len(p))]); s.finish()
        s.extrude("Hook slot", x1 - x0 + 0.8, "cut", B)
    for x in (-NECK_X, NECK_X):
        for v in NECK_V:
            s.cyl("Neck pad", (x, v, floor - 0.2), 11, 1.7, "join", B)
            s.cyl("Neck screw", (x, v, BACK - 1), M3, 8, "cut", B)
            s.cmd("solid.cone", base=[x, v, floor + 1.5 - 1.8], radius=1.7, top_radius=3.5, height=1.81,
                  operation="cut", targets=[B], name=s.uid("Neck screw head"))
    # the moon's wires: out here, into the groove of its arm
    s.sketch("Moon wires", offset=BACK - 1); s.slot(*MOON_WIRES, 7.0); s.finish()
    s.extrude("Moon wires", 4, "cut", B)
    d = lambda k: -DIAL_R + k
    s.sketch("Cable hole", offset=BACK - 1); s.path(rrect(HOLE_X[0], d(14), HOLE_X[1], d(27), 3)); s.finish()
    s.extrude("Cable hole", 4, "cut", B)


# --------------------------------------------------------------------------------------------------------- moon
MOON = polar(HOME, DIAL_R + MOON_GAP + MOON_R, MOON_A)          # in the pod's frame, the same distance from the dial all round
LCD_C = (MOON[0], MOON[1] + MOON_UP)                            # the picture's centre
LCD_Z = SKIN - MOON_SKIN                                        # its glass
MOON_BACK = BACK - MOON_T
MOON_SCREWS = [(MOON[0] + sx * 22.3, MOON[1] - 2.3) for sx in (-1, 1)]
MOON_SEAT = SPLIT - 5.0                                         # under the heads of its own two screws, M3 x 10
ARM_SEAT = BACK - 1.4                                           # under the heads of the two screws shared with the pod, M3 x 12
MOON_WIRES = ((57.0, 24.0), (62.5, 24.0))
MOON_ARM = [POD_SCREWS[2], POD_SCREWS[3]]                       # the pod's screws that also hold the arm


def moon_face(s, B="Moon face"):
    """The round display's front. The module is a disc with a tab below for its header; the disc's middle is lower
    than the picture's, so the rim grows into a crescent that covers the tab."""
    s.cyl("Moon", (*MOON, SPLIT), 2 * MOON_R, SKIN - SPLIT, body=B)
    s.chamfer("Front edge", B, [(MOON[0], MOON[1] - MOON_R, SKIN)], EDGE)
    s.cyl("Module", (*LCD_C, SPLIT - 1), LCD_W + 0.8, LCD_Z - SPLIT + 1, "cut", B)
    s.box("Module tab", (LCD_C[0] - LCD_TAB / 2, LCD_C[1] - (LCD_L - LCD_W / 2) - 0.4, SPLIT - 1), (LCD_C[0] + LCD_TAB / 2, LCD_C[1], LCD_Z), "cut", B)
    s.cyl("Picture", (*LCD_C, LCD_Z - 1), LCD_AA + 0.6, 5, "cut", B)
    s.chamfer("Picture bevel", B, [(LCD_C[0], LCD_C[1] - LCD_AA / 2 - 0.3, SKIN)], 1.0)
    for p in MOON_SCREWS:
        s.cyl("Insert", (*p, SPLIT - 1), INS_D, 5.6 + 1, "cut", B)
    ornament_moon(s, B)


def ornament_moon(s, B, inlay=False):
    """The dial's own arc ring, 13 half cycles, on the crescent."""
    h, first, then = (INK_D, "new", "join") if inlay else (2, "cut", "cut")
    R, n = 21.2, 13
    d = 180 / n
    rr = R * math.tan(math.radians(d / 2))
    s.sketch("Moon ring", offset=SKIN - INK_D)
    for k in range(n):
        mid = 180 + (k + 0.5) * d
        out = k % 2 == 0
        half = 90 + d / 2 if out else 90 - d / 2
        centre = mid if out else mid + 180
        s.arcslot(polar(LCD_C, R / cosd(d / 2), mid), rr, centre - half, centre + half, INK_W)
    s.finish()
    s.extrude("Moon ring", h, first, B)
    s.sketch("Moon beads", offset=SKIN - INK_D)
    for a in (180, 360):
        s.circle(polar(LCD_C, R, a), 2.2)
    s.finish()
    s.extrude("Moon beads", h, then, B)


def moon_back(s, B="Moon back"):
    """Its cup, and in one piece the arm that reaches behind the dial and shares two of the pod's screws."""
    top = BACK - 0.05
    r, f = DIAL_R - 0.45, 8.0                                   # just inside the pod's outline; the waist's own radius
    # one outline: along the dial, a waist, round the moon, a waist, along the dial, and back under the pod's screws
    gap = math.dist(HOME, MOON); u = (gap**2 + (r + f)**2 - (MOON_R + f)**2) / (2 * gap)
    da, db = math.degrees(math.acos(u / (r + f))), math.degrees(math.acos((gap - u) / (MOON_R + f)))
    on = lambda c, rad, a: polar(c, rad, a)
    A0, A1, A2 = 24, MOON_A - da, MOON_A + da
    w1, w2 = on(HOME, r + f, A1), on(HOME, r + f, A2)
    b1, b2 = MOON_A + 180 + db, MOON_A + 180 - db + 360
    left = (27.5, r)
    s.sketch("Arm", offset=MOON_BACK)
    s.path([("a", HOME, on(HOME, r, A0), on(HOME, r, A1), "ccw"), ("a", w1, on(HOME, r, A1), on(MOON, MOON_R, b1), "cw"),
            ("a", MOON, on(MOON, MOON_R, b1), on(MOON, MOON_R, b2), "ccw"), ("a", w2, on(MOON, MOON_R, b2), on(HOME, r, A2), "cw"),
            ("a", HOME, on(HOME, r, A2), (HX, r), "ccw"), ("l", (HX, r), left), ("l", left, (27.5, 30.0)), ("l", (27.5, 30.0), (52.0, 14.5)),
            ("l", (52.0, 14.5), (84.0, 14.5)), ("l", (84.0, 14.5), on(HOME, r, A0))])
    s.finish()
    s.extrude("Arm", top - MOON_BACK, body=B)
    zm = (top + MOON_BACK) / 2
    s.fillet("Arm corners", B, [(*left, zm), (27.5, 30.0, zm), (52.0, 14.5, zm), (*on(HOME, r, A0), zm)], 4.0)
    s.cyl("Cup", (*MOON, MOON_BACK + 1.5), 2 * MOON_R, SPLIT - MOON_BACK - 1.5, "join", B)
    mid = lambda c, rad, a, b: (*on(c, rad, (a + b) / 2), MOON_BACK)
    s.chamfer("Rear edge", B, [(MOON[0], MOON[1] + MOON_R, MOON_BACK), (*on(w1, f, MOON_A + 90), MOON_BACK), (*on(w2, f, MOON_A - 90), MOON_BACK), mid(HOME, r, A0 + 6, A1),
                                 (45, r, MOON_BACK), (27.5, 34.0, MOON_BACK), (40.0, 14.5 + 15.5 * 12 / 24.5, MOON_BACK), (68.0, 14.5, MOON_BACK)], 1.2)
    s.cyl("Cup room", (*MOON, MOON_BACK + 2.2), 2 * (MOON_R - 2.2), 30, "cut", B)
    for x, v in MOON_SCREWS:
        s.cyl("Screw column", (x, v, MOON_BACK + 1), 8.4, SPLIT - MOON_BACK - 1, "join", B)
        s.cyl("Screw", (x, v, MOON_BACK - 1), M3, 20, "cut", B)
        counterbore(s, B, x, v, MOON_BACK, MOON_SEAT)
    # four posts press the module forward through 1 mm of foam, near its edge
    for a in (45, 135, 218, 322):
        s.cyl("Post", (*polar(LCD_C, 16.0, a), MOON_BACK + 1), 5.0, LCD_Z - LCD_T - 1.0 - MOON_BACK - 1, "join", B)
    # the arm: a boss into each of the pod's screw holes, and the head's seat 1.4 mm behind the pod
    for x, v in MOON_ARM:
        s.cyl("Boss", (x, v, top - 0.2), 5.5, 3.2, "join", B)
        s.cyl("Pod screw", (x, v, MOON_BACK - 1), M3, 12, "cut", B)
        counterbore(s, B, x, v, MOON_BACK, ARM_SEAT)
    x, v = MOON_ARM[0]
    s.box("Head room", (x - 3.1, v, MOON_BACK - 1), (x + 3.1, v + 6, ARM_SEAT), "cut", B)
    s.sketch("Wire groove", offset=BACK - 2.3); s.slot((59.5, 24.0), polar(MOON, 20.0, 224), 9.5); s.finish()
    s.extrude("Wire groove", 2.3, "cut", B)


def counterbore(s, B, x, v, z, seat):
    """A head's room from the bed side. Its ceiling prints as two short bridges, one across the other."""
    s.cyl("Screw head", (x, v, z - 1), 6.2, seat - z + 1, "cut", B)
    s.box("Screw bridge", (x - M3 / 2, v - 2.5, seat - 0.1), (x + M3 / 2, v + 2.5, seat + 0.2), "cut", B)
    s.box("Screw bridge", (x - M3 / 2, v - M3 / 2, seat + 0.1), (x + M3 / 2, v + M3 / 2, seat + 0.4), "cut", B)


def lever(s, symbol, B="Lever"):
    """Profile in (outward from the phone's side, toward the viewer), extruded along the phone. It is one shape for
    all three: press the front, and the pad behind the pivot swings in and presses the phone's own button, and only that."""
    top, w = SKIN + 1.0, LEVER_W
    p = [(0.3, top), (0.3, -1.2), (1.4, -1.9), (1.4, -2.0), (0.6, -2.7), (0.6, -4.4), (1.4, -5.1), (1.4, -5.4), (1.7, -5.7), (3.4, -5.7), (3.4, -1.6), (4.2, -0.8), (4.2, 0.7),
         (5.4, 0.7), (5.4, -6.0), (7.0, -6.0), (7.0, top - 1.2), (5.8, top)]
    s.sketch("Lever"); s.path([("l", p[i], p[(i + 1) % len(p)]) for i in range(len(p))]); s.finish()
    s.extrude("Lever", w, body=B)
    s.cyl("Pivot", (AXLE_V, AXLE_Z, -1), 2.1, w + 2, "cut", B)
    # louder bulges up, quieter bulges down (the glyph's own arcs); power is a ring. Cut into the pressed face.
    c = (3.0, w / 2)
    s.cmd("sketch.create", plane={"origin": [0, top, 0], "x_dir": [1, 0, 0], "y_dir": [0, 0, 1]}, name=s.uid("Mark"))
    if symbol == "ring":
        s.circle(c, 4.2); s.circle(c, 2.6)
    else:
        # the lever's long axis is the viewer's horizontal: bulge up is toward the phone (-x here) on the lower edge
        a = 90 if symbol == "up" else -90
        s.arcslot((c[0] + (0.8 if symbol == "up" else -0.8), c[1]), 1.9, a, a + 180, 0.8)
    s.finish()
    s.cmd("solid.extrude", distance=2 * INK_D, operation="cut", targets=[B], name=s.uid("Mark"), direction="symmetric")


# --------------------------------------------------------------------------------------------------------- deck
DECK_PLATE_SCREWS = [(x, 5.4) for x in (-60, 0, 60)] + [(x, WELL_Y1 + 3.4) for x in (-51, 0, 51)]       # the rear ones between the lights
LIGHTS = [((c - 3.5) * KEY_S, LED_Y) for c in range(8)]
NECK_FEET = [(x, y) for x in (-NECK_X, NECK_X) for y in (140.0, 157.0)]
REAR = (62.0, 157.0)                    # corner screws: foot, tray and deck together
WEBS = [-1.5 * KEY_W, -0.5 * KEY_W, 0.5 * KEY_W, 1.5 * KEY_W]
PILLARS = [(x, ROWS_WIDE[r]) for x in WEBS for r in (0, 2, 4)]
TRAY_SCREWS = [(x, ROWS_WIDE[r]) for x in (WEBS[0], WEBS[3]) for r in (0, 4)]
Z_TRAY = -DK_H - TRAY_H                 # the tray's underside
Z_FLOOR = Z_TRAY + TRAY_T


def deck(s, B="Deck"):
    s.sketch("Deck outline", offset=-DK_H); s.path(rrect(-DK_HALF, 0, DK_HALF, DK_D, CORNER)); s.finish()
    s.extrude("Deck", DK_H, body=B)
    s.chamfer("Top edge", B, [(0, 0, 0)], EDGE)
    xi, r = DK_HALF - WALL, CORNER - WALL
    s.sketch("Plate recess", offset=-DK_H); s.path(rrect(-xi, WALL, xi, DK_D - WALL, r)); s.finish()
    s.extrude("Plate recess", DK_H - SEAT, "cut", B)
    s.sketch("Rear bay", offset=-SEAT - 0.1); s.path(rrect(-xi, WELL_Y1 + 9.4, xi, DK_D - WALL, (2, 2, r, r))); s.finish()
    s.extrude("Rear bay", SEAT + 0.1 - ROOF, "cut", B)
    s.sketch("Key well", offset=-SEAT - 1); s.path(rrect(-WELL_X, WELL_Y0, WELL_X, WELL_Y1, CAP_R + 0.6)); s.finish()
    s.extrude("Key well", SEAT + 3, "cut", B)
    s.chamfer("Well edge", B, [(0, WELL_Y0, 0)], 0.8)
    # the well is round in the corners, the switch flanges are square: room for them below the caps
    s.sketch("Flange room", offset=-SEAT - 0.5); s.path(rrect(-WELL_X, WELL_Y0, WELL_X, WELL_Y1, 2.0)); s.finish()
    s.extrude("Flange room", 0.5 + 7.5, "cut", B)
    for x, y in DECK_PLATE_SCREWS:
        s.cyl("Plate insert", (x, y, -SEAT - 0.1), INS_D, INS_L + 0.1, "cut", B)
    for sx in (-1, 1):
        s.cyl("Corner boss", (sx * REAR[0], REAR[1], -DK_H), 9, DK_H - ROOF + 0.5, "join", B)
        s.cyl("Corner insert", (sx * REAR[0], REAR[1], -DK_H - 0.1), INS_D, INS_L + 1.1, "cut", B)
    for x, y in NECK_FEET:
        s.cyl("Neck screw", (x, y, -ROOF - 1), M3, ROOF + 2, "cut", B)
    s.sketch("Cable drop", offset=-ROOF - 1); s.path(rrect(HOLE_X[0], 139, HOLE_X[1], 151, 3)); s.finish()
    s.extrude("Cable drop", ROOF + 2, "cut", B)
    s.box("Cable exit", (-6.5, DK_D - WALL - 1, -DK_H - 1), (6.5, DK_D + 1, -DK_H + 5.0), "cut", B)
    # a light over each top key: a round board in a pocket from below, its LED under a white bead in the deck's face.
    # The pocket's rear breaks into the bay, for the wires
    for x, y in LIGHTS:
        s.cyl("Light pocket", (x, y, -SEAT - 0.5), LED_POCKET, SEAT + 0.5 - LED_SKIN, "cut", B)
        s.cyl("Light window", (x, y, -LED_SKIN - 1), LED_WIN, LED_SKIN + 2, "cut", B)
    ornament_lip(s, B)


def bead(s, B="Bead", at=(0, 0)):
    """The light's window: print it in white. It stands in the deck's hole and the LED holds it up by its flange."""
    s.cyl("Bead flange", (*at, -LED_SKIN - LED_FL), 9.0, LED_FL, body=B)
    s.cyl("Bead", (*at, -LED_SKIN - 0.1), LED_WIN - 0.3, LED_SKIN + 0.1, "join", B)
    s.chamfer("Bead edge", B, [(at[0], at[1] - (LED_WIN - 0.3) / 2, 0)], 0.4)


def ornament_lip(s, B, inlay=False):
    """The plain wave: 25 half cycles, one for each two-stroke glyph."""
    n, x0 = 25, -2.5 * KEY_W
    d = 5 * KEY_W / n
    s.sketch("Lip wave", offset=-INK_D)
    for k in range(n):
        c = (x0 + (k + 0.5) * d, 5.1)
        s.arcslot(c, d / 2, *((0, 180) if k % 2 == 0 else (180, 360)), INK_W)
    s.finish()
    s.extrude("Lip wave", INK_D if inlay else 2, "new" if inlay else "cut", B)


def key_cells():
    """(x, y, wide) of all 33 switches: five wide rows from the front, then the eight."""
    out = [((c - 2) * KEY_W, y, True) for y in ROWS_WIDE for c in range(5)]
    return out + [((c - 3.5) * KEY_S, ROW_TOP, False) for c in range(8)]


def plate(s, B="Plate"):
    xi, r, g = DK_HALF - WALL - 0.3, CORNER - WALL - 0.3, 0.3
    z0 = -SEAT - PLATE_T
    s.sketch("Plate", offset=z0); s.path(rrect(-xi, WALL + g, xi, PLATE_Y1, (r, r, 2, 2))); s.finish()
    s.extrude("Plate", PLATE_T, body=B)
    a = OPENING / 2
    s.sketch("Switch openings", offset=z0 - 1)
    for x, y, _ in key_cells():
        s.cmd("sketch.rectangle.two_point", p0=[x - a, y - a], p1=[x + a, y + a])
    s.finish()
    s.extrude("Switch openings", PLATE_T + 2, "cut", B)
    for i, chunk in enumerate([key_cells()[k:k + 11] for k in (0, 11, 22)]):
        s.chamfer("Flange side only", B, [e for x, y, _ in chunk
                                          for e in ((x + a, y, -SEAT), (x - a, y, -SEAT), (x, y + a, -SEAT), (x, y - a, -SEAT))], LEAD)
    for x in WEBS:
        s.box("Rib", (x - 1.2, WELL_Y0 + 2, z0 - 3.5), (x + 1.2, ROWS_WIDE[4] + 7.5, z0 + 0.2), "join", B)
    for k in range(-3, 4):
        s.box("Top row rib", (k * KEY_S - 0.8, ROW_TOP - 7.5, z0 - 3.5), (k * KEY_S + 0.8, ROW_TOP + 7.5, z0 + 0.2), "join", B)
    for x, y in PILLARS:
        s.cyl("Pillar", (x, y, Z_FLOOR), 8, z0 - Z_FLOOR + 0.2, "join", B)
    for x, y in TRAY_SCREWS:
        s.cyl("Tray insert", (x, y, Z_FLOOR - 0.1), INS_D, INS_L + 1.1, "cut", B)
    for x, y in DECK_PLATE_SCREWS:
        s.cyl("Plate screw", (x, y, z0 - 1), M3, PLATE_T + 2, "cut", B)


BOBBIN = [(35.0, 142.0), (46.0, 142.0)]
BOARD = (-52.0, 134.5, 22.8, 18.2)      # ESP32-C6 or -C3 SuperMini, USB-C toward the middle
CLAMP_Y, CLAMP_X = 157.0, 11.0
EXPANDERS = [(-71.0, 126.0, -36.0, 152.0), (-28.0, 126.0, 8.0, 153.0)]      # room for the two PCF8574 boards, taped to the bay's roof


def tray(s, B="Tray"):
    s.sketch("Tray outline", offset=Z_TRAY); s.path(rrect(-DK_HALF, 0, DK_HALF, DK_D, CORNER)); s.finish()
    s.extrude("Tray", TRAY_H, body=B)
    s.chamfer("Floating edge", B, [(0, 0, Z_TRAY)], BEVEL)
    s.cmd("solid.shell", faces=[[0, 85, -DK_H]], thickness=TRAY_T, name=s.uid("Tray shell"))
    for x, y in TRAY_SCREWS:
        s.cyl("Tray screw", (x, y, Z_TRAY - 1), M3, TRAY_T + 2, "cut", B)
        s.cmd("solid.cone", base=[x, y, Z_TRAY - 0.01], radius=3.3, top_radius=1.7, height=1.7,
              operation="cut", targets=[B], name=s.uid("Tray screw head"))
    for sx in (-1, 1):
        s.cyl("Corner pillar", (sx * REAR[0], REAR[1], Z_FLOOR - 0.5), 9, -DK_H - Z_FLOOR + 0.5, "join", B)
        s.cyl("Corner screw", (sx * REAR[0], REAR[1], Z_TRAY - 1), M3, TRAY_H + 3, "cut", B)
    # slack cable winds round this; the deck's roof is 1.5 above it, so a loop cannot climb off
    h = -ROOF - 1.5 - Z_FLOOR
    s.sketch("Bobbin", offset=Z_FLOOR - 0.3); s.slot(*BOBBIN, 20); s.slot(*BOBBIN, 15.2); s.finish()
    s.cmd("solid.extrude", distance=h + 0.3, operation="join", targets=[B], name=s.uid("Bobbin"),
          profiles=[{"point": [BOBBIN[0][0], BOBBIN[0][1] + 8.8]}])
    # controller: four corner posts, a slot for its USB plug toward the middle
    bx, by, bl, bw = BOARD
    for i in (-1, 1):
        for j in (-1, 1):
            cx, cy = bx + i * (bl / 2 + 0.25), by + j * (bw / 2 + 0.25)
            s.box("Board corner", (min(cx - i * 2.4, cx + i * 1.6), min(cy - j * 2.4, cy + j * 1.6), Z_FLOOR - 0.5),
                  (max(cx - i * 2.4, cx + i * 1.6), max(cy - j * 2.4, cy + j * 1.6), Z_FLOOR + 6.4), "join", B)
    s.box("Board bed", (bx - bl / 2 - 0.25, by - bw / 2 - 0.25, Z_FLOOR + 3.0), (bx + bl / 2 + 0.25, by + bw / 2 + 0.25, Z_FLOOR + 9), "cut", B)
    # strain relief: a saddle the clamp screws down on
    top = -DK_H + 0.8
    s.box("Cable saddle", (-16, CLAMP_Y - 4, Z_FLOOR - 0.5), (16, CLAMP_Y + 4, top), "join", B)
    for x in (-CLAMP_X, CLAMP_X):
        s.cyl("Clamp insert", (x, CLAMP_Y, top - INS_L), INS_D, INS_L + 1, "cut", B)
    for x in (-3.0, 3.0):
        s.cyl("Cable groove", (x, CLAMP_Y - 5, top), CABLE, 10, "cut", B, axis="Y")
        s.cyl("Cable cradle", (x, DK_D - TRAY_T - 1, top), CABLE + 0.8, TRAY_T + 2, "cut", B, axis="Y")


def clamp(s, B="Clamp"):
    """Two cables, gripped: half grooves with a cross ridge that bites the jacket."""
    z = -DK_H + 0.8 + 0.5
    s.box("Clamp", (-16, CLAMP_Y - 4, z), (16, CLAMP_Y + 4, z + 4.5), body=B)
    s.fillet("Clamp ends", B, [(sx * 16, CLAMP_Y + sy * 4, z + 2.25) for sx in (-1, 1) for sy in (-1, 1)], 3.9)
    for x in (-3.0, 3.0):
        s.cyl("Cable groove", (x, CLAMP_Y - 5, z - 0.5 + 0.1), CABLE, 4.2, "cut", B, axis="Y")
        s.cyl("Cable groove", (x, CLAMP_Y + 0.8, z - 0.5 + 0.1), CABLE, 4.2, "cut", B, axis="Y")
        s.cyl("Ridge gap", (x, CLAMP_Y - 1, z - 0.5 - 0.3), CABLE, 2, "cut", B, axis="Y")
    for x in (-CLAMP_X, CLAMP_X):
        s.cyl("Clamp screw", (x, CLAMP_Y, z - 1), M3, 8, "cut", B)


FOOT_Y = (150.5, 164.0)


def foot(s, B="Foot"):
    """The rear foot sets the typing angle. Its sole lies on the table when the front rests on 2 mm rubber dots."""
    t = math.tan(math.radians(TILT))
    zt = lambda y: Z_TRAY - 2.0 - (y - 18.0) * t                 # the table, seen from the deck
    rub = 2.0                                                    # rubber under the rear foot too
    y0, y1 = FOOT_Y
    s.sketch("Foot", plane="YZ")
    s.path([("l", (y0, Z_TRAY), (y1, Z_TRAY)), ("l", (y1, Z_TRAY), (y1 - 1.5, zt(y1 - 1.5) + rub)),
            ("l", (y1 - 1.5, zt(y1 - 1.5) + rub), (y0 + 1.5, zt(y0 + 1.5) + rub)), ("l", (y0 + 1.5, zt(y0 + 1.5) + rub), (y0, Z_TRAY))])
    s.finish()
    s.extrude("Foot", 2 * 67.0, body=B, symmetric=True)
    # an arch: one half cycle, feet at both ends
    low = zt(y1) + rub
    chord, rise = 52.0, abs(low - Z_TRAY) - 4.0
    R = (chord ** 2 + rise ** 2) / (2 * rise)
    s.cyl("Arch", (0, y0 - 5, low + rise - R), 2 * R, y1 - y0 + 10, "cut", B, axis="Y")
    for sx in (-1, 1):
        s.cyl("Foot screw", (sx * REAR[0], REAR[1], Z_TRAY - 20), M3, 25, "cut", B)
        s.cyl("Foot screw head", (sx * REAR[0], REAR[1], Z_TRAY - 22.5), 6.6, 20, "cut", B)


# --------------------------------------------------------------------------------------------------------- neck
VH = (cosd(LEAN), sind(LEAN))           # up the screen, in the deck's (y, z)
WH = (-sind(LEAN), cosd(LEAN))          # toward the viewer


def podpt(v, w):
    """Pod (v, w) to the deck's (y, z)."""
    oy = POD_Y + DIAL_R * VH[0] - BACK * WH[0]
    oz = POD_Z + DIAL_R * VH[1] - BACK * WH[1]
    return oy + v * VH[0] + w * WH[0], oz + v * VH[1] + w * WH[1]


def neck(s, B="Neck"):
    e = lambda d, w=0.0: podpt(-DIAL_R + d, BACK + w)
    p1, p2, p3 = e(8), e(50), e(50, -5)
    p0, p4 = (p1[0], 0.0), (166.0, 0.0)
    mid = (160.8, 17.0)
    (ax, ay), (bx, by), (cx, cy) = p3, mid, p4
    D = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    ux = ((ax**2 + ay**2) * (by - cy) + (bx**2 + by**2) * (cy - ay) + (cx**2 + cy**2) * (ay - by)) / D
    uy = ((ax**2 + ay**2) * (cx - bx) + (bx**2 + by**2) * (ax - cx) + (cx**2 + cy**2) * (bx - ax)) / D
    s.sketch("Neck", plane="YZ")
    s.path([("l", p0, p4), ("a", (ux, uy), p4, p3, "cw"), ("l", p3, p2), ("l", p2, p1), ("l", p1, p0)])
    s.finish()
    s.extrude("Neck", 84, body=B, symmetric=True)
    s.chamfer("Neck edges", B, [(sx * 42, *mid) for sx in (-1, 1)], 2.0)
    t1, t2 = e(14, 0.5), e(27, 0.5)
    s.sketch("Cable way", plane="YZ", offset=HOLE_X[0])
    s.path([("l", (139, -0.5), (151, -0.5)), ("l", (151, -0.5), t2), ("l", t2, t1), ("l", t1, (139, -0.5))])
    s.finish()
    s.extrude("Cable way", HOLE_X[1] - HOLE_X[0], "cut", B)
    for x, y in NECK_FEET:
        s.cyl("Foot insert", (x, y, -0.1), INS_D, INS_L + 1.1, "cut", B)
    for x in (-NECK_X, NECK_X):
        for v in NECK_V:
            q = podpt(v, BACK + 0.1)
            s.cyl("Pod insert", (x, *q), INS_D, INS_L + 0.3, "cut", B, axis=[0, -WH[0], -WH[1]])


# --------------------------------------------------------------------------------------------------------- caps
Z_PAD = -SEAT + STEM_H + RISE           # pad underside at rest, over the deck's face


def cap_blank(s, wide, B, at=(0, 0), z=None):
    """Pad and reinforced socket, exactly as Drinkey/features.py makes it, turned press face up."""
    z = Z_PAD if z is None else z
    x, y = at
    hx, hy = ((KEY_W if wide else KEY_S) - CAP_GAP) / 2, (KEY_S - CAP_GAP) / 2
    s.sketch("Pad", offset=z); s.path(rrect(x - hx, y - hy, x + hx, y + hy, CAP_R)); s.finish()
    s.extrude("Pad", PAD, body=B)
    s.chamfer("Press edge", B, [(x, y - hy, z + PAD)], CAP_CH)
    a, b, h = POST_X / 2, POST_Y / 2, RISE + REACH
    g, c = GAP / 2, CROSS / 2
    signs = [(i, j) for i in (-1, 1) for j in (-1, 1)]
    s.box("Post", (x - a, y - b, z - h), (x + a, y + b, z), "join", B)
    s.fillet("Guard clearance", B, [(x + i * a, y + j * b, z - h / 2) for i, j in signs], POST_R)
    s.fillet("Root blend", B, [(x, y - b, z)], POST_FIL)
    s.box("Closed X slot", (x - c, y - g, z - h - 0.1), (x + c, y + g, z - RISE), "cut", B)
    s.box("Open Y slot", (x - g, y - b - 0.1, z - h - 0.1), (x + g, y + b + 0.1, z - RISE), "cut", B)
    s.chamfer("Socket lead in", B, [(x + i * u, y + j * v, z - h) for i, j in signs
                                    for u, v in ((g, (b + g) / 2), ((c + g) / 2, g))], ENTRY)


def ink(s, value, count, dotted, at, z):
    """One sketch with the glyph's strokes, centred on the cap. One-stroke glyphs all keep the dot's room, so the
    eight sit on one line."""
    u = GLYPH_U2 if count == 2 else GLYPH_U1
    x, y = at
    mid = 2.5 if count == 2 else (5.15 - 2.05) / 2
    X, Y = (lambda gx: x + gx * u), (lambda gy: y - (gy - mid) * u)
    s.sketch("Glyph", offset=z)
    for k in strokes(value, count, dotted):
        if k[0] == "line":
            s.slot((X(k[1]), Y(k[2])), (X(k[3]), Y(k[4])), INK_W)
        elif k[0] == "arc":
            s.arcslot((X(k[1]), Y(k[2])), k[3] * u, *((0, 180) if k[4] == "up" else (180, 360)), INK_W)
        else:
            s.circle((X(k[1]), Y(k[2])), 2 * k[3] * u + 0.3)
    s.finish()


def cap(s, value, count, dotted, B, at=(0, 0), z=None, inlay=None):
    z = Z_PAD if z is None else z
    cap_blank(s, count == 2, B, at, z)
    ink(s, value, count, dotted, at, z + PAD - INK_D)
    s.extrude("Glyph", 1.5, "cut", B)
    if inlay:
        ink(s, value, count, dotted, at, z + PAD - INK_D)
        s.extrude("Inlay", INK_D, body=inlay)


# ------------------------------------------------------------------------------------------------------- gauges
def keep(s, B, segs, z0, z1):
    """Cut a real part down to what lies inside an outline, between two heights."""
    s.sketch("Gauge", offset=z0); s.path(segs); s.finish()
    s.extrude("Gauge", z1 - z0, body="Gauge tool")
    s.combine("Gauge", B, ["Gauge tool"], "intersect")


def gauge_phone(s, B="Gauge phone"):
    """The front of the pod as a thin tray: does the phone drop in, do the window, eye, home hole and buttons line up."""
    face(s, B)
    keep(s, B, rrect(-PX - 0.85, -PV - 0.85, PX + 2.5, PV + 0.85, 3), BTN_W - 1.6, 1.2)


GAUGE_KEY = (-DK_HALF - 1, -1.0, -1.5 * KEY_W - 1.4, BORDER + KEY_S)


def gauge_deck(s, B="Gauge deck"):
    deck(s, B); x0, y0, x1, y1 = GAUGE_KEY
    keep(s, B, rrect(x0, y0, x1, y1, 0), -DK_H - 1, 1)


def gauge_light(s, B="Gauge light"):
    """One light's pocket and window."""
    deck(s, B); x, y = LIGHTS[0]
    keep(s, B, rrect(x - 7.6, WELL_Y1 + 0.2, x + 7.6, y + 7.6, 0), -9, 1)


def gauge_plate(s, B="Gauge plate"):
    plate(s, B); x0, y0, x1, y1 = GAUGE_KEY
    keep(s, B, rrect(x0, y0, x1, y1, 0), Z_FLOOR - 1, 1)
