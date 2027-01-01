"""What a design.py made in Blender describes an object with: sculpts, and plain shapes to go with them. engine/kit.py is its counterpart for FreeCAD.

Units are millimetres and degrees, Z is up, and points are numpy arrays or plain (x, y, z).
"""
import hashlib
import json
import math
import os
import types
import zipfile
from xml.etree import ElementTree

import bmesh
import bpy
import numpy as np
import openvdb as vdb
from mathutils import Vector, geometry

from parts import Design, Grip, Joint, Load, Param, Part, Step, Supply, palette as _palette  # noqa: F401
from scales import cover as _cover
from shapes import CREASE, Solid, closed, combine, corners_of, creased, crossings, discard, from_object, solids, to_object, tree_of, trimmed, volume, weld, pieces as _pieces

FINE = 0.02            # mm that a flat facet may stray from the curve it stands for
HERE = None            # folder of the design being built; set by build.load


def V(x=0, y=0, z=0):
    return np.array([x, y, z], float)


def unit(v):
    v = np.asarray(v, float)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def _around(r):
    """How many flat sides make a circle of this radius look round."""
    return int(np.clip(math.ceil(math.pi / math.acos(1 - min(FINE / max(r, 0.05), 0.5)) / 8) * 8, 24, 360))


def _frame(axis):
    """Two directions across an axis, and the axis."""
    w = unit(axis)
    u = unit(np.cross(w, V(1) if abs(w[0]) < 0.8 else V(0, 1)))
    return u, np.cross(w, u), w


def _runs(outline):
    """Which surface each side of a closed outline makes: sides that bend gently into each other share one. Gives (numbers, [is it straight])."""
    way = unit(np.roll(outline, -1, axis=0) - outline)
    corner = np.einsum("ij,ij->i", way, np.roll(way, 1, axis=0)) < math.cos(CREASE)        # at the start of each side
    first = int(np.argmax(corner))
    turn = np.roll(np.arange(len(outline)), -first)
    of = np.empty(len(outline), int)
    of[turn] = np.maximum(np.cumsum(corner[turn]) - 1, 0)
    return of, [bool((way[of == i] @ way[of == i][0] > 1 - 1e-9).all()) for i in range(of.max() + 1)]


# ---------- plain shapes ----------

def box(x0, y0, z0, x1, y1, z1):
    (x0, x1), (y0, y1), (z0, z1) = sorted((x0, x1)), sorted((y0, y1)), sorted((z0, z1))
    return prism([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], z0, z1)


def rounded_box(w, d, h, r, z=0):
    """Box centred on X/Y with rounded vertical corners, sitting at height z."""
    r = min(r, w / 2 - 0.01, d / 2 - 0.01)
    if r <= 0.01:
        return box(-w / 2, -d / 2, z, w / 2, d / 2, z + h)
    n = _around(r) // 4
    turn = [math.pi / 2 * i / n for i in range(n + 1)]
    outline = [(cx * (w / 2 - r) + r * math.cos(q + t), cy * (d / 2 - r) + r * math.sin(q + t))
               for cx, cy, q in ((1, 1, 0), (-1, 1, math.pi / 2), (-1, -1, math.pi), (1, -1, math.pi * 1.5)) for t in turn]
    corner = [{"kind": "Cylinder", "radius": r, "axis": V(0, 0, 1), "origin": V(cx * (w / 2 - r), cy * (d / 2 - r), z)} for cx, cy in ((1, 1), (-1, 1), (-1, -1), (1, -1))]
    kinds = [k for c in corner for k in (c, {"kind": "Plane"})]
    return _extruded([outline], z, z + h, [2 * q + (i == n) for q in range(4) for i in range(n + 1)], kinds)


def prism(outline, z0, z1, holes=()):
    """An outline of (x, y) points made solid between two heights. holes are outlines too."""
    return _extruded([outline, *holes], z0, z1)


def prism_x(yz, x0, x1):
    """A side profile of (y, z) points made solid from x0 to x1."""
    return prism(yz, min(x0, x1), max(x0, x1)).placed([[0, 0, 1, 0], [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 0, 1]])


