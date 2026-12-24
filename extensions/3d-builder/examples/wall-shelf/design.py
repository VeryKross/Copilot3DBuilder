from kit import *

META = {
    "title": "Wall shelf",
    "description": "A wooden shelf on two printed brackets.",
}

PARAMS = [
    Param("length", "Shelf length", 500, 200, 1200, 10),
    Param("depth", "Shelf depth", 140, 80, 220, 5),
    Param("board", "Board thickness", 18, 9, 30),
    Param("rise", "Bracket height", 90, 60, 160, group="Bracket"),
    Param("width", "Bracket width", 26, 20, 40, group="Bracket"),
    Param("wall", "Bracket thickness", 5, 3, 10, 0.5, group="Bracket"),
    Param("screw", "Wall screw", 4, 3, 6, 0.5, group="Bracket"),
]


def countersink(x, z, r, t):
    return cone((x, -t - 0.01, z), (0, 1, 0), r * 2, r, r)


def build(p):
    L, D, B, H, W, T = p["length"], p["depth"], p["board"], p["rise"], p["width"], p["wall"]
    reach = D * 0.8
    left = -W / 2

    # The rib sits flush with one side so the bracket prints lying down: strong, and no supports.
    plate = box(left, -T, 0, W / 2, 0, H)
    arm = box(left, -reach, H - T, W / 2, 0, H)
    rib = prism_x([(-T / 2, 0), (-T / 2, H - T / 2), (-reach, H - T / 2), (-reach, H - T)], left, left + T)
    corner = prism_x([(-T / 2, H - T - 8), (-T / 2, H - T / 2), (-T - 8, H - T / 2), (-T - 8, H - T)], left, W / 2)
    x = (left + T + W / 2) / 2          # screw line, clear of the rib
    r = p["screw"] / 2 + 0.25
    drills = []
    for z in (H * 0.2, H * 0.62):
        drills += [cyl((x, 1, z), (0, -1, 0), r, T + 2), countersink(x, z, r, T)]
    along = [-reach * 0.35, -reach * 0.82]
    drills += [cyl((x, y, H - T - 1), (0, 0, 1), 2, T + 2) for y in along]
    bracket = cut(fuse(plate, arm, rib, corner), *drills)

    span = L * 0.32
    board = box(-L / 2, -D, H, L / 2, 0, H + B)
    pilots = [cyl((side * span + x, y, H - 1), (0, 0, 1), 1.25, B * 0.6 + 1) for side in (-1, 1) for y in along]

    def place(side):
        b = bracket.copy()
        b.translate(V(side * span, 0, 0))
        return b

    look = dict(color="#d9643a", print_rot=((0, 1, 0), -90), explode=(0, 0, -70), notes="Prints on its side.")
    grip = x + W * 0.2 - span
    return Design(
        parts=[
            Part("bracket1", "Bracket 1", place(-1), **look),
            Part("bracket2", "Bracket 2", place(1), **look),
            Part("board", "Shelf board", cut(board, *pilots), "#c79a63", material="Wood", make="cut",
                 explode=(0, 0, 60), notes="Drill the four pilot holes 2.5 mm wide, from underneath."),
        ],
        joints=[Joint("fixed", "board", "bracket1"), Joint("fixed", "board", "bracket2")],
        steps=[
            Step("Cut the board", "Cut the shelf to size, tape the paper template to its underside and drill the pilot holes.", ["board"]),
            Step("Screw on the brackets", "Hold each bracket flush with the back edge and drive two short screws up into the board.", ["bracket1", "bracket2"]),
            Step("Fix it to the wall", "Mark the four wall holes with the shelf level, fit plugs that suit your wall, then drive the long screws."),
        ],
        supplies=[
            Supply("Wall screw", "4", f"{p['screw']:g} × 40 mm, with plugs to suit the wall"),
            Supply("Wood screw", "4", f"3.5 × {T + B * 0.6:.0f} mm, shorter than bracket plus board"),
        ],
        tests=[Load("One bracket, half the shelf", "bracket1", held=[(grip, 0, H * 0.4)], pushed=[(grip, -reach / 2, H)], kg=5)],
    )
