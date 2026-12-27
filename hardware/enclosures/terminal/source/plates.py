"""python3 plates.py [plate ...]   Print plates for a Bambu Lab A1 mini, and a trial slice of each.

Writes ../print/plates/NN-name.3mf, Bambu Studio projects: parts in place, stock A1 mini 0.4 profile, PLA, the glyphs on
filament 2. Then slices each one (build/slice, not kept) and reports time, filament and every warning.
"""
import re, shutil, sys, zipfile
from build import *

BED, EDGE_GAP, GAP = 180.0, 1.5, 4.0
OUT, SLICE = PRINT / "plates", WORK / "slice"
APP = Path("/Applications/BambuStudio.app/Contents")
LEVER_KEYS = ["lever-volume-up", "lever-volume-down", "lever-power"]


def caps(inlay=True):
    """All 33, faces down, laid as on the keyboard (mirrored, as anything face down is)."""
    out = []
    for i, (nm, v, n, dot, at) in enumerate(cap_jobs()):
        key = "cap-" + nm.lower().replace(" ", "-")
        r, c = divmod(i, 5) if n == 2 else (5, i - 25)
        x = 90 + (2 - c) * 31.0 if n == 2 else 90 + (3.5 - c) * 20.5
        y = 20 + 20.5 * ((4 - r) if n == 2 else 5)
        out.append((key, x, y, 0, key + "-inlay" if inlay else None))
    return out


