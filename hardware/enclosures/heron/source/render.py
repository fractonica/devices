"""blender -b -P render.py -- <out dir> <view,view> [samples] [height]   Pictures of HERON-1 (needs build/scene.json, build/face-*.png)."""
import bpy, json, math, sys
from mathutils import Matrix, Vector
from pathlib import Path
HERE = Path(__file__).resolve().parent
args = sys.argv[sys.argv.index("--") + 1:]
out, views = Path(args[0]), args[1].split(",")
samples, height = int(args[2]) if len(args) > 2 else 64, int(args[3]) if len(args) > 3 else 1400
S = 0.01                                        # 1 unit = 100 mm
#        pose, camera, target, lens, width / height, what is left off, table's far edge shown
V = {"hero": ("awake", (9.6, -7.0, 4.6), (0.25, 0, 2.95), 58, 0.80, ()), "curious": ("curious", (10.0, 3.4, 3.4), (0.7, -0.1, 2.75), 52, 0.85, ()),
     "asleep": ("rest", (9.0, -5.6, 3.2), (0.35, 0, 1.95), 60, 1.0, ()), "side": ("awake", (0.6, -15.0, 3.4), (0.15, 0, 2.9), 66, 0.72, ()),
     "back": ("awake", (-9.4, 6.6, 5.2), (0.1, 0, 2.9), 60, 0.80, ()), "keys": ("awake", (4.8, -1.8, 2.7), (0.85, 0, 0.35), 60, 1.4, ()),
     "inside": ("awake", (4.0, -13.0, 4.6), (0.15, 0, 2.85), 62, 0.80, ("bowl", "cheek-right", "cap-right", "link1-right", "link2-right", "lip", "key ", "bead", "hood")),
     "neck": ("awake", (2.0, -7.6, 3.4), (-0.05, 0, 2.2), 62, 1.0, ("cheek-right", "cap-right", "link1-right")),
     "head": ("curious", (-3.6, -5.4, 5.6), (1.0, -0.35, 3.75), 62, 1.2, ()), "tall": ("tall", (10.6, -6.4, 3.8), (0, 0, 3.0), 55, 0.72, ())}
SC = json.loads((HERE / "build/scene.json").read_text())


