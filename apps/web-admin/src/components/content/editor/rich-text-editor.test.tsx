import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act, useEffect } from "react";
import type { Editor } from "@tiptap/react";
import { toast, type ExternalToast } from "sonner";
import type { DocNode } from "@repo/cms";
import { installDom } from "@/lib/test-dom";

// The bars beside a table and a link, and the keys that lead to them. Where
// they sit on the screen needs a real browser.

const dom = await installDom();
const { RichTextEditor, WorkspaceToolbar } = await import("./rich-text-editor");
const { EditorWorkspace, useEditorWorkspace } = await import("./editor-workspace");
const { HeaderRowButton } = await import("./header-row-button");

let told: { message: string; options?: ExternalToast }[] = [];
const message = spyOn(toast, "message").mockImplementation((text, options) => told.push({ message: String(text), options }));
beforeEach(() => {
  told = [];
  changes = 0;
});
afterEach(() => dom.unmount());
afterAll(async () => {
  message.mockRestore();
  await dom.restore();
});

const text = (value: string, href?: string): DocNode => ({
  type: "text",
  text: value,
  ...(href && { marks: [{ type: "link", attrs: { href } }] }),
});
const paragraph = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const table = (cell: string): DocNode => ({
  type: "table",
  content: ["a", "b"].map((name) => ({ type: "tableRow", content: [{ type: cell, content: [paragraph(text(name))] }] })),
});

let editor: Editor;
function Grab() {
  const active = useEditorWorkspace()?.active;
  useEffect(() => {
    if (active) editor = active.editor;
  }, [active]);
  return null;
}

let changes = 0;
async function open(content: DocNode[], extra?: React.ReactNode) {
  await dom.render(
    <EditorWorkspace
      siteUrl="https://site.test"
      linkTargets={[{ label: "Clip tips", href: "/blog/clip-tips", hint: "Blog post", live: false }]}
    >
      <Grab />
      <RichTextEditor initial={{ type: "doc", content }} onChange={() => changes++} placeholder="" label="Body" />
      {extra}
    </EditorWorkspace>,
  );
}

/** Puts the caret in a word, and lets the bars notice. */
const caretIn = (word: string) =>
  act(async () => {
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === word) editor.commands.setTextSelection(pos + 1);
    });
    editor.view.focus();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
const press = (init: KeyboardEventInit) =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
const bar = (name: string) => document.querySelector(`[data-floating-bar][aria-label="${name}"]`);
const focused = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;

describe("the empty line to go on writing on", () => {
  /** Tiptap says an editor is ready a tick after it opens. */
  const opened = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

  test.each([
    ["in an empty post", [], ["paragraph"]],
    ["under a divider", [{ type: "horizontalRule" }], ["horizontalRule", "paragraph"]],
  ])("is there before the first click, %s", async (_where, content, blocks) => {
    await open(content);
    await opened();
    expect(editor.getJSON().content?.map((node) => node.type)).toEqual(blocks);
    // Not something the writer did: nothing to save, nothing to undo.
    expect(changes).toBe(0);
    expect(editor.can().undo()).toBe(false);
  });
});

describe("in a table", () => {
  test("there is a bar, and only there", async () => {
    await open([paragraph(text("before")), table("tableCell")]);
    await caretIn("before");
    expect(bar("Table")).toBeNull();
    await caretIn("a");
    expect(bar("Table")).not.toBeNull();
  });

  test("the Table button in the toolbar can't delete it", async () => {
    await open([paragraph(text("before")), table("tableCell")], <WorkspaceToolbar onFind={() => {}} />);
    await caretIn("before");
    expect(dom.button("Table").disabled).toBe(false);
    await caretIn("a");
    expect(dom.button("Table").disabled).toBe(true);
  });

  test("deleting it says so, with a way back", async () => {
    await open([table("tableCell")]);
    await caretIn("a");
    await dom.click("Delete table");
    expect(editor.getText()).not.toContain("a");
    expect(told.map((one) => one.message)).toEqual(["Table deleted."]);
    const undo = told[0]!.options!.action as { onClick: (event: unknown) => void };
    await act(async () => undo.onClick({}));
    expect(editor.getText()).toContain("a");
  });

  test("Alt+F10 goes to the bar, the arrows move in it, and Esc goes back to the text", async () => {
    await open([table("tableCell")]);
    await caretIn("a");
    await press({ key: "F10", altKey: true });
    expect(focused()).toBe("Row");
    await press({ key: "ArrowRight" });
    expect(focused()).toBe("Column");
    await press({ key: "Escape" });
    expect(focused()).toBe("Body");
  });
});

test("the header check makes the first row of that table the header", async () => {
  await open([paragraph(text("before")), table("tableCell")], <HeaderRowButton path={[1]} />);
  await dom.click("Make the first row the header");
  const rows = editor.getJSON().content[1]!.content!;
  expect(rows.map((row) => (row as DocNode).content![0]!.type)).toEqual(["tableHeader", "tableCell"]);
});

test("a link in a table has both bars, and Alt+F10 goes from one to the other", async () => {
  const linked = table("tableCell");
  linked.content![0]!.content![0]!.content = [paragraph(text("these", "/blog/clip-tips"))];
  await open([linked]);
  await caretIn("these");
  const f10 = () => press({ key: "F10", altKey: true });
  await f10();
  expect(focused()).toBe("Edit link");
  await f10();
  expect(focused()).toBe("Row");
  await f10();
  expect(focused()).toBe("Edit link");
});

test("a link says where it goes, and can be removed without selecting it", async () => {
  await open([paragraph(text("See "), text("these", "/blog/clip-tips"), text("."))]);
  await caretIn("these");
  expect(bar("Link")?.textContent).toContain("Clip tipsNot live yet");
  await dom.click("Remove link");
  expect(editor.getHTML()).toContain("<p>See these.</p>");
  expect(bar("Link")).toBeNull();
});

test("Ctrl+K in the text opens the link dialog, and doesn't reach the admin search", async () => {
  let searched = 0;
  const search = (event: Event) => {
    if ((event as KeyboardEvent).key === "k") searched++;
  };
  document.addEventListener("keydown", search);
  await open([paragraph(text("words"))]);
  await caretIn("words");
  await press({ key: "k", ctrlKey: true });
  expect(dom.text()).toContain("Text to show");
  expect(searched).toBe(0);
  document.removeEventListener("keydown", search);
});
