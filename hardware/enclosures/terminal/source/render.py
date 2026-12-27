"""blender -b -P render.py -- <out dir> <view,view> [samples] [width]   Renders of the assembly (needs build/scene.json)."""
import bpy, json, math, sys
from mathutils import Matrix, Vector
from pathlib import Path
HERE = Path(__file__).resolve().parent
args = sys.argv[sys.argv.index("--") + 1:]
out, views = Path(args[0]), args[1].split(",")
samples, width = int(args[2]) if len(args) > 2 else 48, int(args[3]) if len(args) > 3 else 1400
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
S = 0.01                                        # 1 unit = 100 mm

def mat(name, rgb, rough, metal=0.0, emit=0.0, coat=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    lin = [((c / 255 + 0.055) / 1.055) ** 2.4 if c > 10 else c / 255 / 12.92 for c in rgb]
    b.inputs["Base Color"].default_value = (*lin, 1); b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal; b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = (*lin, 1); b.inputs["Emission Strength"].default_value = emit
    return m

M = {"shell": mat("shell", (30, 34, 40), 0.42), "dark": mat("dark", (10, 12, 15), 0.6), "cap": mat("cap", (44, 50, 58), 0.38),
     "capdark": mat("capdark", (22, 26, 31), 0.38), "ink": mat("ink", (141, 243, 233), 0.35, emit=0.55),
     "lever": mat("lever", (75, 179, 171), 0.35), "glass": mat("glass", (4, 5, 6), 0.05, coat=1),
     "alu": mat("alu", (30, 31, 33), 0.3, 0.9), "blue": mat("blue", (40, 90, 200), 0.4), "white": mat("white", (225, 228, 232), 0.35),
     "cable": mat("cable", (230, 232, 235), 0.5), "bead": mat("bead", (150, 235, 228), 0.4, emit=2.2), "board": mat("board", (20, 60, 90), 0.4), "table": mat("table", (16, 18, 21), 0.35)}

def link(o, m):
    sc.collection.objects.link(o) if o.name not in sc.collection.objects else None
    o.data.materials.clear(); o.data.materials.append(M[m]); return o

P = json.loads((HERE / "build/scene.json").read_text())
objs = {}
for k, (path, R, t, m) in P.items():
    bpy.ops.wm.stl_import(filepath=path)
    o = bpy.context.selected_objects[0]; o.name = k
    o.matrix_world = Matrix.Scale(S, 4) @ Matrix.Translation(t) @ Matrix(R).to_4x4()
    o.data.materials.clear(); o.data.materials.append(M[m]); objs[k] = o
pod = Matrix.Scale(S, 4) @ Matrix.Translation(P["face"][2]) @ Matrix(P["face"][1]).to_4x4()

def rbox(name, size, centre, r, m, frame):
    bpy.ops.mesh.primitive_cube_add(size=1); o = bpy.context.object; o.name = name
    o.data.transform(Matrix.Translation(centre) @ Matrix.Diagonal((*size, 1)))
    b = o.modifiers.new("b", "BEVEL"); b.width = r; b.segments = 6
    o.matrix_world = frame; o.data.materials.append(M[m]); return o

L, W, T = 138.3, 67.1, 7.1
rbox("phone", (L, W, T), (0, 0, -T / 2 - 0.05), 3.3, "alu", pod)
g = rbox("glass", (L - 1.5, W - 1.5, 0.6), (0, 0, -0.32), 0.25, "glass", pod)
# the screen shows the clock's own desktop design
img = HERE.parents[4] / "design/astrolabe/desktop1.png"
bpy.ops.mesh.primitive_plane_add(size=1); o = bpy.context.object; o.name = "screen"
o.data.transform(Matrix.Diagonal((103.94, 58.44, 1, 1))); o.matrix_world = pod @ Matrix.Translation((0, 0, 0.02))
ms = bpy.data.materials.new("screen"); ms.use_nodes = True; nt = ms.node_tree; b = nt.nodes["Principled BSDF"]
b.inputs["Base Color"].default_value = (0, 0, 0, 1); b.inputs["Roughness"].default_value = 0.15
if img.exists():
    tx = nt.nodes.new("ShaderNodeTexImage"); tx.image = bpy.data.images.load(str(img)); tx.extension = "EXTEND"
    uv = nt.nodes.new("ShaderNodeTexCoord"); mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1, 1.6 / (103.94 / 58.44), 1); mp.inputs["Location"].default_value = (0, 0.05, 0)
    nt.links.new(uv.outputs["UV"], mp.inputs["Vector"]); nt.links.new(mp.outputs["Vector"], tx.inputs["Vector"])
    nt.links.new(tx.outputs["Color"], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = 1.6
o.data.materials.append(ms)
bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=5.4, depth=0.3); o = bpy.context.object
o.matrix_world = pod @ Matrix.Translation((L / 2 - 8.9, 0, 0.0)); o.data.materials.append(M["alu"]); o.name = "home"
# switches, as plain stand-ins
import importlib; sys.path.insert(0, str(HERE)); sys.dont_write_bytecode = True
from parts import key_cells, SEAT, podpt, HOLE_X, LCD_C, LCD_Z, MOON
import params as q
for x, y, wide in key_cells():
    rbox("sw", (15.6, 15.6, 1.0), (x, y, -SEAT + 0.5), 0.2, "white", Matrix.Scale(S, 4))
    rbox("sw", (13.0, 13.0, 5.6), (x, y, -SEAT + 3.6), 1.0, "white", Matrix.Scale(S, 4))
    rbox("sw", (7.0, 5.6, 3.6), (x, y, -SEAT + 8.2), 0.4, "blue", Matrix.Scale(S, 4))

