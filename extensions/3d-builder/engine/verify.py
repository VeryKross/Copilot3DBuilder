"""Tries a FreeCAD file made by variables.py against the design it came from. Nothing from the converter is loaded here, so the file is on its own."""
import operator

import FreeCAD
import numpy as np
import Part

import build
import memory

OPS = {"<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge, "==": operator.eq, "!=": operator.ne}
CLOSE = 0.05           # mm that the outside or the middle of a part may be off, which is finer than a printer can show
_open = {}             # file -> document, as it's asked about once for every setting


def try_sizes(file, source, values, parts, sizes, case, choices=(), reads=(), edits=()):
    """Set the file's variables as in one case, and compare every part with what design.py makes. Returns {"problems": [...]}."""
    doc = _open.get(file) or _open.setdefault(file, FreeCAD.openDocument(file, hidden=True))
    now = {**values, **case["values"]}
    try:
        _, _, p, design = build.load(source, now, edits)
        wanted = {part.id: part for part in design.parts}
    except Exception as exc:
        if memory.short(exc):        # that says nothing about the design
            raise
        return {"problems": [], "skipped": f"{case['name']}: the design itself doesn't work there ({exc})"}
    for key, name in sizes.items():
        setattr(doc.Sizes, name, p[key])
    doc.recompute()
    problems, unsound = [], []
    bad = [o.Name for o in memory.broken(doc)]
    names = [part["name"] for part in parts]
    if sorted(wanted) != sorted(part["id"] for part in parts):
        extra = sorted({q.name for q in design.parts} ^ set(names))
        problems.append({"part": ", ".join(extra), "off": "only there at some settings"})
    for part in parts:
        if part["id"] in wanted:
            off = compare(wanted[part["id"]].shape, Part.getShape(doc.getObject(part["object"])))
            if off and not (wanted[part["id"]].shape.isValid() and len(wanted[part["id"]].shape.Solids) == 1):
                unsound.append(part["name"])
            elif off:
                problems.append({"part": part["name"], "off": off})
    if unsound and not problems:
        return {"problems": [], "skipped": f"{case['name']}: the design itself doesn't work there ({', '.join(unsound)} isn't one sound solid)"}
    if bad and not problems:
        problems.append({"part": None, "off": "some of its features don't rebuild"})
    if not problems:
        return {"problems": []}
    flips = changed(doc, choices)
    why = flips + [f"{r['function']}() line {r['line']} uses {r['what']}" for r in reads]
    if bad:
        why.append(f"FreeCAD couldn't rebuild {', '.join(bad[:4])}")
    return {"problems": [{**q, "kind": "mismatch", "setting": case["name"], "values": case["values"], "why": why} for q in problems], "flips": bool(flips), "broke": bool(bad) or any("not a valid" in q["off"] for q in problems)}


def compare(a, b):
    """What's different about two shapes, or None. Only the outcome matters, not how each was made."""
    if b.isNull():
        return "nothing there"
    skins = [s.tessellate(0.05) for s in (a, b)]
    out = []
    if a.isValid() and not b.isValid():
        out.append("not a valid solid")
    if len(a.Solids) != len(b.Solids):
        out.append(f"{len(b.Solids)} pieces instead of {len(a.Solids)}")
    # FreeCAD's own sum can be 0.02% out on curved faces with a lot cut from them, so go by whichever agrees better. A real difference shows in both.
    if min(abs(a.Volume - b.Volume), abs(inside(*skins[0]) - inside(*skins[1]))) > max(0.5, a.Volume * 1e-4):
        out.append(f"volume {b.Volume:.1f} mm³ instead of {a.Volume:.1f}")
    if abs(a.Area - b.Area) > max(0.5, a.Area * 1e-3):
        out.append(f"surface {b.Area:.1f} mm² instead of {a.Area:.1f}")
    def apart(x, y): return max(abs(getattr(x, k) - getattr(y, k)) for k in ("XMin", "XMax", "YMin", "YMax", "ZMin", "ZMax"))
    # The exact bounds of a swept skin can come out too big, and those of its facets a little small, so go by whichever agrees better.
    outside = min(apart(a.optimalBoundingBox(), b.optimalBoundingBox()), apart(*[around(points) for points, _ in skins]))
    if outside > CLOSE:
        out.append(f"outside off by {outside:.2f} mm")
    middle = (a.CenterOfGravity - b.CenterOfGravity).Length
    if middle > CLOSE:                  # the same size, but with something in another place
        out.append(f"weight off centre by {middle:.2f} mm")
    return ", ".join(out) or None


def inside(points, facets):
    """The volume inside a skin of facets."""
    corners = np.array([(p.x, p.y, p.z) for p in points])[np.array(facets)]
    return float(np.einsum("ij,ij->", corners[:, 0], np.cross(corners[:, 1], corners[:, 2]))) / 6


def around(points):
    box = FreeCAD.BoundBox()
    for p in points:
        box.add(p)
    return box


def changed(doc, choices):
    """Which of the design's decisions go the other way at this setting. The file can't follow those."""
    if not choices:
        return []
    asked = doc.addObject("App::VarSet", "Asked")
    try:
        for i, c in enumerate(choices):
            asked.addProperty("App::PropertyFloat", f"q{i}")
            asked.setExpression(f"q{i}", c["formula"])
        doc.recompute()
        return [f"{c['function']}() line {c['line']} decides by a size, and goes the other way here" for i, c in enumerate(choices)
                if OPS[c["op"]](getattr(asked, f"q{i}"), 0) != c["holds"]]
    finally:
        doc.removeObject(asked.Name)
