# 3D Builder for GitHub Copilot

Describe an object, and Copilot designs it in the 3D Builder canvas next to your chat. Adjust it with sliders, test how it behaves, then send it to your slicer, ready to 3D print.

![A blue box with an orange lid turning around while the lid opens and closes](docs/images/orbit.gif)

It runs on your own PC inside the GitHub Copilot app. Models are made in FreeCAD or Blender, whichever suits them, and prints are prepared with Bambu Studio or OrcaSlicer, whichever you use.

## See it

**Design:** drag the sizes, move the parts, measure, slice through or leave a note for Copilot.

![Design view: a blue box with its orange lid part open, beside sliders for width, depth, height and wall thickness](docs/images/design.png)

**Sculpt:** creatures and figures are made in Blender, down to their scales and feathers, and the parts that have to fit keep their sliders.

![Design view: a sculpted owl with feathered chest and folded wings on a brown stand, beside sliders for card width, slot thickness and lean](docs/images/sculpt.png)

**Stress test:** see where a part would bend or break. Here, 5 kg of books sit on the lid.

![Stress test: the lid colored from blue to red by stress, with a 22 times safety margin](docs/images/stress.png)

**Try it:** play with it in simulated physics before you print it.

![Try it view: the box with its lid folded open and nine steel marbles inside](docs/images/try-it.png)

**Pick it up:** a hand takes hold where you click, and shows whether your fingers fit. Here it's on the optional workbench.

![A hand lifting a blue mug by its handle over a wooden bench, beside a panel saying four of four fingers fit and that it weighs 555 g](docs/images/hand.png)

**Build it:** choose printer and filament, and see what one plate per color saves.

![Build it view: base, lid and hinge pin on separate print plates, with time and filament compared against one shared plate](docs/images/build-it.png)

**Publish:** get everything a model library asks for in one folder.

![Publish view: the box beside its turning GIF and assembly movie, with a button that opens the folder](docs/images/publish.png)

**Assembly movie:** the kit can include one, made from the design's own steps. This is part of the box's, sped up.

![The lid lowers onto the box, the hinge pin slides in, then the finished box turns on a dark stage while its lid opens](docs/images/assembly.gif)

## What it does

