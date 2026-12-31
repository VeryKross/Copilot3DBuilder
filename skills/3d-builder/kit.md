# Designs made in FreeCAD

For anything drawn from sizes. If any part to print is sculpted, use `blender-kit.md` instead.

Units are millimetres and degrees. Z is up. The front faces -Y.

```python
from kit import *

META = {"title": "Pen cup", "description": "Desk cup with a drain hole."}

MADE_IN = "freecad"
BECAUSE = "It's drawn from sizes, so all of them stay adjustable."      # one sentence, which the user can see

PARAMS = [
    Param("size", "Diameter", 70, 40, 120),                        # key, label, value, min, max
    Param("height", "Height", 95, 50, 160),
    Param("wall", "Wall thickness", 2.4, 1.2, 5, 0.2, group="Shell", help="Multiples of 0.4 print best"),
]


def build(p):
    r = p["size"] / 2
    outside = cyl((0, 0, 0), (0, 0, 1), r, p["height"])
    inside = cyl((0, 0, p["wall"]), (0, 0, 1), r - p["wall"], p["height"])
    drain = cyl((0, 0, -1), (0, 0, 1), 3, p["wall"] + 2)
    return Design(parts=[Part("cup", "Cup", cut(outside, inside, drain), "#4f7cac")])
```

`build` runs again on every slider move, so keep it fast and make sure it works across each size's whole range. Test the extremes. Clamp anything that can go negative, such as `max(corner - wall, 0.6)`.

## Shapes

| Helper | Makes |
|---|---|
| `box(x0, y0, z0, x1, y1, z1)` | Block between two corners |
| `rounded_box(w, d, h, r, z=0)` | Block centred on X/Y with rounded upright corners |
| `cyl(start, axis, r, length)` | Cylinder from a point along an axis |
| `cone(start, axis, r0, r1, length)` | Cone, for countersinks and tapers |
| `prism_x([(y, z), ...], x0, x1)` | Side profile extruded along X |
| `tube(path, r0, r1=None)` | Smooth round tube guided by points, tapering from `r0` to `r1`, for handles, horns and tentacles. It starts and ends exactly at the first and last point, and the ones between pull it their way. Four or more in a line keep it straight. Bends have to be wider than the tube |
| `along(path, f)` | The point and direction part-way along such a tube, from 0 at its start to 1 at its end |
| `fuse(a, b, ...)`, `cut(a, b, ...)` | Join, or subtract from the first |
| `edges_at_z(shape, z)` | Edges at a height, for `shape.makeChamfer(size, edges)` or `shape.makeFillet(...)` |

These are FreeCAD shapes, so anything in FreeCAD's `Part` module works too: `import Part as P`. Make cutters stick out about 1 mm past the surface. Let joined pieces overlap instead of only touching.

## Part

`Part(id, name, shape, color, material, explode, print_rot, hulls, notes, make, weight)`

- `shape` must be one solid, positioned where it sits in the assembled object. The whole object rests on z = 0.
- `material`: PLA, PETG, ABS, ASA or TPU. Sets weight and strength.
- `explode`: offset in mm when fully apart. It also sets how the part slides in during assembly: it comes apart from its neighbors the way their offsets differ. So move a pin with the panel it goes through, plus some more along its own hole.
- `print_rot`: `((axis), degrees)` that turns it to its print position, such as `((1, 0, 0), 180)` for upside down.
- `hulls`: optional list of simple convex shapes for physics. Only for a part that's slow or wrong in **Try it**. Otherwise they're worked out to suit the parts around it, hollow or close-fitting. Each one must stay inside the part's real surface, or it pushes its neighbors away.
- `make`: `"print"`, or `"buy"` for something ready-made that's worth showing, such as a bearing or a magnet.
- `weight`: grams, for anything that isn't solid plastic. Give it for bought parts, such as `weight=385` for a full 12 oz can. Otherwise they're weighed as solid plastic, and **Try it** is misleading.

## Joint

`Joint(kind, a, b, name, anchor, axis, min, max, friction)`

`"revolute"` turns part `b` about a point on part `a`. `"slider"` moves it along the axis. `"fixed"` locks them together. Give every part that's glued, screwed or pressed on a fixed joint, or it's left behind when the user picks the model up in **Try it**. The checks sweep each joint through its range and report the first collision, so set `min` and `max` to what the shape really allows.

## Grip

`Grip(name, part, at, fingers=4, sizes=("small", "average", "large"))`

Says where a person holds the design, in `Design(..., grips=[...])`. Only for things that are held in use. The checks and `hand_test` then try it in simulated hands.

