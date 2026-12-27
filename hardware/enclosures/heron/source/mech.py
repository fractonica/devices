"""python3 mech.py   Where everything is for a pose, what it weighs, and what each motor must hold.

World: x forward, y the robot's left, z up from the desk. Link angles are absolute, from straight up, + forward: the
elbow's belt runs over an idler on the shoulder's axle, so the upper link keeps its angle while the lower one moves.
"""
import itertools, json
from pathlib import Path

import numpy as np

from params import *

HERE = Path(__file__).resolve().parent
G = 9.81
sind = lambda a: math.sin(math.radians(a))
cosd = lambda a: math.cos(math.radians(a))
AWAKE = dict(yaw=0, a1=-14, a2=38, pitch=0, hyaw=0, roll=0, ears=0)


def rot(axis, a):
    c, s = cosd(a), sind(a)
    return np.array({"x": [[1, 0, 0], [0, c, -s], [0, s, c]], "y": [[c, 0, s], [0, 1, 0], [-s, 0, c]], "z": [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis], float)


NECK = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)      # neck frame (forward, up, robot's right) to world
FACE = np.array([[0, 0, 1], [1, 0, 0], [0, 1, 0]], float)       # head frame (viewer's right, up, to the viewer) to world


def frames(yaw=0, a1=0, a2=0, pitch=0, hyaw=0, roll=0, **_):
    """{frame: (R, t)}. pitch is the head's own, + looks up; hyaw + looks to the robot's left; roll + tips to its left."""
    Rb = rot("z", yaw); sh = np.array([0, 0, HS])
    el = sh + Rb @ [L1 * sind(a1), 0, L1 * cosd(a1)]
    wr = el + Rb @ [L2 * sind(a2), 0, L2 * cosd(a2)]
    Ra = Rb @ rot("y", -pitch)
    Ro = Ra @ rot("z", hyaw)
    Rh = Ro @ rot("x", -roll)
    ax = wr + Ra @ [YAW_X, 0, 0]
    return {"base": (np.eye(3), np.zeros(3)), "turn": (Rb, np.zeros(3)), "turret": (Rb @ NECK, sh),
            "link1": (Rb @ rot("y", a1) @ NECK, sh), "idler": (Rb @ rot("y", a2) @ NECK, sh),
            "link2": (Rb @ rot("y", a2) @ NECK, el), "wrist": (Rb @ rot("y", a2) @ NECK, wr),
            "atlas": (Ra, wr), "skull": (Ro, ax), "head": (Rh @ FACE, ax + Ro @ [GLASS, 0, ROLL_Z])}


def masses():
    """[(name, grams, frame, centre)]. Printed parts come from build/mass.json when it is there."""
    m = [("phone", PH_G, "head", (0, 0, -PH_T / 2)), ("ear servos", 2 * SG_G, "head", (0, EAR_Y, EAR_Z)),
         ("roll bearing", 26, "head", (0, 0, -31.5)), ("roll servo", SG_G, "skull", (3, 0, ROLL_Z)),
         ("yaw servo + horn", MG_G + 5, "atlas", (YAW_X - 8, 0, YS_Z + 20)), ("pitch servo + horn", MG_G + 5, "wrist", (0, -8, 0)),
         ("cable and wires in the head", 30, "skull", (10, 0, 60)), ("cable on the neck", 25, "link2", (-20, 60, 0)),
         ("elbow bearings, bolt", 60, "link2", (0, 0, 0)), ("tendon belt", 5, "link1", (0, 75, 0))]
    f = HERE / "build/mass.json"
    if f.exists():
        m += [(k, g, fr, tuple(c)) for k, g, fr, c in json.loads(f.read_text())]
    else:
        m += [("head shells", 95, "head", (0, 0, -12)), ("ears", 8, "head", (0, 60, -17)), ("skull", 30, "skull", (10, 0, 80)), ("atlas", 40, "atlas", (-10, 0, 35)),
              ("upper link", 75, "link2", (0, 60, 0)), ("lower link", 130, "link1", (0, 70, 0))]
    return m


UP1, UP2, HEAD = {"link1"}, {"link2", "wrist"}, {"atlas", "skull", "head"}


def loads(pose, M=None):
    """Gravity's torque in Nm on the shoulder motor, the elbow motor and the nod servo, and the mass centre."""
    F = frames(**pose); M = M or masses()
    Rb = rot("z", pose.get("yaw", 0)); sh = F["link1"][1]; el, wr = F["link2"][1], F["wrist"][1]
    t1 = t2 = tp = 0
    for _, g, fr, c in M:
        if fr not in UP1 | UP2 | HEAD: continue
        R, t = F[fr]; w = g / 1000 * G
        p = Rb.T @ (R @ np.array(c, float) + t)
        if fr in HEAD: tp += w * (p - Rb.T @ wr)[0] / 1000
        # the shoulder motor carries link 1 and everything beyond it as if it hung at the elbow; the elbow motor the rest
        if fr in UP1: t1 += w * p[0] / 1000
        else:
            e = Rb.T @ el
            t1 += w * e[0] / 1000; t2 += w * (p - e)[0] / 1000
    return t1, t2, tp


