"""Hand edits made in the viewer, replayed on top of a design made in Blender. engine/edits.py is its counterpart for FreeCAD."""
import numpy as np
from mathutils import Vector

import kit
from shapes import closed, normals, solids, tree_of


def apply(design, edits):
    parts = {p.id: p for p in design.parts}
    for n, e in enumerate(edits, 1):
        part = parts.get(e["part"])
        if part is None:
            continue  # the part was removed from the design; keep the edit in case it returns
        if e["op"] not in OPS:
            raise ValueError(f"Edit {n} ({e['op']}) doesn't work on a design made in Blender. Undo it, or make the change in design.py")
        shape = OPS[e["op"]](part.shape, e)
        left = solids(shape) if len(shape.tris) else 0
        if left != 1:
            raise ValueError(f"Edit {n} ({e['op']}) would leave {part.name} in {left} pieces")
        if not closed(shape):
            raise ValueError(f"Edit {n} ({e['op']}) is too big for that spot on {part.name}")
        part.shape, part.hulls = shape, None      # hand-made physics shapes no longer match


def _frame(shape, e):
    """Origin on the surface plus outward normal and two in-plane directions."""
    p, tree = np.array(e["point"], float), tree_of(shape)
    way, area = normals(shape)
    near = [i for _, _, i, _ in tree.find_nearest_range(Vector(p), max(1.0, e.get("diameter", 0) / 4))] or [tree.find_nearest(Vector(p))[2]]
    n = (way[near] * area[near, None]).sum(0)
    if e.get("normal") is not None and (np.linalg.norm(n) < 1e-9 or n @ np.array(e["normal"], float) < 0):
        n = np.array(e["normal"], float)
    n = kit.unit(n)
    flat = bool((way[near] @ n > 0.9995).all())
    side = np.cross((0, 0, 1), n)
    side = kit.unit(side) if np.linalg.norm(side) > 1e-3 else kit.V(1)
    return p, n, side, np.cross(n, side), 0 if flat else 1.0


def _slab(p, n, u, v, w, l, h):
    """A box w across u and l across v, from p along n."""
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2], m[:3, 3] = u, v, n, p
    return kit.box(-w / 2, -l / 2, min(0, h), w / 2, l / 2, max(0, h)).placed(m)


def hole(shape, e):
    p, n, *_ = _frame(shape, e)
    depth = e.get("depth") or float(np.linalg.norm(shape.size)) + 2
    return kit.cut(shape, kit.cyl(p + n, -n, e["diameter"] / 2, depth + 1))


def post(shape, e):
    p, n, _, _, sink = _frame(shape, e)
    return kit.fuse(shape, kit.cyl(p - n * max(sink, 0.05), n, e["diameter"] / 2, e["height"] + max(sink, 0.05)))


def block(shape, e):
    p, n, u, v, sink = _frame(shape, e)
    return kit.fuse(shape, _slab(p - n * max(sink, 0.05), n, u, v, e["width"], e["length"], e["height"] + max(sink, 0.05)))


def pocket(shape, e):
    p, n, u, v, _ = _frame(shape, e)
    return kit.cut(shape, _slab(p + n, n, u, v, e["width"], e["length"], -(e["depth"] + 1)))


OPS = {"hole": hole, "post": post, "block": block, "pocket": pocket}
