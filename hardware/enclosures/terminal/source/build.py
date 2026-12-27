"""Build TERMINAL-1:  python3 build.py [part ...]

Writes ../print (STL, each lying as it prints). assemble.py puts the parts together, plates.py lays them out for the
printer, check.py measures; all.sh runs everything.
Needs solidcraft-cli on PATH and numpy. Parts whose commands did not change are not built again (build/ keeps them).
"""
import hashlib, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from cad import *
from glyphs import TOP, WIDE, name
from parts import *

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
WORK, PRINT = HERE / "build", HERE.parent / "print"
JOBS = 5


# -- where things sit ---------------------------------------------------------------------------------------------
def pod_place():
    """(angle about X, translation) that takes the pod's frame to the deck's."""
    y, z = podpt(0, 0)
    return LEAN, [0, y, z]


def rot(axis, deg):
    c, s = cosd(deg), sind(deg)
    return np.array({"x": [[1, 0, 0], [0, c, -s], [0, s, c]], "y": [[c, 0, s], [0, 1, 0], [-s, 0, c]],
                     "z": [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis])


def lever_place(x, sign):
    """Lever frame (outward, toward the viewer, along) to the pod's (x, v, w)."""
    m = np.array([[0, 0, 1], [sign, 0, 0], [0, 1, 0]], float)
    t = np.array([x - LEVER_W / 2, sign * PH_W / 2, 0])
    if np.linalg.det(m) < 0:                    # keep it a rotation: run the lever the other way along the phone
        m[0, 2], t[0] = -1, x + LEVER_W / 2
    return m, t


def cap_jobs():
    out = []
    for r, y in enumerate(reversed(ROWS_WIDE)):                 # -12 is top left, as on the GLYPHS screen
        for c in range(5):
            out.append((f"Key {name(WIDE[r][c])}", WIDE[r][c], 2, False, ((c - 2) * KEY_W, y)))
    for c, (v, dot) in enumerate(TOP):
        out.append((f"State {c} {name(v, dot)}", v, 1, dot, ((c - 3.5) * KEY_S, ROW_TOP)))
    return out


# -- parts ----------------------------------------------------------------------------------------------------------
FLAT, FLIP, SIDE = np.eye(3), rot("x", 180), rot("y", 90)
PARTS = {"face": (face, FLIP), "back": (back, FLAT), "deck": (deck, FLIP), "plate": (plate, FLIP), "tray": (tray, FLAT),
         "face-inlay": (lambda s: ornament_dial(s, "Dial inlay", True), FLIP), "deck-inlay": (lambda s: ornament_lip(s, "Lip inlay", True), FLIP),
         "moon-face": (moon_face, FLIP), "moon-face-inlay": (lambda s: ornament_moon(s, "Moon inlay", True), FLIP), "moon-back": (moon_back, FLAT),
         "bead": (bead, FLAT), "gauge-light": (gauge_light, FLIP),
         "neck": (neck, SIDE), "foot": (foot, FLIP), "clamp": (clamp, FLIP),
         "gauge-phone": (gauge_phone, FLIP), "gauge-deck": (gauge_deck, FLIP), "gauge-plate": (gauge_plate, FLIP)}
for nm, sym in (("volume-up", "up"), ("volume-down", "down"), ("power", "ring")):
    PARTS["lever-" + nm] = ((lambda sym: lambda s: lever(s, sym))(sym), FLAT)


def read_stl(path):
    d = np.fromfile(path, dtype=np.dtype([("n", "<3f4"), ("v", "<(3,3)f4"), ("a", "<u2")]), offset=84)
    return d["v"].astype(float)


def write_stl(path, tri):
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    d = np.zeros(len(tri), dtype=np.dtype([("n", "<3f4"), ("v", "<(3,3)f4"), ("a", "<u2")]))
    d["n"], d["v"] = n, tri
    with open(path, "wb") as f:
        f.write(b"TERMINAL-1".ljust(80)); f.write(np.uint32(len(tri)).tobytes()); f.write(d.tobytes())


def lay(tri, m, like=None):
    """Turn a mesh as it prints, centre it, and set it on the bed. `like`: use that mesh's place (an inlay's host)."""
    t, ref = tri @ m.T, (tri if like is None else like) @ m.T
    lo, hi = ref.reshape(-1, 3).min(0), ref.reshape(-1, 3).max(0)
    return t - [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]


SLIM = {"chord": 0.01, "flat_faces": "compact", "curved_faces": "chord"}       # what is printed: true to 0.01, few facets


def slim(key):
    return WORK / f"{key}.print.stl"


def build(job):
    """Run one command script unless its result is already here. Returns its measured bodies."""
    key, script, outs = job
    text = json.dumps(script.c)
    mark, res = WORK / f"{key}.sha", WORK / f"{key}.measure.json"
    h = hashlib.sha256(text.encode()).hexdigest()
    if mark.exists() and mark.read_text() == h and res.exists() and all(o.exists() for o in outs):
        return key, json.loads(res.read_text())
    script.save(WORK / f"{key}.json")
    m = run(WORK / f"{key}.json", save=WORK / f"{key}.sc")
    res.write_text(json.dumps(m)); mark.write_text(h)
    return key, m


def jobs(only=()):
    out = []
    for key, (fn, _) in PARTS.items():
        s = Script(); fn(s)
        stl = WORK / f"{key}.stl"
        s.cmd("file.export_stl", path=str(stl), quality="fine")          # for the pictures and the wall check
        s.cmd("file.export_stl", path=str(slim(key)), **SLIM)
        out.append((key, s, [stl, slim(key)]))
    for nm, v, n, dot, at in cap_jobs():
        s = Script(); cap(s, v, n, dot, "Cap", at, inlay="Inlay")
        key = "cap-" + nm.lower().replace(" ", "-")
        ink = ["Inlay"] + (["Inlay (2)"] if dot else [])
        a, b = WORK / f"{key}.stl", WORK / f"{key}-inlay.stl"
        s.cmd("file.export_stl", path=str(a), bodies=["Cap"])
        s.cmd("file.export_stl", path=str(b), bodies=ink)
        s.cmd("file.export_stl", path=str(slim(key)), bodies=["Cap"], **SLIM)
        s.cmd("file.export_stl", path=str(slim(key + "-inlay")), bodies=ink, **SLIM)
        out.append((key, s, [a, b, slim(key), slim(key + "-inlay")]))
    return [j for j in out if not only or j[0] in only]


def main(only):
    WORK.mkdir(exist_ok=True); PRINT.mkdir(exist_ok=True)
    with ThreadPoolExecutor(JOBS) as ex:
        res = dict(ex.map(build, jobs(only)))
    for key, m in res.items():
        for b in m["bodies"]:
            if not b["closed"]:
                raise SystemExit(f"{key}: {b['name']} is not a closed solid")
    for key, (_, m) in PARTS.items():
        if key in res:
            write_stl(PRINT / f"{key}.stl", lay(read_stl(slim(key)), m, read_stl(slim(key.removesuffix("-inlay")))))
    return res


if __name__ == "__main__":
    for key, m in main(sys.argv[1:]).items():
        for b in m["bodies"]:
            lo, hi = b["bbox"]["min"], b["bbox"]["max"]
            print(f"{key:24s} {b['name']:10s} {hi[0]-lo[0]:7.2f} x {hi[1]-lo[1]:7.2f} x {hi[2]-lo[2]:6.2f}   {b['volume_mm3']/1000:7.2f} cm3")
