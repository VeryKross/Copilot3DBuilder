# Designs made in Blender

For anything with a sculpted part to print: creatures, figures, organic shapes. The whole design is made in Blender, including the plain parts that go with it. For drawn designs, see `kit.md`.

Start from the `card-owl` example. It has a sculpted owl on a drawn stand whose sizes still work.

```python
import math
import numpy as np
from kit import *

META = {"title": "...", "description": "..."}

MADE_IN = "blender"
BECAUSE = "One sentence for the user on why Blender suits it."

PARAMS = [Param("card", "Card width", 89, 50, 130)]      # the same as in kit.md


@kept
def creature():
    s = Sculpt((-26, -24, -4), (26, 24, 68), detail=0.4)
    s.ball((0, 0, 21), (15, 14, 21)).ball((0, 0, 42), 13, blend=7)
    return s.flat(0).solid()


def build(p):
    return Design(parts=[Part("owl", "Owl", creature().moved(z=14)), Part("stand", "Stand", rounded_box(p["card"] + 16, 58, 14, 9))])
```

`Param`, `Part`, `Joint`, `Step`, `Supply`, `Grip` and `Design` work as they do in `kit.md`. Points are numpy arrays or plain `(x, y, z)`, and `V(x, y, z)` makes one. There's no FreeCAD, `Part.` module, `makeFillet` or `load_step` here.

## Sculpting

`Sculpt(low, high, detail)` is clay on a grid between two corners. Leave 3 mm or more round the finished shape, or it's cut off. `detail` is the grid in mm, and the finest thing it holds is about twice that: use 1 while finding the pose, then 0.3 to 0.4 to finish. Each of these returns the sculpt, so they can be chained.

| Method | Adds |
|---|---|
| `.ball(centre, r)` | A ball, or an egg if `r` is three numbers. `turn` is a 3x3 matrix whose rows are the egg's own directions |
| `.limb(path, radii)` | A rounded limb through points, with a radius at each: legs, tails, horns, brows, toes, lips |
| `.add(solid)` | Any closed shape, such as a `strand`, `skin`, `tube` or `box` |
| `.carve(solid)` | Takes a shape away |
| `.texture(raised)` | Raises the surface by `raised(x, y, z)` mm: scales, fur, feathers, bark. The function gets arrays |
| `.soften(times)` | Takes the edge off everything |
| `.hollow(wall)` | Leaves only a wall this thick. Carve a way in afterwards |
| `.merge(other, blend)` | Another `Sculpt` over the same space, for parts like wings that shouldn't melt into the body |
| `.flat(z)` | Cuts it off flat, so it stands. Do this last |
| `.solid()` | The finished shape. Loose bits are left out |

`ball`, `limb` and `add` also take:

- `blend`: how many mm it flows into what's there. 5 to 8 for a neck into a body, 1 to 3 for a leg, 0.2 to 0.6 for an eye or a claw.
- `cut=True`: carve instead of add. Good for eye sockets, mouths, nostrils and pupils.
- `mirror=True`: the same again on the other side of x = 0. Model animals facing -Y, centred on x = 0, and give the +X side.

Shapes to add:

| Function | Makes |
|---|---|
| `strand(path, width, thick, up)` | A flame-shaped lock that swells and tapers to a point: ears, feathers, hair, fins, leaves, claws. Its width runs across `up` |
| `skin(rings)` | A closed skin over your own array of rings, shape (n, m, 3), for wings, shells and scaled necks |
| `curve(points, n)` | A smooth line through rows of numbers. Extra columns, such as a radius, come along |
| `frames(path, up)` | At each point of a path: the way it's heading, up and sideways. For placing scales or spikes along a body |

**Put `@kept` above every function that sculpts.** Its result is kept on disk until its code, its inputs or anything it uses changes, so sliders on plain parts stay quick. Give it only the sizes that really reshape it. A sculpt should have few sliders: use `.scaled()` for overall size.

## How to get a good one

1. **Pose first, at `detail=1`.** Body, head, limbs and tail as a few balls and limbs. Look from the front, side and back, and fix the proportions before adding anything small.
2. **Then the big forms:** brow, muzzle, shoulders, folded wings. Work out where the surface is, as `side()` does in `card-owl`, so that what you add sits on it and not above or inside it.
3. **Then texture and small features,** at the final detail. Relief under 0.4 mm disappears in print. Eyes need a socket, a ball and a pupil to look alive.
4. **Look closely** after each stage. The picture finds what checks can't: a stare that's off, a limb that floats, a horn that should be a brow.

**To print without supports:** sit it on a broad flat base with `.flat()`, run tails and hanging tips back into the body or down to the base, and give chins, beaks and wings a slope of 45 degrees underneath. Keep anything thin at least 1.2 mm across.

## Plain shapes

| Function | Makes |
|---|---|
| `box(x0, y0, z0, x1, y1, z1)` | Box between two corners |
| `rounded_box(w, d, h, r, z=0)` | Box centred on X/Y with rounded vertical corners |
| `cyl(start, axis, r, length)`, `cone(start, axis, r0, r1, length)` | As in `kit.md` |
| `ball(centre, r)`, `ring(centre, axis, r, thick)` | A sphere or egg, and a torus |
| `prism(outline, z0, z1, holes=())` | An outline of (x, y) points made solid. `holes` are outlines too |
| `prism_x(yz, x0, x1)` | A side profile made solid along X |
| `lathe(profile)` | A closed outline of (radius, height) points turned round Z: bases, bowls, vases, knobs |
| `tube(path, radii)` | A smooth round tube through points |
| `hull([shapes or points])` | The convex shape round some others, for beveled bases and blunt braces |
| `fuse(a, b, ...)`, `cut(a, b, ...)`, `common(a, b)` | Join, subtract, or keep what they share. `a + b`, `a - b` and `a & b` do the same |
| `load_mesh(path)`, `imported_parts(bodies, scale)` | STL, OBJ, PLY or 3MF from `source/`, in full detail |

Shapes never change. Moving one gives a new one: `.moved(x, y, z)`, `.turned(axis, degrees, about)`, `.scaled(by)`, `.mirrored("x")`. `.low`, `.high`, `.size` and `.volume` measure it.

Bevel an edge by drawing it: put it in the `prism` outline or the `lathe` profile, or wrap two sizes of the same base in a `hull`.

## What's different from FreeCAD

- No stress test, STEP file or FreeCAD file. `export_files` with `blend` is the one to carry on with.
- In the canvas, users can add holes, posts, blocks and pockets by hand, but not move or round faces.
- **"only touches itself along an edge":** two shapes meet exactly at an edge. Overlap them by 0.2 mm or more, or leave a gap.
- **"There's nothing left of ...":** a cut took everything. Check the order: `cut(what stays, what goes)`.