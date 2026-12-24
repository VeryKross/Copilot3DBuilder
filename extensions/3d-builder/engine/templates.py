"""Full-size paper templates: each part's largest flat face, tiled across pages of a PDF."""
import math

import FreeCAD

MM = 72 / 25.4
PAPER = {"letter": (215.9, 279.4), "a4": (210, 297)}
MARGIN, OVERLAP, FOOT = 10, 10, 14


def outlines(part):
    """The main flat face laid out in 2D: (width, height, [[(x, y), ...], ...])."""
    flat = [f for f in part.shape.Faces if type(f.Surface).__name__ == "Plane"]
    if not flat:
        return None
    widest = max(f.Area for f in flat)
    # Of the two broad sides, use the one with the most holes to mark.
    face = max((f for f in flat if f.Area > widest * 0.8), key=lambda f: (len(f.Wires), f.Area))
    center = face.CenterOfMass
    turn = FreeCAD.Rotation(face.normalAt(*face.Surface.parameter(center)), FreeCAD.Vector(0, 0, 1))
    loops = [[turn.multVec(p - center) for p in w.discretize(Deflection=0.05)] for w in face.Wires]
    angle = longest_edge(loops)
    c, s = math.cos(-angle), math.sin(-angle)
    loops = [[(p.x * c - p.y * s, p.x * s + p.y * c) for p in loop] for loop in loops]
    x0, y0 = (min(p[k] for loop in loops for p in loop) for k in (0, 1))
    loops = [[(x - x0, y - y0) for x, y in loop] for loop in loops]
    w, h = (max(p[k] for loop in loops for p in loop) for k in (0, 1))
    if w > h:
        loops, w, h = [[(h - y, x) for x, y in loop] for loop in loops], h, w
    return w, h, [loop + loop[:1] for loop in loops]


def longest_edge(loops):
    pairs = [(a, b) for loop in loops for a, b in zip(loop, loop[1:] + loop[:1])]
    a, b = max(pairs, key=lambda p: (p[1] - p[0]).Length)
    return math.atan2(b.y - a.y, b.x - a.x)


def write_pdf(path, title, parts, paper):
    pw, ph = PAPER[paper]
    vw, vh = pw - 2 * MARGIN, ph - 2 * MARGIN - FOOT
    pages = []
    for part in parts:
        laid = outlines(part)
        if not laid:
            continue
        w, h, loops = laid
        thick = part.shape.Volume / max(f.Area for f in part.shape.Faces if type(f.Surface).__name__ == "Plane")
        cols = max(1, math.ceil((w - OVERLAP) / (vw - OVERLAP)))
        rows = max(1, math.ceil((h - OVERLAP) / (vh - OVERLAP)))
        for r in range(rows):
            for c in range(cols):
                spot = f"sheet {r * cols + c + 1} of {rows * cols}" if rows * cols > 1 else "1 sheet"
                note = f"{part.name}: {w:.1f} x {h:.1f} mm, about {thick:.1f} mm thick. {spot}"
                pages.append(page(loops, c, r, cols, rows, vw, vh, title, note))
    if not pages:
        raise ValueError("None of these parts has a flat face to make a template from")
    save(path, pages, pw, ph)
    return len(pages)


def page(loops, c, r, cols, rows, vw, vh, title, note):
    ox, oy = MARGIN - c * (vw - OVERLAP), MARGIN + FOOT - r * (vh - OVERLAP)
    out = ["q", f"{MARGIN * MM:.2f} {(MARGIN + FOOT) * MM:.2f} {vw * MM:.2f} {vh * MM:.2f} re W n", "0.9 w 0 G"]
    for loop in loops:
        pts = [((x + ox) * MM, (y + oy) * MM) for x, y in loop]
        out.append(f"{pts[0][0]:.2f} {pts[0][1]:.2f} m " + " ".join(f"{x:.2f} {y:.2f} l" for x, y in pts[1:]) + " s")
    out.append("0.3 w 0.6 G [4 3] 0 d")  # dashed lines show where neighbouring sheets overlap
    left, bottom = MARGIN, MARGIN + FOOT
    lines = []
    if c > 0:
        lines.append((left + OVERLAP, bottom, left + OVERLAP, bottom + vh))
    if c < cols - 1:
        lines.append((left + vw - OVERLAP, bottom, left + vw - OVERLAP, bottom + vh))
    if r > 0:
        lines.append((left, bottom + OVERLAP, left + vw, bottom + OVERLAP))
    if r < rows - 1:
        lines.append((left, bottom + vh - OVERLAP, left + vw, bottom + vh - OVERLAP))
    out += [f"{a * MM:.2f} {b * MM:.2f} m {x * MM:.2f} {y * MM:.2f} l S" for a, b, x, y in lines]
    out.append("Q")
    ruler = MARGIN + vw - 50
    out.append(f"0.8 w 0 G {ruler * MM:.2f} {(MARGIN + 3) * MM:.2f} m {(ruler + 50) * MM:.2f} {(MARGIN + 3) * MM:.2f} l S")
    out += [f"{(ruler + k) * MM:.2f} {(MARGIN + 1.5) * MM:.2f} m {(ruler + k) * MM:.2f} {(MARGIN + 4.5) * MM:.2f} l S" for k in (0, 50)]
    where = f"Row {r + 1}, column {c + 1}. Line up the dashed edges. " if rows * cols > 1 else ""
    out.append(text(MARGIN, MARGIN + 8, 9, f"{title} - {note}"))
    out.append(text(MARGIN, MARGIN + 3.5, 7.5, f"{where}Print at 100%, not fit to page. This line is 50 mm:"))
    return "\n".join(out)


def text(x, y, size, s):
    safe = s.encode("latin-1", "replace").decode("latin-1").replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    return f"0 g BT /F1 {size} Tf {x * MM:.2f} {y * MM:.2f} Td ({safe}) Tj ET"


def save(path, pages, pw, ph):
    n = len(pages)
    kids = " ".join(f"{4 + 2 * i} 0 R" for i in range(n))
    objs = ["<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>",
            f"<< /Type /Pages /Kids [{kids}] /Count {n} >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"]
    for i, body in enumerate(pages):
        objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pw * MM:.2f} {ph * MM:.2f}] "
                    f"/Resources << /Font << /F1 3 0 R >> >> /Contents {5 + 2 * i} 0 R >>")
        objs.append(f"<< /Length {len(body.encode('latin-1'))} >>\nstream\n{body}\nendstream")
    data, at = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        at.append(len(data))
        data += f"{i} 0 obj\n{o}\nendobj\n".encode("latin-1")
    start = len(data)
    data += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    data += "".join(f"{x:010d} 00000 n \n" for x in at).encode()
    data += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n".encode()
    with open(path, "wb") as f:
        f.write(data)
