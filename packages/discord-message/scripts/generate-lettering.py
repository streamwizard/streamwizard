"""The shapes of the letters on a banner, for src/lettering/glyphs.ts.

A banner's words are drawn from these shapes, in the browser and in the bot, so
both draw exactly the same and neither has to load a font. Run it from the
package root with the folder the fonts are in:

    npm install @fontsource/archivo-black @fontsource/bangers ...   (see FONTS)
    python3 scripts/generate-lettering.py path/to/node_modules/@fontsource

Needs fonttools and brotli. Every font has the SIL Open Font License; the
notices are in assets/lettering/OFL.txt.
"""

import json
import sys
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

OUT = Path(__file__).resolve().parent.parent / "src" / "lettering" / "glyphs.ts"
UNITS = 1000

FONTS = {
    "archivo": ("archivo-black", 400),
    "bangers": ("bangers", 400),
    "bebas": ("bebas-neue", 400),
    "orbitron": ("orbitron", 900),
    "pixel": ("press-start-2p", 400),
    "righteous": ("righteous", 400),
    "russo": ("russo-one", 400),
}

# Words on a banner are capitals, so that is all there is: with the accents of
# European languages, digits and what people put between words.
EXTRA = " !\"#$%&'()*+,-./:;<=>?@[]_|~¡¿•–—‘’“”…€£™©®°·"
CAPITALS = "".join(c for c in map(chr, range(0x41, 0x180)) if c.isupper() and len(c.lower()) == 1)
WANTED = sorted(set("0123456789" + EXTRA + CAPITALS + "ẞ"))


def shapes(folder, weight):
    glyphs, capitals = {}, None
    for subset in ("latin", "latin-ext"):
        file = folder / "files" / f"{folder.name}-{subset}-{weight}-normal.woff2"
        if not file.exists():
            continue
        font = TTFont(file)
        scale = UNITS / font["head"].unitsPerEm
        names, table = font.getBestCmap(), font.getGlyphSet()
        for char in WANTED:
            name = names.get(ord(char))
            if name is None or char in glyphs:
                continue
            pen = SVGPathPen(table, ntos=lambda n: str(round(n)))
            # A font counts upwards and an SVG counts down.
            table[name].draw(TransformPen(pen, (scale, 0, 0, -scale, 0, 0)))
            glyphs[char] = [round(table[name].width * scale), pen.getCommands()]
        if capitals is None and ord("H") in names:
            bounds = BoundsPen(table)
            table[names[ord("H")]].draw(bounds)
            capitals = [round(-bounds.bounds[3] * scale), round(-bounds.bounds[1] * scale)]
    return {"capitals": capitals, "glyphs": dict(sorted(glyphs.items()))}


def main():
    root = Path(sys.argv[1])
    lines = [
        "// Made by scripts/generate-lettering.py. Don't change it by hand.",
        "// The fonts and their licence: assets/lettering/OFL.txt.",
        "",
        "/** The letters of one font, 1000 units to an em. A letter is [how wide it is, its shape as an SVG path]. */",
        "export interface Letters {",
        "  /** Where the top and the bottom of a capital are, measured down from the line the letters stand on. */",
        "  capitals: [top: number, bottom: number];",
        "  glyphs: Record<string, [advance: number, path: string]>;",
        "}",
        "",
    ]
    fonts = {key: shapes(root / name, weight) for key, (name, weight) in FONTS.items()}
    lines.append("export const LETTERS = {")
    for key, font in fonts.items():
        lines.append(f"  {key}: {json.dumps(font, ensure_ascii=False, separators=(',', ':'))},")
    lines.append("} satisfies Record<string, Letters>;")
    lines.append("")
    lines.append("export type LetteringFont = keyof typeof LETTERS;")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(lines) + "\n")
    for key, font in fonts.items():
        size = len(json.dumps(font))
        print(f"{key}: {len(font['glyphs'])} letters, capitals {font['capitals']}, {size // 1024} KB")


main()