def mat(name, rgb, rough, metal=0.0, emit=0.0, coat=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True; b = m.node_tree.nodes["Principled BSDF"]
    lin = [((c / 255 + 0.055) / 1.055) ** 2.4 if c > 10 else c / 255 / 12.92 for c in rgb]
    b.inputs["Base Color"].default_value = (*lin, 1); b.inputs["Roughness"].default_value = rough; b.inputs["Metallic"].default_value = metal; b.inputs["Coat Weight"].default_value = coat
    if emit: b.inputs["Emission Color"].default_value = (*lin, 1); b.inputs["Emission Strength"].default_value = emit
    return m


def stage(pose, asleep):
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene
    M = {"shell": mat("shell", (206, 212, 216), 0.42), "dark": mat("dark", (30, 34, 40), 0.42), "cap": mat("cap", (30, 34, 40), 0.38), "ink": mat("ink", (141, 243, 233), 0.35, emit=0.9),
         "lever": mat("lever", (75, 179, 171), 0.35), "moon": mat("moon", (141, 243, 233), 0.4, emit=0.25 if asleep else 0.8), "glass": mat("glass", (4, 5, 6), 0.06, coat=1), "alu": mat("alu", (150, 154, 160), 0.3, 0.9), "servo": mat("servo", (28, 60, 130), 0.4),
         "blue": mat("blue", (40, 90, 200), 0.4), "white": mat("white", (225, 228, 232), 0.35), "bead": mat("bead", (150, 235, 228), 0.4, emit=0.6 if asleep else 3.0), "board": mat("board", (20, 60, 90), 0.4),
         "desk": mat("desk", (66, 50, 38), 0.45), "sleeve": mat("sleeve", (75, 179, 171), 0.7), "belt": mat("belt", (12, 12, 13), 0.7)}
    P = SC[pose]; objs = {}
    for k, (path, R, t, m, g) in P.items():
        bpy.ops.wm.stl_import(filepath=path); o = bpy.context.selected_objects[0]; o.name = k
        o.matrix_world = Matrix.Scale(S, 4) @ Matrix.Translation(t) @ Matrix(R).to_4x4(); o.data.materials.clear(); o.data.materials.append(M[m]); objs[k] = o
        with bpy.context.temp_override(object=o, selected_editable_objects=[o]): bpy.ops.object.shade_smooth_by_angle(angle=math.radians(28))
    F = {g: (Matrix(R), Vector(t)) for k, (p, R, t, m, g) in P.items() if g in ("base", "turn", "turret", "link1", "link2", "wrist", "atlas", "skull", "head")}
    # the screen shows the face
    img = bpy.data.images.load(str(HERE / f"build/face-{'asleep' if asleep else 'awake'}.png"))
    bpy.ops.mesh.primitive_plane_add(size=1); o = bpy.context.object; o.name = "screen"; o.data.transform(Matrix.Diagonal((71.3, 154.6, 1, 1)))
    R, t = F["head"]; o.matrix_world = Matrix.Scale(S, 4) @ Matrix.Translation(t) @ R.to_4x4() @ Matrix.Translation((0, 0, 0.08))
    ms = bpy.data.materials.new("screen"); ms.use_nodes = True; nt = ms.node_tree; b = nt.nodes["Principled BSDF"]; b.inputs["Base Color"].default_value = (0, 0, 0, 1); b.inputs["Roughness"].default_value = 0.12
    tx = nt.nodes.new("ShaderNodeTexImage"); tx.image = img; nt.links.new(tx.outputs["Color"], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = 1.5; o.data.materials.append(ms)

    def W(fr, p): R, t = F[fr]; return (R @ Vector(p) + t) * S
    def tube(name, pts, r, m):
        c = bpy.data.curves.new(name, "CURVE"); c.dimensions = "3D"; c.bevel_depth = r * S; c.bevel_resolution = 5; s = c.splines.new("NURBS"); s.points.add(len(pts) - 1)
        for i, p in enumerate(pts): s.points[i].co = (*p, 1)
        s.use_endpoint_u = True; s.order_u = 4; s.resolution_u = 14; o = bpy.data.objects.new(name, c); sc.collection.objects.link(o); o.data.materials.append(M[m])
    # the sleeve with the phone's cable and the head's wires: out of the turntable, up the neck's back, into the hump
    tube("sleeve", [W("turn", (0, 0, 60)), W("turn", (-4, 0, 82)), W("turn", (-34, 0, 86)), W("turn", (-62, 0, 104)), W("link1", (-42, 26, 0)), W("link1", (-37, 60, 0)), W("link1", (-37, 105, 0)), W("link1", (-46, 142, 0)),
                    W("link2", (-46, 14, 0)), W("link2", (-29, 50, 0)), W("link2", (-24, 84, 0)), W("link2", (-32, 118, 0)), W("atlas", (-66, 0, 22)), W("atlas", (-62, 0, 78)), W("skull", (-34, 0, 120)), W("skull", (4, 0, 122)), W("head", (0, 33, -24))], 3.6, "sleeve")
    tube("tail", [Vector((-0.78, 0, 0.23)), Vector((-0.95, 0, 0.23)), Vector((-1.12, 0.1, 0.12)), Vector((-1.2, 0.6, 0.03)), Vector((-1.0, 2.0, 0.03)), Vector((-1.6, 6, 0.03))], 2.6, "sleeve")
    # belts, as ribbons round their drums
    def belt(fr0, c0, r0, fr1, c1, r1, w, nm):
        a, b = W(fr0, c0), W(fr1, c1); n = (F[fr0][0] @ Vector((0, 0, 1))).normalized(); d = (b - a); L = d.length; d.normalize(); u = n.cross(d); r0, r1 = r0 * S, r1 * S
        th = math.asin((r0 - r1) / L); pts = []
        for i in range(41): q = math.pi / 2 - th + (math.pi + 2 * th) * i / 40; pts.append(a + r0 * (math.cos(q) * d + math.sin(q) * u))
        for i in range(25): q = -math.pi / 2 + th + (math.pi - 2 * th) * i / 24; pts.append(b + r1 * (math.cos(q) * d + math.sin(q) * u))
        me = bpy.data.meshes.new(nm); h = n * w * S / 2; N = len(pts); me.from_pydata([p - h for p in pts] + [p + h for p in pts], [], [(i, (i + 1) % N, (i + 1) % N + N, i + N) for i in range(N)])
        o = bpy.data.objects.new(nm, me); sc.collection.objects.link(o); so = o.modifiers.new("s", "SOLIDIFY"); so.thickness = 1.2 * S; so.offset = 1; me.materials.append(M["belt"])
    for g in (-1, 1): belt("turret", (0, 0, g * 21.5), 37.2, "turret", (0, -56, g * 21.5), 5.1, 6, "belt")
    belt("link1", (0, 0, 0), 25.0, "link1", (0, 150, 0), 25.0, 6, "tendon")
    # a desk with its edge behind the robot, where the clamp is
    bpy.ops.mesh.primitive_cube_add(size=1); o = bpy.context.object; o.name = "desk"; o.data.transform(Matrix.Translation((0, 0, -0.5)) @ Matrix.Identity(4)); o.scale = (30, 40, 0.30); o.location = (-0.84 + 15, 0, -0.002)
    b = o.modifiers.new("b", "BEVEL"); b.width = 0.02; o.data.materials.append(M["desk"])

    def area(loc, target, size, power, color=(1, 1, 1)):
        d = bpy.data.lights.new("a", "AREA"); d.size = size; d.energy = power; d.color = color; o = bpy.data.objects.new("a", d); sc.collection.objects.link(o); o.location = loc
        o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    c = (0.1, 0, 2.4)
    area((5.0, -6.5, 8.0), c, 5, 620, (1, 0.96, 0.9)); area((-6.0, 5.0, 6.0), c, 4, 520, (0.72, 0.93, 1)); area((4.0, 7.0, 3.0), c, 5, 190, (0.8, 1, 0.98))
    w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True; w.node_tree.nodes["Background"].inputs[0].default_value = (0.05, 0.062, 0.075, 1); w.node_tree.nodes["Background"].inputs[1].default_value = 0.9
    sc.render.engine = "CYCLES"; sc.cycles.samples = samples; sc.cycles.use_denoising = True
    try:
        pr = bpy.context.preferences.addons["cycles"].preferences; pr.compute_device_type = "METAL"; pr.get_devices()
        for d in pr.devices: d.use = d.type == "METAL"
        sc.cycles.device = "GPU"
    except Exception as e: print("CPU", e)
    sc.view_settings.view_transform = "AgX"; sc.view_settings.look = "AgX - Medium High Contrast"
    return sc


out.mkdir(exist_ok=True, parents=True); last = None
for v in sorted(views, key=lambda v: V[v][0]):
    pose, loc, tgt, lens, asp, off = V[v]
    if pose != last: sc = stage(pose, pose == "rest"); last = pose
    for o in sc.collection.objects: o.hide_render = bool(off) and o.name.startswith(off)
    cam = bpy.data.cameras.new(v); cam.lens = lens; o = bpy.data.objects.new("cam " + v, cam); sc.collection.objects.link(o); o.location = loc
    o.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler(); sc.camera = o
    sc.render.resolution_y = height; sc.render.resolution_x = int(height * asp); sc.render.image_settings.file_format = "JPEG"; sc.render.image_settings.quality = 90
    sc.render.filepath = str(out / f"{v}.jpg"); bpy.ops.render.render(write_still=True)
