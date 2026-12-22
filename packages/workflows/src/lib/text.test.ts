import { describe, expect, test } from "bun:test";
import { cutText } from "./text";

describe("cutText", () => {
  test("cuts to the length, and leaves shorter text alone", () => {
    expect(cutText("hello", 3)).toBe("hel");
    expect(cutText("hello", 5)).toBe("hello");
    expect(cutText("\u{1F389}", 2)).toBe("\u{1F389}");
    expect(cutText("", 5)).toBe("");
  });

  test("never keeps half an emoji", () => {
    expect(cutText("ab\u{1F389}", 3)).toBe("ab");
    expect(cutText("ab\u{1F389}cd", 4)).toBe("ab\u{1F389}");
    expect(cutText("\u{1F389}\u{1F389}", 3)).toBe("\u{1F389}");
    expect(cutText("\u{1F389}", 1)).toBe("");
  });
});
