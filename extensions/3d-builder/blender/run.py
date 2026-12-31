"""Entry point for designs made in Blender: blender -b --factory-startup -P run.py. The rest is shared with FreeCAD's side, in engine/."""
import os
import sys

import bpy

here = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [here, os.path.join(os.path.dirname(here), "engine")]
bpy.ops.wm.read_factory_settings(use_empty=True)

import worker  # noqa: E402

worker.main(bpy.app.version_string if bpy.app.version < (5, 2, 0) else None)
