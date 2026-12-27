"""blender -b -P walls.py -- <part> ...   Thin walls of the printed meshes, by casting a ray inward from every facet.

Only faces that look away from each other count, so a chamfer's sharp edge is not called a thin wall.
"""
import bpy, sys
from collections import defaultdict
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from pathlib import Path
import numpy as np
W = Path(__file__).resolve().parent / "build"
for part in sys.argv[sys.argv.index("--") + 1:]:
    d = np.fromfile(W / f"{part}.stl", dtype=np.dtype([("n", "<3f4"), ("v", "<(3,3)f4"), ("a", "<u2")]), offset=84)
    V = d["v"].astype(float); n = np.cross(V[:, 1] - V[:, 0], V[:, 2] - V[:, 0]); A = np.linalg.norm(n, axis=1)
    ok = A > 1e-6; V, n, A = V[ok], n[ok] / A[ok, None], A[ok] / 2
    tree = BVHTree.FromPolygons([Vector(p) for p in V.reshape(-1, 3)], [(3 * i, 3 * i + 1, 3 * i + 2) for i in range(len(V))])
    c = V.mean(1); spots = defaultdict(lambda: [9, 0, None]); worst = 9
    for i in range(len(V)):
        o, r = Vector(c[i] - n[i] * 1e-3), Vector(-n[i])
        _, _, j, dist = tree.ray_cast(o, r, 5)
        if j is None or n[i] @ n[j] > -0.85: continue
        t = dist + 1e-3
        if t < 1.15:
            s = spots[tuple(np.round(c[i] / 6).astype(int))]; s[1] += A[i]
            if t < s[0]: s[0], s[2] = t, c[i]
    print(f"{part}: {len(V)} facets, {len(spots)} places under 1.15 mm")
    for t, a, p in sorted(spots.values(), key=lambda s: s[0])[:10]: print(f"    {t:5.2f} mm, {a:6.1f} mm2 near ({', '.join(f'{x:.1f}' for x in p)})")