def _extruded(loops, z0, z1, side=None, kinds=None):
    loops = [np.asarray(q, float) for q in loops]
    loops = [q[:-1] if np.allclose(q[0], q[-1]) else q for q in loops]

    def way(q):
        return float(np.sum(q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1]))
    loops = [q if (way(q) > 0) == (i == 0) else q[::-1] for i, q in enumerate(loops)]
    flat = np.vstack(loops)
    n, start, walls = len(flat), 0, []
    for q in loops:
        i = np.arange(len(q)) + start
        k = np.roll(i, -1)
        walls += [np.stack([i, k, k + n], 1), np.stack([i, k + n, i + n], 1)]
        start += len(q)
    cap = np.array(geometry.tessellate_polygon([[Vector((*p, 0)) for p in q.tolist()] for q in loops]), "i4")
    a, b, c = (flat[cap[:, k]] for k in range(3))
    turned = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0]) < 0
    cap[turned] = cap[turned][:, ::-1]
    if kinds is None:
        side, kinds = [], []
        for q in loops:
            of, straight = _runs(q)
            side += (of + len(kinds)).tolist()
            kinds += [{"kind": "Plane" if k else "Mesh"} for k in straight]
    walls_face, start = [], 0
    for q in loops:
        walls_face += [np.array(side[start:start + len(q)])] * 2
        start += len(q)
    points = np.vstack([np.c_[flat, np.full(n, z0)], np.c_[flat, np.full(n, z1)]])
    return Solid(points, np.vstack([*walls, cap[:, ::-1], cap + n]),
                 np.concatenate([*walls_face, np.full(len(cap), len(kinds)), np.full(len(cap), len(kinds) + 1)]), [*kinds, {"kind": "Plane"}, {"kind": "Plane"}])


def lathe(profile, sides=None):
    """A closed outline of (radius, height) points, turned round the Z axis."""
    p = np.asarray(profile, float)
    p = p[:-1] if np.allclose(p[0], p[-1]) else p
    if float(np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1])) < 0:
        p = p[::-1]
    m, n = len(p), sides or _around(p[:, 0].max())
    a = np.arange(n) * 2 * math.pi / n
    points = np.stack([np.outer(np.cos(a), p[:, 0]), np.outer(np.sin(a), p[:, 0]), np.tile(p[:, 1], (n, 1))], -1).reshape(-1, 3)
    onto = np.arange(n * m).reshape(n, m)
    onto[:, p[:, 0] < 1e-9] = onto[0, p[:, 0] < 1e-9]         # points on the axis are all one point
    of, straight = _runs(p)
    tris, face, kinds = [], [], [{"kind": "Mesh"} for _ in straight]
    for j in range(m):
        k = (j + 1) % m
        (r0, z0), (r1, z1) = p[j], p[k]
        if r0 < 1e-9 and r1 < 1e-9:
            continue
        i0, i1 = onto[:, j], onto[:, k]
        q0, q1 = np.roll(i0, -1), np.roll(i1, -1)
        tris += [t for t, there in ((np.stack([i0, q0, q1], 1), r0 >= 1e-9), (np.stack([i0, q1, i1], 1), r1 >= 1e-9)) if there]
        face += [np.full(n, of[j])] * (int(r0 >= 1e-9) + int(r1 >= 1e-9))
        if straight[of[j]]:
            kinds[of[j]] = {"kind": "Plane"} if abs(z0 - z1) < 1e-9 else {"kind": "Cylinder", "radius": r0, "axis": V(0, 0, 1), "origin": V(0, 0, z0)} if abs(r0 - r1) < 1e-9 else {"kind": "Cone"}
    return trimmed(_tidied(Solid(points, np.vstack(tris), np.concatenate(face), kinds)))


def _tidied(s):
    """Without points nothing uses."""
    used, tris = np.unique(s.tris, return_inverse=True)
    return Solid(s.points[used], tris, s.face, s.kinds)


def _standing(solid, start, axis):
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2] = _frame(axis)
    m[:3, 3] = start
    return solid.placed(m)


def cyl(start, axis, r, length):
    return cone(start, axis, r, r, length)


def cone(start, axis, r0, r1, length):
    return _standing(lathe([(0, 0), (r0, 0), (r1, length), (0, length)], _around(max(r0, r1))), start, axis)


def ball(centre, r):
    """A sphere, or an egg if r is three numbers."""
    size = np.broadcast_to(np.asarray(r, float), 3)
    n = _around(size.max()) // 2
    turn = [math.pi * i / n - math.pi / 2 for i in range(n + 1)]
    s = lathe([(math.cos(t) if 0 < i < n else 0, math.sin(t)) for i, t in enumerate(turn)], 2 * n)
    s = Solid(s.points, s.tris, None, [{"kind": "Sphere", "radius": 1.0}])
    return s.scaled(size).moved(centre)


def ring(centre, axis, r, thick):
    """A torus: r to the middle of a bar that's thick mm in radius."""
    n = _around(thick)
    s = lathe([(r + thick * math.cos(2 * math.pi * i / n), thick * math.sin(2 * math.pi * i / n)) for i in range(n)], _around(r + thick))
    return _standing(Solid(s.points, s.tris, None, [{"kind": "Torus"}]), centre, axis)


