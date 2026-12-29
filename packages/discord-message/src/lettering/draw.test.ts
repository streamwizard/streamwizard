import { describe, expect, test } from "bun:test";
import { BANNER_RECOMMENDED_SIZE, TALL_BANNER_SIZE } from "../limits";
import { THEMES } from "../themes";
import { drawBanner, drawSample, missingLetters, isTextCapped, portraitSpot } from "./draw";
import { LAYOUT_ALIGN } from "./layout";
import { BANNER_FONTS, type Lettering } from "./style";
import { LETTERS } from "./glyphs";

/** For the tests that draw every combination: that takes over 5 seconds on a slow machine. */
const SLOW_MS = 30_000;

const PLAIN: Lettering = { font: "archivo", layers: [{ color: "#ffffff" }] };

/** The corners of what is drawn, from every number in the paths. Curves stay inside of their points. */
function box(svg: string) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [, path = ""] of svg.matchAll(/<path d="([^"]*)"/g)) {
    for (const [, command = "", numbers = ""] of path.matchAll(/([MLHVQC])([^MLHVQCZ]*)/g)) {
      (numbers.match(/-?[\d.]+/g) ?? []).map(Number).forEach((n, i) => (command === "V" || (command !== "H" && i % 2 === 1) ? ys : xs).push(n));
    }
  }
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

