import { describe, expect, test } from "bun:test";
import { bannerElementSchema } from "../schema";
import { getTheme } from "../themes";
import { drawBanner, drawLook, type BannerPicture } from "./draw";
import { BANNER_EFFECTS, SHADOW_SIDES, styleLettering, type BannerStyle, type Lettering } from "./style";

const PLAIN: Lettering = { font: "archivo", layers: [{ color: "#ffffff" }] };
const PICTURE = "data:image/png;base64,AA";
const draw = (style: BannerStyle, more: Partial<BannerPicture> = {}) => drawBanner({ text: "Hi", subtitle: "There", lettering: styleLettering(PLAIN, style), ...more });

describe("what can be picked for a banner", () => {
  test("nothing picked leaves a theme as it is", () => {
    const { lettering } = getTheme("classic");
    expect(drawBanner({ text: "Hi", lettering: styleLettering(lettering) })).toBe(drawBanner({ text: "Hi", lettering }));
  });

  test("the smaller line, the effect and the second color each have a color of their own", () => {
    const svg = draw({ color: 0x111111, colorEnd: 0x222222, subtitleColor: 0x333333, effect: "hard", effectColor: 0x444444 });
    for (const color of ["#111111", "#222222", "#333333", "#444444"]) expect(svg).toContain(color);
    // The smaller line is one color, also when the big one has two.
    expect(svg.match(/<linearGradient/g)).toHaveLength(1);
  });

  test("another look takes the second color off", () => {
    const gold = styleLettering(PLAIN, { color: 0xffffff, colorEnd: 0x222222 });
    expect(drawLook("Clean", styleLettering(gold, { color: 0xffffff }))).not.toContain("#222222");
  });

  test("an effect gets stronger, and a shadow falls to the side that was picked", () => {
    const shift = (style: BannerStyle) => styleLettering(PLAIN, style).layers[0]?.shift ?? [0, 0];
    for (const effect of ["shadow", "hard", "depth"] as const) {
      const [left, down, right] = SHADOW_SIDES.map((shadowSide) => shift({ effect, shadowSide })[0]);
      expect([effect, left! < 0, down === 0, right! > 0]).toEqual([effect, true, true, true]);
      expect(shift({ effect, strength: 200 })[1]).toBeCloseTo(shift({ effect })[1] * 2);
    }
    expect(BANNER_EFFECTS.map((effect) => draw({ effect })).every((svg, i, all) => all.indexOf(svg) === i)).toBe(true);
  });

  test("the line around a picture and what is behind it have their own colors, also without the picture itself", () => {
    const svg = draw({}, { portrait: true, frame: { color: 0x111111, effect: "glow", effectColor: 0x222222 } });
    expect(svg).toContain("#111111");
    expect(svg).toContain("#222222");
    expect(svg).not.toContain("<image");
    expect(draw({}, { portrait: true, frame: { line: false } })).not.toContain("<rect");
  });

  test("a background can have a border and any color over it, under the words", () => {
    const svg = draw({}, { picture: PICTURE, backdrop: { colors: [1, 2], flow: "round", dim: 40, dimColor: 0x111111, border: { color: 0x222222, width: "thin" } } });
    expect(svg).toContain("<radialGradient");
    expect(svg).toContain('fill="#111111" opacity="0.4"');
    expect(svg.indexOf('stroke="#222222"')).toBeLessThan(svg.indexOf("<path"));
  });

  test("what is saved keeps every option, and refuses what isn't one", () => {
    const banner = {
      id: "b",
      type: "banner" as const,
      text: "Hi",
      image: null,
      style: { colorEnd: 1, subtitleColor: 2, effect: "depth" as const, effectColor: 3, strength: 150, shadowSide: "left" as const, subtitleSize: 120, spacing: 20 },
      frame: { lineWidth: "thick" as const, color: 1, effect: "glow" as const, effectColor: 2 },
      backdrop: { flow: "down" as const, dimColor: 1, border: { color: 2, width: "thin" as const } },
    };
    expect(bannerElementSchema.parse(banner)).toEqual(banner);
    for (const style of [{ strength: 500 }, { effectColor: 0x1000000 }, { effectColor: "red" }, { shadowSide: "up" }]) {
      expect(bannerElementSchema.safeParse({ ...banner, style }).success).toBe(false);
    }
  });
});