# the Lightning cable, as the case leads it
def tube(name, pts, r, m):
    c = bpy.data.curves.new(name, "CURVE"); c.dimensions = "3D"; c.bevel_depth = r; c.bevel_resolution = 6
    s = c.splines.new("NURBS"); s.points.add(len(pts) - 1)
    for i, p in enumerate(pts): s.points[i].co = (*[v * S for v in p], 1)
    s.use_endpoint_u = True; s.order_u = 4; s.resolution_u = 16
    c.bevel_depth = r * S; o = bpy.data.objects.new(name, c); sc.collection.objects.link(o); o.data.materials.append(M[m])
    return o
def pp(x, v, w):
    y, z = podpt(v, w); return (x, y, z)
path = json.loads((HERE / "build/cable.json").read_text()) if (HERE / "build/cable.json").exists() else None
if path:
    tube("cable", path["points"], 1.6, "cable"); tube("usb", path["usb"], 1.6, "cable")

# the round display, showing the clock's round face
bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=17.5, depth=0.4); o = bpy.context.object; o.name = "lcd"
o.matrix_world = pod @ Matrix.Translation((*LCD_C, LCD_Z - 0.25)); o.data.materials.append(M["glass"])
bpy.ops.mesh.primitive_circle_add(vertices=128, radius=16.2, fill_type="NGON"); o = bpy.context.object; o.name = "lcdpic"
o.matrix_world = pod @ Matrix.Translation((*LCD_C, LCD_Z + 0.0)); o.data.materials.append(M["glass"])
def ringwave(R, n, amp, w, m, k=0):
    pts = [((R + amp * math.sin(n * t)) * math.cos(t), (R + amp * math.sin(n * t)) * math.sin(t)) for t in (2 * math.pi * i / 360 for i in range(361))]
    c = bpy.data.curves.new("lcdw", "CURVE"); c.dimensions = "3D"; c.bevel_depth = w; s = c.splines.new("POLY"); s.points.add(360)
    for i, p in enumerate(pts): s.points[i].co = (p[0], p[1], 0, 1)
    o = bpy.data.objects.new("lcdw", c); sc.collection.objects.link(o); o.matrix_world = pod @ Matrix.Translation((*LCD_C, LCD_Z + 0.1)); o.data.materials.append(M[m])
ringwave(14.2, 1, 0, 0.10, "ink"); ringwave(9.5, 13, 1.5, 0.22, "ink"); ringwave(4.4, 5, 0.9, 0.16, "ink")
rbox("plug", (12.5, 7.7, 4.8), (L / 2 + 6.25, 0, -3.55), 1.0, "white", pod)
from parts import BOARD, Z_FLOOR
bx, by, bl, bw = BOARD
rbox("board", (bl, bw, 1.6), (bx, by, Z_FLOOR + 3.8), 0.3, "board", Matrix.Scale(S, 4))
rbox("usbplug", (20, 12, 7), (bx + bl / 2 + 10.4, by, Z_FLOOR + 6.2), 1.5, "white", Matrix.Scale(S, 4))

