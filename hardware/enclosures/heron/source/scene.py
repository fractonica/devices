"""What stands where. place(pose) gives {name: (mesh key, 3x3, translation, colour, group)}; stand-ins are what is not printed.

Run it with: uv run --with trimesh,shapely,numpy scene.py   (writes build/scene.json and build/standin-*.stl for render.py)
"""
import json, sys
import numpy as np

import mech
from build import *
from mech import FACE, NECK, frames, rot

TERM = HERE.parents[1] / "terminal/source/build"        # the terminal's caps and beads
SHOW_DESK = 30.0


def extra_frames(F, pose):
    """The frames that hang on others."""
    out = dict(F)
    out["clamp"] = (NECK, np.zeros(3))
    out["pad"] = (rx(180), np.array([-BR + 26, 0, -SHOW_DESK])); out["knob"] = (FLAT, np.array([-BR + 26, 0, -SHOW_DESK - 82]))
    R, t = F["head"]; e = pose.get("ears", 0)
    for g, k in ((1, "ear+"), (-1, "ear-")):
        m = np.array([[0, 0, g], [0, 1, 0], [-g, 0, 0]], float) @ rot("z", g * -e)
        out[k] = (R @ m, R @ [g * 42.6, EAR_Y, EAR_Z] + t)
    R, t = F["link2"]
    for i, al in enumerate(P.TONGUES):
        m = rot("z", 90 - al); out[f"tongue{i}"] = (R @ m, t + R @ m @ [14.0, 0, 0])
    return out


