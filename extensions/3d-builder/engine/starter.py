from kit import *

META = {"title": "New design", "description": ""}

MADE_IN = "freecad"
BECAUSE = "It's drawn from sizes, so all of them stay adjustable."

PARAMS = [
    Param("width", "Width", 60, 10, 240),
    Param("depth", "Depth", 40, 10, 240),
    Param("height", "Height", 20, 5, 240),
]


def build(p):
    body = rounded_box(p["width"], p["depth"], p["height"], 4)
    return Design(parts=[Part("body", "Body", body)])
