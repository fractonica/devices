"""python3 check.py   Puts the phone, plug, switches, controller and a pressed set of keys into the assembly and measures.

Prints one line for each check: what was expected, what was measured, PASS or FAIL.
"""
import sys
from build import *
from cable import PLUG

SW = 15.6                                   # switch flange


def refs(s):
    """What is not printed. Returns the names."""
    names = []
    a, t = pod_place()
    lp, wp = PH_L / 2, PH_W / 2
    # phone: rounded in plan and at its edges, with its buttons and camera ring standing proud
    s.sketch("Phone", offset=-PH_T); s.path(rrect(-lp, -wp, lp, wp, 9.0)); s.finish()
    s.extrude("Phone", PH_T, body="Phone")
    s.fillet("Phone edge", "Phone", [(0, wp, 0), (0, wp, -PH_T)], 2.5)
    s.cyl("Camera ring", (-lp + RCAM_IN, 13.0, -PH_T - 1.0), 11, 2, "join", "Phone")
    pod = ["Phone"]
    for nm, (x, sign) in LEVERS.items():
        b = f"Button {nm.lower()}"
        lo, hi = sorted((sign * (wp - 0.0), sign * (wp + 0.4)))
        s.box(b, (x - 5, lo, BTN_W - 1.4), (x + 5, hi, BTN_W + 1.4), body=b); pod.append(b)
    lo, hi = -wp - 1.0, -wp
    s.box("Ring switch", (-lp + RING - 3, lo, BTN_W - 1.4), (-lp + RING + 3, hi, BTN_W + 1.4), body="Ring switch"); pod.append("Ring switch")
    s.box("Plug", (lp, -PLUG[1] / 2, -3.55 - PLUG[2] / 2), (lp + PLUG[0], PLUG[1] / 2, -3.55 + PLUG[2] / 2), body="Plug"); pod.append("Plug")
    s.box("Big plug", (lp, -6.0, -3.55 - 3.4), (lp + 16, 6.0, -3.55 + 3.4), body="Big plug"); pod.append("Big plug")
    # the round module: a disc, its tab, and header pins or solder joints behind the tab
    s.cyl("Round display", (*LCD_C, LCD_Z - LCD_T), LCD_W, LCD_T, body="Round display")
    s.box("Round display tab", (LCD_C[0] - 11, LCD_C[1] - (LCD_L - LCD_W / 2), LCD_Z - LCD_T), (LCD_C[0] + 11, LCD_C[1], LCD_Z), "join", "Round display")
    s.box("Header pins", (LCD_C[0] - 9, LCD_C[1] - (LCD_L - LCD_W / 2) + 1, LCD_Z - LCD_T - 9), (LCD_C[0] + 9, LCD_C[1] - (LCD_L - LCD_W / 2) + 3.6, LCD_Z - LCD_T + 1), "join", "Round display")
    pod.append("Round display")
    s.move(pod, axis=[1, 0, 0], angle=a, origin=[0, 0, 0]); s.move(pod, translate=t)
    names += pod
    for i, (x, y) in enumerate(LIGHTS):
        b, z = f"Light {i}", -LED_SKIN - LED_FL
        s.cyl(b, (x, y, z - LED_H), LED_PCB, LED_H - 1.6, body=b); s.box(b + " LED", (x - 2.5, y - 2.5, z - 1.7), (x + 2.5, y + 2.5, z), "join", b)
        names.append(b)
    for i, (x0, y0, x1, y1) in enumerate(EXPANDERS):
        s.box(f"Expander {i}", (x0, y0, -ROOF - 0.5 - 8.5), (x1, y1, -ROOF - 0.5), body=f"Expander {i}"); names.append(f"Expander {i}")
    z = -SEAT
    for i, (x, y, _) in enumerate(key_cells()):
        b = f"Switch {i}"
        s.box(b, (x - SW / 2, y - SW / 2, z), (x + SW / 2, y + SW / 2, z + 1.0), body=b)
        s.box(b + " body", (x - 6.8, y - 6.8, z - 5.0), (x + 6.8, y + 6.8, z + 0.2), "join", b)
        s.box(b + " top", (x - 6.5, y - 6.5, z + 0.8), (x + 6.5, y + 6.5, z + 6.6), "join", b)
        s.cyl(b + " centre pin", (x, y, z - PIN_DROP), 4.0, 4, "join", b)
        s.cyl(b + " pin", (x - 3.81, y + 2.54, z - PIN_DROP), 1.5, 4, "join", b)
        s.cyl(b + " pin", (x + 2.54, y + 5.08, z - PIN_DROP), 1.5, 4, "join", b)
        names.append(b)
    bx, by, bl, bw = BOARD
    s.box("Board", (bx - bl / 2, by - bw / 2, Z_FLOOR + 3.0), (bx + bl / 2, by + bw / 2, Z_FLOOR + 4.6), body="Board")
    s.box("Board parts", (bx - bl / 2 + 1, by - 7, Z_FLOOR + 4.5), (bx + bl / 2 - 1, by + 7, Z_FLOOR + 7.8), "join", "Board")
    s.box("USB plug", (bx + bl / 2 + 0.2, by - 6, Z_FLOOR + 2.7), (bx + bl / 2 + 24, by + 6, Z_FLOOR + 9.7), body="USB plug")
    return names + ["Board", "USB plug"]


