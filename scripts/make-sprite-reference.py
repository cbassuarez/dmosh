"""Reference rigs for the empty-state mascot (src/app/sprite/rig.ts mirrors these).

Usage: blender -b --python scripts/make-sprite-reference.py -- <flatline|lid> <outdir> [poses.json]
With poses.json, renders exactly those poses (linear between them) as ground truth
for the procedural renderer: Combined, the Vector pass and an `accent` AOV.
Without it, renders the original 72-frame study loop.

Renders 72 frames @ 12 fps (6 s loop) at 168 px (2x of the 84 CSS px slot) to
multilayer EXR with Combined, Vector (true per-pixel motion) and an `accent`
AOV (1 where the surface should take the app's random --accent hue).
All surfaces are flat emission in sRGB 'Standard' so colors land exactly.
"""
import math
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
OPTION, OUT = argv[0], argv[1]
FRAMES = 72
SIZE = 168

# Brand neutrals (Tailwind zinc/neutral, as already used by the sprite + well).
def hex_rgb(h):
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, 1.0)

C = {
    "body_top": "#71717a", "body_lit": "#52525b", "body_dark": "#3f3f46",
    "body_deep": "#27272a", "screen": "#121214", "eye": "#e5e5e5",
    "mouth": "#a1a1aa", "foot": "#52525b", "keys": "#1f1f23",
}

# ---------------------------------------------------------------- scene setup
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = 24
scene.cycles.use_adaptive_sampling = False
scene.cycles.use_denoising = False
scene.cycles.pixel_filter_type = "BOX"      # crisp edges at sprite scale
scene.cycles.filter_width = 1.0
scene.cycles.max_bounces = 0
scene.render.film_transparent = True
scene.render.resolution_x = SIZE
scene.render.resolution_y = SIZE
scene.render.resolution_percentage = 100
scene.render.fps = 12
scene.render.use_motion_blur = False
scene.frame_start, scene.frame_end = 1, FRAMES
scene.view_settings.view_transform = "Standard"
scene.view_settings.look = "None"
scene.render.threads_mode = "FIXED"
scene.render.threads = 8

vl = scene.view_layers[0]
vl.use_pass_vector = True
vl.use_pass_z = False
aov = vl.aovs.add()
aov.name = "accent"
aov.type = "VALUE"

im = scene.render.image_settings
im.media_type = "MULTI_LAYER_IMAGE"
im.file_format = "OPEN_EXR_MULTILAYER"
im.color_depth = "32"
im.exr_codec = "ZIP"
scene.render.filepath = f"{OUT}/f_####"

