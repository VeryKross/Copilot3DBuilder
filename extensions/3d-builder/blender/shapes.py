"""Everything the rest of the engine asks of a shape, answered for Blender's meshes. engine/shapes.py answers the same for FreeCAD's solids.

This folder comes before engine/ on the path, so its shapes, kit and edits are the ones that build.py and printing.py find.
"""
import functools
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

MADE_IN = "blender"
CREASE = math.radians(20)       # surfaces that meet at more than this have an edge between them
BRIDGE_RADIUS = 4               # horizontal holes up to this radius print fine unsupported


def remembered(ask):
    """A shape never changes, so what's been worked out about it is kept with it."""
    @functools.wraps(ask)
    def call(solid):
        if ask.__name__ not in solid.known:
            solid.known[ask.__name__] = ask(solid)
        return solid.known[ask.__name__]
    return call


class Solid:
    """A closed mesh. face says which surface each triangle belongs to, and kinds describes those: {"kind": "Plane"}, a cylinder's radius and so on.

    Moving one gives a new one, so nothing is ever changed behind a design's back.
    """
    def __init__(self, points, tris, face=None, kinds=None):
        self.points, self.tris = np.asarray(points, float).reshape(-1, 3), np.asarray(tris, "i4").reshape(-1, 3)
        self.face = np.zeros(len(self.tris), "i4") if face is None else np.asarray(face, "i4")
        self.kinds, self.known = kinds or [{"kind": "Mesh"}], {}

    low = property(lambda self: self.points.min(0))
    high = property(lambda self: self.points.max(0))
    size = property(lambda self: np.ptp(self.points, axis=0))
    volume = property(lambda self: volume(self))

    def placed(self, m):
        """A copy moved by a 4x4 matrix."""
        m = np.asarray(m, float)
        tris = self.tris[:, ::-1] if np.linalg.det(m[:3, :3]) < 0 else self.tris
        grow = abs(np.linalg.det(m[:3, :3])) ** (1 / 3)

        def follow(k):
            k = dict(k)
            if "axis" in k:
                way = m[:3, :3] @ k["axis"]
                k["axis"], k["origin"] = way / np.linalg.norm(way), m[:3, :3] @ k["origin"] + m[:3, 3]
            if "radius" in k:
                k["radius"] *= grow
            return k
        even = np.allclose(m[:3, :3].T @ m[:3, :3], np.eye(3) * grow ** 2, atol=1e-6)      # a stretched cylinder isn't one any more
        return Solid(self.points @ m[:3, :3].T + m[:3, 3], tris, self.face, [follow(k) if even else {**({"sculpt": True} if k.get("sculpt") else {}), "kind": k["kind"] if k["kind"] == "Plane" else "Mesh"} for k in self.kinds])

    def moved(self, x=0, y=0, z=0):
        return self.placed(Matrix.Translation(np.array(x, float) if np.ndim(x) else (x, y, z)))

    def turned(self, axis, degrees, about=(0, 0, 0)):
        """Turned round an axis, given as "x", "y", "z" or a direction, through a point."""
        way = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}.get(axis, axis) if isinstance(axis, str) else axis
        spot = Matrix.Translation(about)
        return self.placed(spot @ Matrix.Rotation(math.radians(degrees), 4, Vector(way)) @ spot.inverted())

    def scaled(self, by, about=(0, 0, 0)):
        """Made larger or smaller, by one number or by three."""
        m = np.eye(4)
        m[[0, 1, 2], [0, 1, 2]] = by
        m[:3, 3] = np.asarray(about, float) * (1 - np.broadcast_to(np.asarray(by, float), 3))
        return self.placed(m)

    def mirrored(self, axis="x"):
        """The other way round, across the middle."""
        return self.scaled([-1 if a == axis else 1 for a in "xyz"])

    def __add__(self, other): return combine("UNION", self, [other])
    def __sub__(self, other): return combine("DIFFERENCE", self, [other])
    def __and__(self, other): return combine("INTERSECT", self, [other])


# ---------- Blender's own objects, which only live as long as it takes ----------

def to_object(solid, name="shape", offset=0):
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(solid.points))
    me.vertices.foreach_set("co", solid.points.astype("f4").ravel())
    me.loops.add(solid.tris.size)
    me.loops.foreach_set("vertex_index", solid.tris.ravel())
    me.polygons.add(len(solid.tris))
    me.polygons.foreach_set("loop_start", np.arange(0, solid.tris.size, 3, dtype="i4"))
    me.update(calc_edges=True)
    me.attributes.new("surface", "INT", "FACE").data.foreach_set("value", solid.face + offset)
    return bpy.data.objects.new(name, me)