describe("the words on a banner", () => {
  test("stay inside, in the middle of their room, whatever the font and the length", () => {
    const { width, height } = BANNER_RECOMMENDED_SIZE;
    for (const { id, lettering } of THEMES) {
      for (const text of ["Hi", "Welcome", "Welcome to the server of Wumpus", "W".repeat(60)]) {
        const { left, right, top, bottom } = box(drawBanner({ text, lettering }));
        expect([id, text, left > 0, right < width, top > 0, bottom < height]).toEqual([id, text, true, true, true, true]);
        const from = lettering.from ?? 0.06;
        expect([id, text, left >= width * from - 8]).toEqual([id, text, true]);
        expect(Math.abs((left + right) / 2 - (width * (from + 0.94)) / 2)).toBeLessThan(8);
      }
    }
  });

  test("a round picture goes in front of the words, and together they are in the middle", () => {
    const { width, height } = BANNER_RECOMMENDED_SIZE;
    for (const { id, lettering } of THEMES) {
      const from = lettering.from ?? 0.06;
      for (const text of ["Hi", "Welcome Wumpus", "Welcome to the server of Wumpus", "W".repeat(60)]) {
        const spot = portraitSpot({ text, lettering });
        const words = box(drawBanner({ text, lettering, portrait: true }));
        const start = spot.left * width;
        expect([id, text, start >= width * from - 1, words.left > start + spot.size * width, words.right < width]).toEqual([id, text, true, true, true]);
        expect(Math.abs((start + words.right) / 2 - (width * (from + 0.94)) / 2)).toBeLessThan(8);
        expect(spot.top * height * 2 + spot.size * width).toBeCloseTo(height);
      }
      const alone = portraitSpot({ text: "", lettering });
      expect(alone.left + alone.size / 2).toBeCloseTo((from + 0.94) / 2);
    }
  });

  test("the round picture is only in the SVG when it is given, and never changes a banner without one", () => {
    const words = { text: "Hi", lettering: PLAIN };
    expect(drawBanner({ ...words, portrait: "data:image/png;base64,AA" })).toContain('href="data:image/png;base64,AA"');
    expect(drawBanner({ ...words, portrait: true })).not.toContain("<image");
    expect(drawBanner({ ...words, portrait: undefined })).toBe(drawBanner(words));
  });

  test("every font can be picked, and shows itself", () => {
    expect([...BANNER_FONTS].sort()).toEqual((Object.keys(LETTERS) as (typeof BANNER_FONTS)[number][]).sort());
    for (const font of BANNER_FONTS) {
      const { path, viewBox } = drawSample("Comic", font);
      const [, , width = 0, height = 0] = viewBox.split(" ").map(Number);
      expect([font, path.length > 50, width > height]).toEqual([font, true, true]);
    }
  });

  test("everything stays inside with every size, a second line and a picture on either side", () => {
    const { width, height } = BANNER_RECOMMENDED_SIZE;
    for (const font of BANNER_FONTS) {
      for (const size of [0.5, 1, 1.5]) {
        for (const text of ["Hi", "Welcome Wumpus", "Welcome to the server of Wumpus"]) {
          for (const subtitle of [undefined, "You're our 1,204th member"]) {
            for (const side of [undefined, "left", "right"] as const) {
              const layout = side && ({ direction: side === "left" ? "row" : "row-reverse" } as const);
              const drawn = { text, subtitle, lettering: { ...PLAIN, font, size }, frame: { size: 120 }, layout };
              const { left, right, top, bottom } = box(drawBanner({ ...drawn, portrait: side && true }));
              const spot = portraitSpot(drawn);
              const [from, to] = [spot.left * width, (spot.left + spot.size) * width];
              const clear = !side || (side === "left" ? to < left : right < from);
              expect([font, size, text, subtitle, side, left > 0, right < width, top > 0, bottom < height, clear]).toEqual([font, size, text, subtitle, side, true, true, true, true, true]);
              if (side) expect([from >= 0, to <= width, spot.top >= 0]).toEqual([true, true, true]);
            }
          }
        }
      }
    }
  }, SLOW_MS);

  test("on a tall banner the picture goes above the words, or next to them, and everything stays inside", () => {
    const { width, height } = TALL_BANNER_SIZE;
    for (const font of BANNER_FONTS) {
      for (const size of [0.5, 1, 1.5]) {
        for (const align of LAYOUT_ALIGN) {
          for (const text of ["Hi", "Welcome Wumpus", "Welcome to the server of Wumpus"]) {
            for (const side of [undefined, "left", "right"] as const) {
              const layout = { direction: !side ? "column" : side === "left" ? "row" : "row-reverse", align } as const;
              const drawn = { text, subtitle: "You're our 1,204th member", tall: true, lettering: { ...PLAIN, font, size }, frame: { size: 120 }, layout };
              const words = box(drawBanner({ ...drawn, portrait: true }));
              const spot = portraitSpot(drawn);
              const [from, to] = [spot.left * width, (spot.left + spot.size) * width];
              const [above, below] = [spot.top * height, spot.top * height + spot.size * width];
              const clear = !side ? below < words.top : side === "left" ? to < words.left : words.right < from;
              const inside = [words.left > 0, words.right < width, words.top > 0, words.bottom < height, from >= 0, to <= width, above >= 0, below <= height];
              expect([font, size, align, text, side, clear, ...inside]).toEqual([font, size, align, text, side, true, ...inside.map(() => true)]);
            }
          }
        }
      }
    }
  }, SLOW_MS);

  test("a bigger size makes the words bigger, and a second line is smaller than the first", () => {
    const heightOf = (size: number) => {
      const { top, bottom } = box(drawBanner({ text: "Hi", lettering: { ...PLAIN, size } }));
      return bottom - top;
    };
    expect(heightOf(0.5)).toBeLessThan(heightOf(1));
    expect(heightOf(1)).toBeLessThan(heightOf(1.5));
    const paths = [...drawBanner({ text: "Hi", subtitle: "Hi", lettering: PLAIN }).matchAll(/<path d="[^"]*"/g)].map(([path]) => box(`${path}/>`));
    expect(paths).toHaveLength(2);
    expect(paths[1]!.bottom - paths[1]!.top).toBeLessThan((paths[0]!.bottom - paths[0]!.top) * 0.6);
    expect(paths[1]!.top).toBeGreaterThan(paths[0]!.bottom);
  });

  test("says when bigger doesn't fit", () => {
    const big = { ...PLAIN, size: 1.5 };
    expect(isTextCapped({ text: "Hi", lettering: PLAIN }, false)).toBe(false);
    expect(isTextCapped({ text: "Hi", lettering: big }, false)).toBe(false);
    expect(isTextCapped({ text: "Welcome Wumpus", lettering: big }, true)).toBe(true);
  });

  test("colours and a darker background are under the words", () => {
    const svg = drawBanner({ text: "Hi", lettering: PLAIN, backdrop: { colors: [0x9146ff], dim: 30 }, picture: "data:image/png;base64,AA" });
    expect(svg).toContain('stop-color="#9146ff"');
    expect(svg).toContain('opacity="0.3"');
    expect(svg.indexOf("<image")).toBeLessThan(svg.indexOf("<rect"));
    expect(svg.lastIndexOf("<rect")).toBeLessThan(svg.indexOf("<path"));
    expect(drawBanner({ text: "Hi", lettering: PLAIN, frame: { line: false, shape: "square" }, portrait: "data:image/png;base64,AA" })).not.toContain('fill="#ffffff" rx');
  });

  test("a long line becomes two, a short one doesn't", () => {
    const heightOf = (text: string) => {
      const { top, bottom } = box(drawBanner({ text, lettering: PLAIN }));
      return bottom - top;
    };
    expect(heightOf("Welcome to the server of Wumpus")).toBeGreaterThan(heightOf("Welcome"));
  });

  test("small letters look like capitals", () => {
    expect(drawBanner({ text: "rules", lettering: PLAIN })).toBe(drawBanner({ text: "RULES", lettering: PLAIN }));
  });

  test("an emoji is left out and said so, and an accent is drawn", () => {
    expect(drawBanner({ text: "Rules 🎮", lettering: PLAIN })).toBe(drawBanner({ text: "Rules", lettering: PLAIN }));
    expect(missingLetters("Rules 👨‍👩‍👧 🎮🎮", PLAIN)).toEqual(["👨", "👩", "👧", "🎮"]);
    expect(missingLetters("Café Ünïted, straße!", PLAIN)).toEqual([]);
  });

  test("text can't put anything in the SVG, and only an emoji leaves the picture", () => {
    const svg = drawBanner({ text: `"/><script>`, lettering: PLAIN });
    expect(svg).not.toContain("script");
    expect(drawBanner({ text: "🎮", lettering: PLAIN, picture: "data:image/png;base64,AA" })).toMatch(/<image[^>]+\/><\/svg>$/);
  });
});