# ------------------------------------------------------------------ materials
def flat(name, color, accent=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = hex_rgb(color) if isinstance(color, str) else color
    nt.links.new(em.outputs[0], out.inputs["Surface"])
    a = nt.nodes.new("ShaderNodeOutputAOV")
    a.aov_name = "accent"
    a.inputs["Value"].default_value = accent
    return m


def toon(name, top, lit, dark):
    """3-tone flat shading by face normal: top / camera-lit side / shadow side."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Normal"], sep.inputs[0])
    # top faces: Z > .6 ; else lit if facing -Y (front) more than X (side)
    gt_top = nt.nodes.new("ShaderNodeMath"); gt_top.operation = "GREATER_THAN"
    gt_top.inputs[1].default_value = 0.6
    nt.links.new(sep.outputs["Z"], gt_top.inputs[0])
    front = nt.nodes.new("ShaderNodeMath"); front.operation = "LESS_THAN"
    front.inputs[1].default_value = -0.5
    nt.links.new(sep.outputs["Y"], front.inputs[0])
    mix1 = nt.nodes.new("ShaderNodeMix"); mix1.data_type = "RGBA"
    mix1.inputs["A"].default_value = hex_rgb(dark)
    mix1.inputs["B"].default_value = hex_rgb(lit)
    nt.links.new(front.outputs[0], mix1.inputs["Factor"])
    mix2 = nt.nodes.new("ShaderNodeMix"); mix2.data_type = "RGBA"
    nt.links.new(mix1.outputs["Result"], mix2.inputs["A"])
    mix2.inputs["B"].default_value = hex_rgb(top)
    nt.links.new(gt_top.outputs[0], mix2.inputs["Factor"])
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(mix2.outputs["Result"], em.inputs["Color"])
    nt.links.new(em.outputs[0], out.inputs["Surface"])
    a = nt.nodes.new("ShaderNodeOutputAOV"); a.aov_name = "accent"
    a.inputs["Value"].default_value = 0.0
    return m


ACCENT = flat("accent", (0.8, 0.05, 0.05, 1), accent=1.0)  # placeholder hue; CSS recolors
M = {k: flat(k, v) for k, v in C.items()}
BODY = toon("body", C["body_top"], C["body_lit"], C["body_dark"])


# ------------------------------------------------------------------ geometry
def box(name, size, loc, mat, parent=None, bevel=0.0, segs=2):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0))
    o = bpy.context.active_object
    o.name = name
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    o.location = loc
    if bevel:
        b = o.modifiers.new("bevel", "BEVEL")
        b.width = bevel
        b.segments = segs
        b.limit_method = "NONE"
    o.data.materials.append(mat)
    if parent:
        o.parent = parent
    return o


def empty(name, loc=(0, 0, 0), parent=None):
    o = bpy.data.objects.new(name, None)
    scene.collection.objects.link(o)
    o.location = loc
    if parent:
        o.parent = parent
    return o


def key(obj, frame, **props):
    for attr, val in props.items():
        setattr(obj, attr, val)
        obj.keyframe_insert(attr, frame=frame)


def ease_all(kind="BEZIER"):
    for o in bpy.data.objects:
        ad = o.animation_data
        if not ad or not ad.action:
            continue
        for layer in getattr(ad.action, "layers", []):
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for fc in bag.fcurves:
                        for kp in fc.keyframe_points:
                            kp.interpolation = kind
        for fc in getattr(ad.action, "fcurves", []) or []:
            for kp in fc.keyframe_points:
                kp.interpolation = kind


def camera(yaw, pitch, scale, target=(0, 0, 0)):
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = scale
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    d = 10
    y, p = math.radians(yaw), math.radians(pitch)
    pos = Vector((d * math.sin(y) * math.cos(p), -d * math.cos(y) * math.cos(p), d * math.sin(p)))
    cam.location = Vector(target) + pos
    cam.rotation_euler = (Vector(target) - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam


def blink(eyes, frames):
    for e in eyes:
        for f in frames:
            key(e, f - 1, scale=(1, 1, 1))
            key(e, f, scale=(1, 1, 0.12))
            key(e, f + 1, scale=(1, 1, 1))


# ------------------------------------------------------------------- options
def build_flatline():
    """Front-on flat monitor, evolved from the current sprite. Beat: glance right
    with a lean; mosh leaves stale eyes on the static screen while new ones slide."""
    camera(yaw=0, pitch=0, scale=2.6, target=(0, 0, 0.05))
    rig = empty("rig", (0, 0, -0.85))
    body = empty("body", (0, 0, 0.85), rig)
    box("frame", (1.9, 0.1, 1.35), (0, 0, 0.2), ACCENT, body, bevel=0.2, segs=4)
    box("screen", (1.6, 0.1, 1.05), (0, -0.02, 0.2), M["screen"], body, bevel=0.12, segs=4)
    face = empty("face", (0, -0.1, 0.2), body)
    el = box("eyeL", (0.18, 0.04, 0.28), (-0.28, 0, 0.1), M["eye"], face, bevel=0.05)
    er = box("eyeR", (0.18, 0.04, 0.28), (0.28, 0, 0.1), M["eye"], face, bevel=0.05)
    box("mouth", (0.34, 0.04, 0.07), (0, 0, -0.2), M["mouth"], face, bevel=0.03)
    box("neck", (0.2, 0.08, 0.3), (0, 0.02, -0.62), ACCENT, body)
    box("base", (0.9, 0.08, 0.1), (0, 0.02, -0.8), M["foot"], body, bevel=0.04)
    for f, x, z in [(1, 0, 0), (12, 0, 0), (15, -0.22, 0), (22, -0.22, 0), (25, 0, 0),
                    (33, 0, 0), (35, -0.06, 0), (38, 0.36, 0.04), (41, 0.3, 0),
                    (48, 0.3, 0), (52, 0, 0), (FRAMES, 0, 0)]:
        key(face, f, location=(x, -0.1, 0.2 + z))
    for f, r in [(1, 0), (33, 0), (35, 3), (38, -7), (41, -5), (48, -5), (52, 0), (FRAMES, 0)]:
        key(rig, f, rotation_euler=(0, math.radians(r), 0))
    blink([el, er], [8, 62])
    return {"mosh": [35, 45], "refresh": 50, "gain": 1.4, "mode": "glance"}


def build_lid():
    """3/4 laptop. Beat: the face slumps off the bottom of the screen; mosh turns
    it into block drips over the keyboard; lid shuts and reopens = new keyframe."""
    camera(yaw=-28, pitch=22, scale=3.0, target=(0, 0.05, 0.35))
    base = box("base", (1.9, 1.3, 0.12), (0, 0, 0), BODY, None, bevel=0.05)
    box("keys", (1.6, 0.7, 0.02), (0, -0.02, 0.07), M["keys"], base)
    box("pad", (0.5, 0.3, 0.02), (0, -0.48, 0.07), M["body_deep"], base)
    hinge = empty("hinge", (0, 0.62, 0.06))
    lid = empty("lid", (0, 0, 0), hinge)
    box("lidback", (1.9, 0.08, 1.3), (0, 0.02, 0.65), ACCENT, lid, bevel=0.05)
    box("screen", (1.66, 0.04, 1.08), (0, -0.04, 0.66), M["screen"], lid, bevel=0.04)
    face = empty("face", (0, -0.08, 0.68), lid)
    el = box("eyeL", (0.17, 0.03, 0.26), (-0.27, 0, 0.1), M["eye"], face, bevel=0.04)
    er = box("eyeR", (0.17, 0.03, 0.26), (0.27, 0, 0.1), M["eye"], face, bevel=0.04)
    box("mouth", (0.32, 0.03, 0.07), (0, 0, -0.2), M["mouth"], face, bevel=0.03)
    box("led", (0.1, 0.03, 0.04), (0.78, -0.66, 0.02), ACCENT, base)
    open_r, tilt = math.radians(-12), math.radians(-18)
    for f, r in [(1, open_r), (30, open_r), (34, tilt), (46, tilt), (49, math.radians(86)),
                 (51, math.radians(86)), (54, math.radians(-4)), (56, open_r), (FRAMES, open_r)]:
        key(hinge, f, rotation_euler=(r, 0, 0))
    for f, z, sz in [(1, 0.68, 1), (31, 0.68, 1), (33, 0.74, 1.08), (36, 0.5, 0.9),
                     (42, 0.08, 0.7), (46, -0.1, 0.6), (50, -0.1, 0.6), (51, 0.68, 1), (FRAMES, 0.68, 1)]:
        key(face, f, location=(0, -0.08, z), scale=(1, 1, sz))
    blink([el, er], [12, 64])
    return {"mosh": [34, 49], "refresh": 50, "gain": 1.5, "mode": "drip"}


meta = {"flatline": build_flatline, "lid": build_lid}[OPTION]()
ease_all()
if len(argv) > 2:  # pose mode: ground-truth renders for the procedural engine
    import json as _j
    poses = _j.load(open(argv[2]))
    for o in bpy.data.objects:
        o.animation_data_clear()
    ob = bpy.data.objects
    for i, p in enumerate(poses, start=1):
        if OPTION == "flatline":
            key(ob["rig"], i, rotation_euler=(0, math.radians(p["lean"]), 0), location=(0, 0, -0.85 + p.get("bob", 0)))
            key(ob["face"], i, location=(p["faceX"], -0.1, 0.2 + p["faceZ"]))
        else:
            key(ob["hinge"], i, rotation_euler=(math.radians(p["hinge"]), 0, 0))
            key(ob["face"], i, location=(p["faceX"], -0.08, 0.68 + p["faceZ"]), scale=(1, 1, p["faceSZ"]))
        for e in ("eyeL", "eyeR"):
            key(ob[e], i, scale=(1, 1, p["eyeOpen"]))
    ease_all("LINEAR")
    scene.frame_start, scene.frame_end = 1, len(poses)
    bpy.ops.render.render(animation=True)
    raise SystemExit(0)
import json, pathlib
pathlib.Path(OUT).mkdir(parents=True, exist_ok=True)
pathlib.Path(OUT, "meta.json").write_text(json.dumps({"option": OPTION, "frames": FRAMES,
                                                     "size": SIZE, "fps": 12, **meta}))
bpy.ops.wm.save_as_mainfile(filepath=f"{OUT}/{OPTION}.blend")
bpy.ops.render.render(animation=True)
