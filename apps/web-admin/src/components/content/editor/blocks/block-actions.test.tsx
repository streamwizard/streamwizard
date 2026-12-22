import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import type { DocNode } from "@repo/cms";
import { installDom } from "@/lib/test-dom";
import { paragraph, table, testEditor, text } from "../test-editor";

const dom = await installDom();
const { WorkspaceToolbar } = await import("../rich-text-editor");
const { editor, open, caretIn, press, focused } = await testEditor(dom);

let toasts: string[] = [];
const message = spyOn(toast, "message").mockImplementation((words) => toasts.push(String(words)));
beforeEach(() => {
  toasts = [];
});
afterEach(() => dom.unmount());
afterAll(async () => {
  message.mockRestore();
  await dom.restore();
});

const words = (...all: string[]) => all.map((one) => paragraph(text(one)));
const blocks = () => {
  const all: string[] = [];
  editor().state.doc.forEach((node) => all.push(node.type.name === "table" ? "table" : node.textContent));
  return all.join(" ");
};
/** What a screen reader is told. It comes a moment after the key. */
const spoken = async () => {
  await new Promise((resolve) => setTimeout(resolve, 60));
  return document.querySelector("body > [role=status]")?.textContent;
};

describe("the keys", () => {
  test("move, duplicate and delete the block the caret is in, each a step of its own for undo", async () => {
    for (const [keys, after] of [
      ["Alt+Shift+ArrowUp", "txwo one three"],
      ["Alt+Shift+ArrowDown", "one three txwo"],
      ["Ctrl+d", "one txwo txwo three"],
      ["Alt+Shift+Backspace", "one three"],
      ["Alt+Shift+Delete", "one three"],
    ] as const) {
      await open(words("one", "two", "three"));
      await caretIn("two");
      await act(async () => void editor().commands.insertContent("x"));
      expect(blocks()).toBe("one txwo three");
      await press(keys);
      expect(blocks()).toBe(after);
      await press("Ctrl+z");
      expect(blocks()).toBe("one txwo three");
      await dom.unmount();
    }
  });

  test("say what they did", async () => {
    await open([...words("one"), table("tableCell"), ...words("three")]);
    await caretIn("a");
    await press("Alt+Shift+ArrowUp");
    expect(await spoken()).toBe("Table moved up. Block 1 of 3.");
    await press("Alt+Shift+ArrowUp");
    expect(await spoken()).toBe("Table is already the first block.");
    expect(blocks()).toBe("table one three");
    await press("Ctrl+d");
    expect(await spoken()).toBe("Table duplicated.");
    await press("Alt+Shift+Backspace");
    expect(toasts).toEqual(["Table deleted."]);
  });

  test("do nothing with several blocks selected, and say why", async () => {
    await open(words("one", "two"));
    await caretIn("one");
    await act(async () => void editor().commands.setTextSelection({ from: 2, to: 8 }));
    for (const keys of ["Ctrl+d", "Alt+Shift+Backspace"]) await press(keys);
    expect(blocks()).toBe("one two");
    expect(toasts).toEqual(Array(2).fill("Put the cursor in one block first."));
  });

  test("a page keeps its one download block", async () => {
    const download: DocNode = { type: "challengeDownload" };
    await open([...words("one"), download], null, "challenge");
    await act(async () => void editor().commands.setNodeSelection(5));
    await act(async () => editor().view.focus());
    const before = editor().state.doc.childCount;
    await press("Ctrl+d");
    expect(editor().state.doc.childCount).toBe(before);
    expect(toasts).toEqual(["A page can only have one Download block."]);
  });
});

describe("Block actions in the toolbar", () => {
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const openMenu = async () => {
    await press("Alt+F10");
    await press("ArrowRight");
    expect(focused()).toBe("Block actions");
    await press("Enter");
  };

  test("names the block, and can't move the first one up", async () => {
    await open(words("one", "two"), <WorkspaceToolbar onFind={() => {}} />);
    await caretIn("one");
    await openMenu();
    expect(document.querySelector('[role="menu"]')?.textContent).toStartWith("Normal text");
    // What it shows, and what a screen reader hears.
    expect(items().map((one) => one.textContent)).toEqual([
      "Move up Alt Shift ↑Alt Shift Up arrow",
      "Move down Alt Shift ↓Alt Shift Down arrow",
      "Duplicate Ctrl DControl D",
      "Delete Alt Shift BackspaceAlt Shift Backspace",
    ]);
    expect(items().map((one) => one.getAttribute("aria-disabled"))).toEqual(["true", null, null, null]);
  });

  test("does it, and leaves the writer in the text", async () => {
    await open(words("one", "two"), <WorkspaceToolbar onFind={() => {}} />);
    await caretIn("one");
    await openMenu();
    await act(async () => items()[1]!.click());
    await press("Shift");
    expect(blocks()).toBe("two one");
    expect(focused()).toBe("Body");
  });
});
