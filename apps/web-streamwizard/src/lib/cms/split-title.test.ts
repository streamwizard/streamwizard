import { describe, expect, it } from "bun:test";
import { splitTitle } from "./split-title";

describe("splitTitle", () => {
  it("splits near the middle on a space", () => {
    expect(splitTitle("Set up alerts in OBS")).toEqual(["Set up", "alerts in OBS"]);
    expect(splitTitle("Add a chat box to your stream")).toEqual(["Add a chat box", "to your stream"]);
  });

  it("cuts long lines at a word", () => {
    const [first, second] = splitTitle("A very long guide title that keeps going well past what fits on a share card");
    expect(first.length).toBeLessThanOrEqual(30);
    expect(second.length).toBeLessThanOrEqual(30);
    expect(second.endsWith("…")).toBe(true);
  });

  it("handles one word and nothing", () => {
    expect(splitTitle("Alerts")).toEqual(["Alerts", ""]);
    expect(splitTitle("  ")).toEqual(["Untitled", ""]);
  });
});
