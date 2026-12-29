import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { valuePillClass } from "@/components/shared/fields/value-pill";
import { StepTile } from "@/components/shared/workflows/step-tile";

type Theme = ":root" | ".dark";

const css = await Bun.file(new URL("../../app/globals.css", import.meta.url)).text();

const toLight = (level: number) => (level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4);
const toLevel = (light: number) => (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055);

/** A token in globals.css as a grey from 0 to 1: these tokens have next to no color, so how light they are is enough. */
function grey(theme: Theme, name = ""): number {
  const block = css.slice(css.indexOf(`\n${theme} {`)).split("}")[0] ?? "";
  const [, hex, oklch] = new RegExp(`--${name}: (?:#(\\w{6})|oklch\\(([\\d.]+))`).exec(block) ?? [];
  if (hex) return hex.match(/../g)!.reduce((sum, part) => sum + Number.parseInt(part, 16) / 255 / 3, 0);
  return toLevel(Number(oklch) ** 3);
}

/** WCAG contrast of `text-x` on `bg-y/nn`, laid over a card. */
function contrast(theme: Theme, classes: string): number {
  const [, background, percent] = /bg-(\w+)\/(\d+)/.exec(classes) ?? [];
  const [, text] = /text-(\w+)/.exec(classes) ?? [];
  const share = Number(percent) / 100;
  const behind = toLight(grey(theme, background) * share + grey(theme, "card") * (1 - share)) + 0.05;
  const ink = toLight(grey(theme, text)) + 0.05;
  return Math.max(behind, ink) / Math.min(behind, ink);
}

test.each<Theme>([":root", ".dark"])("a value's pill and a workflow's icon can be read on a card in %s", (theme) => {
  expect(contrast(theme, valuePillClass(true))).toBeGreaterThan(4.5);
  expect(contrast(theme, renderToStaticMarkup(<StepTile name="star" />))).toBeGreaterThan(4.5);
});
