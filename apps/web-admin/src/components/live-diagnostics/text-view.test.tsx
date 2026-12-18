import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HighlightedText, splitMatches } from "./text-view";

describe("search highlight", () => {
  test("splits on every match, any case", () => {
    expect(splitMatches("Link up, link down", "LINK")).toEqual([
      { text: "Link", match: true },
      { text: " up, ", match: false },
      { text: "link", match: true },
      { text: " down", match: false },
    ]);
    expect(splitMatches("abc", "")).toEqual([{ text: "abc", match: false }]);
  });

  test("text from the file is never rendered as HTML", () => {
    const line = '<img src=x onerror="alert(1)"> img <script>x</script>';
    const html = renderToStaticMarkup(<HighlightedText text={line} query="img" />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;<mark");
    expect(html).toContain("&lt;script&gt;");
    expect(html.match(/<mark/g)).toHaveLength(2);
  });
});
