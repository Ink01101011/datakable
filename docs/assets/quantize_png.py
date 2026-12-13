#!/usr/bin/env python3
"""Quantize PNGs to 256 colours, in place, so a 2x chart weighs about a third (#144).

    python3 docs/assets/quantize_png.py docs/assets/name-dark.png docs/assets/name-light.png

Used by scripts/readme-hero.mjs and for the 2.4.0 chart after rsvg-convert has rendered them.
Needs Pillow (`pip install pillow`); a documented step, not a dependency of the packages.
"""
import sys

from PIL import Image

for path in sys.argv[1:]:
    before = Image.open(path).convert("RGB")
    before.quantize(256).save(path, optimize=True)
    print(f"quantized {path}")
