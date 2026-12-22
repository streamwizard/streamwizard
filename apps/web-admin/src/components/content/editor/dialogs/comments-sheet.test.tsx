import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";
import type { CmsCommentView } from "@/types/cms";

// The sheet in a small DOM, with the server actions answered from here.

const dom = await installDom();
const { click, text: page } = dom;

type Loaded = { error: string | null; comments: CmsCommentView[] };
let load: () => Promise<Loaded>;
let removed: string[] = [];

const actions = await import("@/actions/cms/comments");
spyOn(actions, "listContentCommentsAction").mockImplementation(() => load());
spyOn(actions, "addContentCommentAction").mockImplementation(async () => ({ error: null, comment: null }));
spyOn(actions, "deleteContentCommentAction").mockImplementation(async (_post, id) => {
  removed.push(id);
  return { error: null };
});
const { CommentsSheet } = await import("./comments-sheet");

const comment = (id: string, over: Partial<CmsCommentView> = {}): CmsCommentView => ({
  id,
  body: `Comment ${id}`,
  anchor: null,
  sectionId: null,
  parentId: null,
  authorId: "admin",
  createdAt: "2026-12-22T10:00:00Z",
  resolvedAt: null,
  deleted: false,
  canDelete: false,
  ...over,
});

const show = () => dom.render(<CommentsSheet contentId="post" open onOpenChange={() => {}} headings={[]} />);
const box = (label: string) => document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
const type = (label: string, text: string) =>
  act(async () => {
    const field = box(label)!;
    // Past React's own value tracking, like a keystroke.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  removed = [];
  load = async () => ({ error: null, comments: [comment("a")] });
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("sending a reply leaves a half-written new comment alone, and the other way around", async () => {
  await show();
  await type("New comment", "Still writing this");
  await click("Reply");
  await type("Reply", "Agreed");
  await click("Reply");
  expect(box("New comment")!.value).toBe("Still writing this");
  expect(box("Reply")).toBeNull();

  await click("Reply");
  expect(box("Reply")!.value).toBe("");
  await type("Reply", "And another thing");
  await click("Comment");
  expect(box("New comment")!.value).toBe("");
  expect(box("Reply")!.value).toBe("And another thing");
});

test("a failed load says so and can be tried again", async () => {
  load = async () => ({ error: "Couldn't load the comments.", comments: [] });
  await show();
  expect(page()).toContain("Couldn't load the comments.");
  expect(page()).not.toContain("Loading…");

  load = async () => ({ error: null, comments: [comment("a")] });
  await click("Try again");
  expect(page()).toContain("Comment a");
  expect(page()).not.toContain("Couldn't load");
});

test("a deleted comment keeps its replies on screen, oldest first", async () => {
  load = async () => ({
    error: null,
    comments: [
      comment("second", { parentId: "a" }),
      comment("first", { parentId: "a" }),
      comment("a", { body: "", deleted: true }),
    ],
  });
  await show();
  expect(page()).toMatch(/Deleted comment.*Comment first.*Comment second/);
});

test("deleting asks first, and is only offered where it can work", async () => {
  load = async () => ({
    error: null,
    comments: [comment("reply", { parentId: "a" }), comment("a", { canDelete: true })],
  });
  await show();
  expect(document.querySelectorAll('[aria-label="Delete this comment"]')).toHaveLength(1);
  await click("Delete this comment");
  expect(removed).toEqual([]);
  expect(page()).toContain("The replies stay");
  await click("Delete");
  expect(removed).toEqual(["a"]);
});
