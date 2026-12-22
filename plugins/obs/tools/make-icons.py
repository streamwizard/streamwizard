#!/usr/bin/env python3
"""SWIRL-211: makes the plugin's source icons from the StreamWizard logo.

  plugins/obs/tools/make-icons.py <logo.png>

<logo.png>: the logo with an alpha channel (streamwizard repo,
apps/web-streamwizard/public/logo.png). Only its alpha is used. Writes
data/icons/streamwizard-dark.png (white, for dark themes) and
streamwizard-light.png (black, for light themes), 64x64.

OBS draws source icons at 16 px, where the logo's thin lines vanish, so the
lines are thickened first (STROKE, on a 1024 px working copy). Needs Pillow.
"""
import sys
from pathlib import Path

from PIL import Image, ImageFilter

WORK = 1024
STROKE = 29  # odd; MaxFilter size on the working copy
SIZE = 64

alpha = Image.open(sys.argv[1]).convert("RGBA").getchannel("A")
alpha = alpha.crop(alpha.getbbox())
side = max(alpha.size)
square = Image.new("L", (side, side), 0)
square.paste(alpha, ((side - alpha.width) // 2, (side - alpha.height) // 2))
inner = WORK - STROKE - 1  # room for the thicker lines
work = Image.new("L", (WORK, WORK), 0)
work.paste(square.resize((inner, inner), Image.LANCZOS), ((WORK - inner) // 2,) * 2)
mask = work.filter(ImageFilter.MaxFilter(STROKE)).resize((SIZE, SIZE), Image.LANCZOS)

out = Path(__file__).resolve().parent.parent / "data" / "icons"
out.mkdir(parents=True, exist_ok=True)
for name, colour in (("dark", (255, 255, 255)), ("light", (0, 0, 0))):
    icon = Image.new("RGBA", (SIZE, SIZE), colour + (0,))
    icon.putalpha(mask)
    icon.save(out / f"streamwizard-{name}.png", optimize=True)
