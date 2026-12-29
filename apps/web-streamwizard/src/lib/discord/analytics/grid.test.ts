import { expect, test } from "bun:test";
import { FULL, ONE_THIRD, SMALL, TWO_THIRDS } from "./grid";

/** How many of the six columns a part takes, on a middle and a wide page. */
const widths = (classes: string) => {
  const at = (size: string) => Number(new RegExp(`${size}:col-span-(\\d)`).exec(classes)?.[1]);
  const middle = at("@3xl");
  return { middle, wide: at("@5xl") || middle };
};

/** The parts fill their rows from the left, like the grid does. True when no row has a hole. */
function isFull(spans: number[]): boolean {
  let used = 0;
  for (const span of spans) {
    if (used + span > 6) return false;
    used = (used + span) % 6;
  }
  return used === 0;
}

test("no row has a hole, with and without what stands out", () => {
  for (const top of [[FULL], [TWO_THIRDS, ONE_THIRD]]) {
    const parts = [...top, SMALL, SMALL, SMALL, SMALL, TWO_THIRDS, FULL].map(widths);
    expect([isFull(parts.map(({ middle }) => middle)), isFull(parts.map(({ wide }) => wide))]).toEqual([true, true]);
  }
});
