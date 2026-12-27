"""./py.sh mass.py   What the printed parts weigh: 1.2 mm of solid skin, 15 in 100 filled inside, PLA. Writes build/mass.json."""
import trimesh as tm
from build import *
out, tot = [], 0
for k, (_, _, fr, _, copies) in PARTS.items():
    m = tm.load(WORK / f"{k}.stl"); V, A = m.volume, m.area
    skin = min(V, A * 1.2 * 0.9); g = 1.24e-3 * (skin + 0.15 * (V - skin)); n = len(copies or [0]) * (2 if k == "tongue" else 1); tot += g * n
    f = {"ear+": "head", "ear-": "head", "tongue": "link2"}.get(fr, fr); c = m.center_mass if m.is_watertight else m.centroid
    if fr.startswith("ear"): c = [0, EAR_Y + 10, EAR_Z]
    if k == "tongue": c = [0, 0, 0]
    if fr in ("clamp", "pad", "knob"): f = "table"
    print(f"{k:15s} {g:6.1f} g x{n}  {f}")
    for o in copies or [(0, 0, 0)]: out.append((k, round(g * (2 if k == 'tongue' else 1), 2), f, [round(float(a + b), 2) for a, b in zip(c, o)]))
json.dump([o for o in out if o[2] != "table"], open(WORK / "mass.json", "w"))
print(f"all printed parts: {tot:.0f} g")