def from_object(ob, kinds=None):
    """An object as it's shown, with its modifiers."""
    seen = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = seen.to_mesh()
    try:
        me.calc_loop_triangles()
        points, tris, polygon = np.empty(len(me.vertices) * 3, "f4"), np.empty(len(me.loop_triangles) * 3, "i4"), np.empty(len(me.loop_triangles), "i4")
        me.vertices.foreach_get("co", points)
        me.loop_triangles.foreach_get("vertices", tris)
        me.loop_triangles.foreach_get("polygon_index", polygon)
        face, tagged = None, me.attributes.get("surface")
        if tagged and kinds:
            face = np.empty(len(me.polygons), "i4")
            tagged.data.foreach_get("value", face)
            face = face[polygon]
    finally:
        seen.to_mesh_clear()
    return Solid(points.reshape(-1, 3), tris.reshape(-1, 3), face, kinds)


def discard(*things):
    for ob in things:
        mesh = ob.data
        bpy.data.objects.remove(ob)
        bpy.data.meshes.remove(mesh)


def combine(how, first, others):
    """UNION, DIFFERENCE or INTERSECT of closed meshes. Every triangle keeps the surface it came from."""
    others = [q for q in others if len(q.tris)]
    if not others or not len(first.tris):
        return first
    kinds, made = list(first.kinds), [to_object(first)]
    tools = bpy.data.collections.new("tools")
    for q in others:
        made.append(to_object(q, "tool", len(kinds)))
        tools.objects.link(made[-1])
        kinds += q.kinds
    bpy.context.scene.collection.objects.link(made[0])
    bpy.context.scene.collection.children.link(tools)
    m = made[0].modifiers.new("combine", "BOOLEAN")
    m.solver, m.operation, m.operand_type, m.collection = "MANIFOLD", how, "COLLECTION", tools
    try:
        out = from_object(made[0], kinds)
    finally:
        discard(*made)
        bpy.data.collections.remove(tools)
    # When it can't work with a shape, Blender hands back the first one untouched.
    if how != "DIFFERENCE" and len(out.tris) == len(first.tris) and np.array_equal(out.tris, first.tris) and not all(closed(q) for q in (first, *others)):
        raise ValueError("One of these shapes isn't closed, so they can't be combined")
    return trimmed(out)


def trimmed(solid):
    """Without triangles that have collapsed to a line, or surfaces that nothing is left of."""
    points, tris = weld(solid)
    keep = (tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 2] != tris[:, 0])
    used, face = np.unique(solid.face[keep], return_inverse=True)
    return Solid(points, tris[keep], face, [solid.kinds[i] for i in used]) if len(used) else Solid([], [])


def creased(solid):
    """The same shape with a surface of its own for each area that has an edge all round it."""
    _, t = weld(solid)
    ends = np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), axis=1).astype("i8") @ [int(t.max()) + 1, 1]
    of, order = np.tile(np.arange(len(t)), 3), np.argsort(ends, kind="stable")
    ends, of, way = ends[order], of[order], normals(solid)[0]
    pair = np.flatnonzero(ends[:-1] == ends[1:])
    a, b = of[pair], of[pair + 1]
    gentle = np.einsum("ij,ij->i", way[a], way[b]) > math.cos(CREASE)
    links = np.stack([a[gentle], b[gentle], b[gentle]], 1)
    _, face = np.unique(pieces(links, len(t)), return_inverse=True)
    face = face.reshape(-1)
    first = np.unique(face, return_index=True)[1]
    bent = np.bincount(face, np.einsum("ij,ij->i", way, way[first][face]) < 1 - 1e-6)
    return Solid(solid.points, solid.tris, face, [{"kind": "Mesh" if q else "Plane"} for q in bent])


# ---------- measuring ----------

def corners_of(solid):
    return (solid.points[solid.tris[:, k]] for k in range(3))


@remembered
def volume(solid):
    a, b, c = corners_of(solid)
    return float(np.einsum("ij,ij->", a, np.cross(b, c))) / 6


@remembered
def centre(solid):
    a, b, c = corners_of(solid)
    each = np.einsum("ij,ij->i", a, np.cross(b, c))
    return (((a + b + c) * each[:, None]).sum(0) / 4 / each.sum()).tolist()


