import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, useState } from "react";
import type { DocNode } from "@repo/cms";
import { installDom } from "@/lib/test-dom";
import type { CmsCommentView } from "@/types/cms";
import { paragraph, testEditor, text } from "./test-editor";

// From selected text to a comment and back to the text. The menu at the
// selection, a text that can't be edited and what is on the screen need a real
// browser, so they aren't tested here.

const dom = await installDom();
const { editor, open, press, focused } = await testEditor(dom);
const { useEditorWorkspace } = await import("./editor-workspace");
const { WorkspaceToolbar } = await import("./rich-text-editor");
const overview = await import("./overview-context");
const { PostComments } = await import("./post-comments");

let stored: CmsCommentView[] = [];
const actions = await import("@/actions/cms/comments");
spyOn(actions, "listContentCommentsAction").mockImplementation(async () => ({ error: null, comments: stored }));
spyOn(actions, "addContentCommentAction").mockImplementation(async ({ id, body, anchor, quote }) => {
  const comment = {
    id: id!,
    body,
    anchor: anchor as string | null,
    quote: quote ?? null,
    sectionId: null,
    parentId: null,
    authorId: null,
    createdAt: "2026-12-22T10:00:00Z",
    resolvedAt: null,
    deleted: false,
    canDelete: false,
  };
  stored = [comment, ...stored];
  return { error: null, comment };
});
const shown = { toc: [{ level: 2 as const, text: "Audio", anchor: "audio" }], unfold: () => {} };
spyOn(overview, "useOverview").mockImplementation(() => shown as unknown as ReturnType<typeof overview.useOverview>);

function Comments() {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      {useEditorWorkspace()?.active && <WorkspaceToolbar onFind={() => {}} />}
      <input aria-label="Title" />
      <PostComments contentId="post" open={isOpen} onOpenChange={setOpen} />
    </>
  );
}

const heading: DocNode = { type: "heading", attrs: { level: 2 }, content: [text("Audio")] };
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
/** Selects these words, or puts the cursor in front of them. */
const select = (words: string, cursor = false) =>
  act(async () => {
    let from = 0;
    editor().state.doc.descendants((node, pos) => {
      const at = node.text?.indexOf(words) ?? -1;
      if (at !== -1) from = pos + at;
    });
    editor().commands.setTextSelection({ from, to: cursor ? from : from + words.length });
    editor().view.focus();
  });
const type = (words: string) =>
  act(async () => {
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const about = () => document.querySelector<HTMLSelectElement>('select[aria-label="What it\'s about"]')?.value;
const sheet = () => document.querySelector('[role="dialog"]')?.textContent ?? null;
const marked = () => document.querySelector("[data-comment-quote]")?.textContent;

beforeEach(async () => {
  stored = [];
  await open([paragraph(text("Welcome.")), heading, paragraph(text("Open OBS and pick a microphone."))], <Comments />);
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("a comment on selected text quotes it, and the quote goes back to that text", async () => {
  await select("pick a microphone");
  await press("Ctrl+Alt+m");
  expect(sheet()).toContain("About this text: pick a microphone");
  expect(focused()).toBe("New comment");
  await type("Which one?");
  await dom.click("Comment");
  expect(stored[0]).toMatchObject({ body: "Which one?", anchor: "audio", quote: { text: "pick a microphone", count: 1 } });

  // Someone writes above it and next to it.
  await act(async () => {
    editor().commands.insertContentAt(0, { type: "paragraph", content: [text("New first line.")] });
    editor().commands.insertContentAt(editor().state.doc.content.size - 1, " Then wait.");
  });
  await dom.click("pick a microphoneShow in the text");
  await settle();
  expect(sheet()).toBeNull();
  expect(marked()).toBe("pick a microphone");
  expect(document.activeElement === editor().view.dom).toBe(true);
  const { empty, $from } = editor().state.selection;
  expect([empty, $from.parent.textBetween(0, $from.parentOffset)]).toEqual([true, "Open OBS and "]);

  // Typing goes in front of the text, not over it, and takes the mark away.
  await act(async () => void editor().commands.insertContent("then "));
  expect(marked()).toBeUndefined();
  expect(editor().state.doc.lastChild!.textContent).toBe("Open OBS and then pick a microphone. Then wait.");
});

test("a text that is gone keeps its quote and goes nowhere", async () => {
  await select("pick a microphone");
  await dom.click("Comment on this");
  await type("Which one?");
  await dom.click("Comment");
  await act(async () => void editor().commands.setContent({ type: "doc", content: [heading, paragraph(text("Open OBS."))] }));
  // Pressed before the sheet noticed.
  await dom.click("pick a microphoneShow in the text");
  await settle();
  expect(sheet()).toContain("pick a microphoneThis text isn't in the post anymore.");
  expect(marked()).toBeUndefined();
});

test("a cursor files it under its heading, and outside the text it is about the whole post", async () => {
  await select("pick", true);
  await dom.click("Comment on this");
  expect(sheet()).not.toContain("About this text");
  expect(about()).toBe("audio");
  await dom.click("Close");
  await settle();
  expect(document.activeElement === editor().view.dom).toBe(true);

  await act(async () => document.querySelector<HTMLInputElement>('[aria-label="Title"]')!.focus());
  await press("Ctrl+Alt+m");
  expect(sheet()).toContain("Comments");
  expect(about()).toBe("");
});
