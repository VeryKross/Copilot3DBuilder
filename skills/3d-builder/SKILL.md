---
name: 3d-builder
description: Design physical objects in 3D and get them ready to 3D print, using the 3D Builder canvas with FreeCAD for drawn designs and Blender for sculpted ones. Use when the user wants to design, change, test, print, export or publish a 3D part, enclosure, bracket, box, hinge, gear, stand, toy, figure, creature or sculpture; import a STEP, STL, 3MF, OBJ, SVG or DXF file; run a stress test; split a print by color for Bambu Studio or OrcaSlicer; make a FreeCAD or Blender file of a design to carry on with there; write a listing or gather pictures and files for MakerWorld, Printables, Thingiverse, Cults, Thangs or Creality Cloud; or apply change notes from the canvas.
---

# 3D Builder

Each design is a folder holding `design.py`, a short Python file with named sizes. The canvas builds it and shows it live. You write the file; the user looks, measures, tests, leaves notes and prints.

A design is made in **one** program, FreeCAD or Blender, from start to finish. Before writing or changing a `design.py`, read the guide for that one in this skill's folder: `kit.md` for FreeCAD, `blender-kit.md` for Blender. Each lists every helper and the rules that keep a design valid. A `design.py` says which it is with `MADE_IN`; without that it's FreeCAD.

## Start

1. Open the canvas: `open_canvas` with `canvasId: "3d-builder"`. Designs go in `designs` in the current project, or `Documents/3D Builder` in a chat without one.
2. Call `list_designs`. If `tools.freecad` is false, tell the user to install it (`winget install FreeCAD.FreeCAD` on Windows, or freecad.org) and stop there. `tools.blender` says whether sculpted designs can be made: they need Blender 5.2 or later (`winget install BlenderFoundation.Blender`). A slicer, Bambu Studio or OrcaSlicer 2.5 or later, is only needed for filament choice and print estimates. If `slicerProblem` is set, pass it on when the user wants to print. If both are installed and the user prefers one, set it with `choose_slicer`.

## Make something new

1. **Settle what matters.** You need its purpose and the sizes it must fit. Everything here is for 3D printing, so if they want it made another way, say this isn't the tool for that. Ask only about what would change the design, all at once. Otherwise pick sensible values and say what you picked.
2. **Decide which program makes it, before you create it.** Tell the user which and why in one sentence, and change it if they'd rather.
   - **FreeCAD** for what's drawn from sizes: boxes, brackets, stands, mugs, hinges, enclosures, and anything mechanical or that has to fit or be resized.
   - **Blender** if any part to print is sculpted: creatures, figures, faces, plants and other organic forms. Its plain parts, such as a base, are made there too and keep their sliders.
   - Undecided? Ask what matters most: exact, adjustable sizes, or an organic shape. Don't sculpt what could be drawn.
   - If that program isn't installed, say so and offer to wait. Don't make it in the other one instead without asking.
3. **Create it** with `create_design`, giving `tool` and `why`, starting from an example when one is close, then edit the returned file. The canvas reloads by itself.
4. **Check it** with `check_design`. Fix every `fail`. Fix each `warn` or tell the user why it's acceptable.
5. **Look at it.** Call `look` from at least `iso`, `back` and one `section`, and view the pictures. You can ask for them all at once. If parts move, look with joints part-way. Checks can't tell you that something is ugly, on the wrong side or missing.
6. **Test it** with `stress_test` if anything carries weight (FreeCAD designs only), and with `hand_test` if a person holds it in use (see below).
7. **Slice it.** If a slicer is installed, run `estimate_print` and read each plate's `warning`. Never say a design prints without supports while the check or the slicer disagrees: each catches things the other misses. OrcaSlicer gives no warnings, so there the check is all you have.
8. **Save it** with `save_version`, then tell the user what you made, the sizes you chose and what to try.

Don't call a design finished until the checks pass and you have looked at it.

## Stay in that program, or move the whole design

Never build the same design in both. Later changes happen in the program it's made in.

After a change, ask again whether it still belongs there. `check_design` adds a note when it doesn't, and `get_design` gives `madeIn` and `suits`. Adding a sculpted figure to a drawn stand moves it to Blender; dropping the figure from its base moves it back to FreeCAD. When the user's change does that:

1. Tell them first, in a sentence: what it's moving to, why, and what they give up. Moving to Blender loses the stress test, STEP files and moving or rounding faces by hand. Moving to FreeCAD loses the sculpting.
2. Write the whole design again for the other program in a new file next to `design.py`, with `MADE_IN` and `BECAUSE`. Keep the same sizes with the same keys, part ids, colors, joints and steps, and fold in any `handEdits`.
3. Call `switch_tool` with that file. It saves the old design as a version first, and changes nothing if the new one doesn't build.
4. Check and look, compare with the old pictures, and tell the user which version to restore if they want the old one back.

A design that was already in the other program before you came to it, as older sculpted ones are, stays there unless the user asks. Mention it once at most.

## Apply change notes

When the user says "apply my notes":

1. `get_design` returns `openNotes`. Each has the text, the part, face and point in mm, and an image with the spot marked. View the image.
2. Change `design.py`. Prefer adjusting or adding a named size over a fixed number.
3. Check, look, `save_version`, then `finish_note` for each with one sentence saying what changed.