def beads():
    return [("bead", 55 + 14 * (i % 5), 84 + 14 * (i // 5), 0, None) for i in range(10)]          # two to spare


# plate: (layer, walls, infill %, [(part, x, y, turn, inlay or None)])
PLATES = {
    "00-gauge": (0.20, 3, 15, [("gauge-phone", 90, 50, 0, None), ("gauge-deck", 40, 120, 0, None), ("gauge-plate", 90, 120, 0, None), ("cap-key-8", 130, 120, 0, None), ("gauge-light", 155, 120, 0, None)]),
    "01-caps-two-colour": (0.15, 3, 20, caps()),
    "01-caps-engraved": (0.15, 3, 20, caps(False)),
    "02-switch-plate-neck": (0.20, 3, 15, [("plate", 90, 63, 0, None), ("neck", 90, 152, 90, None)]),
    "03-deck-two-colour": (0.20, 3, 15, [("deck", 90, 90, 0, "deck-inlay")]),
    "03-deck-engraved": (0.20, 3, 15, [("deck", 90, 90, 0, None)]),
    "04-tray": (0.20, 3, 15, [("tray", 90, 90, 0, None)]),
    "05-face-two-colour": (0.20, 3, 20, [("face", 90, 60, 0, "face-inlay")]),
    "05-face-engraved": (0.20, 3, 20, [("face", 90, 60, 0, None)]),
    "06-back-foot-levers": (0.20, 3, 15, [("back", 90, 45, 0, None), ("foot", 90, 100, 0, None), ("clamp", 30, 122, 0, None)] +
                            [(k, 70 + 25 * i, 122, 0, None) for i, k in enumerate(LEVER_KEYS)]),
    "07-moon-two-colour": (0.20, 3, 20, [("moon-back", 62, 45, 0, None), ("moon-face", 145, 45, 0, "moon-face-inlay")]),
    "07-moon-engraved": (0.20, 3, 20, [("moon-back", 62, 45, 0, None), ("moon-face", 145, 45, 0, None)]),
    "08-light-beads-white": (0.20, 3, 100, beads()),
}


NO_TOWER = {"03-deck-two-colour"}       # no room beside it. Three layers change colour; the printer still purges into its chute


def source(key):
    """(mesh, turn) of a part as it is printed."""
    return read_stl(slim(key)), (PARTS[key][1] if key in PARTS else FLIP)


def weld(tri):
    v, idx = np.unique(np.round(tri.reshape(-1, 3), 5), axis=0, return_inverse=True)
    f = idx.reshape(-1, 3)
    return v, f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]


def mesh_xml(oid, tri):
    v, f = weld(tri)
    return (f'<object id="{oid}" type="model"><mesh><vertices>' + "".join('<vertex x="%.5f" y="%.5f" z="%.5f"/>' % tuple(p) for p in v) +
            "</vertices><triangles>" + "".join('<triangle v1="%d" v2="%d" v3="%d"/>' % tuple(t) for t in f) + "</triangles></mesh></object>")


def pack(name, items, p):
    """One 3MF. A part with an inlay is one object made of two volumes, the second on filament 2."""
    res, bld, cfg, boxes, oid = [], [], [], [], 0
    for key, x, y, turn, inlay in items:
        tri, m = source(key); m = rot("z", turn) @ m
        at = lay(tri, m); vols = [(key, at, 1)]
        if inlay:
            vols.append((inlay, lay(read_stl(slim(inlay)), m, tri), 2))
        lo, hi = at.reshape(-1, 3).min(0) + (x, y, 0), at.reshape(-1, 3).max(0) + (x, y, 0)
        if lo[:2].min() < EDGE_GAP or hi[:2].max() > BED - EDGE_GAP: raise SystemExit(f"{name}: {key} leaves the bed {lo} {hi}")
        for k, a, b in boxes:
            if not (lo[0] > b[0] + GAP or hi[0] < a[0] - GAP or lo[1] > b[1] + GAP or hi[1] < a[1] - GAP): raise SystemExit(f"{name}: {key} too near {k}")
        boxes.append((key, lo, hi)); ids = []
        for nm, t, ext in vols:
            oid += 1; ids.append((oid, nm, ext)); res.append(mesh_xml(oid, t))
        oid += 1
        res.append(f'<object id="{oid}" type="model"><components>' + "".join(f'<component objectid="{i}"/>' for i, *_ in ids) + "</components></object>")
        bld.append(f'<item objectid="{oid}" transform="1 0 0 0 1 0 0 0 1 {x} {y} 0" printable="1"/>')
        cfg.append(f'<object id="{oid}"><metadata key="name" value="{key}"/><metadata key="extruder" value="1"/>' + "".join(
            f'<part id="{i}" subtype="normal_part"><metadata key="name" value="{nm}"/><metadata key="extruder" value="{e}"/></part>' for i, nm, e in ids) + "</object>")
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


def trial(name):
    """Slice with the stock profiles. Returns a line of results."""
    layer, walls, fill, items = PLATES[name]
    two = any(i[4] for i in items)
    g = SLICE / name; shutil.rmtree(g, ignore_errors=True); g.mkdir(parents=True)
    raw = pack(name, items, g / "raw.3mf")
    machine = profile("machine", "Bambu Lab A1 mini 0.4 nozzle"); fil = profile("filament", "Bambu PLA Basic @BBL A1M")
    proc = profile("process", ("0.16mm Optimal" if layer < 0.2 else "0.20mm Standard") + " @BBL A1M")
    proc.update(layer_height=str(layer), initial_layer_print_height=str(layer), wall_loops=str(walls), sparse_infill_density=f"{fill}%", sparse_infill_pattern="gyroid" if fill < 100 else "zig-zag",
                enable_support="0", brim_type="no_brim", curr_bed_type="Textured PEI Plate", elefant_foot_compensation="0.15")
    if two: proc.update(prime_tower_width="25", wipe_tower_x=["74"], wipe_tower_y=["148"])
    if name in NO_TOWER: proc.update(enable_prime_tower="0")
    for k, j in (("machine", machine), ("process", proc), ("filament", fil)): (g / f"{k}.json").write_text(json.dumps(j))
    fil2 = dict(fil, filament_colour=["#8DF3E9"]); (g / "filament2.json").write_text(json.dumps(fil2))
    base = [str(APP / "MacOS/BambuStudio"), "--datadir", str(SLICE / f"data-{name}"), "--orient", "0", "--arrange", "0", "--outputdir", str(g)]
    steps = [base + ["--load-settings", f"{g}/machine.json;{g}/process.json", "--load-filaments", f"{g}/filament.json" + (f";{g}/filament2.json" if two else ""),
                     "--export-3mf", "project.3mf", str(raw)],
             base + ["--slice", "0", "--export-3mf", "sliced.3mf", str(g / "project.3mf")]]
    for args in steps:
        r = subprocess.run(args, capture_output=True, text=True, cwd=g)
        if r.returncode: return f"FAIL {name}: BambuStudio {r.returncode}: " + (r.stdout + r.stderr)[-400:]
    shutil.copy(g / "project.3mf", OUT / f"{name}.3mf")
    with zipfile.ZipFile(g / "sliced.3mf") as z:
        info = z.read("Metadata/slice_info.config").decode() if "Metadata/slice_info.config" in z.namelist() else ""
    res = json.loads((g / "result.json").read_text()) if (g / "result.json").exists() else {}
    (g / "info.xml").write_text(info)
    sec = re.search(r'key="prediction" value="(\d+)"', info); fils = re.findall(r'<filament [^>]*used_g="([\d.]+)"', info)
    # "traditional timelapse" is only about a camera mode, and says so on every single-colour plate
    warn = re.findall(r'<warning ([^>]*)/>', info) + [q.get("warning_message") for q in res.get("sliced_plates", []) if q.get("warning_message")]
    warn = [w for w in warn if "timelapse" not in w]
    s = int(sec.group(1)) if sec else 0
    return f"{'ok  ' if sec and len(fils) == (2 if two else 1) else 'FAIL'} {name:22s} {s // 3600} h {s % 3600 // 60:02d} min   {' + '.join(fils)} g   warnings {warn or 'none'}"


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True); SLICE.mkdir(parents=True, exist_ok=True)
    todo = sys.argv[1:] or list(PLATES)
    with ThreadPoolExecutor(4) as ex:
        for line in ex.map(trial, todo): print(line, flush=True)