```python
Grip("Handle", "mug", at=(p["size"] / 2 + p["reach"] + 6, 0, p["height"] / 2))
```

- `at`: a point on or inside what's gripped, such as the middle of a handle's bar. Work it out from the sizes, so it follows when they change.
- `fingers`: how many should fit. 4 for a mug or tool, fewer for a small loop, 0 for a knob or lid held by fingertips.
- `sizes`: which hands it should suit. Leave it alone unless the user says who it's for.

## Steps, supplies and stress tests

```python
Design(
    parts=[...], joints=[...],
    steps=[Step("Push in the pin", "Slide it in from the open side.", ["pin"])],
    supplies=[Supply("M3 screw", "4", "8 mm long")],
    tests=[Load("Heavy coat", "hook", held=[(0, 0, 40)], pushed=[(0, -50, 90)], kg=5)],
)
```

Steps are played in the canvas and become the assembly movie and PDF, so write them for someone with the printed parts in front of them: a short title, then one or two sentences. The short version of the movie shows only the titles, so each should make sense alone. List each part in the step where it's added to what's already there. Parts in the same step that touch come together first, then move into place as one. For a different direction, give the step a `come_from=(x, y, z)` offset. Steps without parts are fine for things like adding glue. `held` and `pushed` are points on faces; the nearest face is used.

## Imported files

Files the user drops on the canvas are saved in `source/` inside the design folder. Keep everything a design reads in there: each saved version keeps its own copy of that folder, and nothing else outside `design.py`. Use `save_version` before replacing a file in it.

The user goes back to a version by choosing it from the version menu in the canvas, then **Restore this version**. Don't copy a version's files by hand. In `get_design`, `filesNotSaved` marks a version from before 3D Builder 0.12 whose imported files have been replaced since. Those are gone, so say so rather than offering that version as it was.

| Helper | Reads |
|---|---|
| `load_step("source/x.step")` | Solid bodies |
| `load_mesh("source/x.stl")` | STL, OBJ or 3MF, as editable solids |
| `load_outline("source/x.svg", thickness)` | Closed SVG or DXF outlines, extruded |

Each returns `[(name, shape, color), ...]`. `imported_parts(bodies, scale)` turns them into parts, or use the shapes directly with `cut` and `fuse`. Meshes over 20,000 triangles are simplified. Leave the original in `source/`: a Blender file uses it instead when it's still the same shape.

## FreeCAD with variables

`export_files` with `fcstd` writes a FreeCAD file whose variables are the design's sizes. The converter runs `design.py` with stand-ins that remember how each number was worked out, then tries every size in FreeCAD. It's all or nothing: if one part can't be converted, or doesn't match at some size, there's no file.

| Converts | Doesn't |
|---|---|
| `box`, `rounded_box`, `cyl`, `cone`, `prism_x`, `tube`, spheres and rings | `makeShell`, `makeShapeFromMesh`, `load_mesh`, or any skin built from facets |
| Outlines of lines, three-point arcs, circles and smooth curves, level with a main plane | `load_step`, `load_outline` and shapes read from a file |
| `extrude`, `revolve`, `makeLoft`, `makeOffset2D` | `makeThickness`, `makeHelix`, `makePipeShell` |
| `fuse`, `cut`, `common`, `mirror`, moves and turns | numpy worked out from a size |
| `makeFillet`, `makeChamfer`, which may shrink to nothing | Fillets whose edges change when a corner disappears |

- **Work from the sizes.** Something measured from a finished shape, such as its `BoundBox`, doesn't change with them.
- **Avoid `if` on a size.** The file keeps whichever way it went. `min()` and `max()` are fine.
- **Counts stay as they are.** So does anything used in `round()`, `int()` or `range()`, and any 0 or 1 switch. The result lists them.
- **For curves, `buildFromPoles` is exact.** `interpolate` is only followed closely when its points move apart.

If it fails, the error lists every part, what stopped it, and the line. For boxes, brackets, stands and mugs that's worth fixing: draw that part another way from the left column, check that it still looks right, and try again. If nothing there will do, tell the user that 3D Builder can't write that operation yet. Sculpted designs aren't suited to it, so say so and stop there.

## Common mistakes

- **"separate pieces":** something only touches or misses. Overlap it.
- **"command not done" from a fillet or chamfer:** the size is too big for the shortest edge nearby. Clamp it to the corner radius or wall.
- **Parts overlap at rest:** the clearance is missing, or a cutter was applied to only one of the two parts. In **Try it** they push each other apart. An overlap of up to 0.15 mm counts as a snug fit there and holds still.
- **Hinge collides part-way:** the corner nearest the pin needs to stay outside the knuckle's radius.
