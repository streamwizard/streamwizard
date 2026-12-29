"""The banner pictures that don't move. generate-themes.py runs them all.

Painted from noise, light and simple shapes, so nothing here needs a licence.
Everything is drawn at twice the size and scaled down, which keeps edges smooth.
The middle stays calm: that is where the words go.
"""

import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[3]
OUT = Path(__file__).resolve().parent.parent / "assets" / "themes"
SCALE = 2
W, H = 1090 * SCALE, 254 * SCALE  # 2x the recommended 545x127, before it is scaled down
X, Y = np.meshgrid(np.linspace(0, 1, W), np.linspace(0, 1, H))
#: Distances are measured in banner heights, so that circles are round.
WIDE = W / H


def rgb(value):
    value = value.lstrip("#")
    return np.array([int(value[i : i + 2], 16) / 255 for i in (0, 2, 4)])


def ramp(t, *stops):
    """Colours along `t` (0 to 1), evenly spread."""
    colors = np.array([rgb(s) for s in stops])
    at = np.linspace(0, 1, len(stops))
    return np.stack([np.interp(t, at, colors[:, i]) for i in range(3)], axis=-1)


def mix(img, color, mask):
    color = rgb(color) if isinstance(color, str) else color
    return img + (color - img) * np.clip(mask, 0, 1)[..., None]


def add(img, color, light):
    return img + rgb(color) * light[..., None]


def distance(cx, cy, stretch=1.0):
    return np.hypot((X - cx) * WIDE / stretch, Y - cy)


def light(cx, cy, radius, stretch=1.0):
    return np.exp(-((distance(cx, cy, stretch) / radius) ** 2))


def disc(cx, cy, radius, edge=0.006):
    return np.clip((radius - distance(cx, cy)) / edge + 0.5, 0, 1)


def noise(seed, cells, octaves=5, stretch=1.0):
    """Soft clouds, 0 to 1. `cells` is how many lumps fit in the height."""
    rng = np.random.default_rng(seed)
    total, weight = np.zeros((H, W)), 0.0
    for octave in range(octaves):
        rows = max(2, round(cells * 2**octave))
        grid = rng.random((rows + 1, max(2, round(rows * WIDE / stretch)) + 1)).astype(np.float32)
        layer = np.asarray(Image.fromarray(grid).resize((W, H), Image.Resampling.BICUBIC))
        total += layer * 0.5**octave
        weight += 0.5**octave
    total /= weight
    return np.clip((total - total.min()) / (total.max() - total.min()), 0, 1)


def ridge(seed, base, height, bumps, roughness=0.5):
    """Where the ground starts, for every column."""
    rng = np.random.default_rng(seed)
    x, line = np.linspace(0, 1, W), np.zeros(W)
    for octave in range(6):
        points = max(3, bumps * 2**octave)
        line += np.interp(x, np.linspace(0, 1, points), rng.random(points) - 0.5) * roughness**octave
    return base - height * line


def below(line, edge=0.006):
    return np.clip((Y - line[None, :]) / edge + 0.5, 0, 1)


def stars(img, seed, count, strongest=1.0, until=1.0):
    rng = np.random.default_rng(seed)
    layer = Image.new("L", (W, H), 0)
    draw = ImageDraw.Draw(layer)
    for _ in range(count):
        x, y, size = rng.random() * W, rng.random() * H * until, rng.choice([1, 1, 1, 2, 2, 3])
        draw.ellipse([x, y, x + size * 1.6, y + size * 1.6], fill=int(60 + 195 * rng.random() ** 2))
    sky = np.asarray(layer, dtype=np.float32) / 255
    halo = np.asarray(layer.filter(ImageFilter.GaussianBlur(5)), dtype=np.float32) / 255
    return img + (sky + halo * 1.5)[..., None] * strongest


def painted(img, draw_on, blur=0.0):
    """Shapes drawn with Pillow, laid over the picture."""
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw_on(ImageDraw.Draw(layer))
    if blur:
        # Pillow blurs the colour and the edge together this way, or a dark rim appears.
        layer = layer.convert("RGBa").filter(ImageFilter.GaussianBlur(blur)).convert("RGBA")
    shapes = np.asarray(layer, dtype=np.float32) / 255
    alpha = shapes[..., 3:]
    return img * (1 - alpha) + shapes[..., :3] * alpha


