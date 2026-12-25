# 3D Builder for GitHub Copilot

Describe an object, and Copilot designs it in 3D beside your chat. Adjust it with sliders, test it, then print it or build it from wood.

It runs on your own PC inside the GitHub Copilot app. Models are built with FreeCAD, and prints are prepared with Bambu Studio.

## See it

**Design:** drag the sizes, move the parts, measure, slice through or leave a note for Copilot.

![Design view: a blue box with its orange lid part open, beside sliders for width, depth, height and wall thickness](docs/images/design.png)

**Stress test:** see where a part would bend or break. Here, 5 kg of books sit on the lid.

![Stress test: the lid colored from blue to red by stress, with a 22 times safety margin](docs/images/stress.png)

**Try it:** play with it in simulated physics before you print it.

![Try it view: the box with its lid folded open and nine steel marbles inside](docs/images/try-it.png)

**Build it:** choose printer and filament, and see what one plate per color saves.

![Build it view: base, lid and hinge pin on separate print plates, with time and filament compared against one shared plate](docs/images/build-it.png)

## What it does

- **Design:** Copilot writes models with named sizes you can drag. Measure, slice through, pull apart, edit by hand, or click a spot and leave a note for Copilot to act on.
- **Import:** drop in a STEP, STL, 3MF, OBJ, SVG or DXF file.
- **Test:** see a stress heat map, or try it with simulated physics: open the lid, drop in marbles, tilt the table.
- **Print:** choose from the filaments in your own Bambu Studio. Multicolor designs get **one plate per color** by default, so the printer never stops to swap filament. For the example box on a Bambu Lab P1P that means 1 h 36 min and 56 g, instead of 4 h 11 min and 99 g on a single plate. Have a multi-tool printer? Choose **All together**.
- **Build:** follow animated assembly steps, or print full-size paper templates for wood and cardboard.
- **Automatic checks:** gaps, overlaps, printer fit, thin walls, overhangs and hinge movement.

## What you need

| | Needed for | Get it |
|---|---|---|
| GitHub Copilot app | Everything | [github.com/copilot](https://github.com/copilot) |
| FreeCAD (tested with 26.3) | Everything | `winget install FreeCAD.FreeCAD` |
| Bambu Studio | Filament choice and print estimates | `winget install Bambulab.Bambustudio` |

You don't need Node.js or npm. Without Bambu Studio, everything except filament choice and estimates still works, and you can export 3MF or STL for any slicer.

**Windows is the tested platform.** The plugin looks for FreeCAD and Bambu Studio in their usual macOS locations too, but nobody has tried it there yet. Reports are welcome.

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

> Use 3D Builder to make a wall shelf 60 cm wide. I have a saw and a drill.

Then:

1. Drag the **Sizes** until it fits.
2. Choose **Change**, click a spot, write what should be different, and tell Copilot "apply my notes".
3. Open **Try it** and **Stress** to see how it behaves.
4. In **Build it**, pick your printer, filament and plates, then choose **Open in Bambu Studio**.

Designs are saved in a `designs` folder in your project, or in `Documents\3D Builder` for chats without one. Each is a small Python file you can keep in Git.

## Good to know

- **Test real loads for real.** Stress results assume a solid part and a steady load. They ignore infill, joints, tipping and impacts.
- **Designs are code.** Opening one runs its `design.py` on your PC, so only open designs from people you trust.
- **It stays local.** The viewer only accepts connections from your own PC. From Bambu Studio it reads printer and filament profiles, and the names of your loaded filaments.
- Copilot is told not to design weapons or copy copyrighted characters.

## Troubleshooting

| Problem | Try this |
|---|---|
| "FreeCAD isn't installed" | Install it, then choose **Try again**. If it's somewhere unusual, set the `FREECAD_PYTHON` environment variable to the full path of `python.exe` in its `bin` folder. |
| No filaments listed | Open Bambu Studio once and finish its setup so it knows your printer. |
| Bambu Studio is somewhere unusual | Set `BAMBU_STUDIO` to the full path of `bambu-studio.exe`. |
| "Could not launch" or "denied" the first time | Copilot needs your approval to start the extension. Approve it, then ask Copilot to "reload extensions", or start a new session. |
| An update didn't change anything | Sessions that were already open keep running the old version. Ask Copilot to "reload extensions" and open 3D Builder again, or start a new session. The design menu shows which version is running. |
| The canvas isn't offered | Start a new session, and check that `copilot plugin list` shows `3d-builder` without `[disabled]`. |
| A size "doesn't work for this shape" | That combination isn't possible, such as a corner rounder than the wall allows. Ask Copilot to extend the range. |

## Developing

```
git clone https://github.com/VeryKross/Copilot3DBuilder
cd Copilot3DBuilder
npm start        # viewer at http://127.0.0.1:8791, designs in ./designs
npm test         # needs FreeCAD
```

This needs Node.js 22.15 or later. `npm install && npm run vendor` refreshes the bundled browser libraries.

| Folder | Holds |
|---|---|
| `extensions/3d-builder` | The canvas: `extension.mjs`, `server.js`, `slicer.js` |
| `extensions/3d-builder/engine` | FreeCAD side: building, checks, stress, templates |
| `extensions/3d-builder/viewer` | Browser side |
| `extensions/3d-builder/examples` | Example designs |
| `skills/3d-builder` | What Copilot is taught, including the [design reference](skills/3d-builder/kit.md) |

## License

[MIT](LICENSE). Bundled libraries are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). FreeCAD and Bambu Studio are separate programs with their own licenses. This project isn't affiliated with GitHub, FreeCAD or Bambu Lab.