def hull(points):
    """The convex shape round some points or shapes, as if wrapped tightly. Good for blunt braces, and for a Part's hulls."""
    spots = np.vstack([q.points if isinstance(q, Solid) else np.atleast_2d(q) for q in (points if isinstance(points, (list, tuple)) else [points])])
    bm = bmesh.new()
    for p in np.unique(spots.round(5), axis=0):
        bm.verts.new(p)
    made = bmesh.ops.convex_hull(bm, input=bm.verts[:], use_existing_faces=False)
    bmesh.ops.delete(bm, geom=list({v for v in (*made["geom_interior"], *made["geom_unused"]) if isinstance(v, bmesh.types.BMVert)}), context="VERTS")
    bm.verts.index_update()
    s = Solid([v.co[:] for v in bm.verts], [[v.index for v in f.verts] for f in bm.faces])
    bm.free()
    return creased(s if volume(s) > 0 else Solid(s.points, s.tris[:, ::-1]))


def fuse(first, *rest):
    return combine("UNION", first, rest)


def cut(first, *rest):
    return combine("DIFFERENCE", first, rest)


def common(first, *rest):
    for q in rest:
        first = combine("INTERSECT", first, [q])
    return first


# ---------- curves ----------

def curve(points, n=None):
    """A smooth line through rows of numbers, evenly spaced along x, y and z. Extra columns, such as a radius, come along."""
    p = np.asarray(points, float)
    if len(p) == 2:
        return p[0] + (p[1] - p[0]) * np.linspace(0, 1, n or 2)[:, None]
    q, out = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]]), []
    for i in range(1, len(q) - 2):
        p0, p1, p2, p3 = q[i - 1:i + 3]
        k = [0.0]
        for a, b in ((p0, p1), (p1, p2), (p2, p3)):
            k.append(k[-1] + max(np.linalg.norm((b - a)[:3]) ** 0.5, 1e-4))
        t = np.linspace(k[1], k[2], 80, endpoint=False)[:, None]

        def mix(a, b, i, j):
            return ((k[j] - t) * a + (t - k[i]) * b) / (k[j] - k[i])
        a1, a2, a3 = mix(p0, p1, 0, 1), mix(p1, p2, 1, 2), mix(p2, p3, 2, 3)
        out.append(mix(mix(a1, a2, 0, 2), mix(a2, a3, 1, 3), 1, 2))
    c = np.vstack([*out, p[-1:]])
    run = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c[:, :3], axis=0), axis=1))]
    at = np.linspace(0, run[-1], n or max(8, int(run[-1])))
    return np.stack([np.interp(at, run, c[:, j]) for j in range(c.shape[1])], 1)


def frames(path, up=None):
    """At each point of a path: the way it's heading, up, and sideways. Without an up, it's carried along so nothing twists."""
    way = unit(np.gradient(np.asarray(path, float), axis=0))
    if up is not None:
        h = np.broadcast_to(np.asarray(up, float), way.shape)
        rise = unit(h - (h * way).sum(1, keepdims=True) * way)
    else:
        rise = [_frame(way[0])[0]]
        for d in way[1:]:
            rise.append(unit(rise[-1] - d * (rise[-1] @ d)))
        rise = np.array(rise)
    return way, rise, np.cross(way, rise)


def skin(rings):
    """A closed skin over an array of rings (n, m, 3), for shapes you work out yourself."""
    rings = np.asarray(rings, float)
    n, m = rings.shape[:2]
    i, j = np.meshgrid(np.arange(n - 1), np.arange(m), indexing="ij")
    a, b, c, d = (q.ravel() for q in (i * m + j, i * m + (j + 1) % m, (i + 1) * m + (j + 1) % m, (i + 1) * m + j))
    k = np.arange(m)
    tris = np.vstack([np.stack([a, b, c], 1), np.stack([a, c, d], 1), np.stack([(k + 1) % m, k, np.full(m, n * m)], 1),
                      np.stack([(n - 1) * m + k, (n - 1) * m + (k + 1) % m, np.full(m, n * m + 1)], 1)])
    s = Solid(np.vstack([rings.reshape(-1, 3), rings[0].mean(0), rings[-1].mean(0)]), tris)
    return s if volume(s) > 0 else Solid(s.points, s.tris[:, ::-1])


