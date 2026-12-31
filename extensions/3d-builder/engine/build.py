"""Turns a design.py into viewer meshes, checks and print/CAD files."""
import base64
import itertools
import json
import math
import os
import re
import zipfile
from dataclasses import asdict
from xml.sax.saxutils import escape, quoteattr

import FreeCAD
import MeshPart
import numpy as np

import edits as hand
import kit
import stress

V = FreeCAD.Vector
DENSITY = {"PLA": 1.24, "PETG": 1.27, "ABS": 1.04, "ASA": 1.07, "TPU": 1.21}
LINEAR, ANGULAR = 0.05, 0.2
MIN_WALL = 0.8
OVERHANG_DEG = 45
MIN_OVERHANG = 40      # mm² of a patch that hangs free; less than this droops harmlessly
BRIDGE_RADIUS = 4      # horizontal holes up to this radius print fine unsupported
MAX_BRIDGE = 10        # flat ceilings no wider than this between two walls do too
MIN_START = 0.05       # mm; lower starts than this vanish into one layer
LEVEL_DEG = 30         # undersides closer to level than this can't be printed as a slope
MAX_ARM = 8            # mm; longer level arms droop before they reach anything
PLATE_GAP = 6
PLATE_MARGIN = 8
ZONE_GAP = 2            # space left around areas the printer can't print on
MANY_FACES = 2500       # past this a shape is a converted mesh, so treat its skin as one face


# ---------- loading ----------

_recent = {}           # designs already built, newest last
KEEP = 3


def load(source, values, edits=()):
    """Build a design, or return it from memory when nothing that shapes it has changed."""
    with open(source, encoding="utf-8") as f:
        text = f.read()
    files = os.path.join(os.path.dirname(source), "source")
    stamps = [(e.name, e.stat().st_mtime_ns) for e in os.scandir(files)] if os.path.isdir(files) else []
    key = json.dumps([source, text, values, list(edits), sorted(stamps)], sort_keys=True)
    built = _recent.pop(key, None) or make(source, text, values, edits)
    _recent[key] = built
    while len(_recent) > KEEP:
        del _recent[next(iter(_recent))]
    return built


def make(source, text, values, edits):
    kit.HERE = os.path.dirname(source)
    ns = {"__name__": "design", "__file__": source}
    exec(compile(text, source, "exec"), ns)
    params = ns["PARAMS"]
    p = {}
    for prm in params:
        v = float(values.get(prm.key, prm.value))
        if not math.isfinite(v):
            raise ValueError(f"{prm.label} must be a number")
        p[prm.key] = min(max(v, prm.min), prm.max)
    design = ns["build"](p)
    ids = [part.id for part in design.parts]
    if len(set(ids)) != len(ids):
        raise ValueError("Every part needs a unique id")
    for part in design.parts:
        if part.shape.ShapeType != "Solid" and len(part.shape.Solids) == 1:
            part.shape = part.shape.Solids[0]
        if part.weight is not None and not part.weight > 0:
            raise ValueError(f"{part.name} needs a weight above zero, in grams")
        if part.make not in ("print", "buy"):
            raise ValueError(f"{part.name}: make must be 'print' or 'buy'")
    for j in design.joints:
        if j.a not in ids or j.b not in ids:
            raise ValueError(f"Joint '{j.name}' names a part that doesn't exist")
    for used in [i for s in design.steps for i in s.parts] + [t.part for t in design.tests + design.grips]:
        if used not in ids:
            raise ValueError(f"A step, stress test or grip names a part that doesn't exist: {used}")
    for g in design.grips:
        if g.fingers not in range(5):
            raise ValueError(f"{g.name}: fingers must be from 0 to 4")
        if not g.sizes or set(g.sizes) - {"small", "average", "large"}:
            raise ValueError(f"{g.name}: sizes can be small, average and large")
        g.at = [float(v) for v in g.at]
        if len(g.at) != 3 or not all(map(math.isfinite, g.at)):
            raise ValueError(f"{g.name}: at must be a point, as (x, y, z)")
    hand.apply(design, edits)
    return ns.get("META", {}), params, p, design


# ---------- geometry helpers ----------

def b64(values, dtype):
    return base64.b64encode(np.asarray(values, dtype=dtype).tobytes()).decode()


def vec(v):
    return [round(v.x, 5), round(v.y, 5), round(v.z, 5)]


def solid_mesh(shape, segments=False):
    """segments keeps track of which face each triangle came from."""
    return MeshPart.meshFromShape(Shape=shape, LinearDeflection=LINEAR,
                                  AngularDeflection=ANGULAR, Relative=False, Segments=segments)


def print_placement(part):
    """Placement that turns the part to its print orientation with its corner at the origin.

    Remembered on the part, so copy the returned shape before moving it.
    """
    if not hasattr(part, "placed"):
        part.placed = work_out_placement(part)
    return part.placed


