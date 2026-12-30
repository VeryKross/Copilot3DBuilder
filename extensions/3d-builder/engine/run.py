"""Entry point. FreeCAD clears names from __main__ on import, so real work lives in worker.py."""
import os
import sys

bin_dir = os.path.dirname(os.path.abspath(sys.executable))
sys.path[:0] = [
    os.path.dirname(os.path.abspath(__file__)),
    bin_dir,
    os.path.join(os.path.dirname(bin_dir), "lib"),
]

# Otherwise the maths library sets aside 32 MB for each thread this PC has. It's only for the import, so the stress solver isn't held back.
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy  # noqa: E402,F401
del os.environ["OPENBLAS_NUM_THREADS"]

import worker  # noqa: E402

worker.main()
