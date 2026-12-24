from kit import *

META = {
    "title": "Hinged box",
    "description": "Small storage box with a lift-up lid on a printed hinge pin.",
}

PARAMS = [
    Param("width", "Width", 90, 50, 220),
    Param("depth", "Depth", 60, 40, 200),
    Param("height", "Base height", 32, 20, 150),
    Param("lid", "Lid height", 12, 9, 40),
    Param("wall", "Wall thickness", 2.4, 1.6, 5, 0.2, group="Shell"),
    Param("corner", "Corner radius", 7, 1, 20, 0.5, group="Shell"),
    Param("lip", "Lip depth", 3, 2, 6, 0.5, group="Shell", help="How far the lid reaches into the base"),
    Param("pin", "Pin diameter", 3, 2, 5, 0.25, group="Hinge"),
    Param("loose", "Lid clearance", 0.25, 0.1, 0.6, 0.05, group="Hinge", help="Gap around the pin and lip"),
    Param("press", "Pin press gap", 0.1, 0, 0.3, 0.05, group="Hinge", help="Smaller holds the pin tighter"),
]


def build(p):
    W, D, H, L, wall, loose = p["width"], p["depth"], p["height"], p["lid"], p["wall"], p["loose"]
    R = p["corner"]
    inner_r = max(R - wall, 0.6)
    pin_r = p["pin"] / 2
    GAP = 0.4
    kr = pin_r + loose + 1.8            # knuckle radius
    reach = kr + GAP                    # back wall to hinge axis
    ya = D / 2 + reach
    grip = wall / 2                     # how far hinge arms bury into the wall

    # Along the hinge: base arm | lid arm | base arm
    span = min(W * 0.62, W - 2 * R - 4)
    x0, x3 = -span / 2, span / 2
    x1, x2 = x0 + span * 0.24, x3 - span * 0.24

    def arm(xa, xb, side):
        """Knuckle plus a 45-degree brace back to the wall, so it prints without supports."""
        q = sqrt2(kr)
        brace = prism_x([(ya, H), (ya + q, H + side * q),
                         (D / 2 - grip, H + side * (2 * q + reach + grip)), (D / 2 - grip, H)], xa, xb)
        return cyl((xa, ya, H), (1, 0, 0), kr, xb - xa).fuse(brace)

    # Base
    body = rounded_box(W, D, H, R)
    body = body.makeChamfer(min(0.6, R * 0.5), edges_at_z(body, 0))
    cavity = rounded_box(W - 2 * wall, D - 2 * wall, H, inner_r, z=wall)
    scoop_r, scoop = 10, wall * 0.42
    thumb = cyl((-11, -D / 2 - scoop_r + scoop, H), (1, 0, 0), scoop_r, 22)
    stop = 1.6                          # closed end that keeps the pin from sliding through
    base = cut(fuse(body, arm(x0, x1, -1), arm(x2, x3, -1)), cavity, thumb,
               cyl((x0 + stop, ya, H), (1, 0, 0), pin_r + p["press"], span),
               cyl((x0 - 1, ya, H), (1, 0, 0), 0.8, stop + 2))

    # Lid
    shell = rounded_box(W, D, L, R, z=H)
    shell = shell.makeChamfer(min(1.0, R * 0.5), edges_at_z(shell, H + L))
    iw, idp = W - 2 * wall, D - 2 * wall
    hollow = rounded_box(iw, idp, L - wall, inner_r, z=H)
    lip_wall = max(1.2, wall * 0.6)
    lw, ld, lr = iw - 2 * loose, idp - 2 * loose, max(inner_r - loose, 0.5)
    lip = fuse(hollow, rounded_box(lw, ld, p["lip"], lr, z=H - p["lip"]))
    lip = lip.cut(rounded_box(lw - 2 * lip_wall, ld - 2 * lip_wall, L + p["lip"],
                              max(lr - lip_wall, 0.4), z=H - p["lip"]))
    lid_arm = arm(x1 + GAP, x2 - GAP, 1).common(box(-W, -D, 0, W, D * 2, H + L))
    lid = cut(fuse(shell.cut(hollow), lip, lid_arm), cyl((x0, ya, H), (1, 0, 0), pin_r + loose, span))

    # Pin, with a small flat so it stays put on the bed
    pin_x, pin_len = x0 + stop + 0.2, span - stop - 0.4
    round_pin = cyl((pin_x, ya, H), (1, 0, 0), pin_r, pin_len)
    pin = cut(round_pin, box(x0, ya - 5, H - 9, x3 + 1, ya + 5, H - pin_r + 0.12 * p["pin"]))

    def ring(z0, z1):
        w, d = W / 2, D / 2
        return [box(-w, -d, z0, w, -d + wall, z1), box(-w, d - wall, z0, w, d, z1),
                box(-w, -d, z0, -w + wall, d, z1), box(w - wall, -d, z0, w, d, z1)]

    def knuckle(a, b):
        return cyl((a, ya, H), (1, 0, 0), kr, b - a)

    return Design(
        parts=[
            Part("base", "Base", base, "#4f7cac",
                 hulls=[box(-W / 2, -D / 2, 0, W / 2, D / 2, wall), *ring(0, H),
                        knuckle(x0, x1), knuckle(x2, x3)]),
            Part("lid", "Lid", lid, "#e8a33d", explode=(0, 0, max(45, H)), print_rot=((1, 0, 0), 180),
                 hulls=[box(-W / 2, -D / 2, H + L - wall, W / 2, D / 2, H + L), *ring(H, H + L),
                        knuckle(x1, x2)],
                 notes="Prints upside down, top face on the bed."),
            Part("pin", "Hinge pin", pin, "#c9ced6", explode=(span * 0.9, 0, 0), hulls=[round_pin],
                 notes="Push in from the open side of the hinge."),
        ],
        joints=[
            Joint("fixed", "base", "pin"),
            Joint("revolute", "base", "lid", "Lid", anchor=(0, ya, H), axis=(-1, 0, 0), min=0, max=180),
        ],
        steps=[
            Step("Print the parts", "Base the right way up, lid upside down, pin on its small flat. No supports needed."),
            Step("Line up the lid", "Set the lid on the base so its hinge arm drops between the two on the base.", ["base", "lid"]),
            Step("Push in the pin", "Slide the pin in from the open side until it meets the closed end. It should grip the base and turn freely in the lid.", ["pin"]),
        ],
        tests=[Load("Books on the lid", "lid", held=[(0, wall / 2 - D / 2, H)], pushed=[(0, 0, H + L)], kg=5)],
    )
