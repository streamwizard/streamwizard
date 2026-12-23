import { afterAll, afterEach, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import { paragraph, testEditor, text } from "../test-editor";

const dom = await installDom();
const { editor, changes, open, caretIn, press } = await testEditor(dom);

afterEach(() => dom.unmount());
afterAll(() => dom.restore());

const field = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
/** The result a screen reader reads out while the caret stays in the field. */
const current = () => {
  const result = document.getElementById(field().getAttribute("aria-activedescendant") ?? "");
  expect(result?.getAttribute("aria-selected") ?? "true").toBe("true");
  return result?.querySelector("span")?.textContent;
};
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
const openDialog = async () => {
  await open([paragraph(text("words"))]);
  await caretIn("words");
  await press("Ctrl+k");
  await act(async () => field().focus());
};

test("the arrows go through the results and round, and Enter picks", async () => {
  await openDialog();
  await type("clip");
  expect(current()).toBe("Clip tips");
  await press("ArrowDown");
  expect(current()).toBe("Clip contest");
  await press("ArrowDown");
  expect(current()).toBe("Clip tips");
  await press("ArrowUp");
  expect(current()).toBe("Clip contest");
  await act(async () => field().form!.requestSubmit());
  await press("Shift"); // The dialog closes and the bars look again.
  expect(editor().getHTML()).toContain('href="/blog/clip-contest"');
  expect(editor().getHTML()).toContain('data-post-id="aaaaaaaa-0000-4000-8000-000000000002"');
});

test("a link from before a rename shows where it goes now, and Apply alone changes nothing", async () => {
  const renamed = text("words", "/blog/old-name#rules");
  renamed.marks![0]!.attrs!.postId = "aaaaaaaa-0000-4000-8000-000000000002";
  await open([paragraph(renamed)]);
  await caretIn("words");
  await press("Ctrl+k");
  expect(field().value).toBe("/blog/clip-contest#rules");
  await act(async () => field().form!.requestSubmit());
  await press("Shift");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(changes()).toBe(0);
});

test("other words start at the best result again", async () => {
  await openDialog();
  await type("clip");
  await press("ArrowDown");
  await type("clip t");
  expect(current()).toBe("Clip tips");
  await type("nothing like it");
  expect(current()).toBeUndefined();
  expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toStartWith("Nothing matches.");
});

test("the results are no Tab stops: the next one is the text to show", async () => {
  await openDialog();
  await type("clip");
  const results = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(results.map((one) => one.tabIndex)).toEqual([-1, -1]);
});
