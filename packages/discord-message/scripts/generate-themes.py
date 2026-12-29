"""The banner artwork for the theme catalog in src/themes.ts.

Original, drawn by code, so nothing here needs a licence. The moving ones are
in this file, the still ones in still_themes.py. Run from the package root:
python3 scripts/generate-themes.py
Needs Pillow and numpy. Output is deterministic (seeded), so a rerun gives the same files.
"""

import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

import still_themes

OUT = Path(__file__).resolve().parent.parent / "assets" / "themes"
GW, GH = 545, 127  # gifs stay 1x to keep them small
FRAMES = 16


def hex_rgb(value):
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(size, stops, angle=0.0):
    """Linear gradient through `stops` (hex colours) at `angle` degrees."""
    w, h = size
    colors = [hex_rgb(s) for s in stops]
    dx, dy = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    span = abs(w * dx) + abs(h * dy)
    img = Image.new("RGB", size)
    px = img.load()
    for y in range(h):
        for x in range(w):
            t = ((x - w / 2) * dx + (y - h / 2) * dy) / span + 0.5
            t = min(max(t, 0.0), 1.0) * (len(colors) - 1)
            i = min(int(t), len(colors) - 2)
            px[x, y] = lerp(colors[i], colors[i + 1], t - i)
    return img


def glow(img, center, radius, color, strength=0.6):
    layer = Image.new("RGB", img.size, (0, 0, 0))
    draw = ImageDraw.Draw(layer)
    cx, cy = center
    draw.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=hex_rgb(color))
    layer = layer.filter(ImageFilter.GaussianBlur(radius / 2))
    return Image.blend(img, Image.composite(layer, img, layer.convert("L")), strength)


def save_gif(name, frames, duration=90):
    palette_frames = [f.convert("P", palette=Image.ADAPTIVE, colors=64) for f in frames]
    palette_frames[0].save(
        OUT / f"{name}.gif", save_all=True, append_images=palette_frames[1:], duration=duration, loop=0, optimize=True
    )


# --- animated themes --------------------------------------------------------


def anime_speedlines():
    rng = random.Random(17)
    lines = [(rng.uniform(0, math.tau), rng.uniform(0.06, 0.28), rng.uniform(0, 1)) for _ in range(120)]
    base = gradient((GW, GH), ["#fff1a8", "#ff8a3d", "#ff3d6e"], 0)
    frames = []
    for f in range(FRAMES):
        img = base.copy()
        draw = ImageDraw.Draw(img, "RGBA")
        for angle, start, phase in lines:
            t = (phase + f / FRAMES) % 1
            inner, outer = GW * (start + t * 0.12), GW * 1.2
            cx, cy = GW / 2, GH / 2
            draw.line(
                [cx + math.cos(angle) * inner, cy + math.sin(angle) * inner * 0.5, cx + math.cos(angle) * outer, cy + math.sin(angle) * outer * 0.5],
                fill=(255, 255, 255, 170), width=2,
            )
        frames.append(img)
    save_gif("anime-speedlines", frames, 60)


def gaming_neon_grid():
    base = gradient((GW, GH), ["#0b0221", "#2d0b59", "#ff2e97"], 90)
    horizon = GH * 0.5
    frames = []
    for f in range(FRAMES):
        img = base.copy()
        draw = ImageDraw.Draw(img, "RGBA")
        for i in range(12):
            t = ((i + f / FRAMES) / 12) ** 2
            y = horizon + (GH - horizon) * t
            draw.line([0, y, GW, y], fill=(0, 240, 255, 160), width=1)
        for i in range(-14, 15):
            draw.line([GW / 2 + i * 11, horizon, GW / 2 + i * 75, GH], fill=(0, 240, 255, 130), width=1)
        frames.append(img)
    save_gif("gaming-neon-grid", frames, 70)


def lofi_rain():
    rng = random.Random(9)
    drops = [(rng.randint(0, GW), rng.randint(0, GH), rng.randint(8, 18)) for _ in range(80)]
    base = gradient((GW, GH), ["#1d2438", "#3b4a6b", "#6b7fa3"], 90)
    base = glow(base, (GW * 0.8, GH * 0.4), 70, "#ffd68a", 0.4)
    step = GH / FRAMES  # one full loop moves a drop exactly the banner height
    frames = []
    for f in range(FRAMES):
        img = base.copy()
        draw = ImageDraw.Draw(img, "RGBA")
        for x, y, length in drops:
            yy = (y + f * step) % GH
            draw.line([x, yy, x - 3, yy + length], fill=(220, 235, 255, 120), width=1)
        frames.append(img)
    save_gif("lofi-rain", frames, 70)


def glitch_signal():
    rng = random.Random(29)
    base = gradient((GW, GH), ["#0a0a12", "#1b1030", "#0a0a12"], 0)
    draw = ImageDraw.Draw(base, "RGBA")
    for y in range(0, GH, 4):
        draw.rectangle([0, y, GW, y + 1], fill=(255, 255, 255, 14))
    frames = []
    for _ in range(FRAMES):
        img = base.copy()
        for _ in range(rng.randint(2, 5)):  # tear a few horizontal slices sideways
            y, h, shift = rng.randint(0, GH - 12), rng.randint(3, 12), rng.randint(-40, 40)
            band = img.crop((0, y, GW, y + h))
            img.paste(band, (shift, y))
            tint = Image.new("RGB", (GW, h), rng.choice([(255, 0, 80), (0, 220, 255), (145, 70, 255)]))
            img.paste(Image.blend(band, tint, 0.45), (shift, y))
        frames.append(img)
    save_gif("glitch-signal", frames, 110)


def space_stars():
    rng = random.Random(31)
    stars = [(rng.randint(0, GW), rng.randint(0, GH), rng.uniform(0, 1), rng.choice([1, 1, 2])) for _ in range(140)]
    base = glow(gradient((GW, GH), ["#02030d", "#0b1030", "#1b1145"], 35), (GW * 0.7, GH * 0.5), 110, "#4361ee", 0.4)
    frames = []
    for f in range(FRAMES):
        img = base.copy()
        draw = ImageDraw.Draw(img, "RGBA")
        for x, y, phase, size in stars:
            alpha = int(90 + 165 * (0.5 + 0.5 * math.sin(math.tau * (phase + f / FRAMES))))
            draw.ellipse([x, y, x + size, y + size], fill=(255, 255, 255, alpha))
        frames.append(img)
    save_gif("space-stars", frames, 100)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for make in [*still_themes.ALL, anime_speedlines, gaming_neon_grid, lofi_rain, glitch_signal, space_stars]:
        make()
        print("made", make.__name__)
