"""Where every mesh sits in the assembly, for renders and mesh checks: name -> (stl, 3x3, translation, material)."""
from build import *


def placed():
    a, t = pod_place()
    R, T = rot("x", a), np.array(t)
    out = {}
    for k in ("face", "back"):
        out[k] = (WORK / f"{k}.stl", R, T, "shell")
    out["face-inlay"] = (WORK / "face-inlay.stl", R, T, "ink")
    for k, m in (("moon-face", "shell"), ("moon-back", "shell"), ("moon-face-inlay", "ink")):
        out[k] = (WORK / f"{k}.stl", R, T, m)
    for i, (x, y) in enumerate(LIGHTS):
        out[f"bead-{i}"] = (WORK / "bead.stl", np.eye(3), np.array([x, y, 0.0]), "bead")
    out["deck-inlay"] = (WORK / "deck-inlay.stl", np.eye(3), np.zeros(3), "ink")
    for k in ("deck", "tray", "plate", "neck", "foot", "clamp"):
        out[k] = (WORK / f"{k}.stl", np.eye(3), np.zeros(3), "dark" if k in ("plate", "clamp") else "shell")
    for nm, (x, sign) in LEVERS.items():
        m, tl = lever_place(x, sign)
        k = "lever-" + nm.lower().replace(" ", "-")
        out[k] = (WORK / f"{k}.stl", R @ m, R @ tl + T, "lever")
    for nm, *_ in cap_jobs():
        k = "cap-" + nm.lower().replace(" ", "-")
        out[k] = (WORK / f"{k}.stl", np.eye(3), np.zeros(3), "cap" if "key" in k else "capdark")
        out[k + "-inlay"] = (WORK / f"{k}-inlay.stl", np.eye(3), np.zeros(3), "ink")
    return out


if __name__ == "__main__":
    json.dump({k: [str(p), m.tolist(), list(map(float, t)), mat] for k, (p, m, t, mat) in placed().items()},
              open(WORK / "scene.json", "w"))