@remembered
def inertia(solid):
    """About its centre of mass, for a density of 1."""
    middle = np.array(centre(solid))
    a, b, c = (q - middle for q in corners_of(solid))
    each = np.einsum("ij,ij->i", a, np.cross(b, c))
    whole = a + b + c
    spread = sum(np.einsum("i,ij,ik->jk", each, q, q) for q in (a, b, c, whole)) / 120
    return np.eye(3) * np.trace(spread) - spread


def bounds(solid):
    return [solid.low.tolist(), solid.high.tolist()]


def weld(solid):
    """(points, triangles) with points in the same place made one, as they'll be in an STL."""
    points, at = np.unique(solid.points.astype("f4"), axis=0, return_inverse=True)
    return points.astype(float), at.reshape(-1)[solid.tris]


@remembered
def closed(solid):
    """Does every edge belong to two triangles that face the same way?"""
    t = weld(solid)[1]
    ends = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]).astype("i8")
    ends = ends[ends[:, 0] != ends[:, 1]]
    n = int(t.max()) + 1
    there, back = np.sort(ends[:, 0] * n + ends[:, 1]), np.sort(ends[:, 1] * n + ends[:, 0])
    return bool((there == back).all() and (np.diff(there) > 0).all())


def pieces(tris, count):
    """For each point, the number of the connected piece it's in."""
    root, ends = np.arange(count), np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]]])
    while True:
        least, new = np.minimum(root[ends[:, 0]], root[ends[:, 1]]), root.copy()
        for k in (0, 1):
            np.minimum.at(new, ends[:, k], least)
            np.minimum.at(new, root[ends[:, k]], least)
        new = new[new]
        if (new == root).all():
            return root
        root = new


def tree_of(solid):
    return BVHTree.FromPolygons(solid.points.tolist(), solid.tris.tolist(), all_triangles=True)


@remembered
def solids(solid):
    """How many separate pieces it's in. A skin that's inside out is a hollow in one of them."""
    points, t = weld(solid)
    a, b, c = corners_of(solid)
    return int((np.bincount(pieces(t, len(points))[t[:, 0]], np.einsum("ij,ij->i", a, np.cross(b, c)) / 6) > 1e-3).sum())


def trouble(part):
    """What's wrong with a part's shape, or None."""
    s = part.shape
    if not closed(s):
        points, t = weld(s)
        ends, sides = np.unique(np.sort(np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]]), axis=1), axis=0, return_counts=True)
        if (sides % 2).any():
            return "isn't watertight"
        spot = points[ends[sides > 2][0]].mean(0) if (sides > 2).any() else points[0]
        return "only touches itself along an edge, at ({:.0f}, {:.0f}, {:.0f}). Overlap it there, or leave a gap".format(*spot)
    if solids(s) != 1:
        return f"is {solids(s)} separate pieces"
    # A sculpt's finest tips can fold a triangle or two. Slicers don't mind those, but they do mind a surface that runs through itself.
    return "has a self-intersecting mesh" if crossings(s) > (len(s.tris) / 20_000 if sculpted(part) else 0) else None


@remembered
def crossings(solid):
    """How many pairs of triangles pass through each other, and don't just touch."""
    tree = tree_of(solid)
    pairs = np.array([(i, j) for i, j in tree.overlap(tree) if i < j and not {*solid.tris[i].tolist()} & {*solid.tris[j].tolist()}], int).reshape(-1, 2)
    if not len(pairs):
        return 0
    corners = solid.points[solid.tris]

    def through(one, other):
        """Does an edge of one go well through the inside of the other?"""
        a, b, c = (other[:, k] for k in range(3))
        up = np.cross(b - a, c - a)
        up /= np.maximum(np.linalg.norm(up, axis=1), 1e-12)[:, None]
        far, hit = np.einsum("nkj,nj->nk", one - a[:, None], up), np.zeros(len(one), bool)
        for k in range(3):
            d0, d1 = far[:, k], far[:, (k + 1) % 3]
            passes = (d0 * d1 < 0) & (np.minimum(np.abs(d0), np.abs(d1)) > 1e-3)
            spot = one[:, k] + (one[:, (k + 1) % 3] - one[:, k]) * (d0 / np.where(passes, d0 - d1, 1))[:, None]
            inside = np.min([np.einsum("ij,ij->i", np.cross(q - o, spot - o), up) / np.maximum(np.linalg.norm(q - o, axis=1), 1e-12) for o, q in ((a, b), (b, c), (c, a))], axis=0)
            hit |= passes & (inside > 1e-3)
        return hit
    return int((through(corners[pairs[:, 0]], corners[pairs[:, 1]]) | through(corners[pairs[:, 1]], corners[pairs[:, 0]])).sum())


