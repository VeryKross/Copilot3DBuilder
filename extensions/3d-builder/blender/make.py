"""Runs in Blender. Turns what engine/handoff.py wrote into a .blend that someone can carry on with.

blender -b --factory-startup -P make.py -- <folder with the handoff> <file.blend>
"""
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

NEEDS = (5, 2, 0)
CREASE = math.radians(20)        # where two surfaces meet at more than this, it's an edge and not a curve
FOLD = math.radians(45)          # the same within one surface, or on a sculpt
CLOSE = 1.0                      # mm that a finer sculpt may stray from the part it stands for. Simplifying one loses a little at its thinnest tips
ROUGH = {"PLA": 0.45, "PETG": 0.25, "ABS": 0.5, "ASA": 0.55, "TPU": 0.6}


def main():
    folder, out = sys.argv[sys.argv.index("--") + 1:]
    if bpy.app.version < NEEDS:
        return done(folder, {"tooOld": bpy.app.version_string})
    with open(os.path.join(folder, "handoff.json"), encoding="utf-8") as f:
        plan = json.load(f)
    arrays = np.load(os.path.join(folder, "handoff.npz"))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = "Assembled"
    millimetres(scene)
    root = collection(plan["title"] or "Design", scene.collection)
    groups = {"print": collection("Parts to print", root)}
    parts, used = {}, []
    pivots = pivots_of(plan, arrays)
    for i, part in enumerate(plan["parts"]):
        points, tris, face, note = surface(i, part, arrays)
        used += [note] if note else []
        if part["make"] not in groups:
            groups[part["make"]] = collection("Parts to buy", root)
        parts[part["id"]] = body(part, points - pivots[part["id"]], tris, face, pivots[part["id"]], groups[part["make"]])
    joints(plan, parts, pivots, root)
    low, high = np.min([arrays[f"points{i}"].min(0) for i in range(len(parts))], 0), np.max([arrays[f"points{i}"].max(0) for i in range(len(parts))], 0)
    stage(scene, low, high)
    bed = print_layout(plan, parts, pivots)
    read_me(plan, used)
    views(low, high)
    for s in (scene, bed):
        s.render.engine = "BLENDER_EEVEE"
        s.cycles.device = "GPU"                              # for whoever switches to Cycles
        s.view_settings.view_transform = "Khronos PBR Neutral"      # the one that keeps a filament's own color
    first = next(iter(parts.values()))
    bpy.context.view_layer.objects.active = first
    first.select_set(True)
    bpy.ops.wm.save_as_mainfile(filepath=out, compress=True)
    done(folder, {"finer": used, "blender": bpy.app.version_string})


def done(folder, result):
    with open(os.path.join(folder, "made.json"), "w", encoding="utf-8") as f:
        json.dump(result, f)


def millimetres(scene):
    """One Blender unit is 1 mm, so what's exported as STL comes out the right size. Scenes are metric already, and setting
    that again would put the open scene back to meters, whichever scene it's set on."""
    scene.unit_settings.scale_length, scene.unit_settings.length_unit = 0.001, "MILLIMETERS"


def collection(name, inside):
    c = bpy.data.collections.new(name)
    inside.children.link(c)
    return c