def tube(path, radii, sides=None):
    """A smooth round tube through points. radii is one number, or one for each point."""
    p = np.asarray(path, float)
    c = curve(np.c_[p, np.broadcast_to(np.asarray(radii, float), len(p))], None if len(p) > 2 else 2)
    _, up, side = frames(c[:, :3])
    n = sides or _around(c[:, 3].max())
    a = np.arange(n) * 2 * math.pi / n
    return creased(skin(c[:, None, :3] + c[:, 3, None, None] * (up[:, None] * np.cos(a)[None, :, None] + side[:, None] * np.sin(a)[None, :, None])))


def strand(path, width, thick, up, swell=0.35, tip=0.3, groove=0.25):
    """A flame-shaped lock: it swells, then tapers to a point. For hair, feathers, leaves, claws and fins. Width runs across up."""
    c = curve(path, 36)
    _, rise, side = frames(c, up)
    t = np.linspace(0, 1, len(c))
    f = np.where(t < swell, 0.72 + 0.28 * np.sin(t / swell * math.pi / 2), np.cos((t - swell) / (1 - swell) * math.pi / 2) ** 0.8)
    a = np.linspace(0, 2 * math.pi, 20, endpoint=False)
    x = np.cos(a)[None] * (tip + max(width / 2 - tip, 0) * f)[:, None]
    y = (np.sin(a) * (1 - groove * np.exp(-(np.cos(a) / 0.28) ** 2)))[None] * (tip + max(thick / 2 - tip, 0) * f ** 0.8)[:, None]
    return skin(c[:, None] + side[:, None] * x[..., None] + rise[:, None] * y[..., None])


# ---------- sculpting ----------