If a note is ambiguous, make the likely change and say how you read it.

A note with `handTest` came from the user picking the model up in **Try it**. Its numbers are what they saw, and its point is where they took hold. Fix the shape, then run `hand_test` at the same place until it's right, and give the before and after in your reply.

`handEdits` are changes the user made in the canvas. They replay on top of `design.py`, so don't duplicate them. Fold them into the file only if asked, then remove them there.

## Make it good to hold

Most designs don't need this. Do it only when holding is part of using the thing: mugs, tools, handles, controllers, bags, knobs and lids. Skip it for hinges, brackets, stands, ornaments, or anything that's only picked up to be put somewhere.

1. Say where it's held with a `Grip` in `design.py`, worked out from the same sizes as the shape so it moves with them. From then on `check_design` tries it in small, average and large hands every time.
2. Run `hand_test` and view the picture. Fingers that don't fit are red. It gives each hand's fingers, usable and needed length, and room behind the fingers.
3. Change the shape, not the `Grip`, and test again. Two or three rounds usually do it. Corners, slopes and curves take room away, so a handle has to be longer outside than it needs to be inside.
4. Tell the user what fits and which hands you settled for. If all four fingers would spoil the design, ask for fewer with `fingers` and say so.

If the shape can't take a hand, such as a tiny cup, two or three fingers is a fair answer. `leftBehind` lists parts that stay on the table when it's picked up: join glued or screwed parts with fixed joints. The test shows what fits and how it balances, not how comfortable it is.

## Design so it prints well

- **Fit:** leave 0.2 to 0.3 mm between parts that move or slot together, 0.1 mm for a press fit. Holes print slightly small. Make the clearance a named size so it can be tuned.
- **Walls:** 1.2 mm at least, 2 to 3 mm for anything handled. Multiples of 0.4 mm suit a standard nozzle.
- **Supports:** set `print_rot` so overhangs stay within 45 degrees. Brace anything that sticks out with a 45-degree web. Flat ceilings up to 10 mm across are fine if walls hold them up on two opposite sides, as in a slot. Every wire, loop and hook needs something under its lowest point. Keep thin arms at least 30 degrees from level, and close openings with a point or an arch rather than a flat top or bottom. Chamfer edges on the bed and fillet inside corners that carry load.
- **Strength:** layers pull apart easily. Turn parts so the load runs along the layers.
- **Color:** the canvas prints one plate per color by default, which avoids filament swaps. So make differently colored areas separate parts where that's practical, rather than one part in several colors.
- **Size:** split anything larger than the printer bed, with pins or tabs to line the pieces up.
- **Handles:** four average fingers need 80 to 95 mm along the inside of a handle and at least 30 mm of depth behind the bar. 12 to 20 mm is a good thickness to grip. Corners and slopes take room away, so check it with `hand_test`.
- **Bought parts:** list screws, magnets and glue as supplies. Model one with `make="buy"` only when the printed parts have to fit around it, and give its real `weight`.

## Get it ready to share

When the user wants to publish a design or asks for a listing:

1. Read it with `get_design` and look at it, so the words match the model. If it has several parts, make sure its steps are good first: their titles and texts become the captions in the assembly movie and PDF.
2. Call `publish_kit` with a title, a one-line summary, a description, printing tips and tags. Write as the designer, in plain text. Sizes, print settings, times, parts and assembly steps are added for you, so don't repeat them.
3. Only say what you know. Don't claim it's been printed, tested, strong or food safe unless the user told you. Set `printed` only when they say they've printed it and it works.
4. View a few of the pictures and fix anything misleading, then give the user the folder and what's in `toDo`. `assembly-short.mp4` is the one for MakerWorld, which refuses long videos. If `movie` says FFmpeg isn't installed, mention that it's optional and what it adds.

They upload it themselves and pick the license. Don't do either for them. Keep the note about AI: several sites require it, and unlabeled models can be removed. If `keptUserEdits` lists a file, the user had edited it, so the new one is beside it with `-new` in its name.

## Hand it on to FreeCAD or Blender

When the user wants to carry on by themselves, give them a file for the program the design is made in. It's one-way, so say that what they change there won't come back to 3D Builder.

**FreeCAD:** use `export_files` with `fcstd`. It tries every size first, so warn them that a detailed design can take several minutes. Say which sizes were left as they are, and how many settings matched. If it's refused, see "FreeCAD with variables" in `kit.md`. When the user only needs the shape, `step` is quicker and always works.

**Blender:** use `export_files` with `blend`. It needs Blender 5.2 or later. It also works for a design made in FreeCAD, if the user asks for one. Parts are separate objects in real millimeters, with filament colors, working joints, and a second scene laid out for printing that follows their changes. For older sculpts made in FreeCAD, `finerSculpts` may list a part as used: the file has the full-detail sculpt from the design's `source` folder instead of the simplified one. If one is listed as not used, it no longer matches the design, so say so. Sizes don't stay adjustable there.

## Be straight about limits

- Stress results are estimates for one solid part under a steady load. They ignore infill, joints, tipping and impacts. Say so, and tell the user to test anything that holds weight or protects someone.
- Imported meshes become editable shapes but lose their design history. A detailed one opens in Blender as it is; in FreeCAD it's simplified.
- Don't design weapons or weapon parts, and don't recreate copyrighted characters. Offer an original idea instead.