def work_out_placement(part):
    axis, deg = part.print_rot
    s = part.shape.copy()
    if deg:
        s.rotate(V(0, 0, 0), V(*axis), deg)
    bb = s.optimalBoundingBox()
    placement = FreeCAD.Placement(V(-bb.XMin, -bb.YMin, -bb.ZMin), FreeCAD.Rotation(V(*axis), deg))
    s.translate(V(-bb.XMin, -bb.YMin, -bb.ZMin))
    return placement, [bb.XLength, bb.YLength, bb.ZLength], s


def sculpted(part):
    """Is its skin made of many small flat triangles, as a sculpt's is, and not of surfaces that were drawn from sizes?"""
    if not hasattr(part, "carved"):
        faces = part.shape.Faces
        some = [(f.Area, len(f.Edges) == 3 and type(f.Surface).__name__ == "Plane") for f in faces[::max(1, len(faces) // 300)]]
        part.carved = len(faces) >= 200 and sum(a for a, flat in some if flat) > sum(a for a, _ in some) / 2
    return part.carved


def suits(design):
    """Which program someone would best carry on in. A single sculpted part rules out FreeCAD, as its variables would have nothing to change there."""
    names = [q.name for q in design.parts if q.make == "print" and sculpted(q)]
    if not names:
        return {"app": "freecad", "why": "This design is drawn from sizes, so FreeCAD suits it best."}
    listed = " and ".join([", ".join(names[:-1]), names[-1]] if len(names) > 1 else names)
    return {"app": "blender", "why": f"{listed} {'are' if len(names) > 1 else 'is'} sculpted, so Blender suits this design best."}


def face_info(face):
    surf = face.Surface
    kind = type(surf).__name__
    info = {"kind": kind, "area": round(face.Area, 3), "center": vec(face.CenterOfMass)}
    if kind == "Plane":
        info["normal"] = vec(mid_normal(face)[1])
    elif kind == "Cylinder":
        info.update(radius=round(surf.Radius, 4), axis=vec(surf.Axis), origin=vec(surf.Center),
                    hole=is_hole(face))
    elif kind == "Sphere":
        info["radius"] = round(surf.Radius, 4)
    return info


def mid_normal(face):
    u0, u1, v0, v1 = face.ParameterRange
    u, v = (u0 + u1) / 2, (v0 + v1) / 2
    return face.valueAt(u, v), face.normalAt(u, v)


def is_hole(face):
    point, normal = mid_normal(face)
    axis, center = face.Surface.Axis, face.Surface.Center
    radial = (point - center) - axis * (point - center).dot(axis)
    return normal.dot(radial) < 0


def view_mesh(shape):
    solid_mesh(shape)  # leaves a fine triangulation on the shape for the faces below to reuse
    if len(shape.Faces) > MANY_FACES:
        pts, tris = shape.tessellate(LINEAR)
        return {
            "pos": b64([(p.x, p.y, p.z) for p in pts], "<f4"), "idx": b64([i for t in tris for i in t], "<u4"),
            "faces": [{"start": 0, "count": len(tris) * 3, "kind": "Mesh", "area": round(shape.Area, 1),
                       "center": vec(shape.CenterOfMass)}],
            "edges": "", "verts": "",
        }
    pos, idx, faces, base = [], [], [], 0
    for face in shape.Faces:
        pts, tris = face.tessellate(LINEAR)
        faces.append({"start": len(idx), "count": len(tris) * 3, **face_info(face)})
        pos.extend((p.x, p.y, p.z) for p in pts)
        idx.extend(i + base for t in tris for i in t)
        base += len(pts)
    seg = []
    for e in shape.Edges:
        if e.Degenerated:
            continue
        if type(e.Curve).__name__ == "Line":
            pts = [e.Vertexes[0].Point, e.Vertexes[-1].Point]
        else:
            pts = e.discretize(Deflection=LINEAR)
        for a, b in zip(pts, pts[1:]):
            seg.extend((a.x, a.y, a.z, b.x, b.y, b.z))
    return {
        "pos": b64(pos, "<f4"), "idx": b64(idx, "<u4"), "faces": faces,
        "edges": b64(seg, "<f4"), "verts": b64([(v.X, v.Y, v.Z) for v in shape.Vertexes], "<f4"),
    }


def mass_properties(part):
    rho = part.weight / part.shape.Volume if part.weight else DENSITY.get(part.material, 1.2) / 1000
    m = part.shape.MatrixOfInertia
    tensor = np.array([[m.A11, m.A12, m.A13], [m.A21, m.A22, m.A23], [m.A31, m.A32, m.A33]]) * rho
    values, axes = np.linalg.eigh((tensor + tensor.T) / 2)
    if np.linalg.det(axes) < 0:
        axes[:, 0] *= -1
    rows = [float(c) for row in axes for c in (*row, 0.0)]
    return {
        "mass": part.shape.Volume * rho, "com": vec(part.shape.CenterOfMass),
        "inertia": [float(v) for v in values],
        "frame": list(FreeCAD.Rotation(FreeCAD.Matrix(*rows, 0, 0, 0, 1)).Q),
    }


# ---------- operations ----------

def build(source, values, edits=()):
    """What the viewer shows. Kept until the design changes, since fine meshes are slow to make."""
    built = load(source, values, edits)
    design = built[3]
    if not hasattr(design, "viewed"):
        design.viewed = to_view(*built)
    return design.viewed


def to_view(meta, params, p, design):
    parts = []
    for part in design.parts:
        bb = part.shape.optimalBoundingBox()
        placement, size, _ = print_placement(part)
        parts.append({
            "id": part.id, "name": part.name, "color": part.color, "material": part.material,
            "notes": part.notes, "make": part.make, "explode": list(part.explode),
            "bbox": [[bb.XMin, bb.YMin, bb.ZMin], [bb.XMax, bb.YMax, bb.ZMax]],
            "volume": part.shape.Volume, "physics": mass_properties(part),
            "print": {"matrix": list(placement.toMatrix().A), "size": size},
            "mesh": view_mesh(part.shape),
            "hulls": [b64([(q.x, q.y, q.z) for q in h.tessellate(0.1)[0]], "<f4")
                      for h in part.hulls or []],
        })
    return {
        "meta": meta, "suits": suits(design), "parts": parts, "joints": [asdict(j) for j in design.joints],
        "steps": [asdict(s) for s in design.steps], "supplies": [asdict(s) for s in design.supplies],
        "tests": [asdict(t) for t in design.tests], "grips": [asdict(g) for g in design.grips],
        "params": [{**asdict(q), "default": q.value, "value": p[q.key]} for q in params],
    }


def list_parts(source, values, edits=()):
    """Just enough to plan a print or write a listing, without the meshes."""
    meta, _, _, design = load(source, values, edits)
    return {
        "title": meta.get("title"), "description": meta.get("description"),
        "parts": [{"id": p.id, "name": p.name, "color": p.color, "make": p.make, "material": p.material,
                   "notes": p.notes, "size": print_placement(p)[1]} for p in design.parts],
        "steps": [asdict(s) for s in design.steps], "supplies": [asdict(s) for s in design.supplies],
        "grips": [asdict(g) for g in design.grips]}


def check(source, values, bed, edits=(), avoid=()):
    """Checks for a design on this bed. They can take a while, so they're kept until the design changes."""
    design = load(source, values, edits)[3]
    if not hasattr(design, "checked"):
        design.checked = {}
    key = json.dumps([bed, avoid])
    if key not in design.checked:
        design.checked[key] = run_checks(design, bed, avoid)
    return design.checked[key]


def run_checks(design, bed, avoid):
    printed = [p for p in design.parts if p.make == "print"]
    out = []

    def add(level, title, detail=""):
        out.append({"level": level, "title": title, "detail": detail})

    bad = []
    for part in design.parts:
        mesh = solid_mesh(part.shape)
        if len(part.shape.Solids) != 1:
            bad.append(f"{part.name} is {len(part.shape.Solids)} separate pieces")
        elif not part.shape.isValid():
            bad.append(f"{part.name} has invalid geometry")
        elif not mesh.isSolid() or mesh.hasNonManifolds():
            bad.append(f"{part.name} isn't watertight")
        elif mesh.hasSelfIntersections():
            bad.append(f"{part.name} has a self-intersecting mesh")
    add("fail" if bad else "pass", "Solid, watertight parts", "; ".join(bad))

    big = []
    for part in printed:
        w, d, h = print_placement(part)[1]
        if h > bed[2] or not find_spot(w, d, [], bed, avoid, True):
            big.append(f"{part.name} is {w:.0f} × {d:.0f} × {h:.0f} mm")
    if printed:
        add("fail" if big else "pass", "Fits the printer", "; ".join(big))

    names = {p.id: p.name for p in design.parts}
    hits, gaps = [], []
    for a, b in itertools.combinations(design.parts, 2):
        vol = overlap(a.shape, b.shape)
        if vol > 0.01:
            hits.append(f"{a.name} and {b.name} overlap by {vol:.2f} mm³")
        elif len(design.parts) <= 12 and max(len(a.shape.Faces), len(b.shape.Faces)) <= MANY_FACES:   # too slow on dense meshes
            gaps.append((a.shape.distToShape(b.shape)[0], a.name, b.name))
    closest = "; ".join(f"{a} to {b}: {g:.2f} mm gap" for g, a, b in sorted(gaps)[:4])
    add("fail" if hits else "pass", "Parts don't overlap", "; ".join(hits) or closest)

    for j in design.joints:
        if j.kind == "fixed":
            continue
        clash = sweep(design, j)
        unit = "°" if j.kind == "revolute" else " mm"
        detail = ""
        if clash:
            at, vol, a, b = clash
            detail = f"{names[a]} hits {names[b]} at {at:.0f}{unit} ({vol:.2f} mm³)"
        add("fail" if clash else "pass",
            f"{j.name or 'Joint'} moves freely, {j.min:g} to {j.max:g}{unit}", detail)

    thin, hang = [], []
    for part in printed:
        shape = print_placement(part)[2]
        tris = mesh_triangles(shape)
        t = thinnest_wall(tris)
        if t is not None and t < MIN_WALL - 1e-3:
            thin.append(f"{part.name} is {t:.2f} mm at its thinnest")
        found = unsupported(part, shape, tris)
        if found:
            hang.append(f"{part.name} has {', and '.join(found)}")
    if not printed:
        return out
    add("warn" if thin else "pass", f"Walls at least {MIN_WALL} mm", "; ".join(thin))
    add("warn" if hang else "pass", "Prints without supports", "; ".join(hang))
    return out


def overlap(a, b):
    return a.common(b).Volume if a.BoundBox.intersect(b.BoundBox) else 0.0


def sweep(design, joint, steps=12):
    """First position at which the moving side hits the still side, or None."""
    links = [(k.a, k.b) for k in design.joints if k is not joint]
    moving, grew = {joint.b}, True
    while grew:
        grew = False
        for a, b in links:
            if (a in moving) != (b in moving):
                moving |= {a, b}
                grew = True
    if joint.a in moving:
        return None  # closed loop: this joint can't move alone
    still = [p for p in design.parts if p.id not in moving]
    for i in range(steps + 1):
        at = joint.min + (joint.max - joint.min) * i / steps
        for m in (p for p in design.parts if p.id in moving):
            s = m.shape.copy()
            if joint.kind == "revolute":
                s.rotate(V(*joint.anchor), V(*joint.axis), at)
            else:
                s.translate(V(*joint.axis).normalize() * at)
            for q in still:
                vol = overlap(s, q.shape)
                if vol > 0.01:
                    return at, vol, m.id, q.id
    return None


def mesh_triangles(shape):
    pts, tris = solid_mesh(shape).Topology
    return np.array([(p.x, p.y, p.z) for p in pts])[np.array(tris)]


def normals_of(tris):
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    length = np.linalg.norm(n, axis=1)
    keep = length > 1e-9
    return tris[keep], n[keep] / length[keep, None], length[keep] / 2


def thinnest_wall(tris, rays=1500):
    """Smallest straight-through thickness between roughly parallel faces."""
    tris, n, area = normals_of(tris)
    pick = np.argsort(-area)[:rays]
    origin, direction = tris[pick].mean(axis=1), -n[pick]
    e1, e2 = tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
    best = np.inf
    for k in range(0, len(pick), 100):
        o, d = origin[k:k + 100, None], direction[k:k + 100, None]
        h = np.cross(d, e2[None])
        a = (e1[None] * h).sum(-1)
        with np.errstate(divide="ignore", invalid="ignore"):
            f = 1 / a
            s = o - tris[None, :, 0]
            u = f * (s * h).sum(-1)
            q = np.cross(s, e1[None])
            v = f * (d * q).sum(-1)
            t = f * (e2[None] * q).sum(-1)
            opposite = (d * n[None]).sum(-1) > 0.95
            hit = (np.abs(a) > 1e-12) & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-3) & opposite
        best = min(best, float(np.where(hit, t, np.inf).min()))
    return None if math.isinf(best) else best


def unsupported(part, shape, tris):
    """What about a part, turned the way it prints, needs supports. Positions are where it sits in the design."""
    back = print_placement(part)[0].inverse()

    def where(points):
        return " ".join("({:.0f}, {:.0f}, {:.0f})".format(*back.multVec(V(*p))) for p in points[:3])
    starts, arms, area = mid_air_starts(tris), level_arms(tris), overhang_area(shape, tris)
    found = []
    if starts:
        found.append(f"{len(starts)} place{'s' if len(starts) > 1 else ''} where printing starts in mid-air, at {where(starts)}")
    if arms:
        found.append(f"{len(arms)} long, nearly level arm{'s' if len(arms) > 1 else ''}, at {where([p for _, p in arms])}")
    if area:
        found.append(f"about {area:.0f} mm² of steep overhang")
    return found


def overhang_area(shape, solid):
    """Steep underside in mm², leaving out patches that hardly matter. solid is the shape's mesh."""
    found, sizes, slopes = [], [], []
    walls = {}
    for face in shape.Faces:
        if type(face.Surface).__name__ == "Cylinder" and face.Surface.Radius <= BRIDGE_RADIUS \
                and is_hole(face):
            continue
        pts, tris = face.tessellate(LINEAR)
        if not tris:
            continue
        t, n, area = normals_of(np.array([(p.x, p.y, p.z) for p in pts])[np.array(tris)])
        steep = n[:, 2] < -math.sin(math.radians(OVERHANG_DEG)) - 0.02
        on_bed = t[:, :, 2].max(axis=1) < 0.05
        hanging = steep & ~on_bed
        if not hanging.any():
            continue
        if (n[hanging][:, 2] < -0.999).all():     # a flat ceiling, which may be a bridge
            h = round(float(t[hanging][:, :, 2].mean()) - 0.15, 3)   # just below it
            if h not in walls:
                walls[h] = outline_at(solid, h)
            spots, each = sample(t[hanging])
            area = area * float(each[~bridged(spots, walls[h])].sum() / each.sum())
        found.append(t[hanging])
        sizes.append(area[hanging])
        slopes.append(-n[hanging][:, 2])
    if not found:
        return 0.0
    size, slope = np.concatenate(sizes), np.concatenate(slopes)
    # The layers below hold up a 45 degree slope, so only what reaches out past one hangs free.
    free = size * (slope - np.sqrt(np.clip(1 - slope ** 2, 0, None)))
    level = size * (slope > math.cos(math.radians(LEVEL_DEG)))
    # A patch can run over many faces, as on an STL.
    return sum(float(size[p].sum()) for p in patches(np.concatenate(found)) if max(free[p].sum(), level[p].sum()) > MIN_OVERHANG)


def patches(tris):
    """Which triangles join up, as a list of index arrays."""
    pts, at = np.unique(tris.reshape(-1, 3).round(4), axis=0, return_inverse=True)
    f = at.reshape(-1, 3)
    find, join = groups(len(pts))
    for a, b, c in f.tolist():
        join(a, b)
        join(b, c)
    out = {}
    for i, a in enumerate(f[:, 0].tolist()):
        out.setdefault(find(a), []).append(i)
    return [np.array(p) for p in out.values()]


def welded(tris):
    """Triangles as shared points and indices, without any that have collapsed."""
    pts, at = np.unique(tris.reshape(-1, 3).round(4), axis=0, return_inverse=True)
    f = at.reshape(-1, 3)
    return pts, f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 2] != f[:, 0])]


