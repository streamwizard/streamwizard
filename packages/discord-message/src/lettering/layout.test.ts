import { describe, expect, test } from "bun:test";
import { bannerSize } from "../limits";
import { bannerElementSchema } from "../schema";
import { drawBanner, portraitSpot } from "./draw";
import { type BannerLayout, fullLayout, LAYOUT_ALIGN, LAYOUT_DIRECTIONS, LAYOUT_JUSTIFY, TEXT_ALIGNS, turnLayout } from "./layout";
import type { Lettering } from "./style";

/** For the tests that draw every combination: that takes over 5 seconds on a slow machine. */
const SLOW_MS = 30_000;

const PLAIN: Lettering = { font: "archivo", layers: [{ color: "#ffffff" }] };

/** Where the letters are: the corners of every path. Close enough, the curves only go a little further. */
function wordsBox(svg: string) {
  const at = { x: [] as number[], y: [] as number[] };
  for (const [, path = ""] of svg.matchAll(/<path d="([^"]*)"/g)) {
    for (const [, command, numbers = ""] of path.matchAll(/([MLHVQC])([^MLHVQCZ]*)/g)) {
      numbers.split(" ").forEach((number, i) => (command === "V" || (command !== "H" && i % 2 === 1) ? at.y : at.x).push(Number(number)));
    }
  }
  return { left: Math.min(...at.x), right: Math.max(...at.x), top: Math.min(...at.y), bottom: Math.max(...at.y) };
}

function look(layout: BannerLayout, { tall = false, text = "Hi", subtitle = undefined as string | undefined, size = 100, alone = false } = {}) {
  const { width, height } = bannerSize(tall);
  const banner = { text, subtitle, tall, layout, lettering: PLAIN, frame: { size } };
  const spot = portraitSpot(banner);
  const left = spot.left * width;
  const top = spot.top * height;
  const wide = spot.size * width;
  return { width, height, words: wordsBox(drawBanner({ ...banner, portrait: !alone || undefined })), picture: { left, top, right: left + wide, bottom: top + wide } };
}

describe("the layout of a banner", () => {
  test("every one of them stays on the banner, with the picture clear of the words on the side it was given", () => {
    for (const tall of [false, true]) {
      for (const direction of LAYOUT_DIRECTIONS) {
        for (const justify of LAYOUT_JUSTIFY) {
          for (const align of LAYOUT_ALIGN) {
            for (const gap of [0, 100, 300]) {
              for (const text of ["Hi", "Welcome to the server of Wumpus"]) {
                const { width, height, words, picture } = look({ direction, justify, align, gap }, { tall, text, subtitle: "Welcome in", size: 120 });
                const clear = {
                  row: picture.right <= words.left + 2,
                  "row-reverse": words.right <= picture.left + 2,
                  column: picture.bottom <= words.top + 1,
                  "column-reverse": words.bottom <= picture.top + 1,
                }[direction];
                const inside = [picture, words].every((box) => box.left > 0 && box.right < width && box.top > 0 && box.bottom < height);
                expect({ tall, direction, justify, align, gap, text, clear, inside }).toEqual({ tall, direction, justify, align, gap, text, clear: true, inside: true });
              }
            }
          }
        }
      }
    }
  }, SLOW_MS);

  test("justify moves both along the direction, and align across it", () => {
    for (const direction of LAYOUT_DIRECTIONS) {
      const [main, cross] = direction.startsWith("column") ? (["top", "left"] as const) : (["left", "top"] as const);
      for (const thing of ["words", "picture"] as const) {
        const [start, center, end] = LAYOUT_ALIGN.map((justify) => look({ direction, justify }, { tall: true })[thing][main]);
        expect([direction, thing, start! < center!, center! < end!]).toEqual([direction, thing, true, true]);
        const [low, half, high] = LAYOUT_ALIGN.map((align) => look({ direction, align }, { tall: true })[thing][cross]);
        expect([direction, thing, low! < half!, half! < high!]).toEqual([direction, thing, true, true]);
      }
    }
  });

  test("space goes between the two or around them, and a gap keeps them apart", () => {
    const between = (layout: BannerLayout) => {
      const { words, picture } = look(layout);
      return words.left - picture.right;
    };
    expect(between({ gap: 0 })).toBeLessThan(between({}));
    expect(between({})).toBeLessThan(between({ gap: 300 }));
    expect(between({})).toBeLessThan(between({ justify: "around" }));
    expect(between({ justify: "around" })).toBeLessThan(between({ justify: "between" }));
    expect(look({ justify: "between" }).picture.left).toBeCloseTo(look({ justify: "start" }).picture.left);
  });

  test("the lines of the words line up on their own", () => {
    const [left, center, right] = TEXT_ALIGNS.map((textAlign) => {
      const svg = drawBanner({ text: "Welcome", subtitle: "Hi", lettering: PLAIN, layout: { textAlign } });
      return wordsBox(svg.slice(svg.lastIndexOf("<path"))).left;
    });
    expect([left! < center!, center! < right!]).toEqual([true, true]);
  });

  test("words alone go everywhere too, and space around nothing is the middle", () => {
    const left = (layout: BannerLayout) => look(layout, { alone: true }).words.left;
    expect(left({ justify: "start" })).toBeLessThan(left({}));
    expect(left({ justify: "end" })).toBeGreaterThan(left({}));
    expect(left({ justify: "between" })).toBe(left({}));
  });

  test("without a layout the picture is left of the words, and above them on a tall banner", () => {
    expect(fullLayout(undefined, { both: true })).toEqual({ direction: "row", justify: "center", align: "center", gap: 100, textAlign: "left" });
    expect(fullLayout(undefined, { both: true, tall: true })).toMatchObject({ direction: "column", textAlign: "center" });
    expect(fullLayout({ direction: "row-reverse" }, { both: true }).textAlign).toBe("right");
    // Kept apart, the lines are at the edge.
    expect(fullLayout({ justify: "between" }, { both: true }).textAlign).toBe("right");
  });

  test("in another direction, left stays left and top stays top", () => {
    expect(turnLayout({ justify: "start", align: "end", gap: 50 }, "row", "column")).toEqual({ justify: "end", align: "start", gap: 50 });
    expect(turnLayout({ justify: "start" }, "row", "row-reverse")).toEqual({ justify: "start" });
    // Being spread out goes along with the direction.
    expect(turnLayout({ justify: "between", align: "end" }, "column", "row")).toEqual({ justify: "between", align: undefined });
  });

  test("a saved layout keeps everything, and refuses what isn't one", () => {
    const banner = { id: "b", type: "banner" as const, text: "Hi", image: null };
    const layout = { direction: "column" as const, justify: "between" as const, align: "end" as const, gap: 0, textAlign: "right" as const };
    expect(bannerElementSchema.parse({ ...banner, layout })).toEqual({ ...banner, layout });
    for (const wrong of [{ direction: "grid" }, { gap: 900 }, { gap: -5 }]) expect(bannerElementSchema.safeParse({ ...banner, layout: wrong }).success).toBe(false);
  });
});
