"""What a design.py uses to describe an object. Units are millimetres and degrees; Z is up."""
import colorsys
import math
import os
from dataclasses import dataclass, field

import FreeCAD
import Part as _Part

V = FreeCAD.Vector


@dataclass
class Param:
    key: str
    label: str
    value: float
    min: float
    max: float
    step: float = 1
    unit: str = "mm"
    group: str = "Overall"
    help: str = ""


@dataclass
class Part:
    """One body, positioned where it sits in the assembled object.

    explode    offset in mm at full explode
    print_rot  (axis, degrees) that puts the part in its print orientation
    hulls      convex shapes for physics; omit to decompose the mesh automatically
    make       'print' or 'buy'
    weight     in grams, for something that isn't solid plastic, such as a full can
    """
    id: str
    name: str
    shape: object
    color: str = "#8aa0b8"
    material: str = "PLA"
    explode: tuple = (0, 0, 0)
    print_rot: tuple = ((1, 0, 0), 0)
    hulls: list = None
    notes: str = ""
    make: str = "print"
    weight: float = None


@dataclass
class Joint:
    """kind: 'revolute' or 'slider' moves part b relative to a; 'fixed' locks b to a."""
    kind: str
    a: str
    b: str
    name: str = ""
    anchor: tuple = (0, 0, 0)
    axis: tuple = (0, 0, 1)
    min: float = 0
    max: float = 0
    friction: float = 0.02


@dataclass
class Step:
    """One assembly step. parts slide in from their explode offset, or from come_from if given."""
    title: str
    text: str = ""
    parts: list = field(default_factory=list)
    come_from: tuple = None


@dataclass
class Supply:
    name: str
    quantity: str = ""
    note: str = ""


@dataclass
class Load:
    """A stress test. held and pushed are points on the faces that are fixed and loaded."""
    name: str
    part: str
    held: list
    pushed: list
    kg: float
    direction: tuple = (0, 0, -1)


@dataclass
class Grip:
    """Where a person holds it, for designs that are meant to be held.

    at       a point on or inside the part that's gripped, such as the middle of a handle's bar
    fingers  how many should fit: 4 for a mug, fewer for a small loop, 0 for a knob held by fingertips
    sizes    the hands it should suit
    """
    name: str
    part: str
    at: tuple
    fingers: int = 4
    sizes: tuple = ("small", "average", "large")


@dataclass
class Design:
    parts: list
    joints: list = field(default_factory=list)
    steps: list = field(default_factory=list)
    supplies: list = field(default_factory=list)
    tests: list = field(default_factory=list)
    grips: list = field(default_factory=list)


def box(x0, y0, z0, x1, y1, z1):
    return _Part.makeBox(x1 - x0, y1 - y0, z1 - z0, V(x0, y0, z0))


def rounded_box(w, d, h, r, z=0):
    """Box centred on X/Y with rounded vertical corners, sitting at height z."""
    b = box(-w / 2, -d / 2, z, w / 2, d / 2, z + h)
    r = min(r, w / 2 - 0.01, d / 2 - 0.01)
    if r <= 0.01:
        return b
    upright = [e for e in b.Edges if abs(e.Vertexes[0].Z - e.Vertexes[-1].Z) > 1e-6]
    return b.makeFillet(r, upright)


def cyl(start, axis, r, length):
    return _Part.makeCylinder(r, length, V(*start), V(*axis))


def cone(start, axis, r0, r1, length):
    return _Part.makeCone(r0, r1, length, V(*start), V(*axis))


def prism_x(yz, x0, x1):
    """Extrude a closed polygon of (y, z) points from x0 to x1."""
    pts = [V(x0, y, z) for y, z in yz]
    return _Part.Face(_Part.makePolygon(pts + pts[:1])).extrude(V(x1 - x0, 0, 0))


