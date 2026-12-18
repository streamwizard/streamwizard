import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { findMatches, HighlightedText, MAX_MARKS, splitMatches, stepMatch, visibleLines } from "./text-view";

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

describe("search in the viewer", () => {
  const lines = ["03:00:00.000 stream: live", "03:00:10.000 heat: status 1", "03:00:20.000 link 1 down", "03:00:30.000 Link 2 down"];

  test("heat lines hidden keep their file line numbers for the rest", () => {
    expect(visibleLines(lines, true).map((l) => l.n)).toEqual([1, 3, 4]);
    expect(visibleLines(lines, false)).toHaveLength(4);
  });

  test("matches as rows to step through; only matching lines", () => {
    const visible = visibleLines(lines, true);
    expect(findMatches(visible, "link", false)).toEqual({ shown: visible, matchRows: [1, 2] });
    const only = findMatches(visible, "link", true);
    expect(only.shown.map((l) => l.n)).toEqual([3, 4]);
    expect(only.matchRows).toEqual([0, 1]);
    expect(findMatches(visible, "", true).shown).toBe(visible);
    expect(findMatches(visible, "(", false).matchRows).toEqual([]);
  });

  test("next and previous go round", () => {
    expect([stepMatch(0, 1, 3), stepMatch(2, 1, 3), stepMatch(0, -1, 3), stepMatch(0, 1, 0)]).toEqual([1, 0, 2, 0]);
  });

  test("marks stay on the right characters when lower case changes the length", () => {
    // "İ" is one character but lowercases to two.
    expect(splitMatches("İİ error", "error")).toEqual([
      { text: "İİ ", match: false },
      { text: "error", match: true },
    ]);
    expect(splitMatches("a.b a+b", "a+b")).toEqual([
      { text: "a.b ", match: false },
      { text: "a+b", match: true },
    ]);
  });

  test("at most MAX_MARKS marks per line, the rest plain", () => {
    const parts = splitMatches("x".repeat(MAX_MARKS + 50), "x");
    expect(parts.filter((p) => p.match)).toHaveLength(MAX_MARKS);
    expect(parts.at(-1)).toEqual({ text: "x".repeat(50), match: false });
  });
});
