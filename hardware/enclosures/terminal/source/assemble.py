"""python3 assemble.py   Everything where it sits, in one design: ../terminal.sc and ../terminal.step.

Bodies that are not printed (phone, plug, cable, switches, board) are not here: check.py adds them.
"""
from build import *

COLORS = {"shell": "#1e2228", "dark": "#0a0c0f", "cap": "#2c323a", "capdark": "#16191f", "ink": "#8df3e9", "lever": "#4bb3ab", "bead": "#f4f6f8"}


def assembly(s):
    """Every printed body, placed. Returns {body: colour name}."""
    a, t = pod_place()
    out, pod = {}, []
    face(s, "Face"); back(s, "Back"); ornament_dial(s, "Dial inlay", True)
    pod += ["Face", "Back", "Dial inlay"]
    pod += ["Dial inlay rings"] + [f"Dial inlay rings ({k})" for k in range(2, len(SLOTS) + 1)]
    moon_face(s); moon_back(s); ornament_moon(s, "Moon inlay", True)
    pod += ["Moon face", "Moon back", "Moon inlay"]
    for nm, (x, sign) in LEVERS.items():
        B = f"Lever {nm.lower()}"
        lever(s, {"Volume up": "up", "Volume down": "down", "Power": "ring"}[nm], B)
        # (outward, viewer, along) -> (v, w, x): a third of a turn about the diagonal, and for the lower edge the
        # lever is turned end for end first, so outward points down
        if sign < 0:
            s.move([B], axis=[0, 1, 0], angle=180, origin=[0, 0, LEVER_W / 2])
        s.move([B], axis=[1, 1, 1], angle=120, origin=[0, 0, 0])
        s.move([B], translate=[x - LEVER_W / 2, sign * PH_W / 2, 0])
        pod.append(B); out[B] = "lever"
    s.move(pod, axis=[1, 0, 0], angle=a, origin=[0, 0, 0]); s.move(pod, translate=t)
    for b in pod:
        out.setdefault(b, "ink" if "inlay" in b else "shell")
    for nm, fn in (("Deck", deck), ("Tray", tray), ("Neck", neck), ("Foot", foot), ("Plate", plate), ("Clamp", clamp)):
        fn(s, nm); out[nm] = "dark" if nm in ("Plate", "Clamp") else "shell"
    ornament_lip(s, "Lip inlay", True); out["Lip inlay"] = "ink"
    for i, at in enumerate(LIGHTS):
        bead(s, f"Bead {i}", at); out[f"Bead {i}"] = "bead"
    for nm, v, n, dot, at in cap_jobs():
        cap(s, v, n, dot, nm, at, inlay=nm + " inlay")
        out[nm] = "cap" if n == 2 else "capdark"; out[nm + " inlay"] = "ink"
        if dot:
            out[nm + " inlay (2)"] = "ink"
    return out


if __name__ == "__main__":
    s = Script(); bodies = assembly(s)
    for c, h in COLORS.items():
        s.color([b for b, k in bodies.items() if k == c], h)
    # the design file keeps no computed bodies: a tenth of the size, and it rebuilds itself when opened
    s.cmd("file.save_as", path=str(HERE.parent / "terminal.sc"), cache=False, overwrite=True)
    s.save(WORK / "terminal.json")
    m = run(WORK / "terminal.json", outs=[HERE.parent / "terminal.step"], save=WORK / "terminal.sc")
    (WORK / "terminal.measure.json").write_text(json.dumps(m))
    got = {b["name"] for b in m["bodies"]}
    print(len(got), "bodies, all closed:", all(b["closed"] for b in m["bodies"]), "| missing", set(bodies) - got, "| extra", got - set(bodies))