def go(tag, extra, queries):
    """Add to the finished design (build/terminal.sc, so run assemble.py first), then ask. Returns the answers."""
    s = Script(); r = refs(s)
    if extra: extra(s)
    n = len(s.c)
    for c, p in queries: s.cmd(c, **p)
    s.save(WORK / f"check-{tag}.json")
    res = WORK / f"check-{tag}.out.json"
    out = subprocess.run(["solidcraft-cli", "run", str(WORK / f"check-{tag}.json"), "--in", str(WORK / "terminal.sc"), "--results",
                          "--quiet", "--validation", "off", "--json-out", str(res)], capture_output=True, text=True)
    if out.returncode: raise SystemExit(out.stderr[-2500:])
    return json.loads(res.read_text())[n:n + len(queries)], r


def pairs(res):
    """{(a, b): (overlap volume or 0, gap)} of a clearance answer. Fails loudly if anything went unmeasured."""
    if res.get("unchecked_count"): raise SystemExit(f"not measured: {res['unchecked'][:3]}")
    out = {(o["a"], o["b"]): (o["volume_mm3"], 0.0) for o in res["overlaps"]}
    out.update({(o["a"], o["b"]): (o.get("overlap_mm3", 0) or 0, o["distance_mm"]) for o in res["near"]})
    return out


def show(res, ignore=lambda a, b: False):
    seen = {}
    if len(res["near"]) >= 100: raise SystemExit("the list of near pairs is full: ask about fewer bodies")
    for (a, b), (vol, gap) in pairs(res).items():
        if ignore(a, b): continue
        k = tuple("Key" if x.startswith(("Key", "State")) else "Switch" if x.startswith("Switch") else x for x in (a, b)) + (vol > 0.01,)
        seen.setdefault(k, []).append((vol, gap, a, b))
    for k, v in sorted(seen.items(), key=lambda kv: (-kv[1][0][0], kv[1][0][1])):
        w = max(v) if k[2] else min(v, key=lambda q: q[1])
        print(f"  {'OVERLAP' if k[2] else 'near   '} {k[0]:18s} {k[1]:18s} x{len(v):3d}  overlap {w[0]:7.3f} mm3  gap {w[1]:6.3f}")


CASE = ["Face", "Back", "Deck", "Tray", "Neck", "Foot", "Plate", "Clamp", "Moon face", "Moon back"] + [f"Bead {i}" for i in range(8)] + [f"Lever {k.lower()}" for k in LEVERS]


def rest():
    """Every printed part against every other and against what goes in. A cap on its own switch is the spec's fit."""
    caps = [j[0] for j in cap_jobs()]
    s = Script(); r = refs(s)
    res, _ = go("rest", None, [("inspect.clearance", {"clearance": 0.35, "bodies": CASE + r}),
                               ("inspect.clearance", {"clearance": 1.0, "bodies": caps, "against": CASE + ["Phone"]}),
                               ("inspect.clearance", {"clearance": 1.3, "bodies": caps, "nearest": 1})])
    show(res[0], lambda a, b: {a, b} == {"Plug", "Big plug"})
    print("caps to the case, under 1.0:"); show(res[1])
    d = [o["distance_mm"] for o in res[2]["near"]]
    print(f"cap to cap: {min(d):.2f} least, over {len(d)} pairs; overlaps {len(res[2]['overlaps'])}")


