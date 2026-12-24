from kit import *

META = {"title": "__TITLE__", "description": "Imported from __FILE__"}

PARAMS = [Param("scale", "Scale", 100, 1, 1000, 1, unit="%")]


def build(p):
    return Design(parts=imported_parts(load_mesh("__FILE__"), p["scale"] / 100))