def groups(n):
    """Union-find over n items: find(a), and join(a, b) which makes b's group take in a's."""
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def join(a, b):
        parent[find(a)] = find(b)
    return find, join


def mid_air_starts(tris):
    """Places where printing would begin with nothing underneath, as [(x, y, z)].

    Fills the shape from the bed up. Every low point starts a new pool; one that begins above
    the bed with solid above it has nothing to rest on until it meets another pool.
    """
    pts, f = welded(tris)
    t, z = pts[f], pts[:, 2]
    facing = np.zeros(len(pts))
    for i in range(3):
        np.add.at(facing, f[:, i], np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])[:, 2])
    rank = np.empty(len(pts), int)
    rank[np.argsort(z, kind="stable")] = np.arange(len(pts))
    edges = np.unique(np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), axis=1), axis=0)
    upper = np.where(rank[edges[:, 0]] > rank[edges[:, 1]], edges[:, 0], edges[:, 1])
    lower = edges.sum(axis=1) - upper
    order = np.argsort(rank[upper], kind="stable")
    find, join = groups(len(pts))
    out = []
    for hi, lo in zip(upper[order].tolist(), lower[order].tolist()):
        a, b = find(hi), find(lo)
        if a == b:
            continue
        if rank[a] < rank[b]:
            a, b = b, a                                    # a is the pool that started higher
        if z[hi] - z[a] > MIN_START and z[a] - z.min() > MIN_START and facing[a] < 0:
            out.append(tuple(pts[a].round(1).tolist()))
        join(a, b)
    return out