def down():
    """Every key at the bottom of its stroke."""
    caps = [j[0] for j in cap_jobs()]
    res, _ = go("down", lambda s: s.move(caps, translate=[0, 0, -STROKE]),
                [("inspect.clearance", {"clearance": 3, "bodies": caps, "against": ["Deck", "Plate"]})])
    show(res[0])


def swing():
    """Press each lever through its stroke: 0.4 mm of button (flush with the phone) is reached near 7 degrees."""
    def turn(deg):
        def f(s):
            a, t = pod_place()
            for nm, (x, sign) in LEVERS.items():
                y, z = podpt(sign * (PH_W / 2 + AXLE_V), AXLE_Z)
                s.move([f"Lever {nm.lower()}"], axis=[1, 0, 0], angle=-deg * sign, origin=[0, y, z])
        return f
    levers = [f"Lever {k.lower()}" for k in LEVERS]
    for deg in (int(sys.argv[2]),) if len(sys.argv) > 2 else (4, 7):
        res, _ = go(f"swing{deg}", turn(deg), [("inspect.clearance", {"clearance": 0.5, "bodies": levers, "against": ["Face", "Back", "Phone"] + [f"Button {k.lower()}" for k in LEVERS]})])
        print(f"levers turned {deg} deg:"); show(res[0])


def overhang(part):
    """The faces of one part that hang more than 46 degrees over nothing, as it lies on the bed."""
    fn, m = PARTS[part]
    s = Script(); fn(s)
    s.cmd("inspect.overhang.report", angle=46, direction=[float(v) for v in m.T @ np.array([0, 0, 1.0])])
    s.save(WORK / f"over-{part}.json")
    o = WORK / f"over-{part}.out.json"
    r = subprocess.run(["solidcraft-cli", "run", str(WORK / f"over-{part}.json"), "--results", "--quiet", "--validation", "off", "--json-out", str(o)],
                       capture_output=True, text=True)
    if r.returncode: raise SystemExit(r.stderr[-1500:])
    ov = json.loads(o.read_text())[-1]
    print(f"{part}: {ov['face_count']} faces, {ov['total_area_mm2']:.0f} mm2, complete {ov['complete']}")
    for q in sorted(ov.get("faces", []), key=lambda q: -q["area_mm2"])[:9]:
        print(f"     {q['area_mm2']:7.1f} mm2 at {[round(v, 1) for v in q['lowest_point_mm']]}")


def close():
    """The face goes on 1 mm high, slides down and hooks: free on the way, held once down. And a driver reaches its screws."""
    a, t0 = pod_place(); up, out = np.array([0, cosd(LEAN), sind(LEAN)]), np.array([0, -sind(LEAN), cosd(LEAN)])
    face = ["Face"]
    def f(s):
        s.move(face, translate=list(map(float, 1.0 * up + 4.0 * out)))
    s = Script(); s.cmd("inspect.clearance", bodies=["Moon face", "Moon back"], against=["Face", "Back"], clearance=2.5)
    steps = [(1.0, 4.0), (1.0, 2.5), (1.0, 1.0), (1.0, 0.05), (0.5, 0.05), (0.0, 0.05), (0.0, 0.8)]
    at = np.zeros(3); n = []
    for dv, dw in steps:
        want = dv * up + dw * out
        s.move(face, translate=[float(v) for v in want - at]); at = want
        s.cmd("inspect.clearance", bodies=face, against=["Back"], clearance=0.0); n.append(len(s.c) - 1)
    for i, (x, v) in enumerate(POD_SCREWS):             # a 6 mm driver, 120 long, straight in from behind
        y, z = podpt(v, (ARM_SEAT if (x, v) in MOON_ARM else BACK) - 0.2)          # the arm seats its two heads further out
        s.cyl(f"Driver {i}", (x, y, z), 6.0, 120, body=f"Driver {i}", axis=[0, float(-out[1]), float(-out[2])])
    s.cmd("inspect.clearance", bodies=[f"Driver {i}" for i in range(len(POD_SCREWS))], against=["Neck", "Deck", "Tray", "Back", "Foot", "Moon back"], clearance=0.0)
    s.save(WORK / "check-close.json"); o = WORK / "check-close.out.json"
    r = subprocess.run(["solidcraft-cli", "run", str(WORK / "check-close.json"), "--in", str(WORK / "terminal.sc"), "--results", "--quiet",
                        "--validation", "off", "--json-out", str(o)], capture_output=True, text=True)
    if r.returncode: raise SystemExit(r.stderr[-1500:])
    d = json.loads(o.read_text())
    moon = pairs(d[0]); print("moon to the pod:", ", ".join(f"{a} / {b} {gap:.2f}" for (a, b), (_, gap) in moon.items()))
    for (dv, dw), k in zip(steps, n):
        vol = sum(q["volume_mm3"] for q in d[k]["overlaps"])
        held = (dv, dw) == steps[-1]
        print(f"{'PASS' if (vol > 1) == held else 'FAIL'} face {dv:.1f} up, {dw:.2f} out: overlap {vol:.2f} mm3" + ("  (the hooks hold it)" if held else ""))
    v = [(q["a"], q["b"], round(q["volume_mm3"], 2)) for q in d[-1]["overlaps"]]
    print("PASS drivers reach all four screws" if not v else f"FAIL drivers meet {v}")


