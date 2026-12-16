import { describe, expect, it } from "bun:test";
import { maskReplayText } from "./replay-mask";

function element(dataset: Record<string, string>): HTMLElement {
  return { dataset } as unknown as HTMLElement;
}

describe("maskReplayText", () => {
  it("keeps text whose own parent is marked as ours", () => {
    expect(maskReplayText("Now put it in OBS.", element({ record: "true" }))).toBe("Now put it in OBS.");
  });

  it("masks text in an unmarked element, keeping its shape", () => {
    expect(maskReplayText("my secret clip", element({}))).toBe("** ****** ****");
    expect(maskReplayText("  two\nlines ", element({}))).toBe("  ***\n***** ");
  });

  it("masks when the marker has any other value", () => {
    expect(maskReplayText("text", element({ record: "false" }))).toBe("****");
    expect(maskReplayText("text", element({ record: "" }))).toBe("****");
  });

  it("masks when the recorder passes no element", () => {
    expect(maskReplayText("text")).toBe("****");
    expect(maskReplayText("text", null)).toBe("****");
  });

  it("only reads the direct parent, so content nested in a marked element stays masked", () => {
    // The recorder hands over the text node's own parent: an unmarked <span>
    // inside a marked <p> arrives as the span, whatever its ancestors say.
    const nested = { dataset: {}, parentElement: element({ record: "true" }) } as unknown as HTMLElement;
    expect(maskReplayText("SomeTwitchName", nested)).toBe("**************");
  });
});