def level_arms(tris):
    """Long, nearly level undersides that climb from one end to the other, as [(length, (x, y, z))].

    Flat ceilings and the tops of round holes don't climb along their length, so they're left to
    overhang_area, which knows about bridges.
    """
    tris, n, _ = normals_of(tris)
    level = (n[:, 2] < -math.cos(math.radians(LEVEL_DEG))) & (tris[:, :, 2].max(axis=1) - tris[:, :, 2].min() > MIN_START)
    tris, out = tris[level], []
    for patch in patches(tris):
        p = np.unique(tris[patch].reshape(-1, 3).round(4), axis=0)
        flat = p[:, :2] - p[:, :2].mean(axis=0)
        along = flat @ np.linalg.eigh(flat.T @ flat)[1][:, 1]
        length = float(np.ptp(along))
        near, far = along < along.min() + length / 4, along > along.max() - length / 4
        climb = abs(float(p[near, 2].mean() - p[far, 2].mean()))
        if length >= MAX_ARM and climb > length * 0.05:
            out.append((round(length, 1), tuple(p.mean(axis=0).round(1).tolist())))
    return sorted(out, reverse=True)


def outline_at(tris, h):
    """Where a mesh crosses height h, as 2D line segments."""
    d = tris[:, :, 2] - h
    d = np.where(d == 0, 1e-9, d)
    keep = (d.min(axis=1) < 0) & (d.max(axis=1) > 0)
    t, d = tris[keep], d[keep]
    ends, crossed = [], []
    for i, j in ((0, 1), (1, 2), (2, 0)):
        with np.errstate(divide="ignore", invalid="ignore"):
            k = (d[:, i] / (d[:, i] - d[:, j]))[:, None]
            ends.append(t[:, i, :2] + (t[:, j, :2] - t[:, i, :2]) * k)
        crossed.append(d[:, i] * d[:, j] < 0)
    return np.stack(ends, axis=1)[np.stack(crossed, axis=1)].reshape(-1, 2, 2)