class Sculpt:
    """Clay on a grid. Add and carve soft shapes, which flow into each other by blend mm, then take the solid().

    low, high   corners of the space to work in. Leave a few mm round the finished shape
    detail      size of the grid in mm: the finest thing it can hold is about twice this. 0.3 to 0.5 suits a 0.4 mm nozzle, and 1 is quick for trying out
    mirror      with mirror=True, a shape is added again on the other side of x = 0
    """
    def __init__(self, low, high, detail=0.4):
        self.low, self.step = np.asarray(low, float), float(detail)
        self.count = np.ceil((np.asarray(high, float) - self.low) / self.step).astype(int) + 1
        if np.prod(self.count.astype(float)) > 4e8:
            raise ValueError(f"A sculpt this large needs a coarser detail than {detail:g} mm, about {(np.prod(np.asarray(high, float) - self.low) / 3e8) ** (1 / 3):.2f}")
        self.a = np.full(self.count, 50.0, np.float32)      # distance to the surface, less than zero inside

    # --- the grid ---

    def _window(self, low, high):
        a = np.clip(np.floor((np.asarray(low) - self.low) / self.step).astype(int), 0, self.count)
        return a, np.clip(np.ceil((np.asarray(high) - self.low) / self.step).astype(int) + 1, 0, self.count)

    def _grid(self, a, b):
        return np.meshgrid(*[(np.arange(i, j) * self.step + o).astype(np.float32) for i, j, o in zip(a, b, self.low)], indexing="ij", sparse=True)

    def _blend(self, a, b, d, k, cut):
        s = tuple(slice(i, j) for i, j in zip(a, b))
        was = -self.a[s] if cut else self.a[s]
        now = np.minimum(was, d)
        if k > 0:
            h = np.maximum(k - np.abs(was - d), 0) / k
            now = now - h * h * k / 4
        self.a[s] = -now if cut else now

    # --- shapes ---

    def ball(self, centre, r, blend=1.0, cut=False, turn=None, mirror=False):
        """A ball, or an egg if r is three numbers. turn is a 3x3 matrix whose rows are the egg's own directions."""
        c, r = np.asarray(centre, float), np.broadcast_to(np.asarray(r, float), 3)
        pad = r.max() + blend + 3 * self.step
        a, b = self._window(c - pad, c + pad)
        if (b > a).all():
            g = [q - o for q, o in zip(self._grid(a, b), c)]
            if turn is not None:
                g = [sum(turn[i][j] * g[j] for j in range(3)) for i in range(3)]
            k0 = np.sqrt(sum((q / s) ** 2 for q, s in zip(g, r)))
            k1 = np.sqrt(sum((q / s ** 2) ** 2 for q, s in zip(g, r)))
            self._blend(a, b, np.where(k1 < 1e-6, -r.min(), k0 * (k0 - 1) / np.maximum(k1, 1e-6)).astype(np.float32), blend, cut)
        return self.ball(c * (-1, 1, 1), r, blend, cut, None if turn is None else np.asarray(turn) * (-1, 1, 1)) if mirror else self

    def limb(self, path, radii, blend=1.0, cut=False, mirror=False, smooth=True):
        """A rounded limb through points, with a radius at each. With smooth=False it goes straight from one to the next."""
        p = np.asarray(path, float)
        c = np.c_[p, np.broadcast_to(np.asarray(radii, float), len(p))]
        if smooth and len(p) > 2:
            c = curve(c, min(8 * len(p), 64))
        q, r = c[:, :3], np.maximum(c[:, 3], 0.2)
        pad = r.max() + blend + 3 * self.step
        a, b = self._window(q.min(0) - pad, q.max(0) + pad)
        if (b > a).all():
            best = np.full(b - a, 50.0, np.float32)
            for p0, p1, r0, r1 in zip(q, q[1:], r, r[1:]):
                pad = max(r0, r1) + blend + 3 * self.step
                i, j = self._window(np.minimum(p0, p1) - pad, np.maximum(p0, p1) + pad)
                if (j <= i).any():
                    continue
                d = (p1 - p0).astype(np.float32)
                off = [x - np.float32(o) for x, o in zip(self._grid(i, j), p0)]
                t = np.clip(sum(x * y for x, y in zip(off, d)) / max(float(d @ d), 1e-9), 0, 1)
                near = np.sqrt(sum((x - t * y) ** 2 for x, y in zip(off, d))) - (np.float32(r0) + np.float32(r1 - r0) * t)
                here = tuple(slice(m - o, n - o) for m, n, o in zip(i, j, a))
                best[here] = np.minimum(best[here], near)
            self._blend(a, b, best, blend, cut)
        return self.limb(p * (-1, 1, 1), radii, blend, cut, False, smooth) if mirror else self

    def add(self, solid, blend=0.5, cut=False, mirror=False):
        """Any closed shape: a strand, a skin, a tube, or something plain."""
        band = max(6, int(blend / self.step) + 3)
        grid = vdb.FloatGrid.createLevelSetFromPolygons((solid.points - self.low).astype(np.float32), solid.tris.astype(np.uint32), np.empty((0, 4), np.uint32),
                                                        vdb.createLinearTransform(self.step), band)
        pad = (band + 1) * self.step
        a, b = self._window(solid.low - pad, solid.high + pad)
        if (b > a).all():
            d = np.empty(b - a, np.float32)
            grid.copyToArray(d, tuple(int(i) for i in a))
            self._blend(a, b, d, blend, cut)
        return self.add(solid.mirrored(), blend, cut) if mirror else self

    def carve(self, solid, blend=0.0, mirror=False):
        """Take a shape away, such as room for a light or a peg."""
        return self.add(solid, blend, True, mirror)

    def merge(self, other, blend=1.0):
        """Another Sculpt over the same space, for parts that shouldn't flow into each other until they're finished."""
        if (other.count != self.count).any() or other.step != self.step:
            raise ValueError("Both sculpts need the same space and detail")
        for i in range(0, self.count[0], 16):
            self._blend((i, 0, 0), (min(i + 16, self.count[0]), *self.count[1:]), other.a[i:i + 16], blend, False)
        return self

    # --- the surface ---

    def texture(self, raised, reach=3.0):
        """Raise the surface by raised(x, y, z) mm wherever it says, for scales, fur or bark. Keep it gentler than about 45 degrees."""
        for i in range(0, self.count[0], 16):
            j = min(i + 16, self.count[0])
            part = self.a[i:j]
            near = np.abs(part) < reach
            if near.any():
                x, y, z = self._grid((i, 0, 0), (j, *self.count[1:]))
                part[near] -= np.broadcast_to(raised(x, y, z), part.shape)[near]
        return self

    def scales(self, lie, width=4, raised=None, where=None, keel=0.35, seed=1):
        """Cover the surface in overlapping scales, in rows that stay even from head to tail.

        lie     which way their tips point: a direction, or paths through the body, limbs and tail with a radius at each point, as limb() takes
        width   how wide each is, in mm
        raised  how far they stand up, in mm. Without it, a fifth of their width
        where   how much of a scale there is at x, y, z: 1 for all of it, and 0 for bare skin
        keel    the ridge down the middle. 0 leaves it out, as on a fish

        width, raised and where can be functions of x, y, z, as in texture(), and lie one that gives three directions.
        """
        self.a -= _cover(self, lie, width, raised, where, keel, seed)
        return self

    def soften(self, times=1):
        """Take the edge off everything, by about one grid step a time."""
        for _ in range(times):
            for axis in range(3):
                a = np.moveaxis(self.a, axis, 0)
                a[1:-1] = (a[:-2] + 2 * a[1:-1] + a[2:]) / 4
        return self

    def flat(self, z):
        """Nothing below this height, so it stands flat there."""
        up = (np.arange(self.count[2]) * self.step + self.low[2]).astype(np.float32)
        np.maximum(self.a, z - up, out=self.a)
        self.floor = z
        return self

    def hollow(self, wall):
        """Only a wall this thick is left. Carve a way in afterwards."""
        np.maximum(self.a, -(self.a + wall), out=self.a)
        return self

    def solid(self, smoothness=0.01):
        """The finished shape. Loose bits are left out. Areas that don't need them get fewer triangles, which moves the surface by about smoothness mm at most, or three times that if there would be over a million. 0 keeps every one."""
        edge = 3 * self.step
        for end in (0, -1):
            for axis in range(3):
                np.moveaxis(self.a, axis, 0)[end] = edge
        grid = vdb.FloatGrid(edge)
        grid.copyFromArray(np.clip(self.a, -edge, edge))
        p, t, q = grid.convertToPolygons(0.0, 0.0)
        if not len(t) + len(q):
            raise ValueError("There's nothing in this sculpt")
        s = Solid(p * self.step + self.low, np.vstack([t, q[:, [0, 1, 2]], q[:, [0, 2, 3]]]))
        if hasattr(self, "floor"):                          # exactly flat, so it sits on the bed. Of points above each other only the lowest moves, or they'd meet
            low = np.flatnonzero(np.abs(s.points[:, 2] - self.floor) < 0.6 * self.step)
            low = low[np.argsort(s.points[low, 2], kind="stable")]
            low = low[np.unique(np.floor(p[low, 0]) * self.count[1] + np.floor(p[low, 1]), return_index=True)[1]]
            s.points[low, 2] = self.floor
        s = _parted(s)
        if volume(s) < 0:
            s = Solid(s.points, s.tris[:, ::-1])
        root = _pieces(s.tris, len(s.points))
        a, b, c = corners_of(s)
        held = np.bincount(root[s.tris[:, 0]], np.einsum("ij,ij->i", a, np.cross(b, c)), len(s.points))
        keep = root[s.tris[:, 0]] == held.argmax()
        keep |= held[root[s.tris[:, 0]]] < 0                 # hollows stay
        s = _tidied(Solid(s.points, s.tris[keep], None, [{"kind": "Mesh", "sculpt": True}]))
        return _lighter(s, smoothness, getattr(self, "floor", None)) if smoothness > 0 else s