def pivots_of(plan, arrays):
    """Where each part turns: at its joint if it has one, or else in the middle of what it stands on."""
    out = {}
    for i, part in enumerate(plan["parts"]):
        low, high = arrays[f"points{i}"].min(0), arrays[f"points{i}"].max(0)
        out[part["id"]] = np.array([(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, low[2]], "f4")
    for j in plan["joints"]:
        if j["kind"] != "fixed":
            out[j["b"]] = np.array(j["anchor"], "f4")
    return out


# ---------- shapes ----------

def surface(i, part, arrays):
    """A part's points, triangles and surfaces, or its finer sculpt if there's one that's really the same thing."""
    points, tris = arrays[f"points{i}"], arrays[f"tris{i}"]
    if not part["finer"]:
        return points, tris, arrays.get(f"face{i}"), None
    fine, many = arrays[f"fine_points{i}"], arrays[f"fine_tris{i}"]
    off = max(strays(points, tris, fine, many), strays(fine, many, points, tris))
    if off > CLOSE or not closed(many):                     # it's been changed since, such as by cutting a hole in it
        return points, tris, None, {"part": part["name"], "file": part["finer"], "used": False, "off": off}
    return fine, many, None, {"part": part["name"], "file": part["finer"], "used": True, "off": off, "triangles": len(many), "instead": len(tris)}


def strays(points, tris, others, other_tris):
    """How far the middles of some triangles, and their corners, get from another surface."""
    tree = BVHTree.FromPolygons(others.tolist(), other_tris.tolist(), all_triangles=True)
    spots = np.concatenate([points[tris].mean(1), points])
    return max(tree.find_nearest(Vector(q))[3] for q in spots[::max(1, len(spots) // 60_000)].tolist())


def closed(tris):
    """Does every edge belong to two triangles that face the same way?"""
    ends = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]).astype("i8")
    n = int(tris.max()) + 1
    there, back = np.sort(ends[:, 0] * n + ends[:, 1]), np.sort(ends[:, 1] * n + ends[:, 0])
    return bool((there == back).all() and (np.diff(there) > 0).all())


def body(part, points, tris, face, pivot, where):
    mesh = bpy.data.meshes.new(part["name"])
    mesh.vertices.add(len(points))
    mesh.vertices.foreach_set("co", points.astype("f4").ravel())
    mesh.loops.add(tris.size)
    mesh.loops.foreach_set("vertex_index", tris.astype("i4").ravel())
    mesh.polygons.add(len(tris))
    mesh.polygons.foreach_set("loop_start", np.arange(0, tris.size, 3, dtype="i4"))
    mesh.update(calc_edges=True)
    tidy(mesh, face)
    mesh.materials.append(material(part))
    size = float(np.ptp(points, axis=0).max())
    mesh.remesh_voxel_size = max(round(size / 400, 2), 0.1)     # Blender's own 0.1 would fill memory on anything large
    ob = bpy.data.objects.new(part["name"], mesh)
    ob.location = pivot.tolist()
    where.objects.link(ob)
    ob["part"] = part["id"]
    if part["notes"]:
        ob["notes"] = part["notes"]
    if face is not None:
        m = ob.modifiers.new("Weighted Normal", "WEIGHTED_NORMAL")      # keeps flat faces looking flat beside rounded ones
        m.keep_sharp, m.weight = True, 100
    return ob


def tidy(mesh, face):
    """Smooth shading with its creases marked. On a drawn part, triangles that lie flat together become one face, so it can be edited."""
    bm = bmesh.new()
    bm.from_mesh(mesh)
    if face is not None:
        layer = bm.faces.layers.int.new("surface")
        for f, n in zip(bm.faces, face.tolist()):
            f[layer] = n
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        if len(e.link_faces) == 2:
            a, b = e.link_faces
            e.smooth = e.calc_face_angle(0) < (CREASE if face is not None and a[layer] != b[layer] else FOLD)
    if face is not None:
        bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(0.05), verts=bm.verts[:], edges=bm.edges[:])
        bm.faces.layers.int.remove(bm.faces.layers.int["surface"])
    bm.to_mesh(mesh)
    bm.free()


def material(part):
    """One for each filament, so two parts of the same color share it."""
    name = f"{part['material']} {part['color']}"
    found = bpy.data.materials.get(name)
    if found:
        return found
    m = bpy.data.materials.new(name)
    rgb = [int(part["color"][i:i + 2], 16) / 255 for i in (1, 3, 5)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    m.diffuse_color = (*linear, 1)
    shader = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = (*linear, 1)
    m.roughness = shader.inputs["Roughness"].default_value = ROUGH.get(part["material"].split()[0].upper(), 0.45)
    return m


# ---------- joints ----------

def joints(plan, parts, pivots, root):
    """Parts that are fixed move together. One that turns or slides hangs from a handle that only moves the way the joint does."""
    names, where = {q["id"]: q["name"] for q in plan["parts"]}, None
    span = max(max(ob.dimensions) for ob in parts.values())

    def holds(a, b):                                        # is b somewhere above a already?
        while a:
            if a == b:
                return True
            a = a.parent
        return False
    for j in plan["joints"]:
        a, b = parts[j["a"]], parts[j["b"]]
        if b.parent or holds(a, b):
            continue
        base = Matrix.Translation(Vector(pivots[j["a"]].tolist()))
        if j["kind"] == "fixed":
            b.parent, b.matrix_parent_inverse = a, base.inverted()
            continue
        where = where or collection("Joints", root)
        turns, unit = j["kind"] == "revolute", "\u00b0" if j["kind"] == "revolute" else " mm"
        grip = bpy.data.objects.new(f"{j['name'] or names[j['b']]} ({j['min']:g} to {j['max']:g}{unit})", None)
        where.objects.link(grip)
        grip.empty_display_type, grip.empty_display_size, grip.show_in_front = "CIRCLE" if turns else "SINGLE_ARROW", span * 0.12, True
        rest = Matrix.Translation(Vector(j["anchor"])) @ Vector((0, 0, 1)).rotation_difference(Vector(j["axis"])).to_matrix().to_4x4()
        grip.parent, grip.matrix_parent_inverse = a, base.inverted() @ rest
        b.parent, b.matrix_parent_inverse = grip, rest.inverted()
        grip.lock_scale, grip.lock_location, grip.lock_rotation = (True,) * 3, (True, True, turns), (True, True, not turns)
        stop = grip.constraints.new("LIMIT_ROTATION" if turns else "LIMIT_LOCATION")
        stop.owner_space, stop.use_transform_limit = "LOCAL", True
        if turns:
            stop.use_limit_z, stop.min_z, stop.max_z = True, math.radians(j["min"]), math.radians(j["max"])
        else:
            stop.use_min_z, stop.use_max_z, stop.min_z, stop.max_z = True, True, j["min"], j["max"]
        grip["joint"] = j["kind"]


# ---------- the print layout ----------

def print_layout(plan, parts, pivots):
    """A second scene with every printed part the way it lies on the bed. Each copies its part live, modifiers and all, so it's always ready to export."""
    scene = bpy.data.scenes.new("Print layout")
    millimetres(scene)
    follow, socket = follower()
    x = 0.0
    for part in plan["parts"]:
        if part["make"] != "print":
            continue
        ob = bpy.data.objects.new(f"{part['name']} (print)", bpy.data.meshes.new(f"{part['name']} (print)"))
        scene.collection.objects.link(ob)
        m = ob.modifiers.new("Follow part", "NODES")
        m.node_group = follow
        getattr(m.properties.inputs, socket).value = parts[part["id"]]
        flat = Matrix([part["print"][i:i + 4] for i in range(0, 16, 4)])
        ob.matrix_world = Matrix.Translation((x, 0, 0)) @ flat @ Matrix.Translation(Vector(pivots[part["id"]].tolist()))
        ob["part"] = part["id"]
        x += part["size"][0] + 10
    return scene


def follower():
    group = bpy.data.node_groups.new("Follow part", "GeometryNodeTree")
    group.is_modifier = True
    group.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    part = group.interface.new_socket("Part", in_out="INPUT", socket_type="NodeSocketObject")
    group.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    given, info, out = [group.nodes.new(k) for k in ("NodeGroupInput", "GeometryNodeObjectInfo", "NodeGroupOutput")]
    info.transform_space = "ORIGINAL"
    given.location, info.location, out.location = (-200, 0), (0, 0), (200, 0)
    group.links.new(given.outputs["Part"], info.inputs["Object"])
    group.links.new(info.outputs["Geometry"], out.inputs["Geometry"])
    return group, part.identifier


# ---------- the scene around it ----------

def stage(scene, low, high):
    """A camera that fits the whole thing, and light that doesn't depend on its size."""
    where = collection("Stage", scene.collection)
    middle, radius = Vector(((low + high) / 2).tolist()), float(np.linalg.norm(high - low)) / 2
    lens = bpy.data.cameras.new("Camera")
    lens.lens, lens.clip_start, lens.clip_end = 70, 1, radius * 40
    camera = bpy.data.objects.new("Camera", lens)
    from_there = Vector((0.75, -1, 0.55)).normalized()
    turn = from_there.to_track_quat("Z", "Y")
    wide = math.tan(lens.angle_x / 2)
    tall = wide * scene.render.resolution_y / scene.render.resolution_x
    corners = [turn.inverted() @ (Vector((x, y, z)) - middle) for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])]
    camera.location = middle + from_there * max(q.z + 1.12 * max(abs(q.x) / wide, abs(q.y) / tall) for q in corners)
    camera.rotation_euler = turn.to_euler()
    where.objects.link(camera)
    scene.camera = camera
    for name, way, strength, soft in (("Key light", (0.6, -0.8, 1), 3.2, 12), ("Fill light", (-1, -0.5, 0.4), 1.0, 40), ("Rim light", (-0.3, 1, 0.8), 1.8, 15)):
        sun = bpy.data.lights.new(name, "SUN")
        sun.energy, sun.angle = strength, math.radians(soft)
        ob = bpy.data.objects.new(name, sun)
        ob.location = middle + Vector(way).normalized() * radius * 2
        ob.rotation_euler = Vector(way).to_track_quat("Z", "Y").to_euler()
        where.objects.link(ob)
    world = bpy.data.worlds.new("Soft gray")
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.6, 0.62, 0.65, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.5
    scene.world = world


