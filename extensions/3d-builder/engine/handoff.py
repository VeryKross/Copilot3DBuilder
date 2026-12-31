"""Gathers what a Blender file is made from: every part's mesh, where it goes, and what was written about it."""
import glob
import json
import os

import numpy as np
from dataclasses import asdict

import build

FINER = (".stl", ".obj", ".ply")
SAME = 0.3             # mm that the bounds of a finer sculpt may differ from the part it might be


def hand_over(source, values, out_dir, edits=()):
    """Write handoff.json and handoff.npz. Lengths are mm, and parts are where they sit in the assembled object."""
    meta, params, p, design = build.load(source, values, edits)
    arrays, parts, touched = {}, [], {e["part"] for e in edits}
    for i, part in enumerate(design.parts):
        carved = build.sculpted(part)
        mesh = build.solid_mesh(part.shape, segments=not carved)
        points, tris = keep(arrays, i, "", mesh)
        if not carved:                                  # which surface each triangle came from, so creases can be told from curves
            arrays[f"face{i}"] = face = np.zeros(len(tris), "<i4")
            for n in range(mesh.countSegments()):
                face[mesh.getSegment(n)] = n
        placement, size, _ = build.print_placement(part)
        finer = finer_sculpt(source, points, len(tris)) if carved and part.id not in touched else None
        if finer:
            keep(arrays, i, "fine_", finer[1])
        parts.append({"id": part.id, "name": part.name, "color": part.color, "material": part.material, "make": part.make, "notes": part.notes, "sculpted": carved,
                      "print": list(placement.toMatrix().A), "size": list(size), "volume": mesh.Volume, "finer": finer and finer[0]})
    np.savez(os.path.join(out_dir, "handoff.npz"), **arrays)
    with open(os.path.join(out_dir, "handoff.json"), "w", encoding="utf-8") as f:
        json.dump({"title": meta.get("title"), "description": meta.get("description"), "parts": parts, "joints": [asdict(j) for j in design.joints],
                   "steps": [asdict(s) for s in design.steps], "supplies": [asdict(s) for s in design.supplies],
                   "sizes": [{"label": q.label, "value": p[q.key], "unit": q.unit} for q in params]}, f)


def keep(arrays, i, kind, mesh):
    points, tris = mesh.Topology
    arrays[f"{kind}points{i}"] = points = np.array([(q.x, q.y, q.z) for q in points], "<f4")
    arrays[f"{kind}tris{i}"] = tris = np.array(tris, "<i4")
    return points, tris


def finer_sculpt(source, points, count):
    """A sculpt is often simplified before it's used in a design. If source/ has what looks like the same one with more detail, give (name, mesh)."""
    import Mesh
    box, found = [points.min(0), points.max(0)], None
    for path in sorted(glob.glob(os.path.join(glob.escape(os.path.dirname(source)), "source", "*"))):
        if not path.lower().endswith(FINER) or os.path.getsize(path) < 50 * count:
            continue
        mesh = Mesh.Mesh(path)
        b = mesh.BoundBox
        off = np.abs(np.array(box) - [[b.XMin, b.YMin, b.ZMin], [b.XMax, b.YMax, b.ZMax]]).max()
        if off < SAME and mesh.CountFacets > max(count, found[1].CountFacets if found else 0):
            found = (os.path.basename(path), mesh)
    return found
