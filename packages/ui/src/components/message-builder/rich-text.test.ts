import { describe, expect, test } from "bun:test";
import { parseRichText, type RichNode } from "./rich-text";

/** What people read of it. */
const textOf = (node: RichNode): string => ("children" in node ? node.children.map(textOf).join("") : node.type === "variable" ? node.raw : node.value);

describe("parseRichText", () => {
  test("plain text stays one node, line breaks included", () => {
    expect(parseRichText("Hello\nthere")).toEqual([{ type: "text", value: "Hello\nthere" }]);
  });

  test("placeholders become their own nodes", () => {
    expect(parseRichText("Hi [member.name]!")).toEqual([
      { type: "text", value: "Hi " },
      { type: "variable", key: "member.name", raw: "[member.name]" },
      { type: "text", value: "!" },
    ]);
  });

  test("bold, italic, underline, strike and code", () => {
    expect(parseRichText("**a** *b* __c__ ~~d~~ `e`").filter((n) => n.type !== "text").map((n) => n.type)).toEqual([
      "bold", "italic", "underline", "strike", "code",
    ]);
  });

  test("masked links keep their label, even one that looks like a placeholder", () => {
    expect(parseRichText("[twitch.tv](https://twitch.tv/x)")).toEqual([
      { type: "link", href: "https://twitch.tv/x", children: [{ type: "text", value: "twitch.tv" }], masked: true },
    ]);
  });

  test("bare links are linked, other schemes are not", () => {
    expect(parseRichText("see https://discord.gg/abc now")[1]).toMatchObject({ type: "link", href: "https://discord.gg/abc" });
    expect(parseRichText("[x](javascript:alert(1))").some((n) => n.type === "link")).toBe(false);
  });

  test("nothing inside code is styled, and snake_case isn't italic", () => {
    expect(parseRichText("`**x**`")).toEqual([{ type: "code", value: "**x**" }]);
    expect(parseRichText("my_var_name")).toEqual([{ type: "text", value: "my_var_name" }]);
  });

  test("a backslash keeps the character behind it as typed, as Discord does", () => {
    const shown = (text: string) => parseRichText(text).map((node) => ("children" in node ? { [node.type]: textOf(node) } : textOf(node)));
    expect(shown("\\*best\\* \\_clip\\_ \\`x\\` \\~\\~y\\~\\~").join("")).toBe("*best* _clip_ `x` ~~y~~");
    expect(shown("**a \\* \\*\\* b** c")).toEqual([{ bold: "a * ** b" }, " c"]);
    expect(shown("*a\\*")).toEqual(["*a", "*"]);
    expect(shown("\\\\*a*")).toEqual(["\\", { italic: "a" }]);
    // Letters and spaces have no use for one, so there it stays.
    expect(shown("C:\\new \\ x").join("")).toBe("C:\\new \\ x");
  });

  test("bold and italic in each other, as Discord does", () => {
    const styled = (nodes: RichNode[]): unknown[] => nodes.map((node) => ("children" in node ? { [node.type]: styled(node.children) } : textOf(node)));
    const shown = (text: string) => styled(parseRichText(text));
    expect(shown("***Live now!***")).toEqual([{ bold: [{ italic: ["Live now!"] }] }]);
    expect(shown("**a *b***, *a **b** c*")).toEqual([{ bold: ["a ", { italic: ["b"] }] }, ", ", { italic: ["a ", { bold: ["b"] }, " c"] }]);
    expect(shown("___a___")).toEqual([{ underline: [{ italic: ["a"] }] }]);
    expect(shown("2 * 3 * 4")).toEqual(["2 * 3 * 4"]);
    expect(shown("**https://a.b/x*** is live")).toEqual([{ bold: [{ link: ["https://a.b/x*"] }] }, " is live"]);
  });

  test("an address ends where Discord ends it", () => {
    const links = (text: string) => parseRichText(text).map((node) => (node.type === "link" ? [node.href] : textOf(node)));
    expect(links("See https://a.b/x. Or (https://c.d), now")).toEqual(["See ", ["https://a.b/x"], ". Or (", ["https://c.d"], "), now"]);
    expect(links("See <https://a.b/x>.")).toEqual(["See ", ["https://a.b/x"], "."]);
  });

  test("a long text full of backslashes is ready before the next key", () => {
    const start = performance.now();
    for (const piece of ["\\*", "[\\*", "\\[a\\] "]) expect(parseRichText(piece.repeat(4000 / piece.length)).length).toBeGreaterThan(1000);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test("a link needs its brackets, and may have some in its label", () => {
    expect(parseRichText("\\[x\\](https://a.b)").some((node) => node.type === "link" && node.masked)).toBe(false);
    expect(parseRichText("[\\[x\\] \\*y\\*](https://a.b)")).toMatchObject([{ type: "link", href: "https://a.b", masked: true }]);
    expect(textOf(parseRichText("[\\[x\\] \\*y\\*](https://a.b)")[0]!)).toBe("[x] *y*");
  });

  test("a title that looks like a placeholder is text once its brackets are kept", () => {
    expect(parseRichText("\\[server.name\\]").every((node) => node.type === "text")).toBe(true);
  });

  test("short placeholders count only where they exist, inside other markup too", () => {
    expect(parseRichText("{title}")).toEqual([{ type: "text", value: "{title}" }]);
    expect(parseRichText("**{title}** {typo}", ["title"])).toEqual([
      { type: "bold", children: [{ type: "variable", key: "title", raw: "{title}" }] },
      { type: "text", value: " " },
      { type: "variable", key: "typo", raw: "{typo}" },
    ]);
  });

  test("a placeholder inside bold text survives", () => {
    expect(parseRichText("**Welcome to [server.name]**")).toEqual([
      {
        type: "bold",
        children: [
          { type: "text", value: "Welcome to " },
          { type: "variable", key: "server.name", raw: "[server.name]" },
        ],
      },
    ]);
  });
});
