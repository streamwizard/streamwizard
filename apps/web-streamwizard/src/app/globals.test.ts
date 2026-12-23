import { describe, expect, test } from "bun:test";
import { relativeLuminance } from "@/components/overlays/editor/canvas/canvas-background";

const css = await Bun.file(new URL("./globals.css", import.meta.url)).text();
const light = css.match(/\n:root \{([\s\S]*?)\n\}/)![1]!;
const token = (name: string) => luminance(light.match(new RegExp(`--${name}: ([^;]+);`))![1]!);

/** WCAG relative luminance of a `#rrggbb` or `oklch(l c h)` value. */
function luminance(value: string): number {
  if (value.startsWith("#")) return relativeLuminance(value);
  const [l, c, h] = value.match(/[\d.]+/g)!.map(Number) as [number, number, number];
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const red = 4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S;
  const green = -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S;
  const blue = -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(one: number, other: number): number {
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);
}

describe("the main colour in light mode", () => {
  test("text on it is readable", () => {
    expect(contrast(token("primary-foreground"), token("primary"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("sidebar-primary-foreground"), token("sidebar-primary"))).toBeGreaterThanOrEqual(4.5);
  });

  test.each(["background", "card", "muted", "accent", "sidebar-accent"])("is readable as text on --%s", (surface) => {
    expect(contrast(token("primary"), token(surface))).toBeGreaterThanOrEqual(4.5);
  });

  test("a switch shows up on and off", () => {
    const off = luminance(css.match(/\[data-slot="switch"\]\[data-state="unchecked"\] \{\s*background-color: ([^;]+);/)![1]!);
    for (const track of [token("primary"), off]) {
      expect(contrast(track, token("card"))).toBeGreaterThanOrEqual(3);
      expect(contrast(track, token("background"))).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(token("primary"), off)).toBeGreaterThanOrEqual(3);
  });
});
