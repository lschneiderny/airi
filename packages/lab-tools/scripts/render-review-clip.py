"""Renders one side of a motion review pair: a PMX with its materials and rigid-body physics, posed by a VMD, as PNG frames.

`lab:motion3d review render` runs it twice, once per run, with the same settings, then encodes the frames. Run it in
Blender's background mode with the MMD Tools extension installed for that Blender version:

  blender -b -noaudio --gpu-backend opengl --python-exit-code 1 --python render-review-clip.py -- \
    <model.pmx> <motion.vmd> <frames directory> <first frame> <last frame>

Frames are VMD frames (30 per second). The camera stands in front of the model and follows the hips' path smoothed over
two seconds, so a walk stays in frame while the body's own sway still shows.
"""

import math
import os
import sys

import bpy
from mathutils import Vector

SCALE = 0.08  # MMD Tools' default import scale
PREROLL = 60  # physics frames simulated before the first rendered frame, so hair and cloth have settled
SMOOTH = 30  # camera path smoothing, frames on each side
WIDTH, HEIGHT = 480, 720
SAMPLES = 16


def fail(message):
    print(f"REVIEW_RENDER_ERROR {message}", flush=True)
    sys.exit(1)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:]
    if len(argv) != 5:
        fail("expected <model.pmx> <motion.vmd> <frames directory> <first frame> <last frame>")
    pmx, vmd, out, first, last = argv[0], argv[1], argv[2], int(argv[3]), int(argv[4])
    try:
        bpy.ops.preferences.addon_enable(module="bl_ext.blender_org.mmd_tools")
    except Exception:
        fail(f"the MMD Tools extension is not installed for Blender {bpy.app.version_string}; run pnpm qa:setup blender, or install it from Edit > Preferences > Get Extensions")

    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj)
    bpy.ops.mmd_tools.import_model(filepath=pmx, scale=SCALE)
    root = next(o for o in bpy.data.objects if o.mmd_type == "ROOT")
    armature = next(o for o in root.children_recursive if o.type == "ARMATURE")
    bpy.ops.object.select_all(action="DESELECT")
    root.select_set(True)
    bpy.context.view_layer.objects.active = root
    scene = bpy.context.scene
    # MMD Tools places VMD frame n at the current frame plus n.
    scene.frame_set(0)
    bpy.ops.mmd_tools.import_vmd(filepath=vmd, scale=SCALE)
    # Build the rigid bodies at the pose the simulation starts from. Built at frame 0, they start where the walk began
    # and the joints drag the hair and cloth after a body that has since walked metres away.
    start = max(0, first - PREROLL)
    scene.frame_set(start)
    bpy.ops.mmd_tools.build_rig()
    physics = scene.rigidbody_world is not None and any(obj.rigid_body for obj in bpy.data.objects)
    if scene.rigidbody_world:
        scene.rigidbody_world.point_cache.frame_start = start
        scene.rigidbody_world.point_cache.frame_end = last

    bones = {bone.mmd_bone.name_j: bone for bone in armature.pose.bones}
    hips = bones.get("下半身") or bones.get("センター")
    head = bones.get("頭")
    if head is None:
        fail("the model has no 頭 (head) bone to frame the camera on")
    # Stepping every frame in order fills the physics cache the render then reads, and records the hips' path.
    path = {}
    height = None
    for frame in range(start, last + 1):
        scene.frame_set(frame)
        if frame >= first:
            point = armature.matrix_world @ (hips.head if hips else Vector())
            path[frame] = (point.x, point.y)
            if height is None:
                height = (armature.matrix_world @ head.head).z
    print(f"REVIEW_RENDER physics={'yes' if physics else 'no'} frames={last - first + 1}", flush=True)

    camera = bpy.data.objects.new("review-camera", bpy.data.cameras.new("review-camera"))
    camera.data.lens = 50
    scene.collection.objects.link(camera)
    scene.camera = camera
    distance = height * 2.3
    for frame in range(first, last + 1):
        near = [path[f] for f in range(max(first, frame - SMOOTH), min(last, frame + SMOOTH) + 1)]
        target = Vector((sum(p[0] for p in near) / len(near), sum(p[1] for p in near) / len(near), height * 0.52))
        camera.location = target + Vector((0, -distance, 0))
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
        camera.keyframe_insert("location", frame=frame)
        camera.keyframe_insert("rotation_euler", frame=frame)

    sun = bpy.data.objects.new("review-sun", bpy.data.lights.new("review-sun", "SUN"))
    sun.data.energy = 3
    sun.rotation_euler = (math.radians(50), 0, math.radians(20))
    scene.collection.objects.link(sun)
    scene.world = scene.world or bpy.data.worlds.new("review-world")
    scene.world.use_nodes = True
    background = scene.world.node_tree.nodes["Background"]
    background.inputs[0].default_value = (0.8, 0.8, 0.85, 1)
    background.inputs[1].default_value = 0.8

    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = SAMPLES
    scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = f"{out}/f######"
    scene.frame_start, scene.frame_end = first, last
    bpy.ops.render.render(animation=True)
    print(f"REVIEW_RENDER done blender={bpy.app.version_string}", flush=True)


main()
# NOTICE:
# Blender 5.3 as Fedora packages it sometimes crashes while shutting down after a background render, after every frame
# is written, and exits non-zero. Leaving without Blender's teardown keeps a finished render a success.
# Seen on 2026-11-30 with the OpenGL backend (the Vulkan backend crashes earlier, compiling shaders); see
# /tmp/blender.crash.txt from a failed run.
# Remove when a background render of this script exits 0 on its own on the Blender in use.
sys.stdout.flush()
os._exit(0)