def _parted(s, hair=0.01):
    """The same surface with every edge between just two triangles, as an STL needs.

    Where two bits of it only touch along an edge, the middle of that edge opens by a hair. Nothing is added, so a gap that was carved stays as wide as it was.
    """
    points, tris = weld(s)
    tris = tris[(tris[:, 0] != tris[:, 1]) & (tris[:, 1] != tris[:, 2]) & (tris[:, 2] != tris[:, 0])]
    ends = np.sort(np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]]).astype("i8"), axis=1) @ [len(points), 1]
    order = np.argsort(ends, kind="stable")
    key, start, sides = np.unique(ends[order], return_index=True, return_counts=True)
    bad = np.flatnonzero(sides > 2)
    if not len(bad):
        return Solid(points, tris)
    at = {divmod(int(key[i]), len(points)): [int(k) % len(tris) for k in order[start[i]:start[i] + sides[i]]] for i in bad}
    face, leaves = {k: tris[k].tolist() for around in at.values() for k in around}, {}
    for k, c in face.items():                               # two triangles lying face to face have nothing between them, so they can go
        leaves.setdefault(frozenset(c), []).append(k)
    leaves = [k for both in leaves.values() for k in both[:len(both) // 2 * 2]]
    if leaves:
        return _parted(Solid(points, np.delete(tris, leaves, axis=0)), hair)
    points, gone = list(points), set()
    edges = {}                                              # the touching edges that each of those triangles has
    for e, around in at.items():
        for k in around:
            edges.setdefault(k, []).append(e)
    fresh = len(tris)
    for (u, v), around in at.items():
        way = unit(points[v] - points[u])
        x = _frame(way)[0]
        y = np.cross(way, x)
        turn = []
        for k in around:
            c = face[k]
            w = next(q for q in c if q not in (u, v))
            out = points[w] - points[u]
            turn.append((math.atan2(out @ y, out @ x), c[(c.index(u) + 1) % 3] == v, k))      # its angle round the edge, and whether the clay is on the near side of it
        turn.sort()
        first = int(np.argmin(np.cumsum([-1 if q[1] else 1 for q in turn]))) + 1      # from here round, clay always starts before it ends
        opened = []
        for angle, closes, k in turn[first:] + [(a + 2 * math.pi, c, k) for a, c, k in turn[:first]]:
            if not closes or not opened:
                opened.append((angle, k))
                continue
            from_, other = opened.pop()                     # these two have the same clay between them
            middle = (from_ + angle) / 2
            points.append((points[u] + points[v]) / 2 + (x * math.cos(middle) + y * math.sin(middle)) * hair * (1 + len(opened)))
            for f in (k, other):
                c = face[f]
                gone.add(f)
                for swap, stays in ((u, v), (v, u)):        # half of it at each end of the edge
                    face[fresh] = [len(points) - 1 if q == swap else q for q in c]
                    edges[fresh] = [e for e in edges[f] if e != (u, v) and stays in e]
                    for e in edges[fresh]:
                        at[e][at[e].index(f)] = fresh
                    fresh += 1
    return Solid(np.array(points), np.vstack([tris[np.setdiff1d(np.arange(len(tris)), list(gone))], [c for k, c in face.items() if k >= len(tris) and k not in gone]]))


def _lighter(s, stray, floor, many=1_000_000):
    """The same surface with as few triangles as it takes to stay within stray mm, nearly everywhere."""
    spots = s.points[::max(1, len(s.points) // 20_000)].tolist()

    def fewer(now, share):
        for nudge in (1, 1.03, 0.97, 1.06):                 # now and then the finest tips fold shut, and a little more or less helps
            ob = to_object(now)
            bpy.context.scene.collection.objects.link(ob)
            ob.modifiers.new("lighter", "DECIMATE").ratio = share * nudge
            q = from_object(ob)
            discard(ob)
            if floor is not None:
                q.points[q.points[:, 2] < floor + 0.01, 2] = floor
            q = trimmed(Solid(q.points, q.tris, None, s.kinds))
            if closed(q) and solids(q) == solids(s) and crossings(q) <= len(q.tris) // 100_000:
                tree = tree_of(q)
                return q, np.percentile([tree.find_nearest(p)[3] for p in spots], 99)
        return now, math.inf
    now = s
    if len(s.tris) > 1.5 * many:                            # a large one goes there in one go, as every step takes a while
        q, far = fewer(s, many / len(s.tris))
        if far <= 3 * stray:
            now = q
            if far > stray:
                return now
    for share in (0.6, 0.8):
        while len(now.tris) > 1000:
            q, far = fewer(now, share)
            if far > (3 * stray if len(now.tris) > 1.5 * many else stray):
                break
            now = q
    return now


# ---------- keeping slow work ----------

_at_hand = {}          # the last few, by what they were made from. Using the same one again keeps what's known about it


def _hold(mark, thing):
    _at_hand[mark] = thing
    while len(_at_hand) > 12:
        del _at_hand[next(iter(_at_hand))]
    return thing


def kept(make):
    """Put @kept above a function that sculpts. Its result is kept on disk until its inputs, its code, or anything it uses changes."""
    def call(*args, **kw):
        if HERE is None:
            return make(*args, **kw)
        with open(__file__, "rb") as f, open(_cover.__code__.co_filename, "rb") as g:
            mark = hashlib.sha1(repr((f.read(), g.read(), _trace(make, set()), [_mark(v) for v in args], [(k, _mark(kw[k])) for k in sorted(kw)])).encode()).hexdigest()[:20]
        if mark in _at_hand:
            return _at_hand[mark]
        folder = os.path.join(HERE, ".kept")
        file = os.path.join(folder, f"{make.__name__}-{mark}.npz")
        if os.path.isfile(file):
            os.utime(file)
            with np.load(file) as f:
                return _hold(mark, Solid(f["points"], f["tris"], f["face"], [{q: np.array(v) if isinstance(v, list) else v for q, v in k.items()} for k in json.loads(str(f["kinds"]))]))
        s = make(*args, **kw)
        if not isinstance(s, Solid):
            raise ValueError(f"{make.__name__} has to return one solid to be kept")
        os.makedirs(folder, exist_ok=True)
        half = f"{file[:-4]}.{os.getpid()}.npz"
        np.savez_compressed(half, points=s.points.astype("f4"), tris=s.tris, face=s.face, kinds=json.dumps(s.kinds, default=lambda v: v.tolist()))
        os.replace(half, file)
        old = sorted((e for e in os.scandir(folder) if e.name.startswith(f"{make.__name__}-")), key=lambda e: e.stat().st_mtime)
        for e in old[:-4]:                                   # a few back, so undoing a change is quick too
            os.remove(e.path)
        return _hold(mark, s)
    call.__name__, call.__wrapped__ = make.__name__, make
    return call


def _mark(v):
    """Something short that changes when a value does. A file counts as changed when it's saved again."""
    if isinstance(v, np.ndarray):
        return hashlib.sha1(v.tobytes()).hexdigest()
    if isinstance(v, str) and HERE and v and len(v) < 200 and os.path.isfile(os.path.join(HERE, v)):
        return v, os.path.getmtime(os.path.join(HERE, v))
    return repr(v)


def _trace(f, seen):
    """A function's code, and that of everything in the design it uses."""
    f = getattr(f, "__wrapped__", f)
    if f in seen:
        return f.__name__
    seen.add(f)

    def code(c):
        return c.co_code.hex(), c.co_names, [code(k) if isinstance(k, types.CodeType) else _mark(k) for k in c.co_consts]

    def names(c):
        return {*c.co_names, *(n for k in c.co_consts if isinstance(k, types.CodeType) for n in names(k))}
    uses = []
    for n in sorted(names(f.__code__)):
        v = f.__globals__.get(n)
        if isinstance(v, types.FunctionType) and v.__module__ == f.__module__ or getattr(v, "__wrapped__", None):
            uses.append((n, _trace(v, seen)))
        elif isinstance(v, (int, float, str, tuple, list, dict, np.ndarray)):
            uses.append((n, _mark(v)))
    return code(f.__code__), uses, repr(f.__defaults__)


# ---------- imported files ----------

def load_mesh(path):
    """Bodies in an STL, OBJ, PLY or 3MF file as [(name, shape, color)], in full detail."""
    full = os.path.join(HERE, path)
    mark = full, os.path.getmtime(full)
    if mark in _at_hand:
        return list(_at_hand[mark])
    kind, stem = os.path.splitext(full)[1].lower(), os.path.splitext(os.path.basename(full))[0]
    if kind == ".3mf":
        whole = _read_3mf(full)
    else:
        read = {".stl": bpy.ops.wm.stl_import, ".obj": bpy.ops.wm.obj_import, ".ply": bpy.ops.wm.ply_import}.get(kind)
        if not read:
            raise ValueError("Meshes can come from an STL, OBJ, PLY or 3MF file")
        before = set(bpy.data.objects)
        read(filepath=full, forward_axis="Y", up_axis="Z")
        made = [o for o in bpy.data.objects if o not in before and o.type == "MESH"]
        whole = [from_object(o) for o in made]
        discard(*made)
    out = []
    for s in whole:
        points, tris = weld(s)
        root = _pieces(tris, len(points))[tris[:, 0]]
        for r in np.unique(root):
            piece = _tidied(Solid(points, tris[root == r], None, [{"kind": "Mesh", "sculpt": True}]))
            if len(piece.tris) >= 4:
                out.append(piece if volume(piece) > 0 else Solid(piece.points, piece.tris[:, ::-1], None, piece.kinds))
    if not out:
        raise ValueError("That file has no triangles in it")
    if len(out) > 60:
        raise ValueError(f"That file has {len(out)} separate pieces, too many to work with")
    return list(_hold(mark, [(stem if len(out) == 1 else f"{stem} {i + 1}", s, _palette(i)) for i, s in enumerate(out)]))


def _read_3mf(full):
    space, out = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}", []
    with zipfile.ZipFile(full) as z:
        for name in sorted(n for n in z.namelist() if n.lower().endswith(".model")):
            for m in ElementTree.fromstring(z.read(name)).iter(f"{space}mesh"):
                points = [[float(v.get(a)) for a in "xyz"] for v in m.iter(f"{space}vertex")]
                tris = [[int(t.get(a)) for a in ("v1", "v2", "v3")] for t in m.iter(f"{space}triangle")]
                if tris:
                    out.append(Solid(points, tris))
    return out


def imported_parts(bodies, scale=1.0, material="PLA"):
    """Turn loaded bodies into Parts, centred on X/Y and resting on z = 0."""
    bodies = [(n, s.scaled(scale) if scale != 1.0 else s, c) for n, s, c in bodies]
    low, high = np.min([s.low for _, s, _ in bodies], 0), np.max([s.high for _, s, _ in bodies], 0)
    shift, out = -V((low[0] + high[0]) / 2, (low[1] + high[1]) / 2, low[2]), []
    for i, (name, s, color) in enumerate(bodies):
        s = s.moved(shift)
        away = (s.low + s.high) / 2 - V(0, 0, (high - low)[2] / 2)
        push = tuple(unit(away) * np.linalg.norm(high - low) * 0.35) if len(bodies) > 1 and np.linalg.norm(away) > 1 else (0, 0, 0)
        out.append(Part(f"part{i + 1}", name, s, color, material, explode=push))
    return out
