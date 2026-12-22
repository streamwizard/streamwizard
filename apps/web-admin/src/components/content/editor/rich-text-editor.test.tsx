import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { toast, type ExternalToast } from "sonner";
import type { DocNode } from "@repo/cms";
import { installDom } from "@/lib/test-dom";
import { paragraph, table, testEditor, text } from "./test-editor";

// The bars beside a table and a link, and the keys that lead to them. Where
// they sit on the screen needs a real browser.

const dom = await installDom();
const { WorkspaceToolbar } = await import("./rich-text-editor");
const { HeaderRowButton } = await import("./header-row-button");
const { editor, changes, open, caretIn, press, focused } = await testEditor(dom);

let told: { message: string; options?: ExternalToast }[] = [];
const message = spyOn(toast, "message").mockImplementation((text, options) => told.push({ message: String(text), options }));
beforeEach(() => {
  told = [];
});
afterEach(() => dom.unmount());
afterAll(async () => {
  message.mockRestore();
  await dom.restore();
});

const bar = (name: string) => document.querySelector(`[data-floating-bar][aria-label="${name}"]`);

describe("the empty line to go on writing on", () => {
  /** Tiptap says an editor is ready a tick after it opens. */
  const opened = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

  test.each([
    ["in an empty post", [], ["paragraph"]],
    ["under a divider", [{ type: "horizontalRule" }], ["horizontalRule", "paragraph"]],
  ])("is there before the first click, %s", async (_where, content, blocks) => {
    await open(content);
    await opened();
    expect(editor().getJSON().content?.map((node) => node.type)).toEqual(blocks);
    // Not something the writer did: nothing to save, nothing to undo.
    expect(changes()).toBe(0);
    expect(editor().can().undo()).toBe(false);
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
    expect(editor().getText()).not.toContain("a");
    expect(told.map((one) => one.message)).toEqual(["Table deleted."]);
    const undo = told[0]!.options!.action as { onClick: (event: unknown) => void };
    await act(async () => undo.onClick({}));
    expect(editor().getText()).toContain("a");
  });

  test("Alt+F10 goes to the bar, the arrows move in it, and Esc goes back to the text", async () => {
    await open([table("tableCell")]);
    await caretIn("a");
    await press("Alt+F10");
    expect(focused()).toBe("Row");
    await press("ArrowRight");
    expect(focused()).toBe("Column");
    await press("Escape");
    expect(focused()).toBe("Body");
  });
});

test("the header check makes the first row of that table the header", async () => {
  await open([paragraph(text("before")), table("tableCell")], <HeaderRowButton place={{ kind: "block", path: [1], node: "table" }} />);
  await dom.click("Make the first row the header");
  const rows = editor().getJSON().content[1]!.content!;
  expect(rows.map((row) => (row as DocNode).content![0]!.type)).toEqual(["tableHeader", "tableCell"]);
});

test("a link in a table has both bars, and Alt+F10 goes from one to the other", async () => {
  const linked = table("tableCell");
  linked.content![0]!.content![0]!.content = [paragraph(text("these", "/blog/clip-tips"))];
  await open([linked]);
  await caretIn("these");
  const f10 = () => press("Alt+F10");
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
  expect(editor().getHTML()).toContain("<p>See these.</p>");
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
  await press("Ctrl+k");
  expect(dom.text()).toContain("Text to show");
  expect(searched).toBe(0);
  document.removeEventListener("keydown", search);
});
