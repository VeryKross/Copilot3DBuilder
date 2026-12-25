import Part as P

from kit import *

META = {
    "title": "Wall hooks",
    "description": "Sturdy J-shaped hooks for coats, bags or headphones. Each one holds on with two screws.",
}

PARAMS = [
    Param("count", "Number of hooks", 2, 1, 4, unit=""),
    Param("opening", "Hook opening", 28, 14, 60, help="Room for the strap or band that hangs in it"),
    Param("height", "Height", 85, 60, 160),
    Param("width", "Width", 18, 14, 40),
    Param("thick", "Thickness", 7, 4, 12, 0.5, help="Thicker holds more"),
    Param("tip", "Tip height", 14, 4, 30, help="Taller keeps things from slipping off"),
    Param("screw", "Wall screw", 4, 3, 5, 0.5, group="Screws"),
]


def build(p):
    T, W, r = p["thick"], p["width"], p["screw"] / 2 + 0.25
    inner = p["opening"] / 2
    curve = inner + T                   # height of the hook's centre, with its lowest point at 0
    out = -T - inner                    # how far out from the wall that centre is
    top = curve + p["tip"]
    low = top + 2 * r + 5               # lower screw, clear of the tip so a screwdriver reaches it
    high = max(p["height"], low + 6 * r + 6) - 2 * r - 4
    H = high + 2 * r + 4
    left = -W / 2

    # One outline, the same all the way across, so it prints lying down with its layers along the load.
    def at(y, z):
        return V(left, y, z)

    def line(a, b):
        return P.LineSegment(at(*a), at(*b)).toShape()

    def arc(a, middle, b):
        return P.Arc(at(*a), at(*middle), at(*b)).toShape()

    far, near = out - curve, out - inner        # outer and inner side of the tip
    outline = P.Wire([
        line((0, H), (0, curve)), arc((0, curve), (out, 0), (far, curve)), line((far, curve), (far, top)),
        arc((far, top), (far + T / 2, top + T / 2), (near, top)), line((near, top), (near, curve)),
        arc((near, curve), (out, T), (-T, curve)), line((-T, curve), (-T, H)), line((-T, H), (0, H))])
    hook = P.Face(outline).extrude(V(W, 0, 0))
    sides = [e for e in hook.Edges if abs(e.Vertexes[0].X - e.Vertexes[-1].X) < 1e-6]
    hook = hook.makeChamfer(min(0.8, T / 6), sides)
    for z in (low, high):
        hook = cut(hook, cyl((0, 1, z), (0, -1, 0), r, T + 2), cone((0, -T - 0.01, z), (0, 1, 0), r * 2, r, r))

    n = round(p["count"])
    gap = max(60, W + 20)

    def place(i):
        h = hook.copy()
        h.translate(V((i - (n - 1) / 2) * gap, 0, 0))
        return h

    first = -(n - 1) / 2 * gap
    ids = [f"hook{i + 1}" for i in range(n)]
    return Design(
        parts=[Part(id, f"Hook {i + 1}", place(i), "#d9643a", print_rot=((0, 1, 0), -90), notes="Prints on its side.")
               for i, id in enumerate(ids)],
        steps=[
            Step("Mark the holes", f"Hold a hook upright where you want it and mark both screw holes, {high - low:.0f} mm apart."),
            Step("Screw it to the wall", "Fit plugs that suit your wall, then drive the screws until their heads sit flush.", ids, (0, -60, 0)),
        ],
        supplies=[Supply("Wall screw", f"{2 * n}", f"countersunk, {p['screw']:g} × 40 mm, with plugs to suit the wall")],
        tests=[Load("Heavy coat", "hook1", held=[(first + W * 0.35, 0, H * 0.7)], pushed=[(first, out, T)], kg=5)],
    )
