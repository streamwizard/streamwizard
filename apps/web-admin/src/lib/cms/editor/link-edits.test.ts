import { afterAll, describe, expect, test } from "bun:test";
import { Editor, type Content } from "@tiptap/core";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { installDom } from "@/lib/test-dom";
import { canLink, insertLink, linkPlace, removeLink, setLink } from "./link-edits";

const dom = await installDom();
afterAll(() => dom.restore());

const OBS = "https://obsproject.com/";
const TWITCH = "https://www.twitch.tv/";

function open(content: Content, selection: number | { from: number; to: number }) {
  const editor = new Editor({ element: document.createElement("div"), extensions: cmsExtensions(""), content });
  editor.commands.setTextSelection(selection);
  return editor;
}
const html = (editor: Editor) => editor.getHTML().replace(' rel="noopener"', "");
const LINKED = `<p>Get <a href="${OBS}">the <strong>app</strong></a> now</p>`;

describe("with the caret in a link", () => {
  test("the dialog gets its address, and needs no text", () => {
    expect(linkPlace(open(LINKED, 7).state)).toEqual({ href: OBS, needsText: false });
  });

  test("a new address goes on the whole link, and the caret stays", () => {
    const editor = open(LINKED, 7);
    setLink(editor, { href: TWITCH });
    expect(html(editor)).toStartWith(`<p>Get <a href="${TWITCH}">the <strong>app</strong></a> now</p>`);
    expect(editor.state.selection).toMatchObject({ from: 7, to: 7 });
  });

  test("the whole link goes, and the words stay", () => {
    const editor = open(LINKED, 7);
    removeLink(editor);
    expect(html(editor)).toStartWith("<p>Get the <strong>app</strong> now</p>");
  });
});

describe("a link to a post", () => {
  const [ONE, TWO] = ["aaaaaaaa-0000-4000-8000-000000000001", "bbbbbbbb-0000-4000-8000-000000000002"];
  const TO_POST = `<p>Read <a href="/guides/a" data-post-id="${ONE}">this</a> now</p>`;

  test("says which post it goes to", () => {
    expect(linkPlace(open(TO_POST, 8).state)).toEqual({ href: "/guides/a", postId: ONE, needsText: false });
  });

  test("gets the other post with the other address, and none with an address of another site", () => {
    const editor = open(TO_POST, 8);
    setLink(editor, { href: "/guides/b", postId: TWO });
    expect(linkPlace(editor.state)).toMatchObject({ href: "/guides/b", postId: TWO });
    setLink(editor, { href: TWITCH });
    expect(linkPlace(editor.state)).toMatchObject({ href: TWITCH, postId: undefined });
    expect(editor.getHTML()).not.toContain("data-post-id");
  });

  test("isn't one for something that isn't an id", () => {
    expect(linkPlace(open('<p><a href="/guides/a" data-post-id="x">this</a></p>', 2).state).postId).toBeUndefined();
  });
});

describe("without a selection", () => {
  test("the link brings its own text, and what is typed after it isn't in it", () => {
    const editor = open("<p>See:</p>", 5);
    expect(linkPlace(editor.state)).toEqual({ href: null, needsText: true });
    insertLink(editor, { href: OBS }, "OBS");
    editor.view.dispatch(editor.state.tr.insertText(" now"));
    expect(html(editor)).toBe(`<p>See:<a href="${OBS}">OBS</a> now</p>`);
  });

  test("in a new post, which is selected as a whole", () => {
    const editor = open("<p></p>", 1);
    editor.commands.selectAll();
    expect(linkPlace(editor.state).needsText).toBe(true);
    insertLink(editor, { href: OBS }, "OBS");
    expect(html(editor)).toBe(`<p><a href="${OBS}">OBS</a></p>`);
  });
});

test("selected words become the link", () => {
  const editor = open("<p>Get the app</p>", { from: 5, to: 12 });
  expect(linkPlace(editor.state)).toEqual({ href: null, needsText: false });
  setLink(editor, { href: OBS });
  expect(html(editor)).toBe(`<p>Get <a href="${OBS}">the app</a></p>`);
});

test("a code block has no links, and a divider that is selected isn't replaced by one", () => {
  expect(canLink(open("<pre><code>x</code></pre>", 1).state)).toBe(false);
  const divider = open("<p>a</p><hr><p>b</p>", 1);
  expect(canLink(divider.state)).toBe(true);
  divider.commands.setNodeSelection(3);
  expect(canLink(divider.state)).toBe(false);
});
