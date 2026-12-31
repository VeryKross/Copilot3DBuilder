from kit import *

META = {"title": "New design", "description": ""}

MADE_IN = "blender"
BECAUSE = "It has a sculpted part."

PARAMS = [
    Param("base", "Base diameter", 50, 40, 90, group="Base"),
]


@kept
def pebble():
    """Sculpts are kept on disk, so moving the sliders of other parts stays quick."""
    s = Sculpt((-24, -24, -2), (24, 24, 34), detail=0.5)
    s.ball((0, 0, 14), (17, 14, 13))
    s.ball((6, -3, 22), (8, 8, 6), blend=5)
    return s.flat(3).solid()


def build(p):
    r = p["base"] / 2
    stand = fuse(lathe([(0, 0), (r - 1, 0), (r, 1), (r, 3), (r - 1, 4), (0, 4)]), cyl((0, 0, 3), (0, 0, 1), 4, 5))
    top = pebble().moved(z=1.2)
    return Design(parts=[
        Part("base", "Base", stand, "#5b4636"),
        Part("pebble", "Pebble", cut(top, cyl((0, 0, 0), (0, 0, 1), 4.2, 8.3)), "#9aa3ab", explode=(0, 0, 30)),
    ])