def overlap(a, b):
    if (a.low > b.high).any() or (b.low > a.high).any():
        return 0.0
    both = combine("INTERSECT", a, [b])
    return abs(volume(both)) if len(both.tris) else 0.0


def gap(a, b):
    """About how far apart two shapes are."""
    def nearest(p, q):
        tree = tree_of(q)
        spots = np.concatenate([p.points, p.points[p.tris].mean(1)])
        near = np.maximum(np.maximum(q.low - spots, spots - q.high), 0)       # those far from the other shape's box can't be the closest
        order = np.argsort((near ** 2).sum(1))[:20_000]
        return min(tree.find_nearest(Vector(s))[3] for s in spots[order].tolist())
    return min(nearest(a, b), nearest(b, a))


def sculpted(part):
    s = part.shape
    carved = np.array([bool(k.get("sculpt")) for k in s.kinds])[s.face]
    a, b, c = corners_of(s)
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    return bool(area[carved].sum() > area.sum() * 0.01)


# ---------- moving ----------

def settle(part):
    if not isinstance(part.shape, Solid):
        raise ValueError(f"{part.name} needs a shape from the kit, such as box(...) or a Sculpt's solid()")
    if not len(part.shape.tris):
        raise ValueError(f"There's nothing left of {part.name}")


def swung(shape, joint, at):
    """A copy, moved as far along a joint as at says."""
    if joint.kind == "revolute":
        return shape.turned(joint.axis, at, joint.anchor)
    way = np.asarray(joint.axis, float)
    return shape.moved(way / np.linalg.norm(way) * at)


def print_placement(part):
    """How a part lies on the bed, with its corner at the origin: (4x4 matrix, size, shape). Remembered on the part."""
    if not hasattr(part, "placed"):
        axis, deg = part.print_rot
        turn = np.array(Matrix.Rotation(math.radians(deg), 4, Vector(axis)))
        points = part.shape.points @ turn[:3, :3].T
        turn[:3, 3] = -points.min(0)
        part.placed = turn, np.ptp(points, axis=0).tolist(), part.shape.placed(turn)
    return part.placed


def on_bed(part, x, y, turned):
    _, (_, d, _), s = print_placement(part)
    return (s.turned("z", 90).moved(d) if turned else s).moved(x, y)


# ---------- triangles ----------

def mesh(solid):
    """(points, triangles)"""
    return solid.points, solid.tris


def surfaces(solid):
    """mesh(), plus the number of the surface each triangle belongs to, so creases can be told from curves."""
    return solid.points, solid.tris, solid.face


def normals(solid):
    """(direction, area) of each triangle."""
    a, b, c = corners_of(solid)
    way = np.cross(b - a, c - a)
    length = np.linalg.norm(way, axis=1)
    return way / np.maximum(length, 1e-12)[:, None], length / 2


def is_hole(solid, i):
    """Does a cylinder's surface face its own axis?"""
    k, mine = solid.kinds[i], solid.face == i
    middle = solid.points[solid.tris[mine]].mean(1) - k["origin"]
    out = middle - np.outer(middle @ k["axis"], k["axis"])
    return float((normals(solid)[0][mine] * out).sum()) < 0


def skins(solid):
    """Triangles of each surface that might need supports. Small horizontal holes don't."""
    for i, k in enumerate(solid.kinds):
        mine = solid.face == i
        if mine.any() and not (k["kind"] == "Cylinder" and k["radius"] <= BRIDGE_RADIUS and is_hole(solid, i)):
            yield solid.points[solid.tris[mine]]


def corners(hull):
    return hull.points if isinstance(hull, Solid) else np.asarray(hull, float).reshape(-1, 3)


