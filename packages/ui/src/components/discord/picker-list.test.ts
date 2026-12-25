import { describe, expect, test } from "bun:test";
import { groupOptions, orderForSearch, withMissing } from "./picker-list";

const rules = { value: "1", label: "#rules", group: "Info" };
const chat = { value: "2", label: "#chat", group: "Community" };
const news = { value: "3", label: "#news", group: "Info" };

describe("a saved id that isn't in the list", () => {
  test("is added in the caller's words, or with its id", () => {
    expect(withMissing([rules], ["1", "9"], "Deleted channel")).toEqual([rules, { value: "9", label: "Deleted channel", group: "Missing" }]);
    expect(withMissing([rules], ["9"])[1]?.label).toBe("Unknown (9)");
  });

  test("makes no group when the list has none", () => {
    expect(withMissing([{ value: "1", label: "Mod" }], ["9"])[1]?.group).toBeUndefined();
  });

  test("nothing missing leaves the list as it is", () => {
    const options = [rules, chat];
    expect(withMissing(options, ["2"])).toBe(options);
    expect(withMissing(options, [])).toBe(options);
  });
});

test("groups keep the order they first appear in, and a list without groups stays flat", () => {
  expect(groupOptions([rules, chat, news])).toEqual([
    { value: "Info", items: [rules, news] },
    { value: "Community", items: [chat] },
  ]);
  const flat = [{ value: "1", label: "Mod" }];
  expect(groupOptions(flat)).toBe(flat);
});

describe("while somebody types", () => {
  const labels = (query: string, ...options: { label: string; disabledReason?: string }[]) =>
    orderForSearch(options.map((option) => ({ value: option.label, ...option })), query).map(({ label }) => label);
  const old = { label: "#clips-old" };
  const clips = { label: "#Clips" };
  const greyed = { label: "Clips boss", disabledReason: "Above the bot's own role" };

  test("the one with exactly that name comes first, in any case and with or without the #", () => {
    expect(labels("clips", old, clips)).toEqual(["#Clips", "#clips-old"]);
    expect(labels(" #CLIPS ", old, clips)).toEqual(["#Clips", "#clips-old"]);
    expect(labels("clips boss", clips, greyed)).toEqual(["Clips boss", "#Clips"]);
  });

  test("what can't be picked comes after what can, and the rest keeps its order", () => {
    expect(labels("cl", greyed, old, clips)).toEqual(["#clips-old", "#Clips", "Clips boss"]);
    expect(labels("  ", greyed, old)).toEqual(["Clips boss", "#clips-old"]);
  });
});
