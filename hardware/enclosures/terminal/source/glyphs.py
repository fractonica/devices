"""The quinary glyph (SPEC 4.2, 9.3) as strokes: lines and half circles, in design units, y down."""

def digits(v, strokes):
    out = []
    for _ in range(strokes):
        d = (v + 2) % 5 - 2
        out.append(d)
        v = (v - d) // 5
    return out                          # least significant first: the top end, then the bottom end


def strokes(value, count, dotted=False):
    """[('line', x0, y0, x1, y1) | ('arc', cx, cy, r, 'up' | 'down') | ('dot', x, y, r)]"""
    ds = digits(value, count)
    top, bottom = ds[0], ds[1] if count == 2 else None
    y0 = 1 if abs(top) == 1 else 0
    y1 = 4 if bottom is not None and abs(bottom) == 1 else 5
    out = [("line", 0, y0, 0, y1)]
    for d, y, end in ((top, y0, "top"), (bottom, y1, "bottom")):
        if d is None:
            continue
        if d == 0:
            yy = 0.75 if end == "top" else 4.25
            out.append(("line", -1, yy, 1, yy))
            continue
        side = -1 if d > 0 else 1       # positive digits on the left
        away = "up" if end == "top" else "down"
        into = "down" if end == "top" else "up"
        out.append(("arc", side, y, 1, away if abs(d) == 1 else into))
    if dotted:
        out.append(("dot", 0, -1.75, 0.3))
    return out


# The 5 x 5 chart of the web's GLYPHS screen: the top digit across, the bottom digit down, -12 top left.
WIDE = [[(c - 2) + 5 * (r - 2) for c in range(5)] for r in range(5)]
# The eight states of one stroke, in the order of the cycle (SPEC 4.1): value, dotted.
TOP = [(0, False), (1, False), (2, False), (1, True), (0, True), (-1, True), (-2, False), (-1, False)]


def name(value, dotted=False):
    s = f"{'m' if value < 0 else ''}{abs(value)}"
    return s + ("dot" if dotted else "")