def tube(path, r0, r1=None):
    """A smooth round tube guided by points, tapering from radius r0 at the first to r1 at the last.

    It starts and ends exactly there, and the points between pull it their way. Four or more in a row in a line keep it straight.
    Bends have to be wider than the tube.
    """
    pts = [V(*q) for q in path]
    sweep = _Part.BRepOffsetAPI.MakePipeShell(_Part.Wire(_guided(pts).toShape()))
    sideways = next((V(*n) for a, n in (("x", (1, 0, 0)), ("y", (0, 1, 0)), ("z", (0, 0, 1))) if _level(pts, a)), None)
    if sideways:
        sweep.setBiNormalMode(sideways)      # otherwise a straight stretch, which has no bend to go by, leaves it guessing
    else:
        sweep.setFrenetMode(False)
    for (at, turn), r in zip(tube_ends(pts), (r0, r0 if r1 is None else r1)):
        ring = _Part.makeCircle(r)
        ring.Placement = FreeCAD.Placement(at, turn)
        sweep.add(_Part.Wire(ring))
    sweep.build()
    sweep.makeSolid()
    return sweep.shape()


def along(path, f):
    """A point on the middle of a tube, and the direction it's heading, from f = 0 at its start to 1 at its end."""
    curve = _guided([V(*q) for q in path])
    return curve.value(f), curve.tangent(f)[0]


def _guided(pts):
    curve = _Part.BSplineCurve()
    curve.buildFromPoles(pts)
    return curve


def _level(pts, axis):
    return all(abs(getattr(q, axis) - getattr(pts[0], axis)) < 1e-9 for q in pts)


def tube_ends(pts):
    """Where a tube's end circles go, as [(point, rotation)]. They line up with each other, so the tube doesn't twist."""
    ways = [(pts[1] - pts[0]).normalize(), (pts[-1] - pts[-2]).normalize()]
    for axis, turn in (("x", lambda d: FreeCAD.Rotation(V(1, 0, 0), math.degrees(math.atan2(-d.y, d.z)))),
                       ("y", lambda d: FreeCAD.Rotation(V(0, 1, 0), math.degrees(math.atan2(d.x, d.z)))),
                       ("z", lambda d: FreeCAD.Rotation(V(0, 0, 1), math.degrees(math.atan2(d.y, d.x))) * FreeCAD.Rotation(V(0, 1, 0), 90))):
        if _level(pts, axis):
            return [(at, turn(d)) for at, d in zip((pts[0], pts[-1]), ways)]
    curve, d = _guided(pts), ways[0]
    across = d.cross(V(1, 0, 0) if abs(d.x) < 0.8 else V(0, 1, 0)).normalize()
    ends = [across]
    for i in range(1, 101):                                  # carried along the path
        d = curve.tangent(i / 100)[0]
        across = (across - d * across.dot(d)).normalize()
    ends.append(across)
    return [(at, FreeCAD.Rotation(side, d.cross(side), d, "ZXY")) for at, side, d in zip((pts[0], pts[-1]), ends, ways)]


def edges_at_z(shape, z):
    return [e for e in shape.Edges if abs(e.CenterOfMass.z - z) < 1e-6
            and all(abs(v.Z - z) < 1e-6 for v in e.Vertexes)]


def fuse(first, *rest):
    return (first.fuse(list(rest)) if rest else first).removeSplitter()


def cut(first, *rest):
    return first.cut(list(rest)).removeSplitter()


def sqrt2(v):
    return v / math.sqrt(2)


# ---------- working with imported files ----------

HERE = None            # folder of the design being built; set by build.load
MAX_TRIANGLES = 20000  # meshes are simplified to this before becoming editable solids
_cache = {}


def _cached(path, read):
    full = os.path.join(HERE, path)
    key = (full, os.path.getmtime(full))
    if key not in _cache:
        for old in [k for k in _cache if k[0] == full]:
            del _cache[old]
        _cache[key] = read(full)
    return [(name, shape.copy(), color) for name, shape, color in _cache[key]]


def _palette(i):
    r, g, b = colorsys.hls_to_rgb((0.58 + i * 0.382) % 1, 0.58, 0.45)
    return "#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255))


