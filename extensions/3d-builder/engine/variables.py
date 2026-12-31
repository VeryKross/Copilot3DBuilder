"""Writes a design as a FreeCAD file whose sizes still work, for people who want to carry on in FreeCAD.

design.py runs once with stand-ins for its sizes, its shapes and the modules it uses. A stand-in number remembers how it was worked out,
so instead of 116.5 a sketch gets "Sizes.height / 1 mm - 13.5". No add-on, macro or script ends up in the file.

This swaps modules while it works, so run it in a process of its own. verify.py then tries the file without any of this loaded.
"""
import ast
import builtins
import math
import numbers
import operator
import os
import sys
import types

import FreeCAD
import Part as Real
import Sketcher

import edits as hand
import kit as plain
import memory

HERE = os.path.dirname(os.path.abspath(__file__))
ORIGIN = FreeCAD.Vector()
LONG = 60              # letters; longer formulas get a name of their own
ALWAYS = 5000          # mm; cuts through anything
TINY = 0.001           # mm; a fillet smaller than this is left out
MESH = {"makeShapeFromMesh", "load_mesh", "Mesh", "MeshPart"}      # signs of a design that works out its own surface
OPS = {"<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge, "==": operator.eq, "!=": operator.ne}


class Job:
    """What's being converted."""
    def __init__(self, source, tidy):
        self.source, self.doc, self.where, self.tidy = source, None, "Model", tidy
        self.calc, self.calcset = {}, None       # long formulas, and the variable set that holds them
        self.choices, self.reads = {}, {}        # what was decided from a size, and what was measured, neither of which a file can redo


job = None


# ---------- what can't be converted ----------

class Gap(Exception):
    """The design does something that has no adjustable match in FreeCAD, or none that's been written yet."""
    def __init__(self, what="", kind="gap", problems=None):
        self.problems = problems or [{"what": what, "kind": kind, **spot()}]
        super().__init__(self.problems[0]["what"])


class Count(BaseException):
    """A size that decides how many things there are, so it can't be a variable. Not an Exception, so a design can't catch it."""
    def __init__(self, keys):
        self.keys = keys


def spot():
    """The function of design.py that's running, and its line."""
    frame = sys._getframe(1)
    while frame:
        if job and frame.f_code.co_filename == job.source:
            return {"function": frame.f_code.co_qualname.split(".<locals>")[0], "line": frame.f_lineno}
        frame = frame.f_back
    return {"function": "", "line": 0}


class Missing:
    """Stands in for whatever a gap should have made. The rest of the design can then still be read, so one gap doesn't hide the others."""
    def __init__(self, problems):
        self.problems = problems

    def _same(self, *_, **__):
        return self

    def _stop(self, *_, **__):
        raise Gap(problems=self.problems)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return self

    __call__ = __getitem__ = __add__ = __radd__ = __sub__ = __rsub__ = __mul__ = __rmul__ = __truediv__ = __rtruediv__ = __pow__ = __neg__ = __abs__ = _same
    __iter__ = __len__ = __bool__ = __float__ = __int__ = __index__ = __round__ = __lt__ = __le__ = __gt__ = __ge__ = __eq__ = __ne__ = _stop
    __hash__ = None
    __array_ufunc__ = None


def missing(what, kind="gap"):
    return Missing(Gap(what, kind).problems)


def broken(*things):
    """If any of these couldn't be made, neither can whatever uses them."""
    found = [q for t in things for q in (t if isinstance(t, (list, tuple)) else [t]) if isinstance(q, Missing)]
    return Missing(unique([p for q in found for p in q.problems])) if found else None


def unique(problems):
    out = {}
    for p in problems:
        out.setdefault((p.get("part"), p["what"], p["function"]), p)
    return list(out.values())


# ---------- numbers ----------

class Num:
    """A number that knows its formula, kept as multiples of terms plus a constant so formulas stay short. keys are the sizes it depends on."""
    __slots__ = ("v", "terms", "const", "keys")
    __array_ufunc__ = None       # numpy, leave these alone

    def __init__(self, v, terms, const, keys):
        self.v, self.terms, self.const, self.keys = float(v), terms, float(const), keys

    @property
    def text(self):
        out = ""
        for name, k in self.terms.items():
            one = name if abs(abs(k) - 1) < 1e-12 else f"{digits(abs(k))} * {name}"
            out += (" - " if k < 0 else " + ") + one if out else ("-" if k < 0 else "") + one
        return out + ((" - " if self.const < 0 else " + ") + digits(abs(self.const)) if abs(self.const) > 1e-12 else "")

    def __hash__(self): return hash(self.v)
    def __repr__(self): return repr(self.v)
    def __format__(self, spec): return format(self.v, spec)
    def __bool__(self): return chosen(self, "!=", 0)
    def __lt__(self, other): return chosen(self, "<", other)
    def __le__(self, other): return chosen(self, "<=", other)
    def __gt__(self, other): return chosen(self, ">", other)
    def __ge__(self, other): return chosen(self, ">=", other)
    def __eq__(self, other): return chosen(self, "==", other)
    def __ne__(self, other): return chosen(self, "!=", other)

    def __neg__(self): return self * -1
    def __pos__(self): return self
    def __abs__(self): return term(abs(self.v), f"abs({self.text})", self.keys)
    def __add__(self, other): return blend(self, other, 1) if number(other) else NotImplemented
    __radd__ = __add__
    def __sub__(self, other): return blend(self, other, -1) if number(other) else NotImplemented
    def __rsub__(self, other): return blend(self * -1, other, 1) if number(other) else NotImplemented

    def __mul__(self, other):
        if isinstance(other, Num):
            return term(self.v * other.v, f"({self.text}) * ({other.text})", self.keys | other.keys)
        if not number(other):
            return NotImplemented
        return Num(self.v * other, {n: k * other for n, k in self.terms.items()}, self.const * other, self.keys) if other else 0.0
    __rmul__ = __mul__

    def __truediv__(self, other):
        if isinstance(other, Num):
            return term(self.v / other.v, f"({self.text}) / ({other.text})", self.keys | other.keys)
        return self * (1.0 / other) if number(other) else NotImplemented

    def __rtruediv__(self, other):
        return term(other / self.v, f"{digits(other)} / ({self.text})", self.keys) if number(other) else NotImplemented

    def __pow__(self, other):
        if not number(other):
            return NotImplemented
        return self * self if other == 2 else term(self.v ** value(other), f"({self.text}) ^ ({formula(other)})", self.keys | keys(other))

    def __float__(self):
        """Something wants a plain number, so this size stops counting there. Trying the file shows whether that matters."""
        noted("a size as a plain number, which then no longer follows it")
        return self.v

    def _count(self, *_):
        raise Count(self.keys)
    __round__ = __int__ = __index__ = __floor__ = __ceil__ = __trunc__ = __floordiv__ = __rfloordiv__ = __mod__ = __rmod__ = _count


def noted(what):
    """Something that may explain a file that doesn't match."""
    job.reads.setdefault((spot()["function"], what), spot()["line"])


def digits(k): return "%.10g" % k
def number(x): return isinstance(x, (Num, numbers.Real))
def value(x): return x.v if isinstance(x, Num) else float(x)
def formula(x): return x.text if isinstance(x, Num) else digits(x)
def keys(*many): return frozenset().union(*(x.keys for x in many if isinstance(x, Num)))


def blend(a, b, sign):
    if not isinstance(b, Num):
        return Num(a.v + sign * b, a.terms, a.const + sign * b, a.keys)
    terms = dict(a.terms)
    for name, k in b.terms.items():
        terms[name] = terms.get(name, 0) + sign * k
    terms = {name: k for name, k in terms.items() if abs(k) > 1e-12}
    const = a.const + sign * b.const
    return Num(a.v + sign * b.v, terms, const, a.keys | b.keys) if terms else const


def term(v, text, needs):
    if len(text) > LONG:
        if text not in job.calc:
            name = job.calc[text] = f"c{len(job.calc) + 1}"
            job.calcset.addProperty("App::PropertyFloat", name, "Worked out", "Calculated from Sizes. Leave this alone.")
            job.calcset.setExpression(name, text)
        return Num(v, {f"Calc.{job.calc[text]}": 1.0}, 0, needs)
    return Num(v, {f"({text})": 1.0}, 0, needs)


def chosen(a, op, b):
    """Compare, and remember what was decided: a file can't take the other way when a size changes."""
    if not number(b):
        return NotImplemented
    gap = a - b
    if not isinstance(gap, Num):
        return OPS[op](gap, 0)
    holds, asked = OPS[op](gap.v, 0), sys._getframe(2).f_code.co_filename
    if asked in (job.source, plain.__file__) and not 0 < abs(gap.const) < 0.01:       # a tolerance that small only asks whether two things meet
        at = spot()
        job.choices.setdefault((gap.text, op, at["function"], at["line"]), holds)
    return holds


def stand_in(real, name, before="(%s)", after=""):
    """A maths function that also works on sizes."""
    def call(*args):
        if not any(isinstance(a, Num) for a in args):
            return real(*args)
        return term(real(*map(value, args)), f"{name}({'; '.join(before % formula(a) for a in args)}){after}", keys(*args))
    return call


def maths():
    m = types.ModuleType("math")

    def guard(name, real):
        def call(*args, **kw):
            if any(isinstance(a, Num) for a in args):
                raise Gap(f"math.{name} of a size")
            return real(*args, **kw)
        return call
    for name, real in vars(math).items():
        if not name.startswith("__"):
            setattr(m, name, guard(name, real) if callable(real) else real)
    for name in ("sin", "cos", "tan"):
        setattr(m, name, stand_in(getattr(math, name), name, "(%s) * 1 rad"))
    for name in ("asin", "acos", "atan", "atan2"):
        setattr(m, name, stand_in(getattr(math, name), name, after=" / 1 rad"))
    for name in ("sqrt", "exp", "log10"):
        setattr(m, name, stand_in(getattr(math, name), name))
    m.log = stand_in(math.log, "log")
    m.fabs = abs
    m.pow = lambda a, b: a ** b
    m.hypot = lambda *a: m.sqrt(sum(q * q for q in a))
    m.dist = lambda a, b: m.hypot(*(p - q for p, q in zip(a, b)))
    m.radians = lambda a: a * (math.pi / 180)
    m.degrees = lambda a: a * (180 / math.pi)
    for name in ("floor", "ceil", "trunc"):
        setattr(m, name, getattr(math, name))       # these ask a number for its own answer, which says it's a count
    return m


mth = maths()


def pick(name, real):
    """min or max, as a formula where one is needed."""
    def call(*args, **kw):
        many = list(args[0]) if len(args) == 1 else list(args)
        lost = broken(many)
        if lost:
            return lost
        if kw or not any(isinstance(q, Num) for q in many):
            return real(many, **kw)
        gaps = [q - many[0] for q in many]
        if not any(isinstance(g, Num) for g in gaps):
            return many[0] + real(gaps)
        return term(real(map(value, many)), f"{name}({'; '.join(map(formula, many))})", keys(*many))
    return call


class Vec:
    def __init__(self, x=0, y=0, z=0):
        lost = broken(x, y, z)
        if lost:
            raise Gap(problems=lost.problems)
        self.x, self.y, self.z = (x.x, x.y, x.z) if isinstance(x, (Vec, FreeCAD.Vector)) else x if isinstance(x, (tuple, list)) else (x, y, z)

    def __iter__(self): return iter((self.x, self.y, self.z))
    def __getitem__(self, i): return (self.x, self.y, self.z)[i]
    def __len__(self): return 3
    def __neg__(self): return self * -1
    def __add__(self, o): return Vec(self.x + o.x, self.y + o.y, self.z + o.z)
    def __sub__(self, o): return Vec(self.x - o.x, self.y - o.y, self.z - o.z)
    def __mul__(self, k): return self.dot(k) if isinstance(k, (Vec, FreeCAD.Vector)) else Vec(self.x * k, self.y * k, self.z * k)
    def __rmul__(self, k): return Vec(self.x * k, self.y * k, self.z * k)
    def __truediv__(self, k): return Vec(self.x / k, self.y / k, self.z / k)
    add, sub = __add__, __sub__
    def dot(self, o): return self.x * o.x + self.y * o.y + self.z * o.z
    def cross(self, o): return Vec(self.y * o.z - self.z * o.y, self.z * o.x - self.x * o.z, self.x * o.y - self.y * o.x)
    def distanceToPoint(self, o): return (self - o).Length
    Length = property(lambda self: mth.sqrt(self.dot(self)))

    def multiply(self, k):
        self.x, self.y, self.z = self.x * k, self.y * k, self.z * k
        return self

    def normalize(self):
        return self.multiply(1 / self.Length)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return missing(f"Vector.{name}")

    @property
    def now(self):
        """Where it is with the sizes as they are."""
        return FreeCAD.Vector(value(self.x), value(self.y), value(self.z))

    @property
    def fixed(self):
        return not any(isinstance(q, Num) for q in self)


def steady(v, what):
    """A direction that has to stay put."""
    v = Vec(v)
    if not v.fixed:
        raise Gap(what)
    return v.now


# ---------- features ----------

def new(kind, name):
    o = job.doc.addObject(kind, f"{job.where}_{name}")
    if kind.startswith("Part::") and hasattr(o, "Refine"):
        o.Refine = False                # only where the design asks for it, whatever this FreeCAD is set to do
    return o


def put(o, path, x):
    if isinstance(x, Num):
        o.setExpression(path, x.text)


def size(o, name, x):
    setattr(o, name, value(x))
    put(o, name, x)


class Turn:
    """A rotation: always the same, or worked out from sizes as an axis and an angle in degrees."""
    def __init__(self, rotation=None, axis=None, angle=None):
        self.rotation, self.axis, self.angle = rotation or FreeCAD.Rotation(), axis, angle


def vector(v):
    return f"vector({formula(v.x)}; {formula(v.y)}; {formula(v.z)})"


def place(o, at, turn=None):
    turn = turn or Turn()
    o.Placement = FreeCAD.Placement(at.now, turn.rotation)
    if turn.axis is not None:
        o.setExpression("Placement", f"placement({vector(at)}; rotation({vector(turn.axis)}; ({formula(turn.angle)}) * 1 deg))")
        return
    for a in "xyz":
        put(o, f"Placement.Base.{a}", getattr(at, a))


def towards(axis):
    """The turn that points Z along an axis."""
    axis = Vec(axis)
    if axis.fixed:
        return Turn(FreeCAD.Rotation(FreeCAD.Vector(0, 0, 1), axis.now))
    level = Vec(axis.y * -1, axis.x, 0.0)
    return Turn(FreeCAD.Rotation(FreeCAD.Vector(0, 0, 1), axis.now), level, mth.degrees(mth.atan2(mth.hypot(axis.x, axis.y), axis.z)))


# ---------- outlines ----------

class Edge:
    """A line, a three-point arc, a circle or a smooth curve, kept as the points that define it."""
    def __init__(self, kind, *pts, r=None, axis=None):
        self.kind, self.pts, self.r, self.axis = kind, [Vec(p) for p in pts], r, axis

    def moved(self, by): return Edge(self.kind, *[p + by for p in self.pts], r=self.r, axis=self.axis)
    def toShape(self): return self
    def copy(self): return self
    Edges = property(lambda self: [self])
    ends = property(lambda self: (self.pts[0], self.pts[-1]))

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return missing(f"{self.kind}.{name}")


def circle(r, centre=ORIGIN, axis=FreeCAD.Vector(0, 0, 1), *rest):
    if rest:
        raise Gap("Part.makeCircle for part of a circle")
    return Edge("circle", centre, r=r, axis=steady(axis, "a circle that turns with a size"))


class Spline:
    """A smooth curve, through its points or only guided by them. Any place along it is a fixed mix of those points, as long as its knots stay put."""
    def __init__(self): self.pts, self.kind = [], "through"

    def interpolate(self, Points, *args, **kw):
        if args or kw:
            raise Gap("BSplineCurve.interpolate with more than its points")
        self.pts, self.kind = [Vec(p) for p in Points], "through"
        if not all(p.fixed for p in self.pts):
            noted("BSplineCurve.interpolate, which a sketch only follows closely when its points move (buildFromPoles is exact)")

    def buildFromPoles(self, poles, *args, **kw):
        if args or kw:
            raise Gap("BSplineCurve.buildFromPoles with more than its points")
        self.pts, self.kind = [Vec(p) for p in poles], "guided"

    def toShape(self): return Edge(self.kind, *self.pts)
    FirstParameter = property(lambda self: real_curve(self.kind, self.pts).FirstParameter)
    LastParameter = property(lambda self: real_curve(self.kind, self.pts).LastParameter)
    def value(self, u): return self._mix(lambda c: c.value(value(u)))
    def tangent(self, u): return (self._mix(lambda c: c.getDN(value(u), 1)).normalize(),)

    def _mix(self, ask):
        if all(p.fixed for p in self.pts):
            return Vec(ask(real_curve(self.kind, self.pts)))
        out = Vec()
        for p, share in zip(self.pts, shares(self.kind, self.pts)):
            k = ask(share).x
            if abs(k) > 1e-12:
                out = out + p * k
        return out

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return missing(f"BSplineCurve.{name}")


def real_curve(kind, pts, **kw):
    curve = Real.BSplineCurve()
    if kind == "guided":
        curve.buildFromPoles([p.now for p in pts])
    else:
        curve.interpolate([p.now for p in pts])
    return curve


def shares(kind, pts):
    """For each point, a curve whose x says how much that point counts anywhere along the way."""
    out, n = [], len(pts)
    knots = real_curve(kind, pts).getKnots()
    for j in range(n):
        one = [FreeCAD.Vector(1 if i == j else 0, i * 1e-3, 0) for i in range(n)]
        c = Real.BSplineCurve()
        if kind == "guided":
            c.buildFromPoles(one)
        else:
            c.interpolate(Points=one, Parameters=knots)
        out.append(c)
    return out


class Wire:
    def __init__(self, edges, offset=None):
        if isinstance(edges, Wire):
            edges, offset = edges.edges, offset or edges.offset
        self.edges, self.offset = list(edges) if isinstance(edges, (list, tuple)) else [edges], offset
        lost = broken(self.edges)
        if lost:
            raise Gap(problems=lost.problems)

    def makeOffset2D(self, by, join=0, *rest): return Wire(self.edges, (by, join))
    def moved(self, by): return Wire([e.moved(by) for e in self.edges], self.offset)
    def copy(self): return self
    def translated(self, by): return self.moved(Vec(by))
    Edges = property(lambda self: self.edges)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return missing(f"Wire.{name}")


def polygon(pts):
    pts = [Vec(p) for p in pts]
    return Wire([Edge("line", a, b) for a, b in zip(pts, pts[1:])])


def loop(edges):
    """Edges put nose to tail, as FreeCAD does when it makes a wire. Each comes with whether it runs backwards."""
    def near(a, b): return (a.now - b.now).Length < 1e-5
    left, out = list(edges[1:]), [(edges[0], False)]
    while left:
        end = out[-1][0].ends[0 if out[-1][1] else 1]
        for e in left:
            if near(e.ends[0], end) or near(e.ends[1], end):
                out.append((e, not near(e.ends[0], end)))
                left.remove(e)
                break
        else:
            raise Gap("an outline that isn't closed")
    return out


# The axis a plane is square to, the two directions across it, and the turn from FreeCAD's own sketch plane.
PLANES = (("z", "xy", FreeCAD.Rotation()), ("y", "xz", FreeCAD.Rotation(FreeCAD.Vector(1, 0, 0), 90)),
          ("x", "yz", FreeCAD.Rotation(FreeCAD.Vector(1, 1, 1), 120)))


def flat(pts, round_axes=()):
    """The main plane that some points lie in at every size, or None."""
    for a, across, turn in PLANES:
        level = getattr(pts[0], a)
        gaps = [getattr(p, a) - level for p in pts]
        if all(not isinstance(g, Num) and abs(g) < 1e-9 for g in gaps) and all(abs(abs(getattr(n, a)) - 1) < 1e-9 for n in round_axes):
            return a, across, turn, level
    return None


def poles_of(edge, across):
    """A smooth curve's control points, as formulas."""
    pts = edge.pts
    if edge.kind == "guided":
        return [[getattr(p, a) for a in across] for p in pts]
    parts = [[q.x for q in c.getPoles()] for c in shares(edge.kind, [Vec(getattr(p, across[0]), getattr(p, across[1]), 0) for p in pts])]
    return [[sum((getattr(p, a) * parts[j][i] for j, p in enumerate(pts) if abs(parts[j][i]) > 1e-12), 0.0) for a in across]
            for i in range(len(parts[0]))]


def centre_of(a, m, b):
    """Where a three-point arc is centred. Its ends already hold it to a line, so only the coordinate that runs along that line is given.
    That leaves the solver a single answer, where a point on the curve would let the arc flip."""
    def same(p, q): return any(not isinstance(k, Num) and abs(k) < 1e-9 for k in (p - q, p + q))
    c = [(p + q) / 2 for p, q in zip(a, b)]
    d, r = [p - q for p, q in zip(m, c)], [p - q for p, q in zip(a, c)]
    if not (same(d[0], r[0]) and same(d[1], r[1]) or same(d[0], r[1]) and same(d[1], r[0])):      # not simply half a circle
        (x1, y1), (x2, y2) = [(p[0] - a[0], p[1] - a[1]) for p in (m, b)]
        k, s1, s2 = (x1 * y2 - y1 * x2) * 2, x1 * x1 + y1 * y1, x2 * x2 + y2 * y2
        c = [a[0] + (y2 * s1 - y1 * s2) / k, a[1] + (x1 * s2 - x2 * s1) / k]
    wide = abs(value(b[0]) - value(a[0])) >= abs(value(b[1]) - value(a[1]))
    return (None, c[1]) if wide else (c[0], None)


def sketch(wires, open_ended=False):
    """A fully dimensioned sketch of some outlines."""
    edges = [e for w in wires for e in w.edges]
    plane = flat([p for e in edges for p in e.pts], [e.axis for e in edges if e.axis])
    if not plane:
        raise Gap("an outline that isn't level with a main plane")
    a, (u, w), turn, level = plane
    s, base = new("Sketcher::SketchObject", "Sketch"), Vec()
    setattr(base, a, level)
    place(s, base, Turn(turn))

    def spot_of(p): return FreeCAD.Vector(value(getattr(p, u)), value(getattr(p, w)), 0)

    def hold(kind, q, *where):
        i = s.addConstraint(Sketcher.Constraint(kind, *where, value(q)))
        put(s, f"Constraints[{i}]", q)

    def pin(geometry, end, x, y):
        for kind, q in (("DistanceX", x), ("DistanceY", y)):
            if q is not None:
                hold(kind, q, -1, 1, geometry, end)

    def draw(e):
        if e.kind == "line":
            return s.addGeometry(Real.LineSegment(spot_of(e.pts[0]), spot_of(e.pts[1])), False)
        if e.kind == "arc":
            return s.addGeometry(Real.Arc(*map(spot_of, e.pts)), False)
        curve = real_curve(e.kind, [Vec(spot_of(p)) for p in e.pts])
        g = s.addGeometry(curve, False)
        s.exposeInternalGeometry(g)
        # The points that mark its knots aren't needed, and with them a big change in size can leave the curve in the wrong place without a word.
        for i in reversed([i for i in range(s.GeometryCount) if i > g and s.Geometry[i].TypeId == "Part::GeomPoint"]):
            s.delGeometry(i)
        rings = [i for i in range(s.GeometryCount) if i > g and s.Geometry[i].TypeId == "Part::GeomCircle"]
        for i, (x, y) in list(zip(rings, poles_of(e, (u, w))))[1:-1]:
            pin(i, 3, x, y)
        return g

    for wire in wires:
        if len(wire.edges) == 1 and wire.edges[0].kind == "circle":
            e = wire.edges[0]
            g = s.addGeometry(Real.Circle(spot_of(e.pts[0]), FreeCAD.Vector(0, 0, 1), value(e.r)), False)
            pin(g, 3, getattr(e.pts[0], u), getattr(e.pts[0], w))
            hold("Radius", e.r, g)
            continue
        drawn = []
        for e, back in loop(wire.edges):
            if e.kind == "circle":
                raise Gap("a circle joined to other lines")
            g = draw(e)
            first = (s.getPoint(g, 1) - spot_of(e.pts[0])).Length <= (s.getPoint(g, 2) - spot_of(e.pts[0])).Length
            ends = (1, 2) if first else (2, 1)
            drawn.append((g, *(ends[::-1] if back else ends), e.ends[1 if back else 0], e.ends[0 if back else 1]))
            if e.kind == "arc":
                pin(g, 3, *centre_of(*[(getattr(q, u), getattr(q, w)) for q in e.pts]))
        if open_ended:
            for g, start, end, p, q in drawn:
                pin(g, start, getattr(p, u), getattr(p, w))
                pin(g, end, getattr(q, u), getattr(q, w))
            continue
        for (g, start, end, p, q), after in zip(drawn, drawn[1:] + drawn[:1]):
            if (q.now - after[3].now).Length > 1e-5:
                raise Gap("an outline that isn't closed")
            s.addConstraint(Sketcher.Constraint("Coincident", g, end, after[0], after[1]))
            pin(g, start, getattr(p, u), getattr(p, w))
    offsets = [q for q in wires if q.offset]
    if not offsets:
        return s
    if len(wires) > 1:
        raise Gap("an offset outline with holes")
    fill = new("Part::Face", "Fill")          # offsetting the bare sketch would leave an outline that isn't closed
    fill.Sources, fill.FaceMakerClass = [s], "Part::FaceMakerBullseye"
    o = new("Part::Offset2D", "Offset")
    o.Source, o.Join, o.Mode, o.Fill = fill, offsets[0].offset[1], 0, False
    size(o, "Value", offsets[0].offset[0])
    return o


class Face:
    def __init__(self, wires, *_):
        self.wires = [Wire(q) for q in (wires if isinstance(wires, (list, tuple)) else [wires])]

    def copy(self): return self

    def extrude(self, by):
        by = Vec(by)

        def make(t):
            along = [a for a in "xyz" if abs(value(getattr(by, a))) > 1e-12]
            if len(along) != 1 and not by.fixed:
                raise Gap("a slanted extrusion that depends on a size")
            o = new("Part::Extrusion", "Extrude")
            o.Base, o.DirMode, o.Solid = sketch([w.moved(t) for w in self.wires]), "Custom", True
            if len(along) == 1:
                far = getattr(by, along[0])
                sign = 1 if value(far) > 0 else -1
                o.Dir = FreeCAD.Vector(*[sign if a == along[0] else 0 for a in "xyz"])
                size(o, "LengthFwd", far * sign)
            else:
                o.Dir = by.now.normalize()
                o.LengthFwd = by.now.Length
            return o
        return Solid(make)

    def revolve(self, base, axis, angle=360):
        base = Vec(base)

        def make(t):
            o = new("Part::Revolution", "Revolve")
            o.Source, o.Axis, o.Solid = sketch([w.moved(t) for w in self.wires]), steady(axis, "revolving round an axis that turns with a size"), True
            o.Base = (base + t).now
            for a in "xyz":
                put(o, f"Base.{a}", getattr(base + t, a))
            size(o, "Angle", angle)
            return o
        return Solid(make)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return missing(f"Face.{name}")


# ---------- solids ----------

class Side:
    """An edge of a finished shape, for choosing which to round."""
    def __init__(self, index, real): self.index, self.real = index, real

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return getattr(self.real, name)


class Solid:
    """make(offset) builds the feature. A plain shape takes a move into its own sizes; anything else is moved by a link."""
    ShapeType = "Solid"

    def __init__(self, make=None, obj=None, drawn=None):
        self.make, self.obj, self.shift, self.moves, self.drawn, self.at = make, obj, Vec(), [], drawn, spot()
        self.shared = False         # whether a copy uses the same feature

    Solids = property(lambda self: [self])

    def feature(self):
        if self.obj is None:
            try:
                self.obj = self.make(self.shift)
            except Gap as gap:                          # it's only drawn now, so say where the design asked for it
                raise Gap(problems=[p if p["function"] else {**p, **self.at} for p in gap.problems]) from None
        for kind, *how in self.moves:
            if kind == "mirror":
                o = new("Part::Mirroring", "Mirror")
                base, normal = how
                o.Source, o.Base, o.Normal = self.obj, base.now, normal
                for a in "xyz":
                    put(o, f"Base.{a}", getattr(base, a))
            else:
                o = new("App::Link", "Moved")
                o.LinkedObject, o.LinkTransform = self.obj, True
                place(o, *how)
            self.obj = o
        self.moves = []
        return self.obj

    @property
    def now(self):
        """The real shape, with the sizes as they are."""
        o = self.feature()
        job.doc.recompute()
        return Real.getShape(o)

    def copy(self):
        simple = self.obj is None and self.make and not self.moves
        out = Solid(self.make, drawn=self.drawn) if simple else Solid(None, self.feature())
        out.shift = self.shift
        out.shared = self.shared = self.shared or not simple
        return out

    def translate(self, by):
        by = Vec(by)
        if self.make and self.obj is None and not self.moves:
            self.shift = self.shift + by
        elif self.moves and self.moves[-1][0] == "move":
            _, at, turn = self.moves[-1]
            self.moves[-1] = ("move", at + by, turn)
        else:
            self.moves.append(("move", by, Turn()))
        return self

    def rotate(self, centre, axis, angle):
        c, axis = Vec(centre), steady(axis, "turning round an axis that turns with a size")
        axis.normalize()
        k, s, co = Vec(axis), mth.sin(mth.radians(angle)), mth.cos(mth.radians(angle))
        turned = c * co + k.cross(c) * s + k * (k.dot(c) * (1 - co))
        turn = Turn(FreeCAD.Rotation(axis, value(angle)), k if isinstance(angle, Num) else None, angle)
        self.moves.append(("move", c - turned, turn))
        return self

    def translated(self, by): return self.copy().translate(by)
    def rotated(self, *how): return self.copy().rotate(*how)

    def mirror(self, base, normal):
        out = self.copy()
        out.moves.append(("mirror", Vec(base), steady(normal, "a mirror that turns with a size")))
        return out

    def _with(self, kind, name, others):
        many = list(others) if isinstance(others, (list, tuple)) else [others]
        lost = broken(many)
        if lost:
            return lost
        if not many:
            return self
        o = new(kind, name)
        o.Shapes = [self.feature()] + [q.feature() for q in many]
        return Solid(None, o)

    def fuse(self, others, *_): return self._with("Part::MultiFuse", "Join", others)
    def multiFuse(self, others, *_): return self.fuse(others)
    def common(self, others, *_): return self._with("Part::MultiCommon", "Overlap", others)

    def cut(self, others, *_):
        many = list(others) if isinstance(others, (list, tuple)) else [others]
        lost = broken(many)
        if lost:
            return lost
        if not many:
            return self
        tool = many[0].fuse(many[1:]).feature()
        o = new("Part::Cut", "Cut")
        o.Base, o.Tool = self.feature(), tool
        return Solid(None, o)

    def removeSplitter(self):
        o = self.feature()
        if not job.tidy:
            return self
        if not self.shared and "Refine" in o.PropertiesList and o.TypeId.startswith("Part::"):
            o.Refine = True
            return self
        if o.TypeId == "App::Link":         # it only takes a shape, and says nothing when given a link
            held = new("Part::Compound", "Copy")
            held.Links = [o]
            o = held
        merged = new("Part::Refine", "Merged")
        merged.Source = o
        return Solid(None, merged)

    @property
    def Edges(self):
        if self.obj is None and self.drawn:
            self.make = self.drawn              # a Part Design body doesn't follow a primitive that moves, so draw it instead
        return [Side(i + 1, e) for i, e in enumerate(self.now.Edges)]

    def _dress(self, kind, name, prop, amount, edges):
        """A Part Design fillet or chamfer, in a body that starts from this shape. Part's own can't take formulas."""
        if not edges:
            return self
        if not all(isinstance(e, Side) for e in edges):
            return broken(edges) or missing(f"Shape.make{name} on edges of something else")
        o = self.feature()
        body = new("PartDesign::Body", f"{name}Body")
        body.BaseFeature = o
        job.doc.recompute()
        f = body.newObject(kind, f"{job.where}_{name}")
        f.Base = (body.Group[0], [f"Edge{e.index}" for e in edges])
        size(f, prop, amount)
        if isinstance(amount, Num):                     # nothing to round at zero, which would otherwise be an error
            f.setExpression(prop, f"max({amount.text}; {TINY})")
            f.setExpression("Suppressed", f"{amount.text} <= {TINY} ? 1 : 0")
        return Solid(None, body)

    def makeFillet(self, r, edges, *rest):
        return missing("Shape.makeFillet with two radii") if rest else self._dress("PartDesign::Fillet", "Fillet", "Radius", r, edges)

    def makeChamfer(self, r, edges, *rest):
        return missing("Shape.makeChamfer with two sizes") if rest else self._dress("PartDesign::Chamfer", "Chamfer", "Size", r, edges)

    def isNull(self): return False

    def isValid(self): return self.now.isValid()

    def _measured(name):
        def ask(self):
            noted(f"a finished shape's {name}, which doesn't follow the sizes")
            return getattr(self.now, name)
        return property(ask)
    BoundBox, Volume, Area, CenterOfMass = map(_measured, ("BoundBox", "Volume", "Area", "CenterOfMass"))

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return missing(f"Shape.{name}")


def primitive(kind, name, at, axis, **sizes):
    turn = towards(axis) if axis is not None else None

    def make(t):
        o = new(kind, name)
        for prop, x in sizes.items():
            size(o, prop, x)
        place(o, Vec(at) + t, turn)
        return o
    return Solid(make)


def block(l, w, h, at=ORIGIN, axis=None, *rest):
    if rest:
        raise Gap("Part.makeBox with a turn")
    at = Vec(at)
    out = primitive("Part::Box", "Box", at, axis, Length=l, Width=w, Height=h)
    if axis is None:
        pts = [at, at + Vec(l), at + Vec(l, w), at + Vec(0, w)]
        out.drawn = Face(polygon(pts + pts[:1])).extrude(Vec(0, 0, h)).make
    return out


def round_thing(kind, name, *props):
    """A cylinder, cone, sphere or ring: its sizes, then where it is and which way it points."""
    def make(*args):
        sizes, where, rest = args[:len(props)], args[len(props):len(props) + 2], args[len(props) + 2:]
        if rest:
            raise Gap(f"Part.make{name} for part of one")
        at, axis = (*where, *(ORIGIN, FreeCAD.Vector(0, 0, 1))[len(where):])
        return primitive(kind, name, at, None if name == "Sphere" else axis, **dict(zip(props, sizes)))
    return make


def loft(wires, solid=False, ruled=False, closed=False, *_):
    if closed:
        raise Gap("Part.makeLoft that closes on itself")

    def make(t):
        o = new("Part::Loft", "Loft")
        o.Sections, o.Solid, o.Ruled = [sketch([Wire(w).moved(t)]) for w in wires], solid, ruled
        return o
    return Solid(make)


def tube(path, r0, r1=None):
    """kit.tube as a sweep, with a circle at each end."""
    pts = [Vec(q) for q in path]
    radii = (r0, r0 if r1 is None else r1)
    ends = [(pts[0], pts[1] - pts[0]), (pts[-1], pts[-1] - pts[-2])]
    plane = flat(pts)
    if not plane and not all(p.fixed for p in pts):
        raise Gap("a tube along a path that isn't level with a main plane, and changes with a size")
    if plane and plane[0] == "z":           # FreeCAD pinches a pipe that lies flat, so make it upright and turn it down
        return tube([Vec(p.z, p.x, p.y) for p in pts], *radii).rotate(ORIGIN, FreeCAD.Vector(1, 1, 1), -120)

    def turn_of(i, d):
        if all(p.fixed for p in pts):
            return Turn(plain.tube_ends([p.now for p in pts])[i][1])
        angle, axis = (mth.atan2(d.y * -1, d.z), Vec(1, 0, 0)) if plane[0] == "x" else (mth.atan2(d.x, d.z), Vec(0, 1, 0))
        angle = mth.degrees(angle)
        return Turn(FreeCAD.Rotation(axis.now, value(angle)), axis if isinstance(angle, Num) else None, angle)

    def winding(line, t):
        """No sizes in the path, and sketches are flat, so the path itself stays as it is."""
        spine = new("Part::Feature", "Path")
        spine.Shape = real_curve("guided", line.pts).toShape()
        rings = []
        for i, ((at, d), r) in enumerate(zip(ends, radii)):
            ring = new("Part::Circle", "Ring")
            size(ring, "Radius", r)
            place(ring, at + t, turn_of(i, d))
            rings.append(ring)
        o = new("Part::Sweep", "Tube")
        o.Sections, o.Spine, o.Solid, o.Frenet = rings, (spine, ["Edge1"]), True, False
        return o

    def make(t):
        line = Edge("guided", *[p + t for p in pts])
        if not plane:
            return winding(line, t)
        body = new("PartDesign::Body", "TubeBody")           # Part's own sweep can't be told which way is sideways
        spine, rings = sketch([Wire([line])], open_ended=True), []
        for i, ((at, d), r) in enumerate(zip(ends, radii)):
            ring = new("Sketcher::SketchObject", "Ring")
            place(ring, at + t, turn_of(i, d))
            g = ring.addGeometry(Real.Circle(ORIGIN, FreeCAD.Vector(0, 0, 1), value(r)), False)
            ring.addConstraint(Sketcher.Constraint("Coincident", g, 3, -1, 1))
            put(ring, f"Constraints[{ring.addConstraint(Sketcher.Constraint('Radius', g, value(r)))}]", r)
            rings.append(ring)
        for o in (spine, *rings):
            body.addObject(o)
        o = body.newObject("PartDesign::AdditivePipe", f"{job.where}_Tube")
        o.Profile, o.Spine, o.Sections = rings[0], (spine, ["Edge1"]), [rings[1]]
        o.Mode, o.Transformation = "Binormal", "Multisection"
        o.Binormal = FreeCAD.Vector(*[1 if a == plane[0] else 0 for a in "xyz"])
        return body
    return Solid(make)


# ---------- stand-in modules ----------

def module(name, **known):
    m = types.ModuleType(name)
    m.__dict__.update(known)

    def lost(q):
        if q.startswith("__"):
            raise AttributeError(q)
        return missing(f"{name}.{q}")
    m.__getattr__ = lost
    return m


def from_file(name):
    return lambda *_, **__: [("Imported", missing(f"kit.{name}, a shape from a file", "file"), "#888888")]


class Loaded:
    """Part.Shape() with nothing in it, until it's read from a file."""
    def __init__(self): self.lost = None
    def read(self, *_): self.lost = missing("Part.Shape.read, a shape from a file", "file")
    importBrep = importBrepFromString = read

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return getattr(self.lost or missing(f"Part.Shape().{name}"), name)


part_module = module(
    "Part", makePolygon=polygon, Wire=Wire, Face=Face, makeFace=lambda w, *_: Face(w), makeLoft=loft, BSplineCurve=Spline, makeCircle=circle,
    Shape=lambda s=None: s.copy() if s is not None else Loaded(), Circle=lambda centre, axis, r: circle(r, centre, axis),
    makeLine=lambda a, b: Edge("line", a, b), LineSegment=lambda a, b: Edge("line", a, b), Arc=lambda a, b, c: Edge("arc", a, b, c), makeBox=block,
    makeCylinder=round_thing("Part::Cylinder", "Cylinder", "Radius", "Height"), makeCone=round_thing("Part::Cone", "Cone", "Radius1", "Radius2", "Height"),
    makeSphere=round_thing("Part::Sphere", "Sphere", "Radius"), makeTorus=round_thing("Part::Torus", "Torus", "Radius1", "Radius2"))


# ---------- hand edits ----------

def slab(p, n, u, v, w, l, h):
    """hand._slab as a box: w across u, l across v, and h along n, which may be backwards."""
    corner = p - u * (w / 2) - v * (l / 2) + n * min(h, 0)
    o = new("Part::Box", "Block")
    o.Length, o.Width, o.Height = w, l, abs(h)
    o.Placement = FreeCAD.Placement(corner, FreeCAD.Rotation(u, v, n, "ZXY"))
    return Solid(None, o)


def rod(p, way, r, h):
    return Solid(None, primitive("Part::Cylinder", "Round", p, way, Radius=r, Height=h).feature())


def edited(shape, e):
    """One hand edit, as edits.py would make it. It stays where it was made, as it does there."""
    now, kind = shape.now, e["op"]
    if kind == "push":
        raise Gap("a face pulled or pushed by hand")
    if kind == "round":
        chosen_edges = hand.face_at(now, e["point"], e.get("normal")).OuterWire.Edges
        sides = [Side(i + 1, q) for i, q in enumerate(now.Edges) if any(q.isSame(c) for c in chosen_edges)]
        return shape.makeChamfer(e["size"], sides) if e.get("bevel") else shape.makeFillet(e["size"], sides)
    p, n, u, v, sink = hand._frame(now, e)
    if kind == "hole":
        return shape.cut(rod(p + n, n * -1, e["diameter"] / 2, (e.get("depth") or ALWAYS) + 1))
    if kind == "post":
        return shape.fuse(rod(p - n * sink, n, e["diameter"] / 2, e["height"] + sink))
    if kind == "block":
        return shape.fuse(slab(p - n * sink, n, u, v, e["width"], e["length"], e["height"] + sink))
    if kind == "pocket":
        return shape.cut(slab(p + n, n, u, v, e["width"], e["length"], -(e["depth"] + 1)))
    raise Gap(f"the hand edit \"{kind}\"")


def apply_edits(parts, edits):
    by_id = {p.id: p for p in parts}
    for n, e in enumerate(edits, 1):
        part = by_id.get(e["part"])
        if part is None or isinstance(part.shape, Missing):
            continue
        job.where = "Edit"
        try:
            part.shape = edited(part.shape, e).removeSplitter()
        except Gap as gap:
            part.shape = Missing([{**p, "function": f"hand edit {n}", "line": 0} for p in gap.problems])


# ---------- the conversion ----------

def makes_mesh(text):
    """Does a design work out its own surface? Told from its code, as running it can take many minutes."""
    for node in ast.walk(ast.parse(text)):
        names = [a.name for a in node.names] if isinstance(node, (ast.Import, ast.ImportFrom)) else [node.attr] if isinstance(node, ast.Attribute) else \
            [node.id] if isinstance(node, ast.Name) else []
        for name in names:
            if name.split(".")[0] in MESH:
                return {"what": name, "kind": "mesh", "function": "", "line": node.lineno}
    return None


def switch(q):
    """Something to turn on or off, such as a preview."""
    return q.min == 0 and q.max == 1 and q.step == 1


def convert(source, values, out, edits=(), shape=None, tidy=True):
    """Write a design to out as an .FCStd whose variables are its sizes, set as they are now.

    shape has sizes to draw it at first, for a design where something only exists at some of them, such as a corner that isn't square.
    tidy merges faces that carry on into each other after a join, as the design does. Now and then that breaks a good shape.
    Returns {"problems": [...]} if any part can't be converted, and otherwise what verify.py needs to try it.
    """
    with open(source, encoding="utf-8") as f:
        text = f.read()
    mesh = makes_mesh(text)
    if mesh:
        return {"problems": [mesh]}
    fixed = {}
    while True:
        try:
            made = attempt(source, text, values, out, edits, fixed, shape or {}, tidy)
            if not (tidy and made.get("broke")):
                return made
            tidy = False
        except Count as count:
            again = [k for k in count.keys if k not in fixed]
            if not again:
                raise
            fixed.update(dict.fromkeys(again, "count"))
        finally:
            FreeCAD.closeDocument(job.doc.Name)


def attempt(source, text, values, out, edits, fixed, shape, tidy):
    global job
    job = Job(source, tidy)
    doc = job.doc = FreeCAD.newDocument("Model", hidden=True)
    sizes, job.calcset = doc.addObject("App::VarSet", "Sizes"), doc.addObject("App::VarSet", "Calc")
    kept = {k: sys.modules.get(k) for k in ("math", "Part", "FreeCAD", "kit")}
    try:
        sys.modules.update(math=mth, Part=part_module, FreeCAD=module("FreeCAD", Vector=Vec, Rotation=FreeCAD.Rotation, BoundBox=FreeCAD.BoundBox))
        kit = sys.modules["kit"] = types.ModuleType("kit")
        kit.__file__, kit.min, kit.max = plain.__file__, pick("min", builtins.min), pick("max", builtins.max)
        with open(plain.__file__, encoding="utf-8") as f:
            exec(compile(f.read(), plain.__file__, "exec"), kit.__dict__)
        kit.HERE, kit.tube = os.path.dirname(source), tube
        for name in ("load_step", "load_outline"):
            setattr(kit, name, from_file(name))
        ns = {"__name__": "design", "__file__": source, "min": kit.min, "max": kit.max}
        exec(compile(text, source, "exec"), ns)
        p, named = variables(ns["PARAMS"], {**values, **{k: v for k, v in shape.items() if k not in fixed}}, sizes, fixed)
        for name, made in list(ns.items()):
            if isinstance(made, types.FunctionType) and made.__module__ == "design" and name != "build":
                ns[name] = watched(made, name)
        try:
            parts = ns["build"](p).parts
        except Gap as gap:
            return {"problems": [{**q, "part": None} for q in unique(gap.problems)]}
        apply_edits(parts, edits)
        done, problems = finish(parts)
    finally:
        for k, v in kept.items():
            sys.modules.pop(k, None)
            if v is not None:
                sys.modules[k] = v
    if problems:
        return {"problems": hint(unique(problems), source, values, edits, ns["PARAMS"], values)}
    if not named:
        return {"problems": [{"what": "no sizes to change", "kind": "none", "function": "", "line": 0}]}
    shown = {name for _, _, name in done} | {o.Tip.Name for o in doc.Objects if o.TypeId == "PartDesign::Body" and o.Tip}       # a body shows its last feature
    for o in doc.Objects:
        if hasattr(o, "Visibility"):
            o.Visibility = o.Name in shown
    group = doc.addObject("App::DocumentObjectGroup", "Parts")
    group.Label, group.Group = "Finished parts", [doc.getObject(name) for _, _, name in done]
    left = [q for q in ns["PARAMS"] if q.key in fixed]
    doc.Comment = "Made with 3D Builder. Change the variables in Sizes and the model follows." + (
        f" These stay as they were: {', '.join(f'{q.label} ({current(q, values):g})' for q in left)}." if left else "")
    for q in ns["PARAMS"]:
        if q.key in named:
            setattr(sizes, named[q.key], current(q, values))
    doc.recompute()
    bad = memory.broken(doc)
    loose = [o for o in doc.Objects if o.TypeId == "Sketcher::SketchObject" and not o.FullyConstrained]
    if bad:
        owner = {name: part for _, part, name in done}
        return {"broke": True, "problems": unique([{"part": next((owner[q.Name] for q in [o, *o.InListRecursive] if q.Name in owner), None), "kind": "gap", "line": 0,
                                     "what": f"{o.TypeId}, which FreeCAD couldn't rebuild", "function": o.Name} for o in bad])}
    if loose:
        return {"problems": [{"part": None, "kind": "gap", "line": 0, "what": "a sketch that isn't fully constrained", "function": o.Name} for o in loose]}
    doc.saveAs(out)
    return {"parts": [{"id": i, "name": part, "object": name} for i, part, name in done], "sizes": named,
            "fixed": [{"key": q.key, "label": q.label, "why": fixed[q.key]} for q in left], "cases": cases(ns["PARAMS"], values, named),
            "choices": [{"formula": f, "op": op, "holds": holds, "function": where, "line": line} for (f, op, where, line), holds in job.choices.items()],
            "reads": [{"what": what, "function": where, "line": line} for (where, what), line in job.reads.items()]}


def current(q, values):
    return min(max(float(values.get(q.key, q.value)), q.min), q.max)


DEGREE = "\u00b0"
UNITS = {"mm": ("App::PropertyLength", "1 mm"), DEGREE: ("App::PropertyAngle", "1 deg")}


def variables(params, values, sizes, fixed):
    """Make a variable for each size that can be one. Returns what the design gets instead of its numbers, and {key: name in the file}."""
    p, named = {}, {}
    for q in params:
        p[q.key] = now = current(q, values)
        if switch(q):
            fixed[q.key] = "switch"
        if q.key in fixed:
            continue
        kind, unit = UNITS.get(q.unit, ("App::PropertyFloat", None))
        if unit == "1 mm" and q.min < 0:
            kind = "App::PropertyDistance"          # a length can't be negative
        name = spelled(sizes, q.key)
        sizes.addProperty(kind, name, q.group, f"{q.label}, {q.min:g} to {q.max:g}. {q.help}".strip())
        setattr(sizes, name, now)
        named[q.key] = name
        p[q.key] = Num(now, {f"Sizes.{name} / {unit}" if unit else f"Sizes.{name}": 1.0}, 0, frozenset([q.key]))
    return p, named


def spelled(sizes, key):
    """A name that formulas can use. FreeCAD reads some short ones, such as h, l and t, as units."""
    try:
        sizes.addProperty("App::PropertyFloat", key)
        job.calcset.addProperty("App::PropertyFloat", "try")
        job.calcset.setExpression("try", f"Sizes.{key} + 1")
        return key
    except Exception:
        return f"size_{key}"
    finally:
        if "try" in job.calcset.PropertiesList:
            job.calcset.setExpression("try", None)
            job.calcset.removeProperty("try")
        if key in sizes.PropertiesList and sizes.getGroupOfProperty(key) == "":
            sizes.removeProperty(key)


def watched(made, name):
    """A design's function, that names the features it makes, and that only loses its own answer if there's a gap in it."""
    names = made.__code__.co_varnames[:1] == ("p",)

    def call(*args, **kw):
        before = job.where
        if names:
            job.where = "".join(w.capitalize() for w in name.split("_"))
        try:
            return made(*args, **kw)
        except Gap as gap:
            return Missing(gap.problems)
        except Exception as exc:
            if memory.short(exc):
                raise
            at = exc.__traceback__
            while at.tb_next and at.tb_next.tb_frame.f_code.co_filename == job.source:
                at = at.tb_next
            what = "numpy with a size" if "dtype" in str(exc) or "ufunc" in str(exc) else f"{type(exc).__name__}: {exc}"
            return Missing([{"what": what, "kind": "gap", "function": name, "line": at.tb_lineno}])
        finally:
            job.where = before
    call.__name__, call.__module__, call.__wrapped__ = name, "design", made
    return call


def finish(parts):
    """Build the features each part needs. Returns [(id, name, object name)] and what went wrong."""
    done, problems = [], []
    for q in parts:
        job.where = "Part"
        try:
            if isinstance(q.shape, Missing):
                raise Gap(problems=q.shape.problems)
            o = q.shape.feature()
            if any(o.Name == name for *_, name in done):        # two parts that share a shape
                o = q.shape.copy().translate(Vec()).feature()
            if o.TypeId == "App::Link":                         # FreeCAD hides these when it opens a file that was made without its window
                shown = new("Part::Compound", "Shown")
                shown.Links = [o]
                o = shown
            o.Label = q.name
            done.append((q.id, q.name, o.Name))
        except Gap as gap:
            problems += [{**p, "part": q.name, "id": q.id} for p in gap.problems]
        except Exception as exc:
            if memory.short(exc):
                raise
            problems.append({"what": f"{type(exc).__name__}: {exc}", "kind": "gap", **getattr(q.shape, "at", {"function": "", "line": 0}), "part": q.name, "id": q.id})
    return done, problems


def hint(problems, source, values, edits, params, now):
    """If the parts that can't be converted are only there because of a switch, say which."""
    import build
    on = [q for q in params if switch(q) and current(q, now) > 0.5]
    for q in on:
        try:
            *_, design = build.load(source, {**values, q.key: 0}, edits)
        except Exception:
            continue
        left = {part.id for part in design.parts}
        for p in problems:
            if p.get("id") and p["id"] not in left:
                p["switch"] = q.label
    return problems


def cases(params, values, named):
    """The settings to try: as it is, everything moved together some of the way, and both ends of every size. The likeliest to fail come first."""
    sizes = [(q, current(q, values)) for q in params if q.key in named]
    out = [{"name": "as it is now", "values": {}}]
    if len(sizes) > 1:
        out += [{"name": f"every size 40% of the way to its {word}", "values": {q.key: now + (getattr(q, end) - now) * 0.4 for q, now in sizes}}
                for end, word in (("max", "most"), ("min", "least"))]
    return out + [{"name": f"{q.label} at {end:g}{'' if q.unit in ('', DEGREE) else ' '}{q.unit}", "values": {q.key: end}}
                  for q, now in sizes for end in (q.min, q.max) if end != now]