def sample(tris):
    """Split triangles until they're small, and return each one's centre and area."""
    limit = min(max(math.sqrt(normals_of(tris)[2].sum()) / 10, 1.5), 10)
    while np.linalg.norm(tris - np.roll(tris, 1, axis=1), axis=2).max() > limit:
        a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
        ab, bc, ca = (a + b) / 2, (b + c) / 2, (c + a) / 2
        tris = np.concatenate([np.stack(q, axis=1) for q in ((a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca))])
    tris, _, area = normals_of(tris)
    return tris.mean(axis=1)[:, :2], area


def bridged(spots, walls):
    """Which spots have a wall on two opposite sides, close enough together to bridge between."""
    ok = np.zeros(len(spots), bool)
    if not len(walls):
        return ok
    along = walls[:, 1] - walls[:, 0]
    for start in range(0, len(spots), 500):
        gap = walls[None, :, 0] - spots[start:start + 500, None]
        for angle in np.arange(8) * math.pi / 8:
            u = np.array([math.cos(angle), math.sin(angle)])
            with np.errstate(divide="ignore", invalid="ignore"):
                cross = u[0] * along[:, 1] - u[1] * along[:, 0]
                far = (gap[..., 0] * along[:, 1] - gap[..., 1] * along[:, 0]) / cross
                at = (gap[..., 0] * u[1] - gap[..., 1] * u[0]) / cross
                hit = (np.abs(cross) > 1e-9) & (at >= 0) & (at <= 1)
            ahead = np.where(hit & (far > 0), far, np.inf).min(axis=1)
            behind = np.where(hit & (far < 0), -far, np.inf).min(axis=1)
            ok[start:start + 500] |= ahead + behind <= MAX_BRIDGE
    return ok


