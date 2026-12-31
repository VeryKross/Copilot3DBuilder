"""Builds a design.py, and turns it into what the viewer, the checks and the slicer need. shapes.py knows FreeCAD's solids or Blender's meshes; this knows neither."""
import base64
import itertools
import json
import math
import os
from dataclasses import asdict

import numpy as np

import edits as hand
import kit
import printing
import shapes
from printing import slug

DENSITY = {"PLA": 1.24, "PETG": 1.27, "ABS": 1.04, "ASA": 1.07, "TPU": 1.21}
MIN_WALL = 0.8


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
        shapes.settle(part)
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
    design.because = str(ns.get("BECAUSE", ""))
    return ns.get("META", {}), params, p, design


# ---------- the view ----------

def b64(values, dtype=None):
    return base64.b64encode(np.asarray(values, dtype=dtype).tobytes()).decode()


def suits(design):
    """Which program a design belongs in. A single sculpted part rules out FreeCAD, as its sizes would have nothing to change there."""
    names = [q.name for q in design.parts if q.make == "print" and shapes.sculpted(q)]
    if not names:
        return {"app": "freecad", "why": "This design is drawn from sizes, so FreeCAD suits it best."}
    listed = " and ".join([", ".join(names[:-1]), names[-1]] if len(names) > 1 else names)
    return {"app": "blender", "why": f"{listed} {'are' if len(names) > 1 else 'is'} sculpted, so Blender suits this design best."}


def mass_properties(part):
    volume = shapes.volume(part.shape)
    rho = part.weight / volume if part.weight else DENSITY.get(part.material, 1.2) / 1000
    tensor = shapes.inertia(part.shape) * rho
    values, axes = np.linalg.eigh((tensor + tensor.T) / 2)
    if np.linalg.det(axes) < 0:
        axes[:, 0] *= -1
    return {"mass": volume * rho, "com": [round(v, 5) for v in shapes.centre(part.shape)], "inertia": [float(v) for v in values], "frame": quaternion(axes)}


def quaternion(m):
    """A 3x3 rotation as x, y, z, w."""
    k = [1 + m[0, 0] - m[1, 1] - m[2, 2], 1 - m[0, 0] + m[1, 1] - m[2, 2], 1 - m[0, 0] - m[1, 1] + m[2, 2], 1 + m[0, 0] + m[1, 1] + m[2, 2]]
    i = int(np.argmax(k))
    a, b, c = m[2, 1] - m[1, 2], m[0, 2] - m[2, 0], m[1, 0] - m[0, 1]
    xy, xz, yz = m[0, 1] + m[1, 0], m[0, 2] + m[2, 0], m[1, 2] + m[2, 1]
    q = np.array([(k[0], xy, xz, a), (xy, k[1], yz, b), (xz, yz, k[2], c), (a, b, c, k[3])][i])
    return [float(v) for v in q / np.linalg.norm(q) * (1 if q[3] >= 0 else -1)]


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
        matrix, size, _ = shapes.print_placement(part)
        parts.append({
            "id": part.id, "name": part.name, "color": part.color, "material": part.material,
            "notes": part.notes, "make": part.make, "explode": list(part.explode),
            "bbox": shapes.bounds(part.shape),
            "volume": shapes.volume(part.shape), "physics": mass_properties(part),
            "print": {"matrix": matrix.ravel().tolist(), "size": size},
            "mesh": {k: b64(v) if isinstance(v, np.ndarray) else v for k, v in shapes.view(part.shape).items()},
            "hulls": [b64(shapes.corners(h), "<f4") for h in part.hulls or []],
        })
    return {
        "meta": meta, "madeIn": shapes.MADE_IN, "because": design.because, "suits": suits(design), "parts": parts, "joints": [asdict(j) for j in design.joints],
        "steps": [asdict(s) for s in design.steps], "supplies": [asdict(s) for s in design.supplies],
        "tests": [asdict(t) for t in design.tests], "grips": [asdict(g) for g in design.grips],
        "params": [{**asdict(q), "default": q.value, "value": p[q.key]} for q in params],
    }


