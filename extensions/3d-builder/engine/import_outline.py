from kit import *

META = {"title": "__TITLE__", "description": "Made from the outlines in __FILE__"}

PARAMS = [
    Param("thickness", "Thickness", 3, 0.4, 100, 0.2),
    Param("scale", "Scale", 100, 1, 1000, 1, unit="%"),
]


def build(p):
    scale = p["scale"] / 100
    return Design(parts=imported_parts(load_outline("__FILE__", p["thickness"] / scale), scale))