# ---------- plates and files ----------

def plates(design, bed, spools=None, split=False, avoid=(), reach=None, tower=None):
    """Pack printed parts onto as few beds as needed.

    spools  part id -> filament and colour; with split, different ones never share a bed
    avoid   [x0, y0, x1, y1] areas of the bed the printer can't use
    reach   furthest X every nozzle can get to, for the purge tower
    tower   what decides the purge tower's size, or None for Bambu Studio's
    Returns [([(part, x, y, turned), ...], tower), ...], where tower is None or where it stands, [x, y].
    """
    spools = spools or {}
    printed = [p for p in design.parts if p.make == "print"]
    if not printed:
        return []
    groups = {}
    for part in printed:
        groups.setdefault(spools.get(part.id) if split else None, []).append(part)
    return [plate for group in groups.values() for plate in pack(group, bed, avoid, spools, reach or bed[0], tower)]


def pack(parts, bed, avoid, spools, reach, tower=None):
    """Fill beds a few different ways and keep the one that needs the fewest."""
    boxes = {p.id: print_placement(p)[1] for p in parts}
    sizes = {id: box[:2] for id, box in boxes.items()}
    spot = tower_spot(len({spools.get(p.id) for p in parts}), bed, reach, tower, max(b[2] for b in boxes.values()))
    zone, stand = spot or (None, None)
    orders = (lambda p: sizes[p.id][0] * sizes[p.id][1], lambda p: max(sizes[p.id]))
    tries = [fill_beds(sorted(parts, key=o, reverse=True), sizes, bed, avoid, spools, zone, by_depth, hold)
             for o in orders for by_depth in (True, False) for hold in ((False, True) if zone else (False,))]
    return [(placed, stand if zone else None) for placed, zone in min(tries, key=len)]


