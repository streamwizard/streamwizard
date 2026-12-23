import { describe, expect, it } from "bun:test";
import { maskReplayAttribute, maskReplayText } from "./replay-mask";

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

describe("maskReplayAttribute", () => {
  const tag = (tagName: string) => ({ tagName }) as Element;

  it("masks an attribute that holds words, also on an element of ours", () => {
    for (const name of ["title", "aria-label", "alt", "placeholder", "data-token", "data-value", "download"]) {
      expect(maskReplayAttribute(name, "My clip", tag("BUTTON"))).toBe("** ****");
    }
    // The description of a page, such as that of a VOD.
    expect(maskReplayAttribute("content", "My stream", tag("META"))).toBe("** ******");
    expect(maskReplayAttribute("srcdoc", "<p>My goal</p>", tag("IFRAME"))).toBe("***** ********");
    expect(maskReplayAttribute("value", "My scene", tag("OPTION"))).toBe("** *****");
  });

  it("takes a search out of a link and leaves the address of a stylesheet", () => {
    expect(maskReplayAttribute("href", "/dashboard/clips?search_query=my+words", tag("A"))).toBe("/dashboard/clips");
    expect(maskReplayAttribute("href", "/_next/a.css?dpl=1", tag("LINK"))).toBe("/_next/a.css?dpl=1");
  });

  it("leaves what the replay needs to draw the page", () => {
    expect(maskReplayAttribute("class", "p-4 text-sm", tag("DIV"))).toBe("p-4 text-sm");
    expect(maskReplayAttribute("_cssText", ".a { color: red }", tag("STYLE"))).toBe(".a { color: red }");
    expect(maskReplayAttribute("src", "data:image/png;base64,AAAA", tag("IFRAME"))).toBe("data:image/png;base64,AAAA");
  });
});
