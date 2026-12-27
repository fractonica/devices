"""python3 build.py [part ...]   Every printed part of HERON-1: ../print/*.stl, each lying as it prints.

Needs solidcraft-cli on PATH and numpy. A part whose commands did not change is not built again (build/ keeps them).
"""
import hashlib, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

import parts as P
from cad import *
from params import *

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
WORK, PRINT = HERE / "build", HERE.parent / "print"
JOBS = 5


def rx(a): c, s = cosd(a), sind(a); return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
def ry(a): c, s = cosd(a), sind(a); return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


FLAT, OVER = np.eye(3), rx(180)
BARS = [P.up(al, TIE_RHO) for al in P.TIE_AT]
# name: (writer, how it lies on the bed, frame it moves with, colour, [offsets of its copies in that frame], walls)
PARTS = {
    "foot": (P.foot, FLAT, "base", "shell", None), "bowl": (P.bowl, OVER, "base", "shell", None), "deck": (P.deck, OVER, "base", "dark", None),
    "lip": (P.lip, OVER, "base", "shell", None), "key-plate": (P.key_plate, OVER, "base", "dark", None),
    "clamp": (P.clamp, FLAT, "clamp", "shell", None), "clamp-pad": (P.clamp_pad, FLAT, "pad", "dark", None), "clamp-knob": (P.clamp_knob, FLAT, "knob", "dark", None),
    "turntable": (P.turntable, OVER, "turn", "shell", None), "clip": (P.clip, FLAT, "turn", "dark", None),
    "cheek-right": (lambda s, B="Cheek right": P.cheek(s, B, True), OVER, "turret", "shell", None), "cheek-left": (lambda s, B="Cheek left": P.cheek(s, B, False), FLAT, "turret", "shell", None),
    "cap-right": (lambda s, B="Motor cap right": P.motor_cap(s, B, True), OVER, "turret", "dark", None), "cap-left": (lambda s, B="Motor cap left": P.motor_cap(s, B, False), FLAT, "turret", "dark", None),
    "tie-long": (lambda s, B="Stop bar": P.tie(s, B, CK0), FLAT, "turret", "dark", [(*b, 0) for b in BARS]),
    "link1-right": (lambda s, B="Lower link right": P.link1(s, B, True), OVER, "link1", "shell", None), "link1-left": (lambda s, B="Lower link left": P.link1(s, B, False), FLAT, "link1", "shell", None),
    "drum-shoulder": (P.shoulder_drum, FLAT, "link1", "dark", None),
    "drum-elbow": (P.elbow_motor_drum, OVER, "idler", "dark", None), "idler-hub": (P.idler_hub, FLAT, "idler", "dark", None), "drum-tendon": (P.elbow_drum, FLAT, "link2", "dark", None),
    "tongue": (P.tongue, FLAT, "tongue", "lever", None),
    "link2-right": (lambda s, B="Upper link right": P.link2(s, B, True), OVER, "link2", "shell", None), "link2-left": (lambda s, B="Upper link left": P.link2(s, B, False), FLAT, "link2", "shell", None),
    "tie-short": (lambda s, B="Fold bar": P.tie(s, B, W2), FLAT, "link2", "dark", [(0, P.POST2, 0)]), "pivot": (P.pivot, FLAT, "wrist", "lever", None),
    **{k: (lambda s, B=k.capitalize().replace("-", " "), k=k: P.spacer(s, B, k), FLAT, "link2" if k == "spacer-elbow" else "turret", "dark", [(0, 0, a - v[0][0]) for a, _ in v]) for k, v in P.SPACERS.items()},
    "atlas": (P.atlas, OVER, "atlas", "dark", None), "skull": (P.skull, ry(90), "skull", "dark", None), "hood": (P.hood, ry(90), "skull", "shell", None),
    "bezel": (P.bezel, OVER, "head", "shell", None), "head-back": (P.head_back, FLAT, "head", "shell", None), "chin": (P.chin, OVER, "head", "shell", None),
    "ear-right": (lambda s, B="Ear right": P.ear(s, B, 1), OVER, "ear+", "moon", None), "ear-left": (lambda s, B="Ear left": P.ear(s, B, -1), OVER, "ear-", "moon", None),
}
ALL = {**PARTS, "gauge": (P.gauge, OVER, None, "shell", None)}          # printed, but not a part of the robot


def read_stl(path):
    d = np.fromfile(path, dtype=np.dtype([("n", "<3f4"), ("v", "<(3,3)f4"), ("a", "<u2")]), offset=84)
    return d["v"].astype(float)


def write_stl(path, tri):
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]); n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    d = np.zeros(len(tri), dtype=np.dtype([("n", "<3f4"), ("v", "<(3,3)f4"), ("a", "<u2")])); d["n"], d["v"] = n, tri
    with open(path, "wb") as f: f.write(b"HERON-1".ljust(80)); f.write(np.uint32(len(tri)).tobytes()); f.write(d.tobytes())


def lay(tri, m):
    t = tri @ m.T; lo, hi = t.reshape(-1, 3).min(0), t.reshape(-1, 3).max(0)
    return t - [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]


def build(key):
    P._made.clear()
    s = Script(); ALL[key][0](s)
    stl, fine = WORK / f"{key}.stl", WORK / f"{key}.print.stl"
    s.cmd("file.export_stl", path=str(stl), quality="standard"); s.cmd("file.export_stl", path=str(fine), chord=0.01, flat_faces="compact", curved_faces="chord")
    h = hashlib.sha256(json.dumps(s.c).encode()).hexdigest()
    return key, s, h, stl, fine


def make(job):
    key, s, h, stl, fine = job
    mark, res = WORK / f"{key}.sha", WORK / f"{key}.measure.json"
    if mark.exists() and mark.read_text() == h and res.exists() and stl.exists() and fine.exists(): return key, json.loads(res.read_text()), None
    s.save(WORK / f"{key}.json")
    try: m = run(WORK / f"{key}.json", save=WORK / f"{key}.sc")
    except SystemExit as e: return key, None, str(e)
    res.write_text(json.dumps(m)); mark.write_text(h)
    return key, m, None


def main(only):
    WORK.mkdir(exist_ok=True); PRINT.mkdir(exist_ok=True)
    jobs = [build(k) for k in ALL if not only or k in only]           # writing scripts is not safe in threads
    with ThreadPoolExecutor(JOBS) as ex: out = list(ex.map(make, jobs))
    bad = False
    for key, m, err in out:
        if err: print(f"{key:15s} FAILED {err[-700:]}"); bad = True; continue
        if len(m["bodies"]) != 1 or not m["bodies"][0]["closed"]: print(f"{key}: {len(m['bodies'])} bodies, closed {[b['closed'] for b in m['bodies']]}"); bad = True
        t = lay(read_stl(WORK / f"{key}.print.stl"), ALL[key][1]); write_stl(PRINT / f"{key}.stl", t)
        e = np.ptp(t.reshape(-1, 3), axis=0); b = m["bodies"][0]
        print(f"{key:15s} {e[0]:6.1f} x {e[1]:6.1f} x {e[2]:5.1f}  {b['volume_mm3'] / 1000:7.2f} cm3")
    if bad: raise SystemExit(1)


if __name__ == "__main__": main(sys.argv[1:])
