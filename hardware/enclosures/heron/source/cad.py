"""A small writer of SolidCraft command scripts. Lengths in mm, angles in degrees."""
import json, math, subprocess
from pathlib import Path


class Script:
    def __init__(self):
        self.c, self.n = [], 0

    def cmd(self, cid, /, **params):
        self.c.append({"command": cid, "params": {k: v for k, v in params.items() if v is not None}})

    def uid(self, name):
        self.n += 1
        return f"{name} {self.n}"

    # -- sketches -------------------------------------------------------------------------------------------
    def sketch(self, name, plane="XY", offset=None):
        self.cmd("sketch.create", plane=plane, offset=offset, name=self.uid(name + " sketch"))

    def path(self, segs):
        """A closed outline: ('l', p, q) and ('a', centre, start, end, 'ccw' | 'cw')."""
        for s in segs:
            if s[0] == "l":
                if math.dist(s[1], s[2]) > 1e-6:
                    self.cmd("sketch.line", points=[list(s[1]), list(s[2])])
            else:
                self.cmd("sketch.arc.center_point", center=list(s[1]), start=list(s[2]), end=list(s[3]),
                         clockwise=True if s[4] == "cw" else None)

    def slot(self, p, q, w):
        self.cmd("sketch.slot.center_to_center", p0=list(p), p1=list(q), width=w)

    def arcslot(self, c, r, a0, a1, w):
        """Counter-clockwise from a0 to a1 (degrees)."""
        self.cmd("sketch.slot.arc_center", center=list(c), start=[c[0] + r * cosd(a0), c[1] + r * sind(a0)],
                 sweep=a1 - a0, width=w)

    def circle(self, c, d):
        self.cmd("sketch.draw.dimensioned", command="sketch.circle.center",
                 params={"center": list(c), "radius": d / 2}, dimensions={"diameter": d})

    def finish(self):
        self.cmd("sketch.finish")

    def extrude(self, name, dist, op="new", body=None, symmetric=False):
        kw = {"body_name": body} if op == "new" else {"targets": [body]}
        self.cmd("solid.extrude", distance=dist, operation=op, name=self.uid(name),
                 direction="symmetric" if symmetric else None, **kw)

    # -- solids ---------------------------------------------------------------------------------------------
    def box(self, name, lo, hi, op="new", body=None):
        kw = {"body_name": body} if op == "new" else {"targets": [body]}
        self.cmd("solid.box", corner=list(lo), length=hi[0] - lo[0], width=hi[1] - lo[1], height=hi[2] - lo[2],
                 operation=op, name=self.uid(name), **kw)

    def cyl(self, name, base, d, h, op="new", body=None, axis=None):
        kw = {"body_name": body} if op == "new" else {"targets": [body]}
        self.cmd("solid.cylinder", base=list(base), diameter=d, height=h, axis=axis, operation=op,
                 name=self.uid(name), **kw)

    def fillet(self, name, body, edges, r):
        self.cmd("solid.fillet", body=body, edges=[list(e) for e in edges], radius=r, name=self.uid(name))

    def chamfer(self, name, body, edges, d):
        self.cmd("solid.chamfer", body=body, edges=[list(e) for e in edges], distance=d, name=self.uid(name))

    def move(self, bodies, translate=None, axis=None, angle=None, origin=None, copy=None, names=None):
        self.cmd("solid.move", bodies=bodies, translate=translate, axis=axis, angle=angle, origin=origin,
                 copy=copy, body_names=names, name=self.uid("Place"))

    def combine(self, name, target, tools, op, keep=None):
        self.cmd("solid.combine", target=target, tools=tools, operation=op, keep_tools=keep, name=self.uid(name))

    def color(self, bodies, hexcolor, opacity=None):
        self.cmd("appearance.assign", bodies=bodies, color=hexcolor, opacity=opacity)

    def save(self, path):
        Path(path).write_text(json.dumps({"commands": self.c}, indent=0))


def cosd(a): return math.cos(math.radians(a))
def sind(a): return math.sin(math.radians(a))


def polar(c, r, a): return (c[0] + r * cosd(a), c[1] + r * sind(a))


def rrect(x0, y0, x1, y1, r):
    """Rounded rectangle, counter-clockwise. r is one radius or (sw, se, ne, nw)."""
    sw, se, ne, nw = (r,) * 4 if not isinstance(r, tuple) else r
    segs = [("l", (x0 + sw, y0), (x1 - se, y0))]
    if se: segs.append(("a", (x1 - se, y0 + se), (x1 - se, y0), (x1, y0 + se), "ccw"))
    segs.append(("l", (x1, y0 + se), (x1, y1 - ne)))
    if ne: segs.append(("a", (x1 - ne, y1 - ne), (x1, y1 - ne), (x1 - ne, y1), "ccw"))
    segs.append(("l", (x1 - ne, y1), (x0 + nw, y1)))
    if nw: segs.append(("a", (x0 + nw, y1 - nw), (x0 + nw, y1), (x0, y1 - nw), "ccw"))
    segs.append(("l", (x0, y1 - nw), (x0, y0 + sw)))
    if sw: segs.append(("a", (x0 + sw, y0 + sw), (x0, y0 + sw), (x0 + sw, y0), "ccw"))
    return segs


def run(script, outs=(), save=None, start=None, quiet=True):
    """Run a command script headless. Raises with the failing step's message."""
    args = ["solidcraft-cli", "run", str(script), "--param-check", "strict"]
    for o in outs:
        args += ["--out", str(o)]
    if save:
        args += ["--save", str(save)]
    if start:
        args += ["--in", str(start)]
    r = subprocess.run(args, capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"{script}: {r.stderr[-1800:]}")
    return json.loads(r.stdout)
