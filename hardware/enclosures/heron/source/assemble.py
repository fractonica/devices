"""./py.sh assemble.py   Every printed part where it sits, awake, in one design: ../heron.sc and ../heron.step.

The caps and light beads are the terminal's; the motors, servos, phone and boards are bought. Neither is here.
"""
from scene import *

COLORS = {"shell": "#ced4d8", "dark": "#1e2228", "lever": "#4bb3ab", "moon": "#8df3e9"}


def turn_of(R):
    """(axis, degrees) of a rotation matrix."""
    a = math.degrees(math.acos(max(-1.0, min(1.0, (np.trace(R) - 1) / 2))))
    if a < 1e-6: return None, 0.0
    if a > 179.9999:
        k = int(np.argmax(np.diag(R))); v = (R + np.eye(3))[:, k]
    else: v = np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]])
    return [float(x) for x in v / np.linalg.norm(v)], a


if __name__ == "__main__":
    F = extra_frames(frames(**mech.AWAKE), mech.AWAKE); s = Script(); P._made.clear(); made = {}
    for k, (fn, _, fr, col, copies) in PARTS.items():
        spots = [F[f"tongue{i}"] for i in range(2)] if k == "tongue" else [(F[fr][0], F[fr][1] + F[fr][0] @ np.array(o, float)) for o in copies or [(0, 0, 0)]]
        for i, (R, t) in enumerate(spots):
            B = k.replace("-", " ").capitalize() + (f" {i + 1}" if len(spots) > 1 else ""); fn(s, B); ax, an = turn_of(np.array(R, float))
            if ax: s.move([B], axis=ax, angle=an, origin=[0, 0, 0])
            s.move([B], translate=[float(x) for x in t]); made[B] = col
    for c, h in COLORS.items(): s.color([b for b, k in made.items() if k == c], h)
    s.cmd("file.save_as", path=str(HERE.parent / "heron.sc"), cache=False, overwrite=True); s.save(WORK / "heron.json")
    m = run(WORK / "heron.json", outs=[HERE.parent / "heron.step"], save=WORK / "heron.sc"); got = {b["name"] for b in m["bodies"]}
    print(len(got), "bodies, all closed:", all(b["closed"] for b in m["bodies"]), "| missing", set(made) - got, "| extra", got - set(made))