def load_step(path):
    """Bodies in a STEP file as [(name, shape, color)]."""
    def read(full):
        import Import
        doc = FreeCAD.newDocument("load", hidden=True)
        try:
            Import.insert(full, doc.Name)
            out = []
            for o in doc.Objects:
                if o.TypeId.startswith("App::") or not hasattr(o, "Shape"):
                    continue
                shape = o.Shape.copy()
                shape.Placement = o.getGlobalPlacement()
                solids = shape.Solids
                for n, solid in enumerate(solids):
                    label = o.Label if len(solids) == 1 else f"{o.Label} {n + 1}"
                    out.append((label, solid, _palette(len(out))))
        finally:
            FreeCAD.closeDocument(doc.Name)
        if not out:
            raise ValueError("That STEP file has no solid bodies")
        return out
    return _cached(path, read)


def load_mesh(path):
    """Bodies in an STL, OBJ or 3MF file as [(name, shape, color)]."""
    def read(full):
        import Mesh
        whole = Mesh.Mesh(full)
        if not whole.CountFacets:
            raise ValueError("That file has no triangles in it")
        pieces = [m for m in whole.getSeparateComponents() if m.CountFacets >= 4]
        if len(pieces) > 60:
            raise ValueError(f"That file has {len(pieces)} separate pieces, too many to edit")
        stem = os.path.splitext(os.path.basename(full))[0]
        out = []
        for i, m in enumerate(pieces):
            m.removeDuplicatedPoints()
            m.fixDegenerations()
            m.harmonizeNormals()
            if not m.isSolid():
                m.fillupHoles(500)
            limit = max(500, int(MAX_TRIANGLES * m.CountFacets / whole.CountFacets))
            if m.CountFacets > limit:
                m.decimate(limit)
            shell = _Part.Shape()
            shell.makeShapeFromMesh(m.Topology, 0.02)
            solid = _Part.makeSolid(shell)
            if solid.Volume < 0:
                solid.reverse()
            name = stem if len(pieces) == 1 else f"{stem} {i + 1}"
            out.append((name, solid.removeSplitter() if m.CountFacets < 6000 else solid, _palette(i)))
        return out
    return _cached(path, read)


def load_outline(path, thickness):
    """Closed outlines in an SVG or DXF, extruded to a thickness, as [(name, shape, color)]."""
    def read(full):
        kind = os.path.splitext(full)[1].lower()
        doc = FreeCAD.newDocument("load", hidden=True)
        try:
            if kind == ".svg":
                import importSVG
                importSVG.insert(full, doc.Name)
            else:
                import importDXF
                importDXF.insert(full, doc.Name)
            edges = [e.copy() for o in doc.Objects if hasattr(o, "Shape") for e in o.Shape.Edges]
        finally:
            FreeCAD.closeDocument(doc.Name)
        wires = [_Part.Wire(group) for group in _Part.sortEdges(edges)] if edges else []
        closed = [w for w in wires if w.isClosed()]
        if not closed:
            raise ValueError("That drawing has no closed outlines to turn into a part")
        faces = _Part.makeFace(closed, "Part::FaceMakerBullseye").Faces
        stem = os.path.splitext(os.path.basename(full))[0]
        return [(stem if len(faces) == 1 else f"{stem} {i + 1}", f, _palette(i)) for i, f in enumerate(faces)]
    return [(n, f.extrude(V(0, 0, thickness)), c) for n, f, c in _cached(path, read)]


def imported_parts(bodies, scale=1.0, material="PLA"):
    """Turn loaded bodies into Parts, centred on X/Y and resting on z = 0."""
    if scale != 1.0:
        bodies = [(n, s.scaled(scale), c) for n, s, c in bodies]
    bounds = FreeCAD.BoundBox()
    for _, s, _c in bodies:
        bounds.add(s.BoundBox)
    shift = V(-bounds.Center.x, -bounds.Center.y, -bounds.ZMin)
    out = []
    for i, (name, s, color) in enumerate(bodies):
        s = s.copy()
        s.translate(shift)
        away = s.BoundBox.Center - V(0, 0, bounds.ZLength / 2)
        push = tuple(away.normalize() * bounds.DiagonalLength * 0.35) if len(bodies) > 1 and away.Length > 1 else (0, 0, 0)
        out.append(Part(f"part{i + 1}", name, s, color, material, explode=push))
    return out
