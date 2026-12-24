"""Entry point. FreeCAD clears names from __main__ on import, so real work lives in worker.py."""
import os
import sys

bin_dir = os.path.dirname(os.path.abspath(sys.executable))
sys.path[:0] = [
    os.path.dirname(os.path.abspath(__file__)),
    bin_dir,
    os.path.join(os.path.dirname(bin_dir), "lib"),
]

import worker

worker.main()
