import math

import numpy as np

from kit import *

META = {
    "title": "Card owl",
    "description": "A small owl that keeps business cards or notes upright on a desk. The owl is sculpted; the stand is drawn, so it can be made to fit your cards.",
}

MADE_IN = "blender"
BECAUSE = "The owl is a sculpted creature. The plain stand is made with it, and keeps its sizes."

PARAMS = [
    Param("card", "Card width", 89, 50, 130, group="Cards", help="A US business card is 89 mm, and most others 85 mm"),
    Param("stack", "Slot thickness", 6, 1.5, 15, 0.5, group="Cards", help="Room for about three cards per millimeter"),
    Param("lean", "Lean back", 12, 0, 25, 1, unit="°", group="Cards"),
    Param("fit", "Peg clearance", 0.2, 0.1, 0.5, 0.05, group="Fit"),
]

STAND = 14             # height of the stand
PERCH = -13            # how far forward the owl sits
PEG = (4.0, 6.0)       # radius and height


def feathers(x, y, z):
    """Rows of rounded feathers down the chest and round the back, fading out at the face and feet."""
    across = np.arctan2(x, -y) * 14 / 4.6
    row = z / 4.6
    a = across + 0.5 * (np.floor(row) % 2)
    a = a - np.round(a)
    t = row + 1.3 * a * a
    raised = 0.55 * (1 - (t - np.floor(t))) * (1 - 1.6 * np.abs(a))
    return raised * np.clip((z - 3) / 4, 0, 1) * np.clip((30 - z) / 5, 0, 1)


def side(y, z):
    """How far out the body reaches there."""
    return 15.5 * math.sqrt(max(0, 1 - ((y - 1) / 14) ** 2 - ((z - 16) / 21) ** 2))


@kept
def owl():
    """Stands on z = 0, looking towards you."""
    s = Sculpt((-24, -24, -4), (24, 24, 62), detail=0.3)
    s.ball((0, 1, 16), (15.5, 14, 21))                                            # body, cut off flat where it sits
    s.ball((0, 0, 37), (14.5, 13, 12), blend=7)                                   # head
    s.texture(feathers)
    s.add(strand([(6.5, -1, 44), (10.5, 0, 50), (13, 1.5, 55.5)], 9, 6, (0, 1, 0), tip=0.8), blend=4, mirror=True)
    s.ball((5.9, -10.2, 38), (7, 4, 7), blend=1.5, mirror=True)                   # round the eyes
    s.ball((5.9, -14.8, 38), (5.4, 2.2, 5.4), blend=0.5, cut=True, mirror=True)
    for i in range(14):                                                           # rays of the facial discs
        a = 2 * math.pi * i / 14
        ray = [(5.9 + r * math.cos(a), -13.6 + 0.16 * (r - 3) ** 2, 38 + r * math.sin(a)) for r in (3.2, 4.6, 6.2)]
        s.limb(ray, [0.35, 0.5, 0.35], blend=0.4, mirror=True)
    s.ball((5.7, -12.4, 38), 3.0, blend=0.2, mirror=True)                         # eyes
    s.ball((5.4, -15.6, 38.2), (1.25, 1.0, 1.25), blend=0.1, cut=True, mirror=True)
    s.limb([(0.6, -12.4, 41.2), (4.6, -11.4, 44.6), (8.6, -7.4, 46.8), (11.4, -2.6, 49.5)], [1.0, 1.7, 1.8, 1.2], blend=1.8, mirror=True)
    s.limb([(0, -12.2, 39.5), (0, -14.8, 36.6), (0, -11.2, 31.8)], [1.7, 2.0, 1.0], blend=0.6)
    s.ball((14, 0, 26), (4, 8, 8), blend=3, mirror=True)                          # shoulders, then folded wings from front to back
    for y, z, length in ((-5, 27, 18), (-1, 25, 20), (3, 23, 20), (7, 21, 18)):
        path = [(side(y + dy, z + dz) + out, y + dy, z + dz) for dy, dz, out in ((-2, 4, -1.5), (0, -length * 0.4, 1.0), (3, -length, -1.6))]
        s.add(strand(path, 9.5, 4.4, (1, 0, 0), swell=0.3, tip=0.7), blend=0.7, mirror=True)
    s.limb([(0, 9, 14), (0, 13.5, 6), (0, 16, 0)], [5, 4.6, 4.4], blend=3)        # tail, down to the stand
    for dx in (-3.1, 0, 3.1):                                                     # toes
        s.limb([(6 + dx * 0.5, -10, 2.6), (6 + dx, -14, 1.8), (6 + dx * 1.25, -16.8, 0.9)], [2.6, 2.2, 1.4], blend=0.7, mirror=True)
    return s.soften().flat(0).solid()


def build(p):
    w, d = p["card"] + 16, 58
    stand = hull([rounded_box(w, d, STAND - 1.5, 9), rounded_box(w - 3, d - 3, STAND, 7.5)])      # with its top edge beveled
    slot = box(-p["card"] / 2 - 0.5, -p["stack"] / 2, -10, p["card"] / 2 + 0.5, p["stack"] / 2, 60).turned("x", -p["lean"]).moved(0, 13, STAND)
    floor = box(-w, -d, -30, w, d, 3)                                             # what the slot must leave at the bottom
    stand = fuse(cut(stand, cut(slot, floor)), cyl((0, PERCH, STAND - 1), (0, 0, 1), PEG[0], PEG[1] + 1))
    bird = cut(owl(), cyl((0, 0, -1), (0, 0, 1), PEG[0] + p["fit"], PEG[1] + 1.4)).moved(0, PERCH, STAND)
    return Design(
        parts=[
            Part("stand", "Stand", stand, "#6b4a33", notes="Prints as it stands."),
            Part("owl", "Owl", bird, "#c9a26b", explode=(0, 0, 40), notes="Prints standing up."),
        ],
        joints=[Joint("fixed", "stand", "owl")],
        steps=[
            Step("Sit the owl on its stand", "Put a drop of glue on the peg and press the owl down over it, facing forward.", ["stand", "owl"]),
        ],
        supplies=[Supply("Super glue", "A drop")],
    )