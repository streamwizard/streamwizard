import { afterAll, afterEach, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import { paragraph, table, testEditor, text } from "../test-editor";

const dom = await installDom();
const { WorkspaceToolbar } = await import("../rich-text-editor");
const { SidebarProvider, useSidebar } = await import("@repo/ui/components/ui/sidebar");
const { editor, open, caretIn, press, focused } = await testEditor(dom);

afterEach(() => dom.unmount());
afterAll(() => dom.restore());

const toolbar = <WorkspaceToolbar onFind={() => {}} />;
const controls = () =>
  [...document.querySelectorAll<HTMLElement>('[role="toolbar"][aria-label="Formatting"] :is(button, select)')];

test("Alt+F10 goes to the toolbar, where only one button is a Tab stop", async () => {
  await open([paragraph(text("words"))], toolbar);
  await caretIn("words");
  await press("Alt+F10");
  expect(focused()).toBe("Text style: Normal text");
  await press("ArrowRight");
  expect(focused()).toBe("Block actions");
  expect(controls().length).toBeGreaterThan(15);
  expect(controls().filter((one) => one.tabIndex === 0).map((one) => one.getAttribute("aria-label"))).toEqual(["Block actions"]);
});

test("Home and End go to the ends, past what is switched off", async () => {
  await open([paragraph(text("words"))], toolbar);
  await caretIn("words");
  await press("Alt+F10");
  await press("End");
  // Undo and Redo come after it, and there is nothing to undo yet.
  expect(focused()).toBe("Find and replace");
  await press("Home");
  expect(focused()).toBe("Text style: Normal text");
});

test("Esc goes back to the text, with the caret where it was", async () => {
  await open([paragraph(text("words")), paragraph(text("more"))], toolbar);
  await caretIn("more");
  const { from } = editor().state.selection;
  await press("Alt+F10");
  await press("ArrowRight");
  await press("Escape");
  expect(focused()).toBe("Body");
  expect(editor().state.selection.from).toBe(from);
});

test("Alt+F10 goes on from the bar beside a table to the toolbar", async () => {
  await open([table("tableCell")], toolbar);
  await caretIn("a");
  await press("Alt+F10");
  expect(focused()).toBe("Row");
  await press("Alt+F10");
  expect(focused()).toBe("Text style: Normal text");
});

test("every control has a name, and says its key", async () => {
  await open([paragraph(text("words"))], toolbar);
  for (const one of controls()) expect(one.getAttribute("aria-label") || one.textContent).toBeTruthy();
  expect(dom.button("Bold").getAttribute("aria-keyshortcuts")).toBe("Control+B");
  expect(dom.button("Strikethrough").getAttribute("aria-keyshortcuts")).toBe("Control+Shift+S");
});

test("bold in the text doesn't fold the sidebar of the page", async () => {
  function Side() {
    return <output>{useSidebar().state}</output>;
  }
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  await open(
    [paragraph(text("words"))],
    <SidebarProvider>
      <Side />
    </SidebarProvider>,
  );
  await caretIn("words");
  await act(async () => void editor().commands.selectAll());
  await press("Ctrl+b");
  expect(editor().getHTML()).toContain("<strong>words</strong>");
  expect(document.querySelector("output")?.textContent).toBe("expanded");
});
