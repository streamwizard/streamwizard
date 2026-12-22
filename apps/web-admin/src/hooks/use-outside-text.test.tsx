import { afterAll, afterEach, expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import type { Doc } from "@repo/cms";
import { installDom } from "@/lib/test-dom";

// Someone else's text in the editor, while it is being typed in.

const dom = await installDom();
const { RichTextEditor } = await import("@/components/content/editor/rich-text-editor");
const { EditorWorkspace, useEditorWorkspace } = await import("@/components/content/editor/editor-workspace");
afterEach(dom.unmount);
afterAll(dom.restore);

const doc = (...texts: string[]): Doc =>
  ({ type: "doc", content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) }) as Doc;

let editor: Editor;
let draft: Doc;
let setDraft: (next: Doc) => void;
let given: Doc[] = [];
function Grab() {
  const active = useEditorWorkspace()?.active;
  useEffect(() => {
    if (active) editor = active.editor;
  }, [active]);
  return null;
}
function Post() {
  const [text, setText] = useState(() => doc("Mine", "Below"));
  useEffect(() => {
    draft = text;
    setDraft = setText;
  }, [text]);
  const change = (next: Doc) => {
    given.push(next);
    setText(next);
  };
  return (
    <EditorWorkspace siteUrl="https://site.test" linkTargets={[]}>
      <Grab />
      <RichTextEditor initial={text} onChange={change} placeholder="" label="Body" />
    </EditorWorkspace>
  );
}
const open = async () => {
  given = [];
  await dom.render(<Post />);
  await act(async () => {
    editor.view.focus();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
};

test("is shown, and isn't reported as something typed here", async () => {
  await open();
  await act(async () => setDraft(doc("Mine", "Below", "Theirs")));
  expect(editor.getText()).toContain("Theirs");
  expect(given).toEqual([]);
});

test("what is typed after it goes on from it", async () => {
  await open();
  await act(async () => setDraft(doc("Mine", "Below", "Theirs")));
  await act(async () => void editor.view.dispatch(editor.state.tr.insertText("!", 5)));
  const words = (draft.content ?? []).map((block) => block.content?.[0]?.text);
  expect(words).toEqual(["Mine!", "Below", "Theirs"]);
});

test("what is typed here is never put in again", async () => {
  await open();
  await act(async () => {
    // Two keys before React renders once.
    editor.view.dispatch(editor.state.tr.insertText("a", 1));
    editor.view.dispatch(editor.state.tr.insertText("b", 2));
  });
  expect(editor.getText()).toStartWith("abMine");
  expect(given).toHaveLength(2);
});