def tower_spot(count, bed, reach, tower, height):
    """The back right corner to keep clear when filaments share a plate, and where in it the tower stands."""
    if count < 2 or (tower and not tower["used"]):
        return None
    x, y = reach - PLATE_MARGIN, bed[1] - PLATE_MARGIN
    if not tower:
        side = 28 + 4 * (count - 1)     # measured in Bambu Studio: 24 mm across for 2 filaments, 44 mm for 8
        return [x - side, y - side, x, y], [x - side + 2, y - side + 4]
    purged = tower["swap"] * (count - 1)
    # Tall towers are made deeper so they don't topple: 20 mm at 100 mm tall, 40 mm at 250 mm, and so on.
    steady = 5 + height * 0.16 if height < 100 else 20 + (height - 100) * 0.14 if height < 250 else min(60, 40 + (height - 250) * 0.2)
    if tower["rib"]:     # a square with a diagonal rib through each corner
        thick, extra = tower["rib"]
        w = d = max(math.sqrt(purged) + thick / math.sqrt(2), steady / math.sqrt(2)) + (thick + extra) / math.sqrt(2) + 3
    else:
        w, d = tower["width"], max(purged / tower["width"], steady) + 3
    foot = 2 * height * math.tan(math.radians(tower["cone"] / 2))      # a cone's base can be wider than the tower itself
    brim = (min(8, height * 0.08) if tower["brim"] < 0 else tower["brim"]) + 2
    grow = tower.get("grow", 1)
    zone_w, zone_d = (max(side, foot) * grow + 2 * brim for side in (w, d))
    return [x - zone_w, y - zone_d, x, y], [x - zone_w + brim + max(0, foot - w) / 2, y - zone_d + brim + max(0, foot - d) / 2]


def fill_beds(parts, sizes, bed, avoid, spools, tower, by_depth, hold):
    """A bed only loses the tower's corner once it holds a second filament.

    hold keeps the corner free from the start, which can let more filaments share a bed.
    """
    clear = [*avoid, tower] if tower else avoid
    beds = []
    for part in parts:
        w, d = sizes[part.id]
        spool = spools.get(part.id)
        for placed in beds:
            mixed = any(spools.get(i[0].id) != spool for i in placed)
            if mixed and tower and any(blocks(i, tower) for i in placed):
                continue
            spot = find_spot(w, d, placed, bed, clear if mixed or hold else avoid, by_depth)
            if spot:
                break
        else:
            placed = []
            beds.append(placed)
            # Too big for the bed: centre it anyway, and let the checks say so.
            spot = (hold and find_spot(w, d, placed, bed, clear, by_depth)) or \
                find_spot(w, d, placed, bed, avoid, by_depth) or \
                ((bed[0] - w) / 2, (bed[1] - d) / 2, w, d, False)
        placed.append((part, *spot))
    out = []
    for placed in beds:
        mixed = len({spools.get(i[0].id) for i in placed}) > 1
        out.append((centre(placed, bed, clear if mixed else avoid), tower if mixed else None))
    return out


def blocks(item, zone):
    _, x, y, w, d, _ = item
    return touching(x, y, w, d, zone[0], zone[1], zone[2] - zone[0], zone[3] - zone[1], ZONE_GAP)

def find_spot(w, d, placed, bed, avoid, by_depth):
    """The snuggest free corner for a part, as (x, y, width, depth, turned), or None."""
    m = PLATE_MARGIN
    corners = [(m, m)]
    for _, _, x1, y1 in avoid:
        corners += [(max(m, x1 + ZONE_GAP), m), (m, max(m, y1 + ZONE_GAP))]
    for _, x, y, pw, pd, _ in placed:
        right, back = x + pw + PLATE_GAP, y + pd + PLATE_GAP
        corners += [(right, y), (x, back), (right, m), (m, back)]
    best = None
    for turned in (False, True):
        a, b = (d, w) if turned else (w, d)
        for x, y in corners:
            if not usable(x, y, a, b, bed, avoid):
                continue
            if any(touching(x, y, a, b, px, py, pw, pd, PLATE_GAP) for _, px, py, pw, pd, _ in placed):
                continue
            score = (y + b, x + a) if by_depth else (x + a, y + b)
            if best is None or score < best[0]:
                best = score, (x, y, a, b, turned)
    return best and best[1]


def touching(x, y, w, d, px, py, pw, pd, gap):
    gap -= 1e-6
    return x < px + pw + gap and px < x + w + gap and y < py + pd + gap and py < y + d + gap


def usable(x, y, w, d, bed, avoid):
    m = PLATE_MARGIN - 1e-6
    return (x >= m and y >= m and x + w <= bed[0] - m and y + d <= bed[1] - m
            and not any(blocks((None, x, y, w, d, None), zone) for zone in avoid))


def centre(placed, bed, avoid):
    """Slide everything to the middle of the bed, as far as the unusable areas allow."""
    dx = (bed[0] - min(i[1] for i in placed) - max(i[1] + i[3] for i in placed)) / 2
    dy = (bed[1] - min(i[2] for i in placed) - max(i[2] + i[4] for i in placed)) / 2
    for mx, my in ((dx, dy), (dx, 0), (0, dy), (0, 0)):
        if all(usable(x + mx, y + my, w, d, bed, avoid) for _, x, y, w, d, _ in placed):
            break
    return [(part, x + mx, y + my, turned) for part, x, y, _, _, turned in placed]