def list_parts(source, values, edits=()):
    """Just enough to plan a print or write a listing, without the meshes."""
    meta, _, _, design = load(source, values, edits)
    return {
        "title": meta.get("title"), "description": meta.get("description"), "madeIn": shapes.MADE_IN, "suits": suits(design),
        "parts": [{"id": p.id, "name": p.name, "color": p.color, "make": p.make, "material": p.material,
                   "notes": p.notes, "size": shapes.print_placement(p)[1]} for p in design.parts],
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

    bad = [f"{part.name} {wrong}" for part in design.parts if (wrong := shapes.trouble(part))]
    add("fail" if bad else "pass", "Solid, watertight parts", "; ".join(bad))

    big = []
    for part in printed:
        w, d, h = shapes.print_placement(part)[1]
        if h > bed[2] or not printing.find_spot(w, d, [], bed, avoid, True):
            big.append(f"{part.name} is {w:.0f} × {d:.0f} × {h:.0f} mm")
    if printed:
        add("fail" if big else "pass", "Fits the printer", "; ".join(big))

    names = {p.id: p.name for p in design.parts}
    hits, gaps = [], []
    for a, b in itertools.combinations(design.parts, 2):
        vol = shapes.overlap(a.shape, b.shape)
        if vol > 0.01:
            hits.append(f"{a.name} and {b.name} overlap by {vol:.2f} mm³")
        elif len(design.parts) <= 12 and (apart := shapes.gap(a.shape, b.shape)) is not None:
            gaps.append((apart, a.name, b.name))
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
        matrix, _, shape = shapes.print_placement(part)
        points, tris = shapes.mesh(shape)
        t = shapes.thinnest(points[tris])
        if t is not None and t < MIN_WALL - 1e-3:
            thin.append(f"{part.name} is {t:.2f} mm at its thinnest")
        found = unsupported(matrix, shape, points[tris])
        if found:
            hang.append(f"{part.name} has {', and '.join(found)}")
    if not printed:
        return out
    add("warn" if thin else "pass", f"Walls at least {MIN_WALL} mm", "; ".join(thin))
    add("warn" if hang else "pass", "Prints without supports", "; ".join(hang))
    return out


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
            s = shapes.swung(m.shape, joint, at)
            for q in still:
                vol = shapes.overlap(s, q.shape)
                if vol > 0.01:
                    return at, vol, m.id, q.id
    return None


def unsupported(matrix, shape, tris):
    """What about a part, turned the way it prints, needs supports. Positions are where it sits in the design."""
    back = np.linalg.inv(matrix)

    def where(points):
        return " ".join("({:.0f}, {:.0f}, {:.0f})".format(*(back @ [*p, 1])[:3]) for p in points[:3])
    starts, arms, area = printing.mid_air_starts(tris), printing.level_arms(tris), printing.overhang_area(shapes.skins(shape), tris)
    found = []
    if starts:
        found.append(f"{len(starts)} place{'s' if len(starts) > 1 else ''} where printing starts in mid-air, at {where(starts)}")
    if arms:
        found.append(f"{len(arms)} long, nearly level arm{'s' if len(arms) > 1 else ''}, at {where([p for _, p in arms])}")
    if area:
        found.append(f"about {area:.0f} mm² of steep overhang")
    return found


# ---------- plates and files ----------

def export(source, values, out_dir, name, bed, formats, edits=(), spools=None, split=False, avoid=(), reach=None, tower=None):
    """Write the requested files. Returns their paths plus how parts are laid out on each bed."""
    meta, _, _, design = load(source, values, edits)
    os.makedirs(out_dir, exist_ok=True)
    beds = printing.plates(design, bed, spools, split, avoid, reach, tower)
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
            printing.write_3mf(f, [(p.name, p.color, p.material, shapes.mesh(shapes.on_bed(p, x, y, t)))
                          for p, x, y, t in plate], meta.get("title", name))
            files["3mf"].append(f)
    if "stl" in formats:
        files["stl"] = []
        for part in printed:
            f = path(name, slug(part.id)) + ".stl"
            printing.write_stl(f, *shapes.mesh(shapes.print_placement(part)[2]))
            files["stl"].append(f)
    if "placed" in formats:  # turned the way they lie on the bed, for slicers that are only told a position
        files["placed"] = {}
        for part, _, _, turned in (item for plate in packed for item in plate):
            f = path(name, slug(part.id)) + ".stl"
            printing.write_stl(f, *shapes.mesh(shapes.on_bed(part, 0, 0, turned)))
            files["placed"][part.id] = f
    if "step" in formats:
        files["step"] = [path(name) + ".step"]
        shapes.write_step(files["step"][0], design.parts)
    return files


def stress_test(source, values, part, held, pushed, kg, direction, edits=()):
    _, _, _, design = load(source, values, edits)
    target = next((p for p in design.parts if p.id == part), None)
    if target is None:
        raise ValueError(f"There's no part called {part}")
    import stress
    r = stress.analyse(target, held, pushed, float(kg), direction)
    for key, kind in (("nodes", "<f4"), ("tris", "<u4"), ("disp", "<f4"), ("stress", "<f4")):
        r[key] = b64(r[key], kind)
    return {"part": part, "material": target.material, **r}
