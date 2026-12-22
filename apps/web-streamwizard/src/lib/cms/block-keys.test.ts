import { describe, expect, it } from "bun:test";
import { blockKeys } from "./block-keys";

const text = { type: "paragraph" };
const video = (id: string) => ({ type: "embed", attrs: { provider: "youtube", id } });

describe("blockKeys", () => {
  const before = blockKeys([text, text, video("a"), text, text]);

  it.each([
    ["added", [text, text, text, text, video("a"), text, text]],
    ["removed", [video("a"), text, text]],
  ])("keeps a video and what follows it when text above it is %s", (_what, blocks) => {
    expect(blockKeys(blocks).slice(-3)).toEqual(before.slice(-3));
  });

  it("gives text above a video no key from below it, so React has nothing to move past it", () => {
    const longer = blockKeys([text, text, text, text, text, video("a")]);
    expect(longer.slice(0, 5).filter((key) => before.slice(2).includes(key))).toEqual([]);
  });

  it("never repeats a key, also with the same video twice", () => {
    const keys = blockKeys([text, video("a"), text, video("a"), text, video("b"), text, { type: "embed" }]);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
