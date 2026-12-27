"""Checks on the finished meshes. Run each with:
  uv run --with trimesh,python-fcl,manifold3d,shapely,scipy,numpy,mapbox_earcut check.py fit | neck | head | look | key | tip
fit   every part and every stand-in against every other, in five poses: overlap in mm3
neck  the neck against itself and the base, over all its angles
head  the head against the neck, the shoulders and the base: how far it may nod, turn and tip, and what it can look at
look  where the face can look with nothing touching
key   whether a key gets to the tendon's tension screws
tip   what the clamp must hold
"""
import itertools, sys, time
import trimesh as tm

import mech
from scene import *

st = [(k, v) for k, v in ((k, (fr, col)) for k, (m, fr, col) in standins().items())]
MESH = {}
def mesh(p):
    if p not in MESH: MESH[p] = tm.load(p, process=True)
    return MESH[p]
def T(R, t): m = np.eye(4); m[:3, :3] = R; m[:3, 3] = t; return m


# pairs that are meant to touch or run into each other: threads, press fits, shafts in hubs, plugs, wires
MEANT = [("horn turn", "servo turn"), ("horn nod", "servo nod"), ("pulley", "motor"), ("bearing", "bearing"), ("usb plug", "phone"), ("pop-up", "phone"), ("key ", "key "), ("key ", "switches"),
         ("axle", "bearing"), ("lights", "bead")]
def meant(a, b): return any((a.startswith(x) and b.startswith(y)) or (b.startswith(x) and a.startswith(y)) for x, y in MEANT)


def overlap(A, B):
    try: v = tm.boolean.intersection([A, B], engine="manifold", check_volume=False); return abs(v.volume) if len(v.faces) else 0.0
    except Exception as e: return float("nan")


def fit():
    bad = 0; unknown = set(sys.argv[2:]) - set(POSES)
    if unknown: raise SystemExit(f"FAIL: no such pose: {unknown}; there are {list(POSES)}")
    for name, pose in ((n, q) for n, q in POSES.items() if len(sys.argv) < 3 or n in sys.argv[2:]):
        S = place(pose, st); items = {k: (mesh(p), T(R, t), g) for k, (p, R, t, c, g) in S.items() if not k.endswith("inlay")}
        M = tm.collision.CollisionManager()
        for k, (m, X, g) in items.items(): M.add_object(k, m, X)
        _, hits = M.in_collision_internal(return_names=True); n = 0
        for a, b in sorted(hits):
            if meant(a, b): continue
            A, B = (items[x][0].copy().apply_transform(items[x][1]) for x in (a, b)); v = overlap(A, B)
            if not v < 0.6: print(f"  {name:8s} {a:22s} {b:22s} {v:8.2f} mm3"); n += 1
        bad += n; print(f"{name}: {len(items)} bodies, {n} unwanted overlaps")
    print("PASS" if not bad else "FAIL")


def group(S, want):
    M = tm.collision.CollisionManager(); names = []
    for k, (p, R, t, c, g) in S.items():
        if g in want and not k.endswith("inlay") and not k.startswith(("axle", "lights", "bead", "bearing", "horn", "pivot")): M.add_object(k, mesh(p), np.eye(4)); names.append((k, g))
    return M, names


def move(M, names, F):
    for k, g in names: M.set_transform(k, T(*F[g]))


REST_G, LOW, UPPER = {"base", "turn", "turret"}, {"link1"}, {"link2", "wrist"}


