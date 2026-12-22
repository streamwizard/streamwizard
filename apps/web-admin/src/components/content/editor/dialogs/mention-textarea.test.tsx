import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { SWRConfig } from "swr";
import { installDom } from "@/lib/test-dom";
import type { CmsMentionOption } from "@/types/cms";

// The comment box inside its sheet: Escape has to close the right one.

const dom = await installDom();
const { text: page } = dom;

let sent: string[] = [];
let closed = 0;
const admins: CmsMentionOption[] = [
  { id: "1", name: "lee", avatarUrl: null, problem: null },
  { id: "2", name: "leeroy", avatarUrl: null, problem: "no-discord" },
  { id: "3", name: "sam", avatarUrl: null, problem: null },
];

const comments = await import("@/actions/cms/comments");
spyOn(comments, "listContentCommentsAction").mockImplementation(async () => ({ error: null, comments: [] }));
spyOn(comments, "addContentCommentAction").mockImplementation(async (input) => {
  sent.push(input.body);
  return { error: null, comment: null };
});
const people = await import("@/actions/cms/people");
spyOn(people, "listMentionableAdminsAction").mockImplementation(async () => ({ error: null, admins }));
const { CommentsSheet } = await import("./comments-sheet");

const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;
const options = () => [...document.querySelectorAll('[role="option"]')];
const selected = () => document.querySelector('[aria-selected="true"]')?.id;
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box()), "value")!.set!.call(box(), text);
    box().setSelectionRange(text.length, text.length);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = (key: string) =>
  act(async () => void box().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

beforeEach(async () => {
  sent = [];
  closed = 0;
  await dom.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <CommentsSheet contentId="post" open onOpenChange={() => closed++} headings={[]} />
    </SWRConfig>,
  );
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("@ lists the admins, and says who won't be notified", async () => {
  await type("Hi @");
  expect(options()).toHaveLength(3);
  await type("Hi @lee");
  expect(options()).toHaveLength(2);
  expect(options()[0]!.textContent).not.toContain("notified");
  expect(options()[1]!.textContent).toContain("won't be notified");
  await type("Hi @nobody");
  expect(options()).toHaveLength(0);
});

test("the arrow keys and Enter put a name in, ready to type on", async () => {
  await type("Hi @le");
  const first = selected();
  await press("ArrowDown");
  expect(selected()).not.toBe(first);
  expect(box().getAttribute("aria-activedescendant")).toBe(selected()!);
  await press("ArrowDown");
  expect(selected()).toBe(first);
  await press("Enter");
  expect(box().value).toBe("Hi @lee ");
  expect(box().selectionStart).toBe("Hi @lee ".length);
  expect(options()).toHaveLength(0);
});

test("a click works too, and the name is sent as text", async () => {
  await type("@sa");
  await act(async () => (options()[0] as HTMLElement).click());
  await dom.click("Comment");
  expect(sent).toEqual(["@sam "]);
});

test("Escape closes the list first, then the sheet", async () => {
  await type("@le");
  await press("Escape");
  expect(options()).toHaveLength(0);
  expect(closed).toBe(0);
  // Still the same "@", so it stays closed.
  await type("@lee");
  expect(options()).toHaveLength(0);
  await press("Escape");
  expect(closed).toBe(1);
  expect(page()).toContain("Comments");
});
