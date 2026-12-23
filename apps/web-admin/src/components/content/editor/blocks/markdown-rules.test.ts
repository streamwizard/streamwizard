import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { sanitizeDoc, type DocNode } from "@repo/cms";
import { MARKDOWN } from "@/lib/cms/shortcuts";
import { installDom } from "@/lib/test-dom";
import type { TypingEditor } from "./typing-editor";

// Types Markdown in the editor and looks at what it became, and at what
// Backspace and undo make of that.

const dom = await installDom();
const { typingEditor } = await import("./typing-editor");
let open: TypingEditor[] = [];
const editorWith = (content?: DocNode[]) => {
  const one = typingEditor(content);
  open.push(one);
  return one;
};
afterEach(() => {
  for (const { editor } of open) editor.destroy();
  open = [];
});
afterAll(() => dom.restore());

const p = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const text = (value: string, ...marks: string[]): DocNode => ({ type: "text", text: value, marks: marks.map((type) => ({ type })) });
const EMPTY = p();
const typed = (keys: string, content?: DocNode[]) => {
  const one = editorWith(content);
  one.type(keys);
  return one;
};

/** What each shortcut in the list makes. One that isn't here doesn't compile. */
const MAKES: Record<keyof typeof MARKDOWN, string> = {
  h2: "<h2></h2>",
  h3: "<h3></h3>",
  h4: "<h4></h4>",
  bulletList: "<ul><li><p></p></li></ul>",
  orderedList: "<ol><li><p></p></li></ol>",
  blockquote: "<blockquote><p></p></blockquote>",
  codeBlock: "<pre><code></code></pre>",
  divider: "<hr>",
  note: '<div data-callout="info"><p></p></div>',
  tip: '<div data-callout="tip"><p></p></div>',
  warning: '<div data-callout="warning"><p></p></div>',
  bold: "<p><strong>text</strong></p>",
  italic: "<p><em>text</em></p>",
  strike: "<p><s>text</s></p>",
  code: "<p><code>text</code></p>",
  link: '<p><a rel="noopener" href="/pricing">text</a></p>',
};
/** The keys for one, as someone types it. */
const keysFor = (name: keyof typeof MARKDOWN) => {
  const markdown = MARKDOWN[name].replace("address", "/pricing");
  return /text|---/.test(markdown) ? markdown : `${markdown} `;
};
const NAMES = Object.keys(MAKES) as (keyof typeof MARKDOWN)[];
/** What is left as text when the last step is undone: a callout goes back to a quote. */
const before = (keys: string) => keys.replace(/^> (?=.)/, "");

describe("every shortcut in the list", () => {
  test.each(NAMES)("%s makes what it says", (name) => {
    expect(typed(keysFor(name)).html()).toBe(MAKES[name]);
  });

  test.each(NAMES)("%s goes back to what was typed with Backspace, and with undo", (name) => {
    const keys = keysFor(name);
    // At the end of the post, and above other text.
    for (const content of [[EMPTY], [EMPTY, p(text("below"))]]) {
      const rest = content.length > 1 ? ["below"] : [];
      const one = typed(keys, content);
      expect(one.press("Backspace")).toBe(true);
      expect(one.texts()).toEqual([before(keys), ...rest]);
      const other = typed(keys, content);
      other.editor.commands.undo();
      expect(other.texts()).toEqual([before(keys), ...rest]);
    }
  });

  test.each(NAMES)("%s makes something that can be saved, wherever it is typed", (name) => {
    const cell = { type: "tableCell", content: [EMPTY] };
    const places: DocNode[] = [
      EMPTY,
      { type: "heading", attrs: { level: 3 } },
      { type: "blockquote", content: [EMPTY] },
      { type: "callout", attrs: { variant: "tip" }, content: [EMPTY] },
      { type: "bulletList", content: [{ type: "listItem", content: [EMPTY] }] },
      { type: "table", content: [{ type: "tableRow", content: [cell] }] },
    ];
    for (const place of places) {
      const { editor } = typed(keysFor(name), [place]);
      editor.state.doc.check();
      const { doc, issues } = sanitizeDoc(structuredClone(editor.getJSON()));
      expect(issues).toEqual([]);
      expect(editor.schema.nodeFromJSON({ ...doc, attrs: undefined }).textContent).toBe(editor.state.doc.textContent);
    }
  });
});