# the table lies TILT below the deck, 2 mm rubber at the front
tilt = math.radians(q.TILT); world = Matrix.Rotation(tilt, 4, "X")
root = bpy.data.objects.new("root", None); sc.collection.objects.link(root)
for o in list(sc.collection.objects):
    if o is not root and o.parent is None: o.parent = root
root.matrix_world = world
zt = (world @ Vector((0, 0.18, (q.Z_TRAY if hasattr(q, "Z_TRAY") else -25) * S - 0.02))).z
bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, zt)); bpy.context.object.data.materials.append(M["table"])

def area(loc, target, size, power, color=(1, 1, 1)):
    d = bpy.data.lights.new("a", "AREA"); d.size = size; d.energy = power; d.color = color
    o = bpy.data.objects.new("a", d); sc.collection.objects.link(o); o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
c = (0.1, 0.9, 0.1)
area((-3.5, -1.0, 4.0), c, 3.0, 190); area((4.0, 3.5, 3.0), c, 2.0, 170, (0.75, 0.95, 1)); area((0.5, 5.0, 1.8), c, 2.5, 110, (0.8, 1, 0.98))
area((0.5, -4.0, 1.6), c, 3.0, 60)
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True
w.node_tree.nodes["Background"].inputs[0].default_value = (0.05, 0.06, 0.07, 1); w.node_tree.nodes["Background"].inputs[1].default_value = 0.6

V = {"hero": ((2.75, -3.3, 2.95), (0.24, 0.9, 0.27), 47), "front": ((0.2, -4.75, 3.05), (0.2, 0.95, 0.24), 54), "side": ((5.2, 0.85, 0.55), (0, 0.9, 0.2), 60),
     "back": ((-2.6, 4.7, 2.0), (0.1, 1.1, 0.2), 55), "top": ((0.12, 0.62, 6.2), (0.12, 0.621, 0), 65),
     "moon": ((1.55, -0.6, 2.2), (0.86, 1.62, 0.95), 75), "rear": ((2.9, 4.2, 2.4), (0.45, 1.5, 0.6), 62), "lights": ((-0.2, -0.5, 1.35), (-0.1, 1.15, 0.02), 55),
     "dial": ((2.1, -0.2, 1.9), (0.62, 1.38, 0.42), 60), "keys": ((0.9, -1.2, 1.5), (0.0, 0.62, 0.0), 50), "low": ((-3.6, -2.7, 0.75), (0.1, 0.9, 0.2), 55),
     "cable": ((2.3, -0.75, 2.2), (0.6, 1.4, 0.36), 62),
     "bay": ((1.3, 3.6, 2.4), (0.0, 1.3, 0.0), 60)}
sc.render.engine = "CYCLES"; sc.cycles.samples = samples; sc.cycles.use_denoising = True
try:
    pr = bpy.context.preferences.addons["cycles"].preferences; pr.compute_device_type = "METAL"; pr.get_devices()
    for d in pr.devices: d.use = d.type == "METAL"
    sc.cycles.device = "GPU"
except Exception as e: print("CPU", e)
sc.view_settings.view_transform = "AgX"; sc.view_settings.look = "AgX - Medium High Contrast"
sc.render.resolution_x, sc.render.resolution_y = width, int(width * 0.66)
# what the two open views leave off
OPEN = {"cable": ("face", "deck", "plate", "cap-", "lever", "sw", "Cube", "bead"), "bay": ("face", "deck", "plate", "cap-", "lever", "sw", "neck", "back", "phone", "glass", "screen", "home", "plug", "bead", "moon", "lcd")}
for v in views:
    for o in sc.collection.objects: o.hide_render = o.name.startswith(OPEN.get(v, ("\0",)))
    loc, tgt, lens = V[v]
    cam = bpy.data.cameras.new(v); cam.lens = lens; o = bpy.data.objects.new(v, cam); sc.collection.objects.link(o)
    o.location = loc; o.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    sc.camera = o; sc.render.filepath = str(out / f"{v}.png"); bpy.ops.render.render(write_still=True)