def bed_shape(part, x, y, turned):
    _, (_, d, _), s = print_placement(part)
    s = s.copy()
    if turned:
        s.rotate(V(0, 0, 0), V(0, 0, 1), 90)
        s.translate(V(d, 0, 0))
    s.translate(V(x, y, 0))
    return s


def write_3mf(path, entries, title):
    """entries: [(name, color, material, mesh)]"""
    res, items = [], []
    for i, (name, color, material, mesh) in enumerate(entries):
        pts, tris = mesh.Topology
        mid, oid = i * 2 + 1, i * 2 + 2
        res.append(f'<basematerials id="{mid}"><base name={quoteattr(material)} '
                   f'displaycolor="{color.upper()}FF"/></basematerials>')
        verts = "".join(f'<vertex x="{p.x:.5f}" y="{p.y:.5f}" z="{p.z:.5f}"/>' for p in pts)
        faces = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in tris)
        res.append(f'<object id="{oid}" name={quoteattr(name)} type="model" pid="{mid}" pindex="0">'
                   f'<mesh><vertices>{verts}</vertices><triangles>{faces}</triangles></mesh></object>')
        items.append(f'<item objectid="{oid}"/>')
    head = '<?xml version="1.0" encoding="UTF-8"?>\n'
    model = (f'{head}<model unit="millimeter" xml:lang="en-US" '
             'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
             f'<metadata name="Title">{escape(title)}</metadata>'
             f'<resources>{"".join(res)}</resources><build>{"".join(items)}</build></model>')
    package = "http://schemas.openxmlformats.org/package/2006"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml",
                   f'{head}<Types xmlns="{package}/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
                   '</Types>')
        z.writestr("_rels/.rels",
                   f'{head}<Relationships xmlns="{package}/relationships">'
                   '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
                   'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        z.writestr("3D/3dmodel.model", model)


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "part"


def export(source, values, out_dir, name, bed, formats, edits=(), spools=None, split=False, avoid=(), reach=None, tower=None):
    """Write the requested files. Returns their paths plus how parts are laid out on each bed."""
    meta, _, _, design = load(source, values, edits)
    os.makedirs(out_dir, exist_ok=True)
    beds = plates(design, bed, spools, split, avoid, reach, tower)
    packed = [placed for placed, _ in beds]
    files = {"layout": [[{"id": p.id, "x": x, "y": y, "turned": t} for p, x, y, t in plate]
                        for plate in packed], "towers": [tower for _, tower in beds]}
    printed = [p for p in design.parts if p.make == "print"]

    def path(*bits):
        return os.path.join(out_dir, "-".join(bits))

    if "3mf" in formats:
        files["3mf"] = []
        for i, plate in enumerate(packed):
            bits = [f"plate{i + 1}", *(slug(p.name) for p, *_ in plate)][:4] if len(packed) > 1 else []
            f = path(name, *bits) + ".3mf"
            write_3mf(f, [(p.name, p.color, p.material, solid_mesh(bed_shape(p, x, y, t)))
                          for p, x, y, t in plate], meta.get("title", name))
            files["3mf"].append(f)
    if "stl" in formats:
        files["stl"] = []
        for part in printed:
            f = path(name, slug(part.id)) + ".stl"
            solid_mesh(print_placement(part)[2]).write(f)
            files["stl"].append(f)
    if "placed" in formats:  # turned the way they lie on the bed, for slicers that are only told a position
        files["placed"] = {}
        for part, _, _, turned in (item for plate in packed for item in plate):
            f = path(name, slug(part.id)) + ".stl"
            solid_mesh(bed_shape(part, 0, 0, turned)).write(f)
            files["placed"][part.id] = f
    if "step" in formats:
        import Import
        doc = FreeCAD.newDocument("export", hidden=True)
        try:
            objs = []
            for part in design.parts:
                o = doc.addObject("Part::Feature", "Part")
                o.Label, o.Shape = part.name, part.shape
                objs.append(o)
            files["step"] = [path(name) + ".step"]
            Import.export(objs, files["step"][0])
        finally:
            FreeCAD.closeDocument(doc.Name)
    return files


def stress_test(source, values, part, held, pushed, kg, direction, edits=()):
    _, _, _, design = load(source, values, edits)
    target = next((p for p in design.parts if p.id == part), None)
    if target is None:
        raise ValueError(f"There's no part called {part}")
    r = stress.analyse(target, held, pushed, float(kg), direction)
    for key, kind in (("nodes", "<f4"), ("tris", "<u4"), ("disp", "<f4"), ("stress", "<f4")):
        r[key] = b64(r[key], kind)
    return {"part": part, "material": target.material, **r}
