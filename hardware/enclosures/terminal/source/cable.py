"""The two cables as the case leads them: straight runs joined by arcs, in the deck frame. python3 cable.py checks them.

Each waypoint is (x, y, z, bend radius). The check samples the centre line every half millimetre and measures the
distance to every printed part, so it answers both questions: does it bend too tightly, does it rub.
"""
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from build import *

JACKET = 3.2            # ASSUMED: a common Lightning cable is about 3
PLUG = (12.5, 7.7, 4.8)  # Apple's plug housing: length, width, thickness. The corridor takes up to 17 x 12.4 x 7


def pod(x, v, w): return np.array([x, *podpt(v, w)])


def ring(a, r=35.0): return HX + r * cosd(a), r * sind(a)


def lightning():
    x0 = PH_L / 2 + PLUG[0]
    p = [(*pod(x0, 0, -3.55), 0), (*pod(HX + 33.9, 0, -3.55), 10)]
    # down the rim, sinking to the phone's back on the way
    p += [(*pod(HX + 33.9, -16.2, -4.4), 16), (*pod(HX + 16.0, -33.9, -9.9), 30)]
    # behind the phone, between the two rows of neck screws, and straight down (the deck's down) out of the pod's back
    xh, vh = 15.0, -15.0
    p += [(*pod(61.0, -35.4, -10.4), 14), (*pod(40, vh, -10.4), 14), (*pod(xh, vh, -10.4), 10)]
    y = podpt(vh, -10.4)[0]
    # round the bobbin (one turn drawn; the slack is more of the same), then out through the clamp
    (bx0, by), (bx1, _) = BOBBIN
    r = 10 + JACKET / 2 + 0.8
    p += [(xh, y, -11.5, 8), (bx0 - 10, by + r, -13.0, 9), (bx1 + r, by + r, -14.0, r), (bx1 + r, by - r, -15.0, r),
          (3.0, by - r, -16.2, 15), (3.0, 178.0, -16.2, 0)]
    return p


def usb():
    z = Z_FLOOR + 3.0 + 1.6 + 1.6                   # the SuperMini's own socket, above its 1.6 board
    return [(-40.6 + 20, BOARD[1], z, 0), (-3.0, BOARD[1], z, 14), (-3.0, 150.0, -16.2, 20), (-3.0, 178.0, -16.2, 0)]


def fillet(points, step=0.5):
    """Sampled centre line, and the smallest radius actually used (a corner with too little room gets less)."""
    P = np.array([p[:3] for p in points]); R = [p[3] for p in points]
    out, at, radii = [], P[0], []
    D = np.diff(P, axis=0); L = np.linalg.norm(D, axis=1); U = D / L[:, None]
    ang = [0] + [np.arccos(np.clip(U[i - 1] @ U[i], -1, 1)) for i in range(1, len(P) - 1)] + [0]
    want = [r * np.tan(a / 2) for r, a in zip(R, ang)]
    # two bends that want more than the run between them share it
    share = [min(1, L[i] / max(want[i] + want[i + 1], 1e-9)) for i in range(len(L))]
    for i in range(1, len(P) - 1):
        u, v, th = U[i - 1], U[i], ang[i]
        t = want[i] * min(share[i - 1], share[i])
        r = t / np.tan(th / 2)
        radii.append((i, r, np.degrees(th)))
        a, b = P[i] - u * t, P[i] + v * t
        n = max(2, int(np.linalg.norm(a - at) / step))
        out += [at + (a - at) * k / n for k in range(n)]
        w = v - u * (u @ v); w = w / max(np.linalg.norm(w), 1e-9)
        c = a + w * r
        n = max(2, int(r * th / step))
        out += [c - w * r * np.cos(th * k / n) + u * r * np.sin(th * k / n) for k in range(n)]
        at = b
    n = max(2, int(np.linalg.norm(P[-1] - at) / step))
    out += [at + (P[-1] - at) * k / n for k in range(n + 1)]
    return np.array(out), radii


def dist(points, tri):
    """Least distance from each point to a triangle mesh."""
    a, ab, ac = tri[:, 0], tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
    lo, hi = tri.min(1), tri.max(1)
    aa, bb, cc = (ab * ab).sum(1), (ab * ac).sum(1), (ac * ac).sum(1)
    det = np.maximum(aa * cc - bb * bb, 1e-18)
    out = np.empty(len(points))
    for i, p in enumerate(points):
        box = np.maximum(np.maximum(lo - p, p - hi), 0)
        k = (box * box).sum(1) < 100
        if not k.any(): out[i] = 10; continue
        q = p - a[k]; A, B, aK, bK, cK = ab[k], ac[k], aa[k], bb[k], cc[k]
        d1, d2 = (q * A).sum(1), (q * B).sum(1)
        s, t = (cK * d1 - bK * d2) / det[k], (aK * d2 - bK * d1) / det[k]
        inside = (s >= 0) & (t >= 0) & (s + t <= 1)
        r = q - s[:, None] * A - t[:, None] * B
        best = np.where(inside, (r * r).sum(1), np.inf)
        for o, e in ((q, A), (q, B), (q - A, B - A)):
            h = np.clip((o * e).sum(1) / np.maximum((e * e).sum(1), 1e-18), 0, 1)
            r = o - h[:, None] * e
            best = np.minimum(best, (r * r).sum(1))
        out[i] = np.sqrt(best.min())
    return out


def report(name, points, parts, skip_from=None):
    line, radii = fillet(points)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    tight = min(radii, key=lambda r: r[1])
    print(f"{name}: {s[-1]:.0f} mm in the case, tightest bend R {tight[1]:.1f} at corner {tight[0]} ({tight[2]:.0f} deg)")
    print("   corners", " ".join(f"{i}:{r:.1f}/{d:.0f}" for i, r, d in radii))
    with ProcessPoolExecutor(5) as ex:
        far = dict(zip(parts, ex.map(dist, [line] * len(parts), parts.values())))
    for part in parts:
        d = far[part] - JACKET / 2
        i = int(d.argmin())
        if d[i] < 2: print(f"   {part:6s} gap {d[i]:6.2f} at {s[i]:5.0f} mm  ({', '.join(f'{c:.1f}' for c in line[i])})")
    return line, s


if __name__ == "__main__":
    from scene import placed
    parts = {k: read_stl(p) @ np.asarray(m).T + t for k, (p, m, t, _) in placed().items() if k in ("face", "back", "deck", "tray", "plate", "neck", "clamp")}
    parts = {k: v[(np.linalg.norm(np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]), axis=1) > 1e-9)] for k, v in parts.items()}
    a, s = report("Lightning", lightning(), parts)
    b, _ = report("USB-C", usb(), parts)
    json.dump({"points": a[::6].tolist(), "usb": b[::6].tolist()}, open(WORK / "cable.json", "w"))
