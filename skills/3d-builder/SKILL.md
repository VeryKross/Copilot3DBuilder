---
name: 3d-builder
description: Design physical objects in 3D and get them ready to 3D print, using the 3D Builder canvas and FreeCAD. Use when the user wants to design, change, test, print, export or publish a 3D part, enclosure, bracket, box, hinge, gear, stand or toy; import a STEP, STL, 3MF, OBJ, SVG or DXF file; run a stress test; split a print by color for Bambu Studio or OrcaSlicer; write a listing or gather pictures and files for MakerWorld, Printables, Thingiverse, Cults, Thangs or Creality Cloud; or apply change notes from the canvas.
---

# 3D Builder

Each design is a folder holding `design.py`, a short Python file with named sizes. The canvas builds it with FreeCAD and shows it live. You write the file; the user looks, measures, tests, leaves notes and prints.

Read `kit.md` in this skill's folder before writing or changing a `design.py`. It lists every helper and the rules that keep a design valid.

## Start

1. Open the canvas: `open_canvas` with `canvasId: "3d-builder"`. Designs go in `designs` in the current project, or `Documents/3D Builder` in a chat without one.
2. Call `list_designs`. If `tools.freecad` is false, nothing can be built. Tell the user to install it (`winget install FreeCAD.FreeCAD` on Windows, or freecad.org) and stop there. A slicer, Bambu Studio or OrcaSlicer 2.5 or later, is only needed for filament choice and print estimates. If `slicerProblem` is set, pass it on when the user wants to print. If both are installed and the user prefers one, set it with `choose_slicer`.

## Make something new

1. **Settle what matters.** You need its purpose and the sizes it must fit. Everything here is for 3D printing, so if they want it made another way, say this isn't the tool for that. Ask only about what would change the design, all at once. Otherwise pick sensible values and say what you picked.
2. **Create it** with `create_design`, starting from an example when one is close, then edit the returned file. The canvas reloads by itself.
3. **Check it** with `check_design`. Fix every `fail`. Fix each `warn` or tell the user why it's acceptable.
4. **Look at it.** Call `look` from at least `iso`, `back` and one `section`, and view the pictures. You can ask for them all at once. If parts move, look with joints part-way. Checks can't tell you that something is ugly, on the wrong side or missing.
5. **Test it** with `stress_test` if anything carries weight.
6. **Slice it.** If a slicer is installed, run `estimate_print` and read each plate's `warning`. Never say a design prints without supports while the check or the slicer disagrees: each catches things the other misses. OrcaSlicer gives no warnings, so there the check is all you have.
7. **Save it** with `save_version`, then tell the user what you made, the sizes you chose and what to try.

Don't call a design finished until the checks pass and you have looked at it.

## Apply change notes

When the user says "apply my notes":

1. `get_design` returns `openNotes`. Each has the text, the part, face and point in mm, and an image with the spot marked. View the image.
2. Change `design.py`. Prefer adjusting or adding a named size over a fixed number.
3. Check, look, `save_version`, then `finish_note` for each with one sentence saying what changed.

If a note is ambiguous, make the likely change and say how you read it.

`handEdits` are changes the user made in the canvas. They replay on top of `design.py`, so don't duplicate them. Fold them into the file only if asked, then remove them there.

## Design so it prints well

- **Fit:** leave 0.2 to 0.3 mm between parts that move or slot together, 0.1 mm for a press fit. Holes print slightly small. Make the clearance a named size so it can be tuned.
- **Walls:** 1.2 mm at least, 2 to 3 mm for anything handled. Multiples of 0.4 mm suit a standard nozzle.
- **Supports:** set `print_rot` so overhangs stay within 45 degrees. Brace anything that sticks out with a 45-degree web. Flat ceilings up to 10 mm across are fine if walls hold them up on two opposite sides, as in a slot. Every wire, loop and hook needs something under its lowest point. Keep thin arms at least 30 degrees from level, and close openings with a point or an arch rather than a flat top or bottom. Chamfer edges on the bed and fillet inside corners that carry load.
- **Strength:** layers pull apart easily. Turn parts so the load runs along the layers.
- **Color:** the canvas prints one plate per color by default, which avoids filament swaps. So make differently colored areas separate parts where that's practical, rather than one part in several colors.
- **Size:** split anything larger than the printer bed, with pins or tabs to line the pieces up.
- **Handles:** four average fingers need 80 to 95 mm along the inside of a handle and at least 30 mm of depth behind the bar. Corners and slopes take room away, so measure where fingers really sit. 12 to 20 mm is a good thickness to grip. For one or two fingers, make that a choice you mention. Suggest **Try it**, where a hand picks the model up and shows what fits.
- **Bought parts:** list screws, magnets and glue as supplies. Model one with `make="buy"` only when the printed parts have to fit around it, and give its real `weight`.

## Get it ready to share

When the user wants to publish a design or asks for a listing:

1. Read it with `get_design` and look at it, so the words match the model. If it has several parts, make sure its steps are good first: their titles and texts become the captions in the assembly movie and PDF.
2. Call `publish_kit` with a title, a one-line summary, a description, printing tips and tags. Write as the designer, in plain text. Sizes, print settings, times, parts and assembly steps are added for you, so don't repeat them.
3. Only say what you know. Don't claim it's been printed, tested, strong or food safe unless the user told you. Set `printed` only when they say they've printed it and it works.
4. View a few of the pictures and fix anything misleading, then give the user the folder and what's in `toDo`. `assembly-short.mp4` is the one for MakerWorld, which refuses long videos. If `movie` says FFmpeg isn't installed, mention that it's optional and what it adds.

They upload it themselves and pick the license. Don't do either for them. Keep the note about AI: several sites require it, and unlabeled models can be removed. If `keptUserEdits` lists a file, the user had edited it, so the new one is beside it with `-new` in its name.

## Be straight about limits

- Stress results are estimates for one solid part under a steady load. They ignore infill, joints, tipping and impacts. Say so, and tell the user to test anything that holds weight or protects someone.
- Imported meshes become editable shapes but lose their design history.
- Don't design weapons or weapon parts, and don't recreate copyrighted characters. Offer an original idea instead.
