import { expect, test } from "bun:test";
import { readAnswers } from "./discord-answers-value";

test("half filled in answers can be edited, and there are always enough boxes", () => {
  expect(readAnswers(undefined, 2)).toEqual([{ text: "", emoji: "" }, { text: "", emoji: "" }]);
  expect(readAnswers([{ text: "Yes" }, null, { emoji: "🔥" }], 2)).toEqual([
    { text: "Yes", emoji: "" },
    { text: "", emoji: "" },
    { text: "", emoji: "🔥" },
  ]);
});
