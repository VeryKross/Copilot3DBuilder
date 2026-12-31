"""What a design.py describes an object with, whichever program builds it. Units are millimetres and degrees; Z is up."""
import colorsys
from dataclasses import dataclass, field


@dataclass
class Param:
    key: str
    label: str
    value: float
    min: float
    max: float
    step: float = 1
    unit: str = "mm"
    group: str = "Overall"
    help: str = ""


@dataclass
class Part:
    """One body, positioned where it sits in the assembled object.

    explode    offset in mm at full explode
    print_rot  (axis, degrees) that puts the part in its print orientation
    hulls      convex shapes for physics; omit to decompose the mesh automatically
    make       'print' or 'buy'
    weight     in grams, for something that isn't solid plastic, such as a full can
    """
    id: str
    name: str
    shape: object
    color: str = "#8aa0b8"
    material: str = "PLA"
    explode: tuple = (0, 0, 0)
    print_rot: tuple = ((1, 0, 0), 0)
    hulls: list = None
    notes: str = ""
    make: str = "print"
    weight: float = None


@dataclass
class Joint:
    """kind: 'revolute' or 'slider' moves part b relative to a; 'fixed' locks b to a."""
    kind: str
    a: str
    b: str
    name: str = ""
    anchor: tuple = (0, 0, 0)
    axis: tuple = (0, 0, 1)
    min: float = 0
    max: float = 0
    friction: float = 0.02


@dataclass
class Step:
    """One assembly step. parts slide in from their explode offset, or from come_from if given."""
    title: str
    text: str = ""
    parts: list = field(default_factory=list)
    come_from: tuple = None


@dataclass
class Supply:
    name: str
    quantity: str = ""
    note: str = ""


@dataclass
class Load:
    """A stress test. held and pushed are points on the faces that are fixed and loaded."""
    name: str
    part: str
    held: list
    pushed: list
    kg: float
    direction: tuple = (0, 0, -1)


@dataclass
class Grip:
    """Where a person holds it, for designs that are meant to be held.

    at       a point on or inside the part that's gripped, such as the middle of a handle's bar
    fingers  how many should fit: 4 for a mug, fewer for a small loop, 0 for a knob held by fingertips
    sizes    the hands it should suit
    """
    name: str
    part: str
    at: tuple
    fingers: int = 4
    sizes: tuple = ("small", "average", "large")


@dataclass
class Design:
    parts: list
    joints: list = field(default_factory=list)
    steps: list = field(default_factory=list)
    supplies: list = field(default_factory=list)
    tests: list = field(default_factory=list)
    grips: list = field(default_factory=list)


def palette(i):
    r, g, b = colorsys.hls_to_rgb((0.58 + i * 0.382) % 1, 0.58, 0.45)
    return "#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255))
