"""Hand edits made in the viewer, replayed on top of design.py every time it builds."""
import FreeCAD
import Part

V = FreeCAD.Vector


def apply(design, edits):
    parts = {p.id: p for p in design.parts}
    for n, e in enumerate(edits, 1):
        part = parts.get(e["part"])
        if part is None:
            continue  # the part was removed from the design; keep the edit in case it returns
        try:
            shape = OPS[e["op"]](part.shape, e)
        except Exception as exc:
            raise ValueError(f"Edit {n} ({e['op']}) doesn't work on {part.name}: {exc}") from exc
        solids = [s for s in shape.Solids if s.Volume > 1e-6]
        if len(solids) != 1:
            raise ValueError(f"Edit {n} ({e['op']}) would leave {part.name} in {len(solids)} pieces")
        if not shape.isValid():
            raise ValueError(f"Edit {n} ({e['op']}) is too big for that spot on {part.name}")
        part.shape = solids[0]
        part.hulls = None  # hand-made physics shapes no longer match


def face_at(shape, point, normal=None):
    """The face nearest a point, preferring one that faces the same way."""
    p = V(*point)
    probe = Part.Vertex(p)
    near = sorted(((f.distToShape(probe)[0], i, f) for i, f in enumerate(shape.Faces)), key=lambda t: t[:2])
    close = [t for t in near if t[0] <= near[0][0] + 0.05]
    if normal and len(close) > 1:
        want = V(*normal)
        close.sort(key=lambda t: -_normal(t[2], p).dot(want))
    return close[0][2]


def _normal(face, p):
    u, v = face.Surface.parameter(p)
    return face.normalAt(u, v)


def _frame(shape, e):
    """Origin on the surface plus outward normal and two in-plane directions."""
    p = V(*e["point"])
    face = face_at(shape, e["point"], e.get("normal"))
    n = _normal(face, p)
    side = V(0, 0, 1).cross(n)
    if side.Length < 1e-3:
        side = V(1, 0, 0)
    side.normalize()
    flat = type(face.Surface).__name__ == "Plane"
    return p, n, side, n.cross(side), 0 if flat else 1.0


def _slab(p, n, u, v, w, l, h):
    a = p - u * (w / 2) - v * (l / 2)
    corners = [a, a + u * w, a + u * w + v * l, a + v * l]
    return Part.Face(Part.makePolygon(corners + corners[:1])).extrude(n * h)


def hole(shape, e):
    p, n, *_ = _frame(shape, e)
    depth = e.get("depth") or shape.BoundBox.DiagonalLength + 2
    return shape.cut(Part.makeCylinder(e["diameter"] / 2, depth + 1, p + n, n * -1)).removeSplitter()


def post(shape, e):
    p, n, _, _, sink = _frame(shape, e)
    return shape.fuse(Part.makeCylinder(e["diameter"] / 2, e["height"] + sink, p - n * sink, n)).removeSplitter()


def block(shape, e):
    p, n, u, v, sink = _frame(shape, e)
    return shape.fuse(_slab(p - n * sink, n, u, v, e["width"], e["length"], e["height"] + sink)).removeSplitter()


def pocket(shape, e):
    p, n, u, v, _ = _frame(shape, e)
    return shape.cut(_slab(p + n, n * -1, u, v, e["width"], e["length"], e["depth"] + 1)).removeSplitter()


def push(shape, e):
    face = face_at(shape, e["point"], e.get("normal"))
    if type(face.Surface).__name__ != "Plane":
        raise ValueError("only flat faces can be moved")
    n, d = _normal(face, face.CenterOfMass), e["distance"]
    slab = face.extrude(n * d)
    return (shape.fuse(slab) if d > 0 else shape.cut(slab)).removeSplitter()


def round_edges(shape, e):
    face = face_at(shape, e["point"], e.get("normal"))
    edges = face.OuterWire.Edges
    return shape.makeChamfer(e["size"], edges) if e.get("bevel") else shape.makeFillet(e["size"], edges)


OPS = {"hole": hole, "post": post, "block": block, "pocket": pocket, "push": push, "round": round_edges}