def neck():
    S = place(mech.AWAKE, st); sets = {n: group(S, w) for n, w in (("rest", REST_G), ("link1", LOW), ("idler", {"idler"}), ("link2", UPPER))}
    bad = {}; n = 0
    # parts that turn inside each other touch by design; what counts is the rest
    ok = {("drum-shoulder", "pulley left"), ("drum-elbow", "pulley right")}
    for a1 in np.arange(A1[0], A1[1] + 1, 5):
        for a2 in np.arange(A2[0], A2[1] + 1, 5.5):
            if not mech.allowed(a1, a2): continue
            n += 1; F = extra_frames(frames(a1=a1, a2=a2), {})
            for M, names in sets.values(): move(M, names, F)
            for x, y in itertools.combinations(sets, 2):
                h, pairs = sets[x][0].in_collision_other(sets[y][0], return_names=True)
                for p in pairs: bad.setdefault(tuple(p), []).append((a1, a2))
    print(f"{n} poses of the neck")
    for p, l in bad.items(): print(f"  touch: {p[0]:18s} {p[1]:18s} in {len(l)} poses, lower {min(a for a, _ in l):.0f} to {max(a for a, _ in l):.0f}, upper {min(b for _, b in l):.0f} to {max(b for _, b in l):.0f}")
    print("PASS" if not bad else "LOOK")


def head():
    S = place(mech.AWAKE, st); H, hn = group(S, {"atlas", "skull", "head", "ear+", "ear-"}); N, nn = group(S, REST_G | LOW | UPPER | {"idler"})
    inner, inn = group(S, {"atlas"}); outer, on = group(S, {"skull", "head", "ear+", "ear-"})
    # turn and tip against the fork alone
    F0 = mech.AWAKE; print("turn against the fork, free to right .. left, for each tip:")
    for r in range(-90, 91, 15):
        end = {}
        for g in (-1, 1):
            for y in range(0, 100, 5):
                q = dict(F0, hyaw=g * y, roll=r); F = extra_frames(frames(**q), q); move(inner, inn, F); move(outer, on, F)
                h, p = inner.in_collision_other(outer, return_names=True)
                if h: end[g] = (g * (y - 5), sorted({"/".join(sorted(x)) for x in p})[:2]); break
            else: end[g] = (g * 95, [])
        print(f"  tipped {r:4d}: {end[-1][0]:4d} .. {end[1][0]:3d}   {end[-1][1]} {end[1][1]}")
    bad = n = 0
    for r in range(-90, 91, 5):
        lo, hi = turn_range(r)
        for y in np.arange(lo, hi + 0.1, 5):
            q = dict(F0, hyaw=y, roll=r); F = extra_frames(frames(**q), q); move(inner, inn, F); move(outer, on, F); n += 1; bad += inner.in_collision_other(outer)
    print(f"the rule TIPPED: {n} poses, {bad} touch:", "FAIL" if bad else "PASS")
    # how far it nods, for the angle between the upper link and the head, straight ahead and turned
    for y, r in ((0, 0), (40, 0), (80, 0), (0, 90), (0, -90)):
        good = []
        for rel in range(-60, 130, 5):                  # nod plus upper link: 0 is a head straight on top of the link
            q = dict(a1=0, a2=60, pitch=rel - 60, hyaw=y, roll=r); F = extra_frames(frames(**q), q)
            u, un = UP; move(u, un, F); move(H, hn, F)
            if not u.in_collision_other(H): good.append(rel)
        if not good: print(f"  turned {y:3d}, tipped {r:3d}: never free"); continue
        print(f"  turned {y:3d}, tipped {r:3d}: nod + upper link from {min(good)} to {max(good)}")
    return


UP = None
def key():
    """A 2.5 mm hexagon key, straight, from outside to each tension screw, with the elbow at the middle of its travel."""
    a1, a2 = 0, FOLD[0] + (FOLD[1] - FOLD[0]) / 2; q = dict(a1=a1, a2=a2); S = place(dict(mech.AWAKE, **q, pitch=-a2 + 20), st); F = extra_frames(frames(**q), q); bad = 0
    for i, al in enumerate(P.TONGUES):
        c = tm.creation.cylinder(radius=1.45, height=70, sections=24); c.apply_transform(tm.transformations.rotation_matrix(math.pi / 2, [0, 1, 0])); c.apply_translation([20.5 + 35, P.T_SCREW, 0])
        R, t = F["link2"]; c.apply_transform(T(R @ rot("z", 90 - al), t))
        for k, (p, R, t, col, g) in S.items():
            if g in ("link1", "link2", "idler", "turret") and not k.startswith("tongue"):
                v = overlap(c, mesh(p).copy().apply_transform(T(R, t)))
                if not v < 0.3: print(f"  key {i}: {k} in the way, {v:.1f} mm3"); bad += 1
    print("the key reaches both tension screws:", "FAIL" if bad else "PASS")