OUTLINE = np.array([[x, y, z] for x in np.linspace(-HO, HO, 5) for y in [-VO - CHIN] + list(np.linspace(-VO, VO + 6, 7)) for z in (BACK, HSKIN)] + [[x, y, HUMP] for x in (-HUMP_X, HUMP_X) for y in (HUMP_Y0, HUMP_Y1)], float)


def head_clear(F):
    """The firmware's own test of a pose: the head's outline against the shoulder and the desk."""
    W = OUTLINE @ np.array(F["head"][0], float).T + np.array(F["head"][1], float); R, t = F["turret"]; L = (W - np.array(t, float)) @ np.array(R, float)
    near = np.abs(L[:, 2]) < 62
    return W[:, 2].min() >= FLOOR_KEEP and (not near.any() or np.hypot(L[near, 0], L[near, 1]).min() >= KEEP)


def allowed(a1, a2):
    return A1[0] <= a1 <= A1[1] and A2[0] <= a2 <= A2[1] and FOLD[0] <= a2 - a1 <= FOLD[1]


if __name__ == "__main__":
    M = masses()
    tot = {k: sum(g for _, g, f, _ in M if f in s) for k, s in (("head", HEAD), ("upper link", UP2), ("lower link", UP1))}
    print("mass, g:", {k: round(v) for k, v in tot.items()}, "| reduction %.2f : 1" % RATIO)
    grid = [(a, b) for a in np.arange(A1[0], A1[1] + 1, 5) for b in np.arange(A2[0], A2[1] + 1, 5) if allowed(a, b)]
    worst = [max((abs(loads(dict(a1=a, a2=b, pitch=p), M)[i]), a, b, p) for a, b in grid for p in (-90, -60, -30, 0, 30, 60, 90)) for i in range(3)]
    have = [NEMA_NM * RATIO * 0.9] * 2 + [MG_NM]
    for n, w, h in zip(("shoulder motor", "elbow motor", "nod servo"), worst, have):
        print(f"{n:15s} holds at most {w[0]:.2f} Nm (lower {w[1]:.0f}, upper {w[2]:.0f}, nod {w[3]}); it can give {h:.2f}: {h / w[0]:.1f} times")
    print("belt pull: big drum %.0f N, tendon %.0f N" % (max(worst[0][0], worst[1][0]) * 1000 / (DRUM + BELT_PITCH), worst[1][0] * 1000 / (TEND + BELT_PITCH)))
    F = frames(a1=0, a2=0); print("glass centre, straight up: %.0f mm over the desk, head's top %.0f" % (F["head"][1][2], F["head"][1][2] + VO))
    for nm, (a, b) in (("rest", REST), ("fallen forward", (A1[1], A2[1]))):
        wr = frames(a1=a, a2=b)["wrist"][1]; low = 1e9
        for p in range(-150, 91, 5):
            R, t = frames(a1=a, a2=b, pitch=p)["head"]
            for x, y, z in itertools.product((-HO, HO), (-VO - CHIN, VO + 14), (HUMP, HSKIN)): low = min(low, (R @ [x, y, z] + t)[2])
        print(f"{nm}: lower {a:.0f}, upper {b:.0f}, wrist at x {wr[0]:.0f}, z {wr[2]:.0f}; lowest corner of the head at any nod {low:.0f} mm over the desk")
    # does the unpowered neck settle at REST? slide from every pose down the slope of its energy, held only by the stops
    def energy(a, b): return sum(loads(dict(a1=0, a2=0), M)[i] * 0 for i in range(1)) + K1 * cosd(a) + K2 * cosd(b)
    K1 = loads(dict(a1=90, a2=0), M)[0]; K2 = loads(dict(a1=0, a2=90, pitch=-90), M)[1]
    ends = {}
    for a, b in grid:
        while True:
            opts = [(energy(a + i, b + j), a + i, b + j) for i in (-1, 0, 1) for j in (-1, 0, 1) if allowed(a + i, b + j)]
            e, x, y = min(opts)
            if e >= energy(a, b) - 1e-9: break
            a, b = x, y
        ends[(round(a), round(b))] = ends.get((round(a), round(b)), 0) + 1
    print("with no power the neck ends at (lower, upper):", ends)
    x = frames(a1=A1[1], a2=90)["head"][1][0]; print("farthest reach of the glass: %.0f mm from the axis" % x)