def save(name, img, grain=0.012, dark_edges=0.25):
    img = img * (1 - dark_edges * np.clip(np.hypot((X - 0.5) * 1.5, (Y - 0.5) * 0.9) - 0.25, 0, 1))[..., None]
    img = img + (np.random.default_rng(1).random((H, W, 1)) - 0.5) * grain * 2
    picture = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8))
    picture.resize((W // SCALE, H // SCALE), Image.Resampling.LANCZOS).save(OUT / f"{name}.jpg", quality=88, optimize=True, progressive=True)


# --- classic ----------------------------------------------------------------


def ribbons(name, phase, sky, colors, shine):
    """Wide waves on top of each other, each with light along its edge."""
    img = ramp(X * 0.55 + Y * 0.45, *sky)
    x = np.linspace(0, 1, W)
    for i, color in enumerate(colors):
        turn = phase + i * 0.9
        line = 0.14 + i * 0.17 + 0.2 * np.sin(x * (3.1 + i * 0.5) + turn) + 0.07 * np.sin(x * 8.3 - turn * 1.7)
        depth = Y - line[None, :]
        shadow = np.exp(-np.clip(-depth, 0, 1) / 0.07) * (depth < 0)
        img = mix(img, sky[0], shadow * 0.45)
        fade = np.exp(-np.clip(depth, 0, 1) / 0.45)
        img = mix(img, color, below(line) * (0.25 + 0.6 * fade))
        img = add(img, shine, np.exp(-((depth / 0.012) ** 2)) * 0.22 * (0.4 + 0.6 * np.sin(x * math.pi + i)[None, :] ** 2))
    save(name, img)


def classic():
    ribbons("classic", 0.4, ("#1d0b45", "#3b1580", "#6a2fd0"), ("#5b21b6", "#7c3aed", "#9146ff", "#a970ff", "#6d28d9"), "#f0dcff")


def classic_blurple():
    ribbons("classic-blurple", 2.6, ("#161b5c", "#2a34a0", "#4752d9"), ("#3640b8", "#4955dc", "#5865f2", "#7a86f8", "#3f4ac9"), "#dfe5ff")


def classic_midnight():
    img = ramp(Y, "#04050d", "#0a0d24", "#141233")
    bands = noise(8, 1.4, 4, 3.0)
    for shift, color in ((0.0, "#7c3aed"), (0.16, "#2dd4bf"), (-0.13, "#4f46e5")):
        curtain = np.exp(-(((Y - 0.5 - shift - (bands - 0.5) * 0.9) / 0.13) ** 2))
        img = add(img, color, curtain * (0.35 + 0.4 * noise(20 + round(shift * 100), 5, 2, 0.35)))
    save("classic-midnight", stars(img, 5, 260, 0.7))


def streamwizard():
    """The brand (docs/branding.md): near-black, the three glows, and the logo with nothing close to it."""
    img = np.broadcast_to(rgb("#0a0a0a"), (H, W, 3)).copy()
    drift = 0.55 + 0.9 * noise(44, 1.3, 4, 2.4)
    # Flat behind the logo.
    clear = np.clip((X - 0.17) / 0.45, 0, 1)
    clear = clear**2 * (3 - 2 * clear)
    glows = ((0.5, 1.15, 0.75, "#9e7aff", 0.75), (0.78, -0.2, 0.65, "#fe8bbb", 0.4), (1.02, 1.1, 0.6, "#ffbd7a", 0.42))
    for cx, cy, radius, color, strength in glows:
        img = add(img, color, light(cx, cy, radius, 1.7) * strength * drift * clear)
    img = img + (stars(np.zeros((H, W, 3)), 12, 230, 0.55)) * clear[..., None]

    logo = Image.open(ROOT / "apps/web-streamwizard/public/logo.png").getchannel("A")
    logo = logo.crop(logo.getbbox())
    tall = round(H * 0.65)
    logo = logo.resize((round(logo.width * tall / logo.height), tall), Image.Resampling.LANCZOS)
    mask = Image.new("L", (W, H), 0)
    mask.paste(logo, (round(W * 0.05), (H - tall) // 2))
    img = mix(img, "#ffffff", np.asarray(mask, dtype=np.float32) / 255)
    save("streamwizard", img, grain=0.006, dark_edges=0)


# --- anime ------------------------------------------------------------------


def anime_sakura():
    rng = np.random.default_rng(11)
    img = ramp(Y + (noise(2, 2, 4, 2) - 0.5) * 0.35, "#ff9fc6", "#ffc4da", "#ffe9ee")
    img = add(img, "#fff4d6", 0.35 * light(0.5, 0.2, 0.7, 2))

    def branch(draw, x, y, angle, length, width):
        if width < 1.5:
            return
        for _ in range(6):
            angle += rng.uniform(-0.22, 0.22)
            nx, ny = x + math.cos(angle) * length / 6, y + math.sin(angle) * length / 6
            draw.line([x, y, nx, ny], fill=(92, 45, 66, 255), width=max(1, round(width)))
            x, y, width = nx, ny, width * 0.93
            if rng.random() < 0.55:
                branch(draw, x, y, angle + rng.choice([-1, 1]) * rng.uniform(0.4, 0.9), length * 0.55, width * 0.6)
            tips.append((x, y))

    tips = []

    def both(draw):
        branch(draw, -20, H * 0.1, 0.25, W * 0.34, 15)
        branch(draw, W + 20, H * 0.98, math.pi + 0.12, W * 0.32, 15)

    img = painted(img, both)

    def petals(count, spread, sizes, near):
        def draw_on(draw):
            for _ in range(count):
                tx, ty = tips[rng.integers(len(tips))] if near else (rng.random() * W, rng.random() * H)
                x, y, r = tx + rng.normal(0, spread), ty + rng.normal(0, spread), rng.uniform(*sizes)
                pink = rng.choice([(255, 183, 213), (255, 148, 190), (255, 224, 236), (255, 120, 170)])
                draw.ellipse([x - r, y - r * 0.75, x + r, y + r * 0.75], fill=(*map(int, pink), int(rng.uniform(150, 245))))
        return draw_on

    img = painted(img, petals(900, 26, (5, 13), True))
    img = painted(img, petals(90, 0, (5, 11), False), 1.2)
    img = painted(img, petals(9, 0, (26, 50), False), 14)
    save("anime-sakura", img, dark_edges=0.1)


def anime_sunset():
    img = ramp(Y * 1.25, "#2a1250", "#8a2f86", "#f0627a", "#ffb26b", "#ffe3a0")
    clouds = noise(6, 2.2, 5, 4.5)
    img = mix(img, "#ff9a8b", np.clip(clouds - 0.55, 0, 1) * 2.4 * (1 - Y))
    img = mix(img, "#4a1f6b", np.clip(noise(16, 3, 5, 6) - 0.6, 0, 1) * 2)
    img = add(img, "#ffd08a", 0.55 * light(0.5, 0.72, 0.6, 1.6))
    img = mix(img, "#fff3c9", disc(0.5, 0.66, 0.24))
    sea = np.clip((Y - 0.74) / 0.004, 0, 1)
    glitter = noise(26, 26, 2, 9) * np.exp(-(((X - 0.5) * 4.2) ** 2))
    img = mix(img, ramp((Y - 0.74) * 4, "#c14c7f", "#3b1757"), sea)
    img = add(img, "#ffcf8f", sea * np.clip(glitter - 0.35, 0, 1) * 1.7)
    for seed, base, color in ((3, 0.72, "#6b2a72"), (9, 0.77, "#2a1145")):
        sides = np.abs(np.linspace(-1, 1, W)) ** 1.5
        img = mix(img, color, below(ridge(seed, base, 0.16, 7) + 0.2 - 0.34 * sides) * (Y < 0.8))
    save("anime-sunset", img)


def anime_clouds():
    img = ramp(Y, "#2f7fe0", "#69b4f5", "#c9ebff")
    img = add(img, "#ffffff", 0.2 * light(0.75, 0.1, 0.6, 1.5))
    rng = np.random.default_rng(5)
    for row, (base, shade, top) in enumerate(((0.72, "#a9d2f7", "#e6f5ff"), (0.88, "#8fc0ef", "#ffffff"), (1.05, "#b8dbf8", "#ffffff"))):
        puff, high = np.zeros((H, W)), np.zeros((H, W))
        for _ in range(46):
            x = rng.random()
            r = rng.uniform(0.09, 0.24) * (0.55 + 1.1 * abs(x - 0.5) * 2)
            y = base - r * 0.35 + rng.uniform(-0.04, 0.05)
            puff = np.maximum(puff, disc(x, y, r, 0.01))
            high = np.maximum(high, np.clip(1 - distance(x - r * 0.08, y - r * 0.4) / (r * 1.25), 0, 1) * disc(x, y, r, 0.01))
        img = mix(img, shade, np.maximum(puff, Y > base + 0.03))
        img = mix(img, top, np.clip(high * 1.9, 0, 1) * np.maximum(puff, 0))
    save("anime-clouds", img, dark_edges=0.08)


# --- gaming -----------------------------------------------------------------


def grid_floor(img, horizon, color, strength=0.9):
    depth = np.clip(Y - horizon, 1e-4, None)
    across = np.abs(((X - 0.5) * WIDE / depth * 0.35 + 0.5) % 1 - 0.5) * depth / 0.35
    along = np.abs((0.28 / depth + 0.5) % 1 - 0.5) * depth**2 / 0.28
    lines = np.exp(-((across / 0.006) ** 2)) + np.exp(-((along / 0.005) ** 2))
    glow = np.exp(-((across / 0.03) ** 2)) + np.exp(-((along / 0.02) ** 2))
    fade = np.clip(depth * 7, 0, 1) * (Y > horizon)
    return add(img, color, (np.clip(lines, 0, 1) + 0.3 * np.clip(glow, 0, 1)) * fade * strength)


def gaming_arcade():
    horizon = 0.66
    img = ramp(Y / horizon, "#0a0220", "#2a0a55", "#8a1a80", "#ff3d8f")
    img = stars(img, 3, 200, 0.8, 0.45)
    sun = disc(0.5, 0.5, 0.42)
    stripes = ((Y * 15) % 1 > np.clip((Y - 0.32) * 1.5, 0, 0.75)) | (Y < 0.34)
    img = add(img, "#ff2e97", 0.45 * light(0.5, 0.55, 0.65, 1.5))
    img = mix(img, ramp((Y - 0.08) / 0.6, "#ffe066", "#ff8a4c", "#ff2e97"), sun * stripes * 0.85)
    for seed, color in ((14, "#3d0f66"), (22, "#1c0640")):
        sides = np.abs(np.linspace(-1, 1, W))
        img = mix(img, color, below(ridge(seed, horizon, 0.42, 16, 0.55) + 0.24 - 0.36 * sides))
    floor = np.clip((Y - horizon) / 0.003, 0, 1)
    img = mix(img, ramp((Y - horizon) * 3, "#3a0a5e", "#0a0220"), floor)
    save("gaming-arcade", grid_floor(img, horizon, "#22e0ff"))


def gaming_pixels():
    cell = 12 * SCALE
    rows, cols = -(-H // cell), -(-W // cell)
    rng = np.random.default_rng(7)
    sky = [rgb(c) for c in ("#10233f", "#143055", "#1a3f6b", "#22527f", "#2f6b93")]
    grid = np.zeros((rows, cols, 3))
    for y in range(rows):
        for x in range(cols):
            t = y / rows * 4 + (0.5 if (x + y) % 2 else 0)
            grid[y, x] = sky[min(4, int(t))]
            if y < rows * 0.5 and rng.random() < 0.02:
                grid[y, x] = rgb("#e6f7ff")
    ground = np.zeros(cols)
    for color, dark, base, tall, step in (("#1f6b4a", "#185740", 0.62, 7, 5), ("#22a35a", "#178048", 0.78, 5, 4), ("#123d2c", "#0d2f22", 0.93, 3, 3)):
        level = rows * base
        for x in range(cols):
            if x % step == 0:
                level = np.clip(level + rng.integers(-1, 2), rows * base - tall / 2, rows * base + 1)
            ground[x] = level
            top = int(level - (abs(x / cols - 0.5) * tall))
            for y in range(max(0, top), rows):
                grid[y, x] = rgb(color if (x + y) % 3 else dark)
    for cx, cy in ((9, 4), (15, 6), (cols - 14, 5), (cols - 8, 7)):  # coins
        for dx, dy, c in ((0, 0, "#ffd84d"), (1, 0, "#ffb300"), (0, 1, "#ffd84d"), (1, 1, "#d98c00")):
            grid[cy + dy, cx + dx] = rgb(c)
    img = np.kron(grid, np.ones((cell, cell, 1)))[:H, :W]
    save("gaming-pixels", img, grain=0, dark_edges=0.35)


def gaming_ember():
    smoke = noise(31, 1.6, 6, 1.6)
    img = ramp(np.clip(smoke * 0.8 + (Y - 0.5) * 0.7, 0, 1), "#060303", "#1a0704", "#5c1503", "#c43a05")
    img = add(img, "#ff7a1f", 0.5 * light(0.5, 1.15, 0.6, 3) * (0.4 + smoke))
    rng = np.random.default_rng(8)

    def sparks(count, sizes, strong):
        def draw_on(draw):
            for _ in range(count):
                x, y, r = rng.random() * W, (rng.random() ** 0.7) * H, rng.uniform(*sizes)
                lean = rng.uniform(0.5, 3.5)
                color = rng.choice([(255, 170, 60), (255, 110, 30), (255, 220, 150)])
                draw.line([x, y, x + r * lean, y - r * 2.5], fill=(*map(int, color), int(rng.uniform(80, 255) * strong)), width=max(1, round(r)))
        return draw_on

    img = painted(img, sparks(60, (6, 13), 0.6), 7)
    save("gaming-ember", painted(img, sparks(260, (1.5, 4.5), 1.0), 0.8))


# --- lo-fi ------------------------------------------------------------------


def lofi_dusk():
    rng = np.random.default_rng(3)
    img = ramp(Y * 1.1, "#2b2350", "#6a4a86", "#d9808a", "#ffc29a")
    img = mix(img, "#ffd9b8", np.clip(noise(41, 2.4, 5, 5) - 0.55, 0, 1) * 1.6)
    img = mix(img, "#fff0d6", disc(0.79, 0.3, 0.13) * 0.95)
    img = add(img, "#ffd9a8", 0.3 * light(0.79, 0.3, 0.4))
    for color, low, high, lit in (("#8d5f8f", 0.3, 0.52, 0.1), ("#54397a", 0.2, 0.46, 0.22), ("#241a42", 0.08, 0.34, 0.34)):

        def city(draw, color=color, low=low, high=high, lit=lit):
            fill = (*[int(c * 255) for c in rgb(color)], 255)
            x = -10
            while x < W:
                wide = int(rng.uniform(45, 120))
                tall = H * rng.uniform(low, high) * (0.65 + 0.7 * abs(x / W - 0.5) * 2)
                top = H - tall
                draw.rectangle([x, top, x + wide, H], fill=fill)
                if rng.random() < 0.3:
                    draw.line([x + wide / 2, top - 26, x + wide / 2, top], fill=fill, width=3)
                for wy in range(int(top + 14), H, 24):
                    for wx in range(x + 10, x + wide - 14, 20):
                        if rng.random() < lit:
                            draw.rectangle([wx, wy, wx + 8, wy + 11], fill=(255, 214, 140, int(rng.uniform(120, 240))))
                x += wide + int(rng.choice([0, 0, 6]))

        img = painted(img, city)
    save("lofi-dusk", img)


def lofi_hills():
    img = ramp(Y * 1.15, "#8fc7c4", "#cfe6d6", "#fbeecb")
    img = mix(img, "#fffbe6", disc(0.26, 0.34, 0.15, 0.02) * 0.9)
    img = add(img, "#fff3c4", 0.25 * light(0.26, 0.34, 0.5))
    hills = (("#a9d0c6", 0.52, 0.2, 5), ("#7db5ab", 0.62, 0.22, 7), ("#4f8f8a", 0.74, 0.24, 9), ("#2b6266", 0.87, 0.2, 13))
    for i, (color, base, height, bumps) in enumerate(hills):
        line = ridge(50 + i, base, height, bumps, 0.42)
        ground = below(line)
        img = mix(img, color, ground)
        img = mix(img, "#e8f3e6", ground * np.exp(-np.clip(Y - line[None, :], 0, 1) * 1.0) * np.clip((Y - line[None, :]) * 5, 0, 0.55))
    rng = np.random.default_rng(12)

    def trees(draw):
        for side in (0, 1):
            for _ in range(26):
                x = (rng.random() ** 1.4) * W * 0.3
                x = W - x if side else x
                tall, foot = rng.uniform(70, 190), H + 12
                for part in range(5):
                    y, wide = foot - tall + part * tall / 5.5, (part + 1.3) * tall / 17
                    draw.polygon([(x, y - tall / 9), (x - wide, y + tall / 4.5), (x + wide, y + tall / 4.5)], fill=(18, 58, 62, 255))

    save("lofi-hills", painted(img, trees), dark_edges=0.12)


def lofi_paper():
    img = np.broadcast_to(rgb("#f0e2c8"), (H, W, 3)).copy()
    waves = (("#e6bf94", 0.72, 0.28, 3), ("#d79a76", 0.85, 0.3, 3), ("#8fa895", 0.96, 0.26, 4))
    img = mix(img, "#e8a552", disc(0.86, 0.34, 0.24))
    for i, (color, base, height, bumps) in enumerate(waves):
        x = np.linspace(0, 1, W)
        line = base + height * 0.4 * np.sin(x * math.tau * (bumps / 2) + i * 1.9)
        shadow = np.exp(-np.clip(line[None, :] - Y, 0, 1) / 0.035) * (Y < line[None, :])
        img = mix(img, "#7a5a3c", shadow * 0.35)
        img = mix(img, color, below(line))
    fibers = noise(61, 60, 2, 0.5) - 0.5
    save("lofi-paper", img + fibers[..., None] * 0.07, grain=0.03, dark_edges=0.12)


# --- glitch -----------------------------------------------------------------


def glitch_rgb():
    rng = np.random.default_rng(13)
    img = ramp(np.clip(noise(71, 1.3, 3, 2) * 0.8, 0, 1), "#07070d", "#12101f", "#241640")
    bars = Image.new("L", (W, H), 0)
    draw = ImageDraw.Draw(bars)
    for _ in range(80):
        side = rng.choice([-1, 1])
        x = W * (0.5 + side * rng.uniform(0.2, 0.52))
        y, wide, tall = rng.random() * H, rng.exponential(110) + 20, rng.choice([2, 3, 4, 8, 18, 30])
        draw.rectangle([x - wide / 2, y, x + wide / 2, y + tall], fill=int(rng.uniform(50, 255)))
    bars = np.asarray(bars, dtype=np.float32) / 255
    for shift, color in ((-22, "#ff0050"), (22, "#00dcff"), (0, "#8d8d8d")):
        img = add(img, color, np.roll(bars, shift, axis=1) * 0.85)
    tear = np.roll(img, 60, axis=1)
    for _ in range(7):
        y, tall = int(rng.random() * H), int(rng.uniform(6, 26))
        img[y : y + tall] = np.roll(tear[y : y + tall], int(rng.uniform(-120, 120)), axis=0 if tall < 3 else 1)
    img *= (0.9 + 0.1 * np.cos(Y * H / SCALE * math.pi / 2))[..., None]
    save("glitch-rgb", img)


def glitch_scanlines():
    rng = np.random.default_rng(17)
    img = ramp(noise(81, 1.5, 4, 2.5) * 0.7, "#001a12", "#004a34", "#009a68")

    def code(draw):
        for x in range(0, W, 26):
            y, length = rng.uniform(-0.4, 1) * H, rng.uniform(0.25, 0.9) * H
            for step in range(int(length // 22)):
                strong = (step / (length / 22)) ** 2
                if rng.random() < 0.82:
                    wide, tall = rng.choice([6, 10, 14]), rng.choice([4, 8, 12])
                    draw.rectangle([x + 5, y + step * 22, x + 5 + wide, y + step * 22 + tall], fill=(40, 255, 170, int(30 + 200 * strong)))

    glow = painted(np.zeros((H, W, 3)), code, 9)
    calm = 1 - 0.55 * light(0.5, 0.5, 0.7, 1.6)
    img = img + (glow * 2.2 + painted(np.zeros((H, W, 3)), code) * 1.1) * calm[..., None]
    img *= (0.78 + 0.22 * np.cos(Y * H / SCALE * math.tau / 5))[..., None]
    save("glitch-scanlines", img, dark_edges=0.45)


# --- space ------------------------------------------------------------------


def space_nebula():
    img = ramp(X, "#050214", "#0b0526", "#050214")
    dust = noise(92, 2.0, 6, 1.4)
    for seed, color, cx, strength in ((93, "#7b2ff7", 0.3, 1.15), (94, "#f72585", 0.58, 0.85), (95, "#2ab7f0", 0.84, 0.9)):
        gas = noise(seed, 1.5, 6, 1.5) ** 2
        img = add(img, color, gas * light(cx, 0.5, 0.62, 1.7) * strength * (0.35 + dust))
    img *= (1 - 0.75 * np.clip(noise(96, 2.6, 6, 2) - 0.58, 0, 1) * 2.2)[..., None]
    img = stars(img, 21, 620)
    for x, y, size in ((0.13, 0.28, 0.05), (0.91, 0.7, 0.06), (0.7, 0.16, 0.035)):
        rays = np.exp(-(np.abs((X - x) * WIDE) / size)) * np.exp(-((np.abs(Y - y) / 0.004) ** 2))
        rays += np.exp(-(np.abs(Y - y) / size)) * np.exp(-((np.abs((X - x) * WIDE) / 0.004) ** 2))
        img = add(img, "#ffffff", rays + light(x, y, size * 0.35))
    save("space-nebula", img)


def space_planet():
    img = stars(ramp(X * 0.6 + Y * 0.4, "#1d0f35", "#0b0820", "#030310"), 33, 420, 0.8)
    img = add(img, "#c2456f", 0.35 * noise(34, 1.4, 5, 2) ** 2 * light(0.15, 0.4, 0.9, 1.5))
    cx, cy, r = 0.84, 0.62, 0.52
    away = distance(cx, cy)
    img = add(img, "#ff9d5c", 0.6 * np.exp(-np.clip(away - r, 0, 1) / 0.05) * (away > r) * light(cx - 0.1, cy - 0.4, 0.8))
    bands = noise(36, 7, 4, 7) * 0.6 + 0.4 * (0.5 + 0.5 * np.sin((Y + X * 0.35) * 26))
    lit = np.clip(0.95 - np.hypot((X - cx + 0.075) * WIDE, Y - cy + 0.24) / (r * 1.45), 0, 1) ** 0.8
    img = mix(img, ramp(bands, "#7a2f3f", "#d9704d", "#ffc48a") * (0.05 + 1.3 * lit)[..., None], disc(cx, cy, r))
    tilt_y = (Y - cy) + (X - cx) * WIDE * 0.22
    ring = np.hypot((X - cx) * WIDE, tilt_y / 0.16)
    front = (tilt_y > 0) | (away > r)
    lines = 0.5 + 0.5 * np.sin(ring * 120)
    img = mix(img, "#ffdcb5", ((ring > 0.68) & (ring < 0.98) & front) * (0.25 + 0.45 * lines))
    img = mix(img, "#e9dff5", disc(0.115, 0.3, 0.085) * np.clip(1.2 - distance(0.1, 0.22) / 0.13, 0.06, 1))
    save("space-planet", img)


# --- minimal ----------------------------------------------------------------


def minimal_slate():
    img = ramp(X * 0.7 + Y * 0.3, "#1c232c", "#262f3a", "#323d4a")
    for i in range(7):
        ring = np.abs(distance(1.0, 1.0) - (0.35 + i * 0.22))
        img = add(img, "#9146ff", np.exp(-((ring / 0.0045) ** 2)) * (0.55 - i * 0.07))
    save("minimal-slate", img, grain=0.006, dark_edges=0.1)


def minimal_cream():
    img = ramp(X * 0.6 + Y * 0.4, "#fbf7ef", "#f5ecdd", "#ecdfca")
    img = mix(img, "#e4b99a", disc(0.03, 0.95, 0.52) * 0.9)
    img = mix(img, "#2b2622", disc(0.965, 0.08, 0.3) * 0.92)
    img = mix(img, "#c9d1bd", disc(0.9, 0.62, 0.13) * 0.95)
    save("minimal-cream", img, grain=0.006, dark_edges=0.05)


ALL = [
    classic, streamwizard, classic_blurple, classic_midnight, anime_sakura, anime_sunset, anime_clouds, gaming_arcade, gaming_pixels, gaming_ember,
    lofi_dusk, lofi_hills, lofi_paper, glitch_rgb, glitch_scanlines, space_nebula, space_planet, minimal_slate, minimal_cream,
]
