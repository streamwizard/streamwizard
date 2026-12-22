import { describe, expect, it } from "bun:test";
import { inlineTextParts } from "./inline-text";

describe("inlineTextParts", () => {
  it("splits code, links and plain text", () => {
    expect(inlineTextParts("Type `/challenge start` or see [the guide](/guides/x).")).toEqual([
      { text: "Type " },
      { text: "/challenge start", code: true },
      { text: " or see " },
      { text: "the guide", href: "/guides/x" },
      { text: "." },
    ]);
  });

  it("fills {version} and leaves unknown placeholders", () => {
    expect(inlineTextParts("For {version} and {other}", { version: "26.4.1" })).toEqual([
      { text: "For 26.4.1 and {other}" },
    ]);
  });

  it("keeps a refused link as text", () => {
    expect(inlineTextParts("[click](javascript:alert(1))")[0]).toEqual({ text: "[click](javascript:alert(1)" });
  });

  it("allows in-page and https links", () => {
    expect(
      inlineTextParts("[box](#download) [x](https://modrinth.com/mod/fabric-api)").filter((p) => p.href),
    ).toHaveLength(2);
  });
});