def standins():
    """{key: trimesh}, each in the frame it moves with, and {key: (frame, colour)}."""
    import trimesh as tm
    from shapely.geometry import Polygon, box as sbox
    def B(lo, hi): return tm.creation.box(bounds=[np.minimum(lo, hi), np.maximum(lo, hi)])
    def C(c, r, a, b, axis="z"):
        m = tm.creation.cylinder(radius=r, height=abs(b - a), sections=48); m.apply_translation([0, 0, (a + b) / 2])
        if axis == "x": m.apply_transform(tm.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
        if axis == "y": m.apply_transform(tm.transformations.rotation_matrix(-math.pi / 2, [1, 0, 0]))
        m.apply_translation(c); return m
    def ring(c, sizes, a, b, axis="z"):
        m = tm.creation.annulus(r_min=sizes[0] / 2, r_max=sizes[1] / 2, height=abs(b - a), sections=64); m.apply_translation([0, 0, (a + b) / 2])
        if axis == "x": m.apply_transform(tm.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
        m.apply_translation(c); return m
    def N(c, z0):                                       # a NEMA 17 body: square with its corners cut
        h, k = NEMA / 2, 4.0; m = tm.creation.extrude_polygon(Polygon([(h - k, -h), (h, -h + k), (h, h - k), (h - k, h), (-h + k, h), (-h, h - k), (-h, -h + k), (-h + k, -h)]), NEMA_L)
        m.apply_translation([*c, z0]); return m
    J = tm.util.concatenate
    out = {}
    p = sbox(-PH_W / 2 + PH_R, -PH_H / 2 + PH_R, PH_W / 2 - PH_R, PH_H / 2 - PH_R).buffer(PH_R, quad_segs=12)
    ph = tm.creation.extrude_polygon(p, PH_T); ph.apply_translation([0, 0, -PH_T]); out["phone"] = (ph, "head", "glass")
    out["pop-up camera"] = (B((-26, PH_H / 2 - 1, -PH_T + 0.6), (-8, PH_H / 2 + 11, -1.2)), "head", "alu")
    out["usb plug"] = (J([B((-6, -PH_H / 2 - 9.5, -PH_T / 2 - 3), (6, -PH_H / 2, -PH_T / 2 + 3)), B((-6, -PH_H / 2 - 9.5, -PH_T / 2 - 3), (24, -PH_H / 2 - 4, -PH_T / 2 + 3))]), "head", "white")
    for g, n in ((1, "right"), (-1, "left")):
        w = g * CK1
        out[f"motor {n}"] = (J([N((0, -MOT), min(w, w + g * NEMA_L)), C((0, -MOT, 0), 2.5, w, w - g * NEMA_SHAFT), C((0, -MOT, 0), 11, w, w - g * 2)]), "turret", "dark")
        out[f"pulley {n}"] = (J([C((0, -MOT, 0), PUL_R, g * MID - 5, g * MID + 5), C((0, -MOT, 0), PUL_FL, g * MID + 3.6, g * MID + 5), C((0, -MOT, 0), PUL_FL, g * MID - 5, g * MID - 3.6), C((0, -MOT, 0), PUL_FL, g * (MID + 4), g * (MID + 10))]), "turret", "alu")
    a = rot("z", YAW_A); mt = J([N((YMOT, 0), DECK0 - NEMA_L), C((YMOT, 0, 0), 2.5, DECK0, DECK0 + 20), C((YMOT, 0, 0), 11, DECK0, DECK0 + 2)])
    pl = J([C((YMOT, 0, 0), PUL_R, YMID - 5, YMID + 5), C((YMOT, 0, 0), PUL_FL, YMID - 5, YMID - 3.6), C((YMOT, 0, 0), PUL_FL, YMID + 3.6, YMID + 5), C((YMOT, 0, 0), PUL_FL, YMID - 10, YMID - 4)])
    T = np.eye(4); T[:3, :3] = a; mt.apply_transform(T); pl.apply_transform(T)
    out["motor yaw"] = (mt, "base", "dark"); out["pulley yaw"] = (pl, "base", "alu")
    out["bearings yaw"] = (J([ring((0, 0, 0), B68, DECK1 - 7, DECK1), ring((0, 0, 0), B68, P.HUB0 + 1, P.HUB0 + 8)]), "base", "alu")
    for y, nm in ((0, "shoulder"), (L1, "elbow")): out[f"bearing 6806 {nm}"] = (ring((0, y, 0), B68, IN1, IN1 + 7), "link1", "alu")
    out["bearings 608 link"] = (J([ring((0, 0, 0), B60, -27.5, -20.5), ring((0, 0, 0), B60, -12.5, -5.5), ring((0, L1, 0), B60, -12.5, -5.5)]), "link1", "alu")
    out["bearings 608 idler"] = (J([ring((0, 0, 0), B60, -4.5, 2.5), ring((0, 0, 0), B60, 18, 25)]), "idler", "alu")
    out["axle shoulder"] = (J([C((0, 0, 0), 4, -42, 42), C((0, 0, 0), 6.5, 34.5, 40), C((0, 0, 0), 6.5, -41, -34.5)]), "turret", "alu")
    out["axle elbow"] = (J([C((0, 0, 0), 4, -26, 26), C((0, 0, 0), 6.5, 20, 25), C((0, 0, 0), 6.5, -25, -20)]), "link2", "alu")
    y0 = -MG_AX                                         # the nod servo, in the wrist's frame: shaft along the robot's right
    b0 = W2 - MG_TAB1
    out["servo nod"] = (J([B((-MG_W / 2, y0 - MG_L / 2, b0), (MG_W / 2, y0 + MG_L / 2, b0 + MG_CASE)), B((-MG_W / 2, y0 - MG_TABL / 2, b0 + MG_TAB0), (MG_W / 2, y0 + MG_TABL / 2, b0 + MG_TAB1)), C((0, 0, 0), 3, b0 + MG_CASE, b0 + MG_TOP)]), "wrist", "dark")
    out["horn nod"] = (C((0, -29.4, 0), 10.5, 0, 2.6, "y"), "atlas", "alu")
    xs = YAW_X - MG_AX
    out["servo turn"] = (J([B((xs - MG_L / 2, -MG_W / 2, YS_Z), (xs + MG_L / 2, MG_W / 2, YS_Z + MG_CASE)), B((xs - MG_TABL / 2, -MG_W / 2, YS_Z + MG_TAB0), (xs + MG_TABL / 2, MG_W / 2, YS_Z + MG_TAB1)), C((YAW_X, 0, 0), 3, YS_Z + MG_CASE, YS_Z + MG_TOP)]), "atlas", "dark")
    out["horn turn"] = (C((0, 0, 0), 10.5, SK0_(), SK0_() - 3), "skull", "alu")
    rx0 = GLASS + HUMP - 9.4; xf = rx0 - ROLL_PLATE; f = xf + SG_CASE - SG_TAB1 # ears against the front plate's back
    out["servo roll"] = (J([B((f - SG_CASE, -SG_AX - SG_L / 2, ROLL_Z - SG_W / 2), (f, -SG_AX + SG_L / 2, ROLL_Z + SG_W / 2)), B((xf - 2.5, -SG_AX - SG_TABL / 2, ROLL_Z - SG_W / 2), (xf, -SG_AX + SG_TABL / 2, ROLL_Z + SG_W / 2)), C((0, 0, ROLL_Z), 5.8, f, f + 4.3, "x"), C((0, 0, ROLL_Z), 2.3, f, f + SG_TOP - SG_CASE, "x")]), "skull", "servo")
    out["bearing roll"] = (ring((0, 0, ROLL_Z), B68, rx0 + 0.2, rx0 + 7.2, "x"), "skull", "alu")
    for g, n in ((1, "right"), (-1, "left")):
        top = g * (28.4 + 0.0 + SG_CASE - SG_TAB0)      # ears of the servo on the rib's outer face
        top = g * (28.4 + SG_CASE - SG_TAB0)
        yc = EAR_Y - SG_AX
        out[f"servo ear {n}"] = (J([B((top - g * SG_CASE, yc - SG_L / 2, EAR_Z - SG_W / 2), (top, yc + SG_L / 2, EAR_Z + SG_W / 2)), B((g * 28.4, yc - SG_TABL / 2, EAR_Z - SG_W / 2), (g * 30.9, yc + SG_TABL / 2, EAR_Z + SG_W / 2)), C((0, EAR_Y, EAR_Z), 5.8, top, top + g * 4.3, "x"), C((0, EAR_Y, EAR_Z), 2.3, top, top + g * 7.5, "x")]), "head", "servo")
    z = LIP_H - SEAT
    out["switches"] = (J([m for x, y in P.KEY_AT for m in (B((x - 7.8, y - 7.8, z), (x + 7.8, y + 7.8, z + 1)), B((x - 6.8, y - 6.8, z - 5), (x + 6.8, y + 6.8, z + 6.6)), C((x, y, 0), 2, z - PIN_DROP, z), B((x - 2.8, y - 3.5, z + 6), (x + 2.8, y + 3.5, z + 10)))]), "base", "blue")
    out["board s3"] = (J([B((45 - 14, -35, FLOOR + 6), (45 + 14, 35, FLOOR + 7.6)), B((45 - 13, -33, FLOOR + 7.6), (45 + 13, 33, FLOOR + 20))]), "base", "board")
    out["board drivers"] = (J([B((-42, -45 - 14, FLOOR + 6), (28, -45 + 14, FLOOR + 7.6)), B((-37, -45 - 10, FLOOR + 7.6), (23, -45 + 10, FLOOR + 26))]), "base", "board")
    out["lights"] = (J([C((*P.bead_at(k), 0), LED_PCB / 2, RING1 - LED_SKIN - LED_FL - LED_H, RING1 - LED_SKIN - LED_FL) for k in range(BEADS)]), "base", "board")
    return out


def SK0_(): return P.SK0


def place(pose, stand=()):
    F = extra_frames(frames(**pose), pose); out = {}
    for k, (_, _, fr, col, copies) in PARTS.items():
        if k == "tongue":
            for i in range(2): out[f"tongue {i}"] = (WORK / "tongue.stl", *F[f"tongue{i}"], col, "link2")
            continue
        R, t = F[fr]
        for i, o in enumerate(copies or [(0, 0, 0)]): out[k if not i else f"{k} {i + 1}"] = (WORK / f"{k}.stl", R, t + R @ np.array(o, float), col, fr)
    for k, (fr, col) in stand: out[k] = (WORK / f"standin-{k.replace(' ', '-')}.stl", *F[fr], col, fr)
    m = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]], float)             # a cap's right is the viewer's right
    for (x, y), k in zip(P.KEY_AT, KEYS):
        c = int(k.split("-")[0]); o = np.array([(c - 3.5) * KEY, 10 + 5.5 * KEY, 0])
        for sfx, col in (("", "cap"), ("-inlay", "ink")): out[f"key {k}{sfx}"] = (TERM / f"cap-state-{k}{sfx}.stl", m, np.array([x, y, LIP_H]) - m @ o, col, "base")
    for k in range(BEADS): out[f"bead {k}"] = (TERM / "bead.stl", FLAT, np.array([*P.bead_at(k), RING1]), "bead", "base")
    return out


def write_standins():
    S = standins()
    for k, (m, fr, col) in S.items(): m.export(WORK / f"standin-{k.replace(' ', '-')}.stl")
    return [(k, (fr, col)) for k, (m, fr, col) in S.items()]


# the poses of the pictures and of the fit check
POSES = {"awake": mech.AWAKE, "rest": dict(yaw=0, a1=REST[0], a2=REST[1], pitch=-38, ears=-70), "curious": dict(yaw=-24, a1=6, a2=62, pitch=4, hyaw=-16, roll=22, ears=20),
         "tall": dict(yaw=0, a1=0, a2=4, pitch=8, hyaw=20, ears=0), "reach": dict(yaw=35, a1=A1[1] - 2, a2=78, pitch=-32, ears=10)}

if __name__ == "__main__":
    st = write_standins()
    json.dump({n: {k: [str(p), np.asarray(R).tolist(), np.asarray(t).tolist(), c, g] for k, (p, R, t, c, g) in place(q, st).items()} for n, q in POSES.items()}, open(WORK / "scene.json", "w"))
    print(len(place(mech.AWAKE, st)), "bodies placed;", len(st), "stand-ins")
