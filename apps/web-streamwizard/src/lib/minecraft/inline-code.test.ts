import { describe, expect, it } from "bun:test";
import { codeParts } from "./inline-code";

describe("codeParts", () => {
  it("marks the parts between backticks as code", () => {
    expect(codeParts("Type `/challenge start` as an op")).toEqual([
      { text: "Type ", code: false },
      { text: "/challenge start", code: true },
      { text: " as an op", code: false },
    ]);
  });

  it("handles code at the edges and several spans", () => {
    expect(codeParts("`plugins`")).toEqual([{ text: "plugins", code: true }]);
    expect(codeParts("`A` to `Z` without K")).toEqual([
      { text: "A", code: true },
      { text: " to ", code: false },
      { text: "Z", code: true },
      { text: " without K", code: false },
    ]);
  });

  it("keeps plain text and lone backticks as text", () => {
    expect(codeParts("No code")).toEqual([{ text: "No code", code: false }]);
    expect(codeParts("A `stray tick")).toEqual([{ text: "A `stray tick", code: false }]);
    expect(codeParts("`ok` and `stray")).toEqual([
      { text: "ok", code: true },
      { text: " and `stray", code: false },
    ]);
    expect(codeParts("")).toEqual([]);
  });
});