def stand():
    """Does it stand, and how hard may the top of the screen be pushed. Seen from the table: the deck leans TILT."""
    rho = 1.24e-3 * 0.75                    # PLA, three walls and light infill: about three quarters full
    m = json.loads((WORK / "terminal.measure.json").read_text())["bodies"]
    items = [(b["volume_mm3"] * rho, np.array(b["center_of_mass"])) for b in m]
    y, z = podpt(0, -PH_T / 2); items.append((138, np.array([0, y, z])))            # the phone, Apple's weight
    items += [(4.5, np.array([x, y, -SEAT])) for x, y, _ in key_cells()] + [(35, np.array([20, 142, -14])), (12, np.array([LCD_C[0], *podpt(LCD_C[1], -2)]))]
    g = sum(w for w, _ in items); c = sum(w * p for w, p in items) / g
    R = rot("x", TILT); flat = lambda p: R @ np.array(p, float)
    com, front, back_ = flat(c), flat([0, 18, Z_TRAY - 2])[1], flat([0, FOOT_Y[1] - 1.5, Z_TRAY - 18])[1]
    top = flat([0, *podpt(DIAL_R, SKIN)]); table = flat([0, 18, Z_TRAY - 2])[2]
    push = g / 1000 * 9.81 * (back_ - com[1]) / (top[2] - table)
    print(f"mass about {g:.0f} g, centre of mass {com[1] - front:.0f} mm behind the front feet and {back_ - com[1]:.0f} mm ahead of the rear foot")
    print(f"screen top {top[2] - table:.0f} mm over the table; tips back only when pushed there with {push:.1f} N")
    side = (67.0 - com[0]) * g / 1000 * 9.81
    print(f"sideways: centre of mass {com[0]:.0f} mm right of the middle, the foot reaches 67; the moon's edge ({MOON[0] + MOON_R:.0f}) carries {side / (MOON[0] + MOON_R - 67):.1f} N before it tips")
    print(f"foot slides at {g / 1000 * 9.81 * 0.6:.1f} N or so on rubber (friction 0.6 assumed)")


def screws():
    """What each screw holds: length, what it passes, what is left in the insert, what is left in front of its tip."""
    rows = [("pod: back to face", 2, "M3x8 cap", 8, (SPLIT - BACK) - 3.2, 5.6),
            ("pod: arm, back and face", 2, "M3x12 cap", 12, SPLIT - ARM_SEAT, 5.6),
            ("moon: cup to face", 2, "M3x10 cap", 10, SPLIT - MOON_SEAT, 5.6),
            ("pod to neck, from inside", 4, "M3x8 countersunk", 8, BACK_T + 1.5, INS_L + 0.3),
            ("deck to neck, from below", 4, "M3x8 button", 8, ROOF, INS_L + 1.0),
            ("plate to deck", 6, "M3x6 button", 6, PLATE_T, INS_L),
            ("tray to plate pillars", 4, "M3x8 countersunk", 8, TRAY_T, INS_L + 1.0),
            ("foot, tray and deck corner", 2, "M3x16 cap", 16, None, INS_L + 1.0),
            ("clamp to saddle", 2, "M3x8 button", 8, 4.5 + 0.5, INS_L)]
    foot_seat = Z_TRAY - 2.5                # the head's seat inside the foot
    for nm, n, what, L, through, hole in rows:
        if through is None: through = -DK_H - foot_seat
        left = L - through
        ok = 3.0 <= left <= hole + 0.05
        print(f"{'PASS' if ok else 'FAIL'} {nm:28s} {n} x {what:18s} passes {through:5.2f}, {left:5.2f} in a {hole:.1f} hole")


