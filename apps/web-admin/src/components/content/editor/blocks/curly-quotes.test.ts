import { afterAll, afterEach, expect, test } from "bun:test";
import type { DocNode } from "@repo/cms";
import { installDom } from "@/lib/test-dom";
import type { TypingEditor } from "./typing-editor";

// Curly quotes in the editor itself. Which way they curl is tested in
// lib/cms/editor/curly-quotes.test.ts.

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

const text = (value: string, ...marks: string[]): DocNode => ({ type: "text", text: value, marks: marks.map((type) => ({ type })) });
const p = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const wait = () => new Promise((resolve) => setTimeout(resolve, 5));

test("the first quote of a new post curls", () => {
  const { editor, type, texts } = editorWith();
  editor.commands.selectAll();
  type(`"Don't"`);
  expect(texts()).toEqual(["“Don’t”"]);
});

test("Backspace or one undo brings the straight one back, and it stays", () => {
  for (const back of [(one: TypingEditor) => one.press("Backspace"), (one: TypingEditor) => one.editor.commands.undo()]) {
    const one = editorWith();
    one.type("don'");
    expect(one.texts()).toEqual(["don’"]);
    back(one);
    expect(one.texts()).toEqual(["don'"]);
    one.type("t stop");
    expect(one.texts()).toEqual(["don't stop"]);
  }
});

test("undo after typing on takes back the typing first", () => {
  const { editor, type, texts } = editorWith();
  type("don't");
  editor.commands.undo();
  expect(texts()).toEqual(["don’"]);
  editor.commands.undo();
  expect(texts()).toEqual(["don'"]);
});

test("a decade changes the quote before it, and undo changes it back", () => {
  const { editor, type, texts } = editorWith();
  type("the '90s");
  expect(texts()).toEqual(["the ’90s"]);
  editor.commands.undo();
  expect(texts()).toEqual(["the ‘90s"]);
});

test("a quote keeps the formatting it is typed in", () => {
  const { editor, type, html } = editorWith();
  editor.commands.toggleBold();
  type(`"a" `);
  editor.commands.toggleBold();
  type(`"b"`);
  expect(html()).toBe("<p><strong>“a” </strong>“b”</p>");
});

test("inline code stays straight, and a quote right after it curls", () => {
  const { type, html } = editorWith();
  type('Say "`it\'s "x"`" or `y`\'s');
  expect(html()).toBe("<p>Say “<code>it's \"x\"</code>” or <code>y</code>’s</p>");
});

test("code that is switched on first stays straight", () => {
  const { editor, type, html } = editorWith();
  editor.commands.toggleCode();
  type(`"x"`);
  expect(html()).toBe('<p><code>"x"</code></p>');
});

test("the address of a link stays straight, and its words curl", () => {
  const { editor, type, texts } = editorWith();
  type(`["it's"](https://a.test/it's)`);
  expect(texts()).toEqual(["“it’s”"]);
  editor.commands.setTextSelection(2);
  expect(editor.getAttributes("link").href).toBe("https://a.test/it's");
});

test("every line and block starts anew", () => {
  const { editor, type, texts } = editorWith([p(text(`!so "a"`))]);
  editor.commands.setHardBreak();
  type(`"b"`);
  type(`\n"c"`);
  expect(texts()).toEqual([`!so "a"“b”`, "“c”"]);
});

test("below a video that is selected", () => {
  const video = { type: "embed", attrs: { provider: "youtube", id: "dQw4w9WgXcQ" } };
  const { editor, type, texts } = editorWith([video, p(text("below"))]);
  editor.commands.setNodeSelection(0);
  type(`"hi"`);
  expect(texts()).toEqual(["“hi”", "below"]);
});

test("nothing else in the post changes, and pasted text stays as it is", () => {
  const { editor, type, texts } = editorWith([p(text("a ")), p(text(`An "old" one`))]);
  type(`"b"`);
  editor.view.pasteText(` "c" don't`);
  expect(texts()).toEqual([`a “b” "c" don't`, `An "old" one`]);
});

test("a word from a phone's keyboard, in one piece or put together", async () => {
  const { editor, put, texts } = editorWith([p(text(`it's `))]);
  const { view } = editor;
  put("don't");
  expect(texts()).toEqual(["it's don’t"]);

  const compose = async (added: string) => {
    view.dom.dispatchEvent(new CustomEvent("compositionstart"));
    view.dispatch(view.state.tr.insertText(added));
    view.dom.dispatchEvent(new CustomEvent("compositionend"));
    await wait();
  };
  await compose(" can't ");
  expect(texts()).toEqual(["it's don’t can’t "]);
  // An accent key and a letter that has none with it.
  await compose("'");
  expect(texts()).toEqual(["it's don’t can’t ‘"]);
  editor.commands.undo();
  await compose("é");
  expect(texts()).toEqual(["it's don’t can’t 'é"]);
});
