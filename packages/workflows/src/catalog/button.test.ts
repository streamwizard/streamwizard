import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BUTTON_COLORS, BUTTON_ICONS, buttonPressed, searchButtonIcons } from "./button";

const APP = join(import.meta.dir, "../../../../mobile/android/app/src/main");

describe("a phone button", () => {
  test("works without any settings, and says its name in the workflow", () => {
    const config = buttonPressed.config.parse({});
    expect(config).toEqual({ name: "", look: { icon: "zap", color: "purple" } });
    expect(buttonPressed.whenText?.({ ...config, name: "Hype" })).toBe('I press "Hype"');
  });

  test("a picture is found by its name, another word for it, or its group", () => {
    const found = (query: string) => searchButtonIcons(query).flatMap((group) => group.icons.map((item) => item.value));
    expect(found("coffee")).toEqual(["coffee"]);
    expect(found("BRB")).toContain("pause");
    expect(found("animals")).toContain("cat");
    expect(found("qqq")).toEqual([]);
    expect(found(" ")).toHaveLength(BUTTON_ICONS.length);
    expect(new Set(BUTTON_ICONS.map((item) => item.value)).size).toBe(BUTTON_ICONS.length);
  });

  test("the phone app has every picture and the same colors", () => {
    const source = (file: string) => readFileSync(join(APP, "java/com/streamwizard/irl/ui/screens/live", file), "utf8");
    const icons = source("DeckIcons.kt");
    const colors = source("WorkflowTiles.kt");
    for (const { value } of BUTTON_ICONS) {
      const drawable = `ic_deck_${value.replaceAll("-", "_")}`;
      expect(existsSync(join(APP, `res/drawable/${drawable}.xml`))).toBe(true);
      expect(icons).toContain(`"${value}" to R.drawable.${drawable},`);
    }
    for (const { value, hex } of BUTTON_COLORS) expect(colors).toContain(`"${value}" to Color(0xFF${hex.slice(1)}),`);
  });
});
