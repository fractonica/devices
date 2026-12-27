"""./py.sh plates.py [plate ...]   Print plates for a Bambu Lab A1 mini, and a trial slice of each.

Writes ../print/plates/NN-name.3mf, Bambu Studio projects: parts in place, stock A1 mini 0.4 profile, PLA. Then slices each
one (build/slice, not kept) and reports time, filament and every warning. The packing is the terminal's.
"""
import re, shutil, sys, zipfile
from shapely.geometry import MultiPoint
from build import *

KEYS, TERM = __import__("params").KEYS, HERE.parent.parent / "terminal/source/build"
BED, EDGE_GAP, GAP = 180.0, 1.5, 3.0
OUT, SLICE = PRINT / "plates", WORK / "slice"
APP = Path("/Applications/BambuStudio.app/Contents")
# plate: (walls, infill %, supports, [(part, x, y, turn)])
PLATES = {
    "00-gauge": (3, 15, False, [("gauge", 90, 80, 0), ("tongue", 60, 145, 0), ("tongue", 80, 145, 0), ("pivot", 115, 145, 0)]),
    "01-foot": (3, 15, True, [("foot", 90, 90, 0)]),
    "02-bowl": (3, 15, True, [("bowl", 90, 90, 0)]),
    "03-deck": (3, 15, True, [("deck", 90, 90, 0)]),
    "04-turntable-clamp": (4, 25, True, [("turntable", 56, 57, 0), ("clamp", 148.5, 45, 0), ("clip", 25, 140, 0), ("clamp-pad", 63, 137, 0), ("clamp-knob", 102, 137, 0)]),
    "05-lip-keys-drums": (4, 25, True, [("lip", 30, 58, 0), ("key-plate", 72, 58, 0), ("idler-hub", 115, 31, 0), ("drum-tendon", 50, 145, 0), ("drum-shoulder", 130, 134, 0)]),
    "06-cheek-right": (4, 25, True, [("cheek-right", 60, 74, 0)]),
    "07-cheek-left": (4, 25, True, [("cheek-left", 60, 74, 0)]),
    "08-link1-right": (4, 25, False, [("link1-right", 90, 90, 45)]),
    "09-link1-left": (4, 25, False, [("link1-left", 90, 90, 45)]),
    "10-link2-atlas": (4, 25, True, [("link2-right", 29, 90, 0), ("link2-left", 86, 90, 0), ("atlas", 146, 34, 0), ("skull", 146, 102, 0), ("pivot", 146, 150, 0)]),
    "11-caps-drum": (4, 25, True, [("cap-right", 28, 28, 0), ("cap-left", 82, 28, 0), ("drum-elbow", 43, 98, 0), ("hood", 118, 90, 0), ("tie-long", 140, 25, 0), ("tie-long", 158, 25, 0), ("tie-short", 140, 45, 0), ("tongue", 158, 45, 0), ("tongue", 158, 60, 0)] + [(k, 95 + 16 * i, 145, 0) for i, k in enumerate(["spacer-1", "spacer-1", "spacer-elbow", "spacer-3"])] + [("spacer-8", 95, 162, 0), ("spacer-15", 111, 162, 0)]),
    "12-head": (3, 20, True, [("bezel", 44, 90, 0), ("head-back", 131, 90, 0)]),
    "14-caps": (3, 20, False, [(f"cap-state-{k}", 48 + 21 * i, 90, 0) for i, k in enumerate(KEYS)]),
    "15-light-beads-white": (3, 100, False, [("bead", 55 + 14 * (i % 5), 70 + 14 * (i // 5), 0) for i in range(15)]),          # two to spare
    "13-chin-ears": (3, 20, True, [("chin", 60, 40, 0), ("ear-right", 40, 90, 0), ("ear-left", 100, 90, 0)]),
}


def weld(tri):
    v, idx = np.unique(np.round(tri.reshape(-1, 3), 5), axis=0, return_inverse=True)
    f = idx.reshape(-1, 3)
    return v, f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]


def source(key):
    """A part as it lies on the bed. The caps, faces down, and the beads are the terminal's own."""
    if key.startswith("cap-state"): return read_stl(TERM / f"{key}.print.stl") @ OVER.T
    return read_stl(TERM.parent.parent / "print/bead.stl" if key == "bead" else PRINT / f"{key}.stl")


def rz(a): c, s = cosd(a), sind(a); return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def pack(name, items, p):
    res, bld, cfg, feet = [], [], [], []
    for i, (key, x, y, turn) in enumerate(items):
        at = lay(source(key), rz(turn)); foot = MultiPoint(at.reshape(-1, 3)[:, :2] + (x, y)).convex_hull; lo, hi = foot.bounds[:2], foot.bounds[2:]
        if min(lo) < EDGE_GAP or max(hi) > BED - EDGE_GAP: raise SystemExit(f"{name}: {key} leaves the bed {np.round(lo, 1)} {np.round(hi, 1)}")
        for k, f in feet:
            if f.distance(foot) < GAP: raise SystemExit(f"{name}: {key} {f.distance(foot):.1f} mm from {k}")
        feet.append((key, foot)); a, b = 2 * i + 1, 2 * i + 2; v, f = weld(at)
        res.append(f'<object id="{a}" type="model"><mesh><vertices>' + "".join('<vertex x="%.5f" y="%.5f" z="%.5f"/>' % tuple(q) for q in v) + "</vertices><triangles>" +
                   "".join('<triangle v1="%d" v2="%d" v3="%d"/>' % tuple(t) for t in f) + f'</triangles></mesh></object><object id="{b}" type="model"><components><component objectid="{a}"/></components></object>')
        bld.append(f'<item objectid="{b}" transform="1 0 0 0 1 0 0 0 1 {x} {y} 0" printable="1"/>')
        cfg.append(f'<object id="{b}"><metadata key="name" value="{key}"/><metadata key="extruder" value="1"/><part id="{a}" subtype="normal_part"><metadata key="name" value="{key}"/><metadata key="extruder" value="1"/></part></object>')
    with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
        z.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        z.writestr("3D/3dmodel.model", '<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>' + "".join(res) + "</resources><build>" + "".join(bld) + "</build></model>")
        z.writestr("Metadata/model_settings.config", '<?xml version="1.0" encoding="UTF-8"?><config>' + "".join(cfg) + "</config>")
    return p


def profile(kind, name):
    d = json.loads((APP / "Resources/profiles/BBL" / kind / f"{name}.json").read_text())
    out = profile(kind, d.pop("inherits")) if "inherits" in d else {}
    for ref in d.pop("include", []): out.update(profile(kind, ref))
    out.update(d); return out


def trial(name, support=None):
    walls, fill, sup, items = PLATES[name]; sup = sup if support is None else support
    g = SLICE / (name + ("" if support is None else "-bare")); shutil.rmtree(g, ignore_errors=True); g.mkdir(parents=True)
    try: raw = pack(name, items, g / "raw.3mf")
    except SystemExit as e: return f"FAIL {e}"
    machine = profile("machine", "Bambu Lab A1 mini 0.4 nozzle"); fil = profile("filament", "Bambu PLA Basic @BBL A1M"); proc = profile("process", "0.20mm Standard @BBL A1M")
    proc.update(wall_loops=str(walls), sparse_infill_density=f"{fill}%", sparse_infill_pattern="gyroid" if fill < 100 else "zig-zag", enable_support="1" if sup else "0", support_type="tree(auto)", support_threshold_angle="35",
                brim_type="no_brim", curr_bed_type="Textured PEI Plate", elefant_foot_compensation="0.15")
    for k, j in (("machine", machine), ("process", proc), ("filament", fil)): (g / f"{k}.json").write_text(json.dumps(j))
    base = [str(APP / "MacOS/BambuStudio"), "--datadir", str(SLICE / f"data-{g.name}"), "--orient", "0", "--arrange", "0", "--outputdir", str(g)]
    for args in (base + ["--load-settings", f"{g}/machine.json;{g}/process.json", "--load-filaments", f"{g}/filament.json", "--export-3mf", "project.3mf", str(raw)],
                 base + ["--slice", "0", "--export-3mf", "sliced.3mf", str(g / "project.3mf")]):
        r = subprocess.run(args, capture_output=True, text=True, cwd=g)
        if r.returncode: return f"FAIL {name}: BambuStudio {r.returncode}: " + (r.stdout + r.stderr)[-400:]
    if support is None: shutil.copy(g / "project.3mf", OUT / f"{name}.3mf")
    with zipfile.ZipFile(g / "sliced.3mf") as z: info = z.read("Metadata/slice_info.config").decode() if "Metadata/slice_info.config" in z.namelist() else ""
    res = json.loads((g / "result.json").read_text()) if (g / "result.json").exists() else {}
    sec = re.search(r'key="prediction" value="(\d+)"', info); used = re.findall(r'<filament [^>]*used_g="([\d.]+)"', info)
    warn = [w for w in re.findall(r'<warning ([^>]*)/>', info) + [q.get("warning_message") for q in res.get("sliced_plates", []) if q.get("warning_message")] if "timelapse" not in w]
    s = int(sec.group(1)) if sec else 0
    return f"{'ok  ' if sec and used else 'FAIL'} {name:20s} {'supports' if sup else 'bare    '} {s // 3600:2d} h {s % 3600 // 60:02d}  {' + '.join(used):>7s} g   {warn or ''}"


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True); SLICE.mkdir(parents=True, exist_ok=True)
    bare = "bare" in sys.argv[1:]; todo = [a for a in sys.argv[1:] if a != "bare"] or list(PLATES)
    unknown = set(todo) - set(PLATES)
    if unknown: raise SystemExit(f"FAIL no such plate: {unknown}")
    with ThreadPoolExecutor(4) as ex:
        for line in ex.map(lambda n: trial(n, False if bare else None), todo): print(line, flush=True)