def thinnest(tris, rays=4000):
    """Smallest straight-through thickness between roughly parallel faces. A sculpt has so many that a stray spot, such as the rim of a hole, says nothing, so it takes a small patch."""
    way = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    size = np.linalg.norm(way, axis=1)
    tris, way, size = tris[size > 1e-9], (way / np.maximum(size, 1e-12)[:, None])[size > 1e-9], size[size > 1e-9]
    tree = BVHTree.FromPolygons(tris.reshape(-1, 3).tolist(), np.arange(len(tris) * 3).reshape(-1, 3).tolist(), all_triangles=True)
    pick = np.unique(np.concatenate([np.argsort(-size)[:1500], np.linspace(0, len(tris) - 1, rays - 1500).astype(int)]))
    found = []
    for i in pick.tolist():
        into, spot, gone = Vector((-way[i]).tolist()), Vector(tris[i].mean(0).tolist()), 0.0
        for _ in range(8):
            _, normal, _, d = tree.ray_cast(spot + into * 1e-3, into)
            if d is None:
                break
            gone += d + 1e-3
            if normal.dot(into) > 0.95:
                found.append(gone)
                break
            spot += into * (d + 1e-3)
    found.sort()
    return found[len(found) // 500 if len(tris) > 20_000 else 0] if found else None


# ---------- the view ----------

@remembered
def view(solid):
    """What the viewer draws: triangles by surface, edge lines and corners, as arrays."""
    order = np.argsort(solid.face, kind="stable")
    tris, face = solid.tris[order], solid.face[order]
    way, area = normals(solid)
    way, area = way[order], area[order]
    # Each surface gets points of its own, so shading is smooth within one and sharp between two.
    key, idx = np.unique(np.repeat(face, 3).astype("i8") * len(solid.points) + tris.ravel(), return_inverse=True)
    pos, faces = solid.points[key % len(solid.points)], []
    middle = solid.points[tris].mean(1)
    for i, k in enumerate(solid.kinds):
        a, b = np.searchsorted(face, [i, i + 1])
        if a == b:
            continue
        info = {"start": int(a) * 3, "count": int(b - a) * 3, "kind": k["kind"], "area": round(float(area[a:b].sum()), 3),
                "center": np.average(middle[a:b], axis=0, weights=np.maximum(area[a:b], 1e-12)).round(5).tolist()}
        if k["kind"] == "Plane":
            mean = (way[a:b] * area[a:b, None]).sum(0)
            info["normal"] = (mean / max(np.linalg.norm(mean), 1e-12)).round(5).tolist()
        elif k["kind"] == "Cylinder":
            info.update(radius=round(float(k["radius"]), 4), axis=np.round(k["axis"], 5).tolist(), origin=np.round(k["origin"], 5).tolist(), hole=is_hole(solid, i))
        elif k["kind"] == "Sphere":
            info["radius"] = round(float(k["radius"]), 4)
        faces.append(info)
    lines, ends = edges(solid)
    return {"pos": pos.astype("<f4"), "idx": idx.astype("<u4"), "faces": faces, "edges": lines.astype("<f4"), "verts": ends.astype("<f4")}


def edges(solid):
    """Lines where two surfaces meet at an angle, as (n, 2, 3), and the corners where three do."""
    n = len(solid.points)
    least, most = np.full(n, len(solid.kinds)), np.full(n, -1)
    for k in range(3):
        np.minimum.at(least, solid.tris[:, k], solid.face)
        np.maximum.at(most, solid.tris[:, k], solid.face)
    border = (least != most)[solid.tris].any(axis=1)              # a sculpt can have a million triangles, and nearly all of them are inside one surface
    t, face, way = solid.tris[border].astype("i8"), solid.face[border], normals(solid)[0][border]
    if not len(t):
        return np.empty((0, 2, 3)), np.empty((0, 3))
    ends = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
    of = np.tile(np.arange(len(t)), 3)
    key = np.sort(ends, axis=1) @ [n, 1]
    order = np.argsort(key, kind="stable")
    key, of = key[order], of[order]
    pair = np.flatnonzero(key[:-1] == key[1:])
    a, b = of[pair], of[pair + 1]
    sharp = (face[a] != face[b]) & (np.einsum("ij,ij->i", way[a], way[b]) < math.cos(CREASE))
    where = key[pair[sharp]]
    lines = solid.points[np.stack([where // n, where % n], 1)]
    met = np.unique(np.stack([t.ravel(), np.repeat(face, 3)], 1), axis=0)
    count = np.bincount(met[:, 0], minlength=n)
    return lines, solid.points[count >= 3]


def write_step(path, parts):
    raise ValueError("STEP files need a design made in FreeCAD. This one was made in Blender, so use STL or 3MF")