- **Pick the right tool:** Copilot decides first whether a design belongs in FreeCAD or Blender, and tells you why. [More](#freecad-or-blender)
- **Design:** Copilot writes models with named sizes you can drag. Measure, slice through, pull apart, edit by hand, or click a spot and leave a note for Copilot to act on.
- **Import:** drop in a STEP, STL, 3MF, OBJ, SVG or DXF file.
- **Go back:** choose any saved version from the version menu to look at it, then restore it. Its sizes, hand edits and imported files all come back, and anything you hadn't saved is saved first.
- **Test:** see a stress heat map (for designs made in FreeCAD), or try it with simulated physics: open the lid, drop in marbles, tilt the table. Close fits behave as designed, so a pin with 0.2 mm around it sits still in its hole. Or [pick it up](#try-it-in-your-hand) with a simulated hand to check a handle before you print it.
- **Print:** choose from the printers and filaments in your own Bambu Studio or OrcaSlicer. Multicolor designs get **one plate per color** by default, so the printer never stops to swap filament. For the example box on a Bambu Lab P1P that means 1 h 36 min and 56 g, instead of 4 h 11 min and 99 g on a single plate. Have a multi-tool printer? Choose **All together**.
- **Carry on elsewhere:** download a FreeCAD file whose variables are your design's sizes, or a Blender file with every part set up. [More](#carry-on-by-yourself)
- **Assemble:** follow animated assembly steps.
- **Publish:** make a folder with listing text, pictures, a turning GIF, print files, and assembly instructions as a movie and a PDF, [ready to upload](#share-your-model) to MakerWorld, Printables, Thangs and others.
- **Good to hold:** Copilot can try a handle in three sizes of hand, and rework it until the fingers fit. [More](#act-on-what-the-hand-finds)
- **Automatic checks:** gaps, overlaps, printer fit, thin walls, hinge movement, and anything that can't print without supports, such as overhangs or spots that would start in mid-air.

## What you need

| | Needed for | Get it |
|---|---|---|
| GitHub Copilot app | Everything | [github.com/copilot](https://github.com/copilot) |
| FreeCAD (tested with 26.3) | Everything except sculpting | `winget install FreeCAD.FreeCAD` |
| Blender 5.2 or later (optional) | Sculpted designs and Blender files | `winget install BlenderFoundation.Blender` |
| Bambu Studio **or** OrcaSlicer 2.5+ | Filament choice and print estimates | `winget install Bambulab.Bambustudio` or `winget install SoftFever.OrcaSlicer` |
| FFmpeg (optional) | Assembly movies | `winget install Gyan.FFmpeg` |

You don't need Node.js or npm. Without a slicer, everything except filament choice and estimates still works, and you can export 3MF or STL for any other one.

**Windows is the tested platform.** The plugin looks for these programs in their usual macOS locations too, but nobody has tried it there yet. Reports are welcome.

### Which slicer?

Use the one you already have. 3D Builder finds it by itself, along with the printers and presets you set up in it.

- **Bambu Studio** covers Bambu Lab printers.
- **OrcaSlicer** covers those plus Creality, Snapmaker, Prusa, Elegoo, Anycubic, Qidi, Voron and about 60 more brands. Build it lists the printers you added in OrcaSlicer.
- **Have both?** Bambu Studio is used first. Change it with the **Slicer** menu in Build it, or tell Copilot "use OrcaSlicer in 3D Builder". Your choice is remembered for every design.

## Install

In a terminal:

```
copilot plugin marketplace add VeryKross/Copilot3DBuilder
copilot plugin install 3d-builder@copilot-3d-builder
```

No `copilot` command? Install it with `winget install GitHub.Copilot`, or ask Copilot in the app to install the plugin for you.

Start a new session in the Copilot app afterwards. Copilot may ask you to approve the extension the first time.

To update later: `copilot plugin update 3d-builder`. To remove it: `copilot plugin uninstall 3d-builder`.

## First design

Open any project or chat in the Copilot app and try one of these:

> Open 3D Builder and show me the hinged box example.

> Use 3D Builder to design a headphone hook that clips onto a 25 mm desk. I'll print it in PLA.

> Use 3D Builder to make a wall-mounted holder for four paintbrushes, with two screw holes.

Then:

1. Drag the **Sizes** until it fits.
2. Choose **Change**, click a spot, write what should be different, and tell Copilot "apply my notes".
3. Open **Try it** and **Stress** to see how it behaves.
4. In **Build it**, pick your printer, filament and plates, then choose **Open in Bambu Studio** or **Open in OrcaSlicer**.

Designs are saved in a `designs` folder in your project, or in `Documents\3D Builder` for chats without one. Each is a small Python file you can keep in Git.

## Try it in your hand

Open **Try it**, turn on **Hand** and move over the model. A see-through hand follows the pointer. It's off to begin with, as most designs aren't made to be held, and your choice is remembered.

1. **Click** a handle, an edge or a part, and the hand takes hold.
2. **Drag** to lift and move it, and use the **Tip** sliders to pour or drink. Knuckles bump into the table, and loose parts can fall out.
3. **Click it again**, or press Esc, to let go.

The panel shows how many fingers fit, how much handle they can use, the room behind them, the weight, and how far to the side it hangs. Fingers that don't fit turn red. Choose a left or right hand, and small, average or large: they run from a small woman's hand to a large man's, with finger sizes from a US Army survey of 2,300 people.

It can't tell you how comfortable something feels. Skin doesn't squash, and edges don't feel sharp. With **Hand** off, you drag parts around directly.

**Workbench** puts the model on a wooden bench in a quiet, out-of-focus workshop, at true scale. Things can fall off the edge, and are put back. Your choice is remembered.

**Sound** plays a real recording for each knock: plastic on wood, a lid closing, marbles on the bench or on each other. Faster is louder, and heavier is deeper, so you can hear the difference between setting something down and dropping it. Sliding and rolling are silent. It's on to begin with, and stays off once you turn it off.

### Act on what the hand finds

Choose **Note this for Copilot** in the Grip panel. It writes down what didn't fit, with the measurements and a picture, and you can add your own words. Then tell Copilot "apply my notes".

Copilot can do the same test by itself. This is what it sees, here for a mug whose handle is too short:

![Three hands of different sizes on a mug's handle, with the fingers that don't fit in red](docs/images/hand-test.png)

Ask for a mug, a tool or a knob, and it can try the grip in small, average and large hands and rework the shape until they fit. Designs that aren't made to be held, like a hinge or a vase, skip all this.

## Share your model

Open **Build it**, then **Publish**, and choose **Make the publish kit**. Or tell Copilot "write the listing for this design". You get a `publish` folder inside the design's folder:

| | Holds |
|---|---|
| `listing.txt` | Title, summary, description, part sizes, print settings, time and filament, assembly steps and tags, ready to paste |
| `images` | Renders from several sides, the parts pulled apart, and each print plate |
| `orbit.gif` | The model turning around. Lids, hinges and sliders move as it turns |
| `assembly.mp4` | A movie of how it goes together: title page, what you need, each step with a caption, then the finished model. 1080p, no sound. Needs FFmpeg |
| `assembly-short.mp4` | The same in under 30 seconds, made when the full one is longer. MakerWorld refuses long videos |
| `assembly.pdf` | The same steps with pictures, to print or upload where a site takes PDFs |
| `files` | The slicer project, an STL for each part, and a STEP file |
| `photos` | Empty, for your own photos of the finished print |
| `checklist.txt` | What's still to do, and what each site asks for |

The movie and PDF come from the design's assembly steps. If it has none, ask Copilot to write them. The movie is drawn and recorded on your graphics card, which usually takes 10 to 25 seconds. Untick it to skip it.

You upload the kit yourself and pick the license on each site. If you edit any of its files, such as rearranging the plates in your slicer, updating the kit keeps your version and puts the new one beside it.

Two things to know before you upload:

- **Some sites want real photos.** MakerWorld asks for at least three of the finished print.
- **Most sites want to know if AI was used.** The listing says so by default. Some sites label or hide AI-made models, and the rules change often, so check them as you upload.

## Good to know

- **Test real loads for real.** Stress results assume a solid part and a steady load. They ignore infill, joints, tipping and impacts.
- **Designs are code.** Opening one runs its `design.py` on your PC, so only open designs from people you trust.
- **It stays local.** The viewer only accepts connections from your own PC. From your slicer it reads printer, print and filament presets, and which ones you use. It never changes the slicer's settings.
- **Copilot can look without you.** The app may unload the canvas while you're in another session. Pictures are then drawn by an Edge or Chrome page with no window, which closes when it's been idle for a minute and a half.
- Copilot is told not to design weapons or copy copyrighted characters.

## FreeCAD or Blender?

Every design is made in one of them, from start to finish. Copilot decides before it begins, and tells you why. The choice is shown next to the design's name, and pointing at it gives the reason. If you'd rather have the other, just say so.

| | Made in FreeCAD | Made in Blender |
|---|---|---|
| Suits | Boxes, brackets, stands, mugs, hinges: anything mechanical, or that has to fit or be resized | Creatures, figures and other organic shapes, with the plain parts that go with them |
| Sizes | All adjustable | Adjustable on the plain parts. A sculpt has few |
| Detail | Exact curves. Detailed meshes are simplified | A million triangles is fine |
| Hand edits | Holes, posts, blocks, pockets, moving and rounding faces | Holes, posts, blocks and pockets |
| Stress test | Yes | No |
| Files | 3MF, STL, STEP, FreeCAD with variables | 3MF, STL, Blender |

If a change means a design no longer belongs where it is, such as adding a sculpted figure to a plain stand, Copilot tells you and makes it again in the other one. The old design is saved as a version first, so you can go back.

Files you drop in are sorted the same way: STEP, SVG and DXF open in FreeCAD, and detailed meshes in Blender. Sculpted designs from before 3D Builder 0.15 were made in FreeCAD, and keep working there.

## Carry on by yourself

**Build it** has a file for the program your design is made in, under **Carry on elsewhere**. It's one-way: what you change there doesn't come back to 3D Builder.

### FreeCAD with variables

Open the file in FreeCAD, select **Sizes** in the tree, and change a value: the model follows. It needs no add-on or macro, and every sketch and operation is there to edit.

- **It's checked before you get it.** 3D Builder opens the file in a separate FreeCAD, tries both ends of every size and some combinations, and compares each part with your design. If anything differs by more than 0.05 mm, you get the reason instead of a file. That takes seconds for a simple box, and several minutes for something very detailed.
- **Some sizes stay as they are:** counts, such as a number of hooks, and on/off switches. You're told which.
- **Colors aren't included.** Every part arrives in FreeCAD's own gray.

### Blender file

This takes from a few seconds to a minute or so. Inside you'll find:

- **Every part as its own closed object,** at its real size: one unit is 1 mm. Filament colors are set as materials, and creases are marked.
- **Full detail.** For older sculpts that were simplified for FreeCAD, you get the original if it's still in the design's `source` folder.
- **Joints that work.** Hinges and sliders move from a handle, and stop where your design does.
- **A second scene, Print layout,** with the parts as they lie on the bed. It follows your changes, so when you're done, export from there.
- **A "Read me" text** with the parts, sizes and assembly steps.

The file is reopened and measured against your design before you get it. Its sizes aren't adjustable there. You can ask Copilot for a Blender file of a FreeCAD design too, say to render it.

## Troubleshooting

| Problem | Try this |
|---|---|
| "FreeCAD isn't installed" | Install it, then choose **Try again**. If it's somewhere unusual, set the `FREECAD_PYTHON` environment variable to the full path of `python.exe` in its `bin` folder. |
| No filaments, or not your printer | Open Bambu Studio or OrcaSlicer once and finish its setup so it knows your printer. |
| "Update OrcaSlicer to version 2.5 or later" | Older versions can't prepare these prints from outside. `winget upgrade SoftFever.OrcaSlicer` gets the latest. |
| "OrcaSlicer couldn't prepare this" | The rest of the message comes from OrcaSlicer. A few brands' built-in profiles have mistakes that stop it. Choose **Download**, **3MF for printing**, and open that in OrcaSlicer to see and fix the setting. |
| Your slicer is somewhere unusual | Set `BAMBU_STUDIO` or `ORCA_SLICER` to the full path of its `.exe`. Portable copies of OrcaSlicer work too. |
| No assembly movie | Install FFmpeg, then make the kit again. If it's somewhere unusual, set `FFMPEG` to the full path of `ffmpeg.exe`. On a PC without a graphics card it can take five minutes or more, so you may want to leave it out. |
| "Could not launch" or "denied" the first time | Copilot needs your approval to start the extension. Approve it, then ask Copilot to "reload extensions", or start a new session. |
| "3D Builder can't write as adjustable FreeCAD features yet" | Part of the design uses something the converter hasn't learned. Ask Copilot to look into it: it's told which part and which line, and can often draw it another way. |
| "This needs Blender 5.2 or later" | Install or update it, then try again. If it's somewhere unusual, set the `BLENDER` environment variable to the full path of `blender.exe`. |
| "This PC ran out of memory" | Close what you don't need, then try again. A detailed design can fill several gigabytes in FreeCAD, for each session that has it open. 3D Builder lets go of it after ten minutes without use. |
| A version says "Without its imported files" | It was saved before 3D Builder 0.12, when versions didn't keep files you had imported, and those files have been replaced since. You can still restore the rest of it. Versions you save now keep everything. |
| An update didn't change anything | Sessions that were already open keep running the old version. Ask Copilot to "reload extensions" and open 3D Builder again, or start a new session. The design menu shows which version is running. |
| The canvas isn't offered | Start a new session, and check that `copilot plugin list` shows `3d-builder` without `[disabled]`. |
| A size "doesn't work for this shape" | That combination isn't possible, such as a corner rounder than the wall allows. Ask Copilot to extend the range. |

## Developing

```
git clone https://github.com/VeryKross/Copilot3DBuilder
cd Copilot3DBuilder
npm start        # viewer at http://127.0.0.1:8791, designs in ./designs
npm test         # needs npm install and FreeCAD; some tests also need a slicer, Blender or FFmpeg
```

This needs Node.js 22.15 or later. `npm install && npm run vendor` refreshes the bundled browser libraries.

| Folder | Holds |
|---|---|
| `extensions/3d-builder` | The canvas: `extension.mjs`, `server.js`. Slicers: `slicers.js`, `profiles.js`, and `opc.js` for OrcaSlicer's packed profiles. Publish kits: `publish.js` for text, `movie.js` for FFmpeg. Files for other programs: `variables.js` for FreeCAD, `blend.js` for Blender. Drawing without the canvas: `hidden.js` |
| `extensions/3d-builder/engine` | Building and checking a design, whichever program makes it: `build.py`, `printing.py`, `parts.py`. FreeCAD's side: `shapes.py`, `kit.py`, `edits.py`, stress, the assembly PDF, and `variables.py` for files with variables |
| `extensions/3d-builder/blender` | Blender's side: its own `shapes.py`, `kit.py` and `edits.py`, `scales.py` for scaly skin, and `make.py` with `check.py` for Blender files |
| `extensions/3d-builder/viewer` | Browser side |
| `extensions/3d-builder/examples` | Example designs |
| `skills/3d-builder` | What Copilot is taught, including the design references for [FreeCAD](skills/3d-builder/kit.md) and [Blender](skills/3d-builder/blender-kit.md) |

## License

[MIT](LICENSE). Bundled libraries are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). FreeCAD, Blender, Bambu Studio, OrcaSlicer and FFmpeg are separate programs with their own licenses. This project isn't affiliated with GitHub, FreeCAD, Bambu Lab or OrcaSlicer.
