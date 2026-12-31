"""Everything the rest of the engine asks of a shape, answered for FreeCAD's solids. blender/shapes.py answers the same for meshes."""
import FreeCAD
import MeshPart
import numpy as np

MADE_IN = "freecad"
V = FreeCAD.Vector
LINEAR, ANGULAR = 0.05, 0.2
MANY_FACES = 2500       # past this a shape is a converted mesh, so treat its skin as one face
BRIDGE_RADIUS = 4       # horizontal holes up to this radius print fine unsupported


def settle(part):
    """Take the one solid out of whatever the design left it in."""
    if part.shape.ShapeType != "Solid" and len(part.shape.Solids) == 1:
        part.shape = part.shape.Solids[0]


def trouble(part):
    """What's wrong with a part's shape, or None."""
    mesh = facets(part.shape)
    if len(part.shape.Solids) != 1:
        return f"is {len(part.shape.Solids)} separate pieces"
    if not part.shape.isValid():
        return "has invalid geometry"
    if not mesh.isSolid() or mesh.hasNonManifolds():
        return "isn't watertight"
    return "has a self-intersecting mesh" if mesh.hasSelfIntersections() else None


# ---------- measuring ----------

def volume(shape):
    return shape.Volume


def centre(shape):
    return list(shape.CenterOfMass)


def bounds(shape):
    b = shape.optimalBoundingBox()
    return [[b.XMin, b.YMin, b.ZMin], [b.XMax, b.YMax, b.ZMax]]


def inertia(shape):
    """About its centre of mass, for a density of 1."""
    m = shape.MatrixOfInertia
    return np.array([[m.A11, m.A12, m.A13], [m.A21, m.A22, m.A23], [m.A31, m.A32, m.A33]])


def overlap(a, b):
    return a.common(b).Volume if a.BoundBox.intersect(b.BoundBox) else 0.0


def gap(a, b):
    """The distance between two shapes, or None if that would take too long."""
    return a.distToShape(b)[0] if max(len(a.Faces), len(b.Faces)) <= MANY_FACES else None


def sculpted(part):
    """Is its skin made of many small flat triangles, as a sculpt's is, and not of surfaces that were drawn from sizes?"""
    if not hasattr(part, "carved"):
        faces = part.shape.Faces
        some = [(f.Area, len(f.Edges) == 3 and type(f.Surface).__name__ == "Plane") for f in faces[::max(1, len(faces) // 300)]]
        part.carved = len(faces) >= 200 and sum(a for a, flat in some if flat) > sum(a for a, _ in some) / 2
    return part.carved


# ---------- moving ----------

def swung(shape, joint, at):
    """A copy, moved as far along a joint as at says."""
    s = shape.copy()
    if joint.kind == "revolute":
        s.rotate(V(*joint.anchor), V(*joint.axis), at)
    else:
        s.translate(V(*joint.axis).normalize() * at)
    return s


def print_placement(part):
    """How a part lies on the bed, with its corner at the origin: (4x4 matrix, size, shape). Remembered on the part, so don't move the shape."""
    if not hasattr(part, "placed"):
        axis, deg = part.print_rot
        s = part.shape.copy()
        if deg:
            s.rotate(V(0, 0, 0), V(*axis), deg)
        bb = s.optimalBoundingBox()
        placement = FreeCAD.Placement(V(-bb.XMin, -bb.YMin, -bb.ZMin), FreeCAD.Rotation(V(*axis), deg))
        s.translate(V(-bb.XMin, -bb.YMin, -bb.ZMin))
        part.placed = np.array(placement.toMatrix().A).reshape(4, 4), [bb.XLength, bb.YLength, bb.ZLength], s
    return part.placed


def on_bed(part, x, y, turned):
    _, (_, d, _), s = print_placement(part)
    s = s.copy()
    if turned:
        s.rotate(V(0, 0, 0), V(0, 0, 1), 90)
        s.translate(V(d, 0, 0))
    s.translate(V(x, y, 0))
    return s


# ---------- triangles ----------

def facets(shape, segments=False):
    """FreeCAD's own mesh of a shape. segments keeps track of which face each triangle came from."""
    return MeshPart.meshFromShape(Shape=shape, LinearDeflection=LINEAR,
                                  AngularDeflection=ANGULAR, Relative=False, Segments=segments)


def mesh(shape):
    """(points, triangles)"""
    pts, tris = facets(shape).Topology
    return np.array([(p.x, p.y, p.z) for p in pts]), np.array(tris)


def surfaces(shape):
    """mesh(), plus the number of the surface each triangle belongs to, so creases can be told from curves."""
    whole = facets(shape, segments=True)
    pts, tris = whole.Topology
    face = np.zeros(len(tris), "<i4")
    for n in range(whole.countSegments()):
        face[whole.getSegment(n)] = n
    return np.array([(p.x, p.y, p.z) for p in pts]), np.array(tris), face


def skins(shape):
    """Triangles of each surface that might need supports. Small horizontal holes don't."""
    for face in shape.Faces:
        if type(face.Surface).__name__ == "Cylinder" and face.Surface.Radius <= BRIDGE_RADIUS and is_hole(face):
            continue
        pts, tris = face.tessellate(LINEAR)
        if tris:
            yield np.array([(p.x, p.y, p.z) for p in pts])[np.array(tris)]


def corners(hull):
    return np.array([(q.x, q.y, q.z) for q in hull.tessellate(0.1)[0]])


def thinnest(tris):
    import printing
    return printing.thinnest_wall(tris)


# ---------- the view ----------

def vec(v):
    return [round(v.x, 5), round(v.y, 5), round(v.z, 5)]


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


def view(shape):
    """What the viewer draws: triangles by face, edge lines and corners, as arrays."""
    facets(shape)  # leaves a fine triangulation on the shape for the faces below to reuse
    if len(shape.Faces) > MANY_FACES:
        pts, tris = shape.tessellate(LINEAR)
        return {
            "pos": np.array([(p.x, p.y, p.z) for p in pts], "<f4"), "idx": np.array([i for t in tris for i in t], "<u4"),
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
        "pos": np.array(pos, "<f4"), "idx": np.array(idx, "<u4"), "faces": faces,
        "edges": np.array(seg, "<f4"), "verts": np.array([(v.X, v.Y, v.Z) for v in shape.Vertexes], "<f4"),
    }


# ---------- files ----------

def write_step(path, parts):
    import Import
    doc = FreeCAD.newDocument("export", hidden=True)
    try:
        objs = []
        for part in parts:
            o = doc.addObject("Part::Feature", "Part")
            o.Label, o.Shape = part.name, part.shape
            objs.append(o)
        Import.export(objs, path)
    finally:
        FreeCAD.closeDocument(doc.Name)
