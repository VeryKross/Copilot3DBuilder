"""Runs in a fresh Blender that has just opened a finished file, and measures it against the design.

blender -b --factory-startup <file.blend> -P check.py -- <folder with the handoff>
"""
import json
import os
import sys

import bpy
import numpy as np


def main():
    folder = sys.argv[-1]
    with open(os.path.join(folder, "handoff.json"), encoding="utf-8") as f:
        plan = json.load(f)
    with open(os.path.join(folder, "made.json"), encoding="utf-8") as f:
        finer = {u["part"]: u for u in json.load(f)["finer"] if u["used"]}
    arrays, problems = np.load(os.path.join(folder, "handoff.npz")), []
    for s in bpy.data.scenes:
        if s.unit_settings.length_unit != "MILLIMETERS" or abs(s.unit_settings.scale_length - 0.001) > 1e-6:
            problems.append(f"{s.name} isn't in millimeters")
    assembled, bed = measure(bpy.data.scenes["Assembled"]), measure(bpy.data.scenes["Print layout"])
    for i, part in enumerate(plan["parts"]):
        points, sculpt = arrays[f"points{i}"], finer.get(part["name"])
        slack, share = (sculpt["off"] + 0.05, 0.03) if sculpt else (0.05, 0.002)
        want = np.array([points.min(0), points.max(0)])

        def look(got, box, where):
            if got is None:
                return problems.append(f"{part['name']} is missing{where}")
            if np.abs(got["box"] - box).max() > slack:
                problems.append(f"{part['name']} is {np.abs(got['box'] - box).max():.2f} mm out{where}")
            if abs(got["volume"] - part["volume"]) > max(0.5, part["volume"] * share):
                problems.append(f"{part['name']} holds {got['volume']:.0f} mm³ instead of {part['volume']:.0f}{where}")
            if not got["closed"]:
                problems.append(f"{part['name']} isn't closed{where}")
        look(assembled.get(part["id"]), want, "")
        if part["make"] == "print":
            got = bed.get(part["id"])
            corner = [got["box"][0][0], 0, 0] if got else [0, 0, 0]
            look(got, np.array([corner, np.add(corner, part["size"])]), " in the print layout")
    with open(os.path.join(folder, "checked.json"), "w", encoding="utf-8") as f:
        json.dump({"problems": problems, "parts": len(assembled), "faces": sum(q["faces"] for q in assembled.values())}, f)


def measure(scene):
    """Every part's bounds, volume and whether it's closed, as it's shown with its modifiers."""
    out = {}
    bpy.context.window.scene = scene
    graph = bpy.context.evaluated_depsgraph_get()
    for ob in scene.objects:
        if "part" not in ob:
            continue
        seen = ob.evaluated_get(graph)
        mesh = seen.to_mesh()
        mesh.calc_loop_triangles()
        points, tris = np.empty(len(mesh.vertices) * 3, "f4"), np.empty(len(mesh.loop_triangles) * 3, "i4")
        mesh.vertices.foreach_get("co", points)
        mesh.loop_triangles.foreach_get("vertices", tris)
        turn = np.array(seen.matrix_world)
        points = points.reshape(-1, 3).astype("f8") @ turn[:3, :3].T + turn[:3, 3]
        a, b, c = (points[tris.reshape(-1, 3)[:, k]] for k in range(3))
        uses = np.empty(len(mesh.loops), "i4")
        mesh.loops.foreach_get("edge_index", uses)
        out[ob["part"]] = {"box": np.array([points.min(0), points.max(0)]) if len(points) else np.zeros((2, 3)), "faces": len(mesh.polygons),
                           "volume": float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6),
                           "closed": len(uses) > 0 and bool((np.bincount(uses, minlength=len(mesh.edges)) == 2).all())}
        seen.to_mesh_clear()
    return out


main()