def look():
    """Which directions the face can look in, at how many places, with nothing touching and nothing past its limits."""
    global UP
    S = place(mech.AWAKE, st); H, hn = group(S, {"atlas", "skull", "head", "ear+", "ear-"}); N, nn = group(S, REST_G | LOW | UPPER | {"idler"})
    why = {}; best = {}; rng = np.random.default_rng(1); t0 = time.time(); n = hit = asked = 0
    while time.time() - t0 < 45:
        a1, a2 = rng.uniform(*A1), rng.uniform(*A2)
        if not mech.allowed(a1, a2): continue
        tip_ = rng.choice([0, 0, 0, rng.uniform(-90, 90)]); q = dict(yaw=0, a1=a1, a2=a2, pitch=rng.uniform(*NOD) - a2, hyaw=rng.uniform(*turn_range(tip_)), roll=tip_, ears=0)
        F = extra_frames(frames(**q), q); asked += 1
        if not mech.head_clear(F): continue
        move(N, nn, F); move(H, hn, F); n += 1
        h, pr = N.in_collision_other(H, return_names=True)
        if h:
            hit += 1
            for p in {"/".join(sorted(x)) for x in pr}: why[p] = why.get(p, 0) + 1
            continue
        d = F["head"][0] @ [0, 0, 1]; el = math.degrees(math.asin(d[2])); az = math.degrees(math.atan2(d[1], d[0]))
        best.setdefault(round(el / 10) * 10, []).append(az)
    print(f"{asked} random poses inside the angle limits; the two KEEP rules refuse {100 * (asked - n) / asked:.1f} of 100; of the other {n}, {hit} touch:", "FAIL" if hit else "PASS")
    if why: print("  why:", dict(sorted(why.items(), key=lambda x: -x[1])[:6]))
    for el in sorted(best, reverse=True): print(f"  looking {el:4d} degrees up: turned {min(best[el]):5.0f} to {max(best[el]):4.0f} without the base, {min(best[el]) + YAW[0]:5.0f} to {max(best[el]) + YAW[1]:4.0f} with it   ({len(best[el])} poses)")


def tip():
    M = mech.masses(); base = [("yaw motor", NEMA_G, "base", (0, 50, 25)), ("two neck motors", 2 * NEMA_G, "turret", (0, -MOT, 0)), ("electronics", 120, "base", (10, -20, 20))]
    f = WORK / "mass.json"
    if not f.exists(): raise SystemExit("run mass.py first")
    worst = 0; tot = 0; stop = 0; ACC = 5.0          # m/s2, forward, all of the robot at once
    for a1, a2, yaw in itertools.product((A1[1],), range(40, 121, 10), range(-110, 111, 10)):
        F = extra_frames(frames(yaw=yaw, a1=a1, a2=a2), {}); W = 0; P_ = np.zeros(3)
        for _, g, fr, c in M + base: R, t = F[fr]; W += g; P_ += g * (R @ np.array(c, float) + t)
        c = P_ / W; r = math.hypot(c[0], c[1]); worst = max(worst, r); tot = W; stop = max(stop, W / 1000 * (9.81 * (r - BR) + ACC * c[2]) / 1000)
    print(f"whole robot {tot:.0f} g; its mass centre goes {worst:.0f} mm from the axis, the base is {BR:.0f}: standing free it {'tips' if worst > BR else 'stands still'}")
    print(f"stopping at {ACC:.0f} m/s2 leaned right out: {stop:.2f} Nm lifts the back edge" + (f"; the clamp there must hold {stop / (2 * BR / 1000):.0f} N" if stop > 0 else ": it stays down"))


if __name__ == "__main__":
    a = sys.argv[1]
    if a == "head": UP = group(place(mech.AWAKE, st), UPPER)
    {"fit": fit, "neck": neck, "head": head, "look": look, "tip": tip, "key": key}[a]()