test.each([
  ["# ", "<h2></h2>"],
  ["##### ", "<h4></h4>"],
  ["###### ", "<h4></h4>"],
  ["* ", "<ul><li><p></p></li></ul>"],
  ["+ ", "<ul><li><p></p></li></ul>"],
  ["1) ", "<ol><li><p></p></li></ol>"],
  ["3. ", '<ol start="3"><li><p></p></li></ol>'],
  ["0. ", "<ol><li><p></p></li></ol>"],
  ["20000. ", "<ol><li><p></p></li></ol>"],
  ["```\n", "<pre><code></code></pre>"],
  ["```lua ", '<pre><code class="language-lua"></code></pre>'],
  ["*** ", "<hr>"],
  ["> [!Tip]\n", '<div data-callout="tip"><p></p></div>'],
  ["__b__", "<p><strong>b</strong></p>"],
  ["_i_", "<p><em>i</em></p>"],
  ["(**b**) [*i*] “~~s~~” (`c`)", "<p>(<strong>b</strong>) [<em>i</em>] “<s>s</s>” (<code>c</code>)</p>"],
  ["a **b c** d", "<p>a <strong>b c</strong> d</p>"],
])("%j works too", (keys, html) => expect(typed(keys).html()).toBe(html));

test.each([
  "2 * 3 * 4",
  "2 ** 3 ** 4",
  "~~ no ~~",
  "snake_case_name",
  "[ ] ",
  "[!TIP] ",
  "> [!OTHER] ",
  "-- ... (c) ->",
  "####### ",
])("%j stays text", (keys) => expect(typed(keys).texts()).toEqual([before(keys)]));

test("a list goes on from the one above it", () => {
  const list = { type: "orderedList", content: [{ type: "listItem", content: [p(text("one"))] }] };
  const one = editorWith([list, EMPTY]);
  one.editor.commands.setTextSelection(one.editor.state.doc.content.size - 1);
  one.type("2. two");
  expect(one.html()).toBe("<ol><li><p>one</p></li><li><p>two</p></li></ol>");
});

test("a heading that gets another level keeps its anchor", () => {
  const { editor, type } = editorWith([{ type: "heading", attrs: { level: 2, anchor: "old-name" }, content: [text("New name")] }]);
  editor.commands.setTextSelection(1);
  type("### ");
  expect(editor.state.doc.firstChild?.attrs).toEqual({ level: 3, anchor: "old-name" });
});

test("in code everything stays as it is typed", () => {
  const keys = `# - **b** [x](/pricing) "it's"`;
  expect(typed(keys, [{ type: "codeBlock" }]).texts()).toEqual([keys]);
  expect(typed(keys, [p(text("x", "code"))]).texts()).toEqual([`x${keys}`]);
});

describe("[text](address)", () => {
  const href = (keys: string, content?: DocNode[]) => typed(keys, content).editor.getAttributes("link").href as string;

  test.each([
    ["[x](https://a.test/b)", "https://a.test/b"],
    ["[x](a.test)", "https://a.test/"],
    ["[x](sam@a.test)", "mailto:sam@a.test"],
    ["[x](#a-heading)", "#a-heading"],
    ["see ([x](/pricing)", "/pricing"],
    ["[x](https://a.test/Foo_(bar))", "https://a.test/Foo_(bar)"],
  ])("%s", (keys, address) => {
    const one = typed(keys);
    one.editor.commands.setTextSelection(one.editor.state.selection.to - 1);
    expect(href("", [one.editor.getJSON().content![0] as DocNode])).toBe(address);
    expect(one.editor.state.doc.textContent.endsWith("x")).toBe(true);
  });

  test.each([
    "[x](javascript:alert(1))",
    "[x](//a.test)",
    "[x](data:text/html,x)",
    "[x](not an address)",
    "[x](words)",
    "[x]()",
    "[ ](/pricing)",
    "![x](/pricing)",
  ])("%s stays text", (keys) => {
    const one = typed(keys);
    expect(one.texts()).toEqual([keys]);
    expect(one.html()).not.toContain("<a");
  });

  test("keeps bold words bold, and what is typed next isn't in the link", () => {
    expect(typed("[a **b**](/pricing) c").html()).toBe(
      '<p><a rel="noopener" href="/pricing">a <strong>b</strong></a> c</p>',
    );
  });

  test("leaves inline code alone, which can't be a link", () => {
    expect(typed("[`x`](/pricing)").html()).toBe("<p>[<code>x</code>](/pricing)</p>");
  });
});

test("what is typed after a shortcut is a step of its own", () => {
  const { editor, texts, type } = typed("**b** and more");
  editor.commands.undo();
  expect(texts()).toEqual(["b"]);
  editor.commands.undo();
  expect(texts()).toEqual(["**b**"]);
  // Typing on doesn't make it bold again.
  type(" x");
  expect(texts()).toEqual(["**b** x"]);
});

test("Backspace is only for the last thing that happened", () => {
  const moved = typed("**b**");
  moved.editor.commands.setTextSelection(1);
  moved.press("Backspace");
  expect(moved.html()).toBe("<p><strong>b</strong></p>");
  const { press, texts } = typed("**b** ");
  press("Backspace");
  expect(texts()[0]).not.toContain("*");
});
