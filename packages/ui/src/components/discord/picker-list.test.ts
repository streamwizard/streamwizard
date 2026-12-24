import { describe, expect, test } from "bun:test";
import { groupOptions, withMissing } from "./picker-list";

const rules = { value: "1", label: "#rules", group: "Info" };
const chat = { value: "2", label: "#chat", group: "Community" };
const news = { value: "3", label: "#news", group: "Info" };

describe("a saved id that isn't in the list", () => {
  test("is added, in the caller's words", () => {
    expect(withMissing([rules], ["9"])).toEqual([rules, { value: "9", label: "Unknown (9)", group: "Missing" }]);
    expect(withMissing([rules], ["1", "9"], "Hidden or deleted")[1]?.label).toBe("Hidden or deleted (9)");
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