def views(low, high):
    """Views start at the design, in its own colors. Blender's usual ones would cut it off, being set up for things a few meters across."""
    middle, radius = Vector(((low + high) / 2).tolist()), float(np.linalg.norm(high - low)) / 2
    for area in (a for s in bpy.data.screens for a in s.areas if a.type == "VIEW_3D"):
        space = area.spaces.active
        space.clip_start, space.clip_end = 0.5, max(radius * 60, 5000)
        space.shading.type, space.shading.color_type = "SOLID", "MATERIAL"
        space.region_3d.view_location, space.region_3d.view_distance = middle, radius * 3.2


def read_me(plan, used):
    lines = [plan["title"] or "Design", ""] + ([plan["description"], ""] if plan["description"] else [])
    lines += ["Made with 3D Builder. What you change here stays here: it doesn't go back to 3D Builder.", "",
              "SCENES", "  Assembled: every part where it belongs.", "  Print layout: each printed part the way it lies on the bed. They follow your changes in Assembled,",
              "  modifiers included. To print one, select it and use File > Export > STL, for the selected object only. One unit is 1 mm.", ""]
    moving = [j for j in plan["joints"] if j["kind"] != "fixed"]
    if moving:
        lines += ["JOINTS", "  The circles and arrows in Joints move the parts. Turn a circle with R Z Z, or slide an arrow with G Z Z. They stop where the design does.", ""]
    carved = [q["name"] for q in plan["parts"] if q["sculpted"]]
    if carved:
        lines += ["SCULPTING", f"  {', '.join(carved)}: in Sculpt Mode, Ctrl R remeshes into even quads. The voxel size is already set to suit."]
        lines += [f"  {u['part']} is the detailed sculpt from {u['file']}, not the simplified one 3D Builder shows." for u in used if u["used"]] + [""]
    lines += ["PARTS"] + [f"  {q['name']}: {q['material']}, {q['color']}{', bought' if q['make'] != 'print' else ''}. {q['notes']}".rstrip() for q in plan["parts"]] + [""]
    if plan["sizes"]:
        lines += ["SIZES IT WAS MADE WITH"] + [f"  {s['label']}: {s['value']:g} {s['unit']}".rstrip() for s in plan["sizes"]] + [""]
    if plan["steps"]:
        lines += ["ASSEMBLY"] + [f"  {n}. {s['title']}. {s['text']}".rstrip() for n, s in enumerate(plan["steps"], 1)] + [""]
    if plan["supplies"]:
        lines += ["YOU ALSO NEED"] + [f"  {s['name']}{', ' + s['quantity'] if s['quantity'] else ''}{': ' + s['note'] if s['note'] else ''}" for s in plan["supplies"]]
    bpy.data.texts.new("Read me").write("\n".join(lines).rstrip() + "\n")


main()