def section(tri, z):
    """Area and box of a mesh's cross-section at height z."""
    d = tri[:, :, 2] - z; area, pts = 0.0, []
    for t, q in zip(tri[(d.min(1) < 0) & (d.max(1) > 0)], d[(d.min(1) < 0) & (d.max(1) > 0)]):
        p = []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            if q[a] * q[b] < 0: p.append(t[a] + (t[b] - t[a]) * q[a] / (q[a] - q[b]))
        if len(p) < 2: continue
        a, b = p[0][:2], p[1][:2]
        n = np.cross(t[1] - t[0], t[2] - t[0])[:2]              # outward: keeps the inside on the left
        if (b[0] - a[0]) * -n[1] + (b[1] - a[1]) * n[0] < 0: a, b = b, a
        area += (a[0] * b[1] - b[0] * a[1]) / 2; pts += [a, b]
    pts = np.array(pts)
    return area, pts.max(0) - pts.min(0)


def spec(ref):
    """The two fits the owner has proved, against his own reference prints: spec <tegdif/Reinforced/Print>."""
    ref = Path(ref)
    theirs = read_stl(ref / "Singles/Square-3-dot-1.20.stl"); theirs = theirs - [0, 0, theirs[:, :, 2].min()]
    for key in ("cap-key-8", "cap-state-0-0"):
        ours = lay(read_stl(WORK / f"{key}.stl"), rot("x", 180))
        for h in (PAD + 0.25, PAD + 1.0, PAD + 1.9, PAD + 2.1, PAD + 4.0, PAD + 5.5, PAD + 5.8):
            (a, u), (b, v) = section(ours, h + 1e-4), section(theirs, h + 1e-4)
            ok = abs(a - b) < 0.05 and abs(u - v).max() < 0.02
            print(f"{'PASS' if ok else 'FAIL'} {key} {h - PAD:4.2f} over the pad: {a:6.2f} mm2, {u[0]:.2f} x {u[1]:.2f} | reference {b:6.2f} mm2, {v[0]:.2f} x {v[1]:.2f}")
    tri = read_stl(WORK / "plate.stl"); house = read_stl(ref / "Housing-13.80.stl")
    # one opening of the plate, by itself: every wall point within 7.2 of a switch centre, at mid thickness
    def opening(mesh, x, y, z):
        d = mesh[:, :, 2] - z; k = (d.min(1) < 0) & (d.max(1) > 0)
        c = mesh[k].reshape(-1, 3)[:, :2] - (x, y); c = c[(abs(c) < 7.2).all(1)]
        return c.max(0) - c.min(0)
    sizes = np.array([opening(tri, x, y, -SEAT - 0.7) for x, y, _ in key_cells()])
    print(f"{'PASS' if abs(sizes - OPENING).max() < 0.01 else 'FAIL'} {len(sizes)} openings {sizes.min():.3f} to {sizes.max():.3f}, spec {OPENING}")
    z = tri[:, :, 2]; flat = lambda h: any(abs(z - h).max(1) < 1e-4)
    print(f"{'PASS' if flat(-SEAT) and flat(-SEAT - PLATE_T) else 'FAIL'} plate {PLATE_T} thick")


if __name__ == "__main__":
    if sys.argv[1] == "spec": spec(sys.argv[2]); sys.exit()
    {"rest": rest, "down": down, "swing": swing, "stand": stand, "screws": screws, "close": close}[sys.argv[1]]() if sys.argv[1] != "overhang" else overhang(sys.argv[2])
