import { describe, expect, test } from "bun:test";
import { looksLikeMarkdown, markdownToHtml } from "./markdown-html";

describe("looksLikeMarkdown", () => {
  test.each([
    ["a heading", "## Setup"],
    ["a title with a line under it", "# Setup\n\nInstall OBS."],
    ["a code fence", "Run this:\n```\ncd /opt\n```"],
    ["a table", "| Setting | Value |\n| --- | --- |\n| Bitrate | 6000 |"],
    ["a link", "Get it from [the site](https://obsproject.com/)."],
    ["a list", "- one\n- two"],
    ["steps", "1. Open OBS\n2. Click Settings"],
    ["a quote and a list item", "> Careful\n\n* one"],
  ])("%s", (_, text) => expect(looksLikeMarkdown(text)).toBe(true));

  test.each([
    ["plain text", "Install OBS.\nThen open it."],
    ["one line with a dash", "- Sam"],
    ["a hashtag", "#twitch is where it happens"],
    ["a comment in a script", "# Install\nsudo apt install obs-studio"],
    ["a fence that never closes", "``` what is this"],
    ["a price table with pipes", "a | b\nc | d"],
    ["an array in code", "items[0](x)"],
    ["nothing", ""],
  ])("not: %s", (_, text) => expect(looksLikeMarkdown(text)).toBe(false));
});

describe("markdownToHtml", () => {
  test("headings, dividers and paragraphs", () => {
    expect(markdownToHtml("# One\n## Two ##\nText on\ntwo lines  \nand a break\n\n---\nEnd")).toBe(
      "<h1>One</h1><h2>Two</h2><p>Text on two lines<br>and a break</p><hr><p>End</p>",
    );
  });

  test("bold, italic, strikethrough, code and links", () => {
    expect(markdownToHtml("**b** __b__ *i* _i_ ~~s~~ `a **b** <c>` [OBS *now*](https://x.test/a_(b) \"T\") <https://y.test/>")).toBe(
      "<p><strong>b</strong> <strong>b</strong> <em>i</em> <em>i</em> <s>s</s> <code>a **b** &lt;c&gt;</code> " +
        '<a href="https://x.test/a_(b)">OBS <em>now</em></a> <a href="https://y.test/">https://y.test/</a></p>',
    );
    expect(markdownToHtml("***both***")).toBe("<p><strong><em>both</em></strong></p>");
  });

  test("signs that aren't formatting stay as they are", () => {
    expect(markdownToHtml("snake_case_name, 2 * 3 * 4, \\*not this\\* and !title")).toBe(
      "<p>snake_case_name, 2 * 3 * 4, *not this* and !title</p>",
    );
  });

  test("HTML in the text stays text", () => {
    expect(markdownToHtml('<img src=x onerror="a()"> & <b>')).toBe(
      "<p>&lt;img src=x onerror=&quot;a()&quot;&gt; &amp; &lt;b&gt;</p>",
    );
    expect(markdownToHtml('[a](https://x.test/"onclick=a)')).toBe('<p><a href="https://x.test/&quot;onclick=a">a</a></p>');
  });

  test("lists, with what is nested in them", () => {
    expect(markdownToHtml("- one\n  more of one\n- two\n  - deeper\n    1. deepest\n- three")).toBe(
      "<ul><li><p>one more of one</p></li><li><p>two</p><ul><li><p>deeper</p><ol><li><p>deepest</p></li></ol></li></ul></li>" +
        "<li><p>three</p></li></ul>",
    );
  });

  test("steps keep their number and the code between them", () => {
    expect(markdownToHtml("3. Run\n\n   ```bash\n   cd /opt\n   ```\n\n4. Done\n\nAfter")).toBe(
      '<ol start="3"><li><p>Run</p><pre><code class="language-bash">cd /opt</code></pre></li><li><p>Done</p></li></ol><p>After</p>',
    );
  });

  test("blank lines between and inside items stay in the list, and the ones after it end it", () => {
    expect(markdownToHtml("- one\n\n\n- two\n\n\n  more of two\n\n\nAfter")).toBe(
      "<ul><li><p>one</p></li><li><p>two</p><p>more of two</p></li></ul><p>After</p>",
    );
  });

  // Reading on from every blank line would take minutes here, far over the time one test gets.
  test("a list with very many blank lines in it", () => {
    const gap = "\n".repeat(200_000);
    expect(markdownToHtml(`- one${gap}- two${gap}After`)).toBe("<ul><li><p>one</p></li><li><p>two</p></li></ul><p>After</p>");
  });

  test("two kinds of list are two lists", () => {
    expect(markdownToHtml("- one\n1. first")).toBe("<ul><li><p>one</p></li></ul><ol><li><p>first</p></li></ol>");
  });

  test("code keeps its spaces, signs and blank lines", () => {
    expect(markdownToHtml("```lua\nif a < b then\n\n  -- # no heading\nend\n```\nAfter")).toBe(
      '<pre><code class="language-lua">if a &lt; b then\n\n  -- # no heading\nend</code></pre><p>After</p>',
    );
    expect(markdownToHtml("````\n```\ninner\n```\n````")).toBe("<pre><code>```\ninner\n```</code></pre>");
  });

  test("a quote holds blocks", () => {
    expect(markdownToHtml("> Careful\n>\n> - one\n> - two")).toBe(
      "<blockquote><p>Careful</p><ul><li><p>one</p></li><li><p>two</p></li></ul></blockquote>",
    );
  });

  test("a table gets a header row", () => {
    expect(markdownToHtml("| Command | What |\n|:--|--:|\n| `!a|b` | **Bold** |\n\nAfter")).toBe(
      "<table><tr><th>Command</th><th>What</th></tr><tr><td><code>!a|b</code></td><td><strong>Bold</strong></td></tr></table><p>After</p>",
    );
  });

  test("an image keeps its address, so the writer is told about it", () => {
    expect(markdownToHtml("![Shot](https://x.test/a.png)")).toBe('<p><img src="https://x.test/a.png"></p>');
  });

  test("no words get lost", () => {
    const text = "1. a\n- b\n   c\n> d\ne\n| f |\n# g\n  h\n\n\n    i\n```\nj";
    const words = markdownToHtml(text).replace(/<[^>]*>/g, " ");
    for (const word of "abcdefghij") expect(words).toContain(word);
  });

  test("one endless paragraph stays as it was typed, and is quick", () => {
    const text = "**a ".repeat(50_000);
    const from = performance.now();
    expect(markdownToHtml(text)).toBe(`<p>${text.trim()}</p>`);
    expect(performance.now() - from).toBeLessThan(2_000);
  });
});
