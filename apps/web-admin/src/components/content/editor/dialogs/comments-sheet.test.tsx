import { afterAll, afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { act, type ComponentProps } from "react";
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
type Sent = Parameters<typeof actions.addContentCommentAction>[0];
let sent: Sent[] = [];
let add: () => Promise<{ error: string | null }>;
spyOn(actions, "addContentCommentAction").mockImplementation(async (input) => {
  sent.push(input);
  return { ...(await add()), comment: null };
});
spyOn(actions, "deleteContentCommentAction").mockImplementation(async (_post, id) => {
  removed.push(id);
  return { error: null };
});
const { TestComments } = await import("./test-comments");

const comment = (id: string, over: Partial<CmsCommentView> = {}): CmsCommentView => ({
  id,
  body: `Comment ${id}`,
  anchor: null,
  quote: null,
  sectionId: null,
  parentId: null,
  authorId: "admin",
  createdAt: "2026-12-22T10:00:00Z",
  resolvedAt: null,
  deleted: false,
  canDelete: false,
  ...over,
});

const show = (linkedId?: string, about: Omit<ComponentProps<typeof TestComments>, "linkedId"> = {}) =>
  dom.render(<TestComments {...about} linkedId={linkedId} />);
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
  sent = [];
  add = async () => ({ error: null });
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

test("a comment that didn't get through stays, and goes again under the same id", async () => {
  add = async () => {
    throw new TypeError("Failed to fetch");
  };
  await show();
  await type("New comment", "Check the audio part");
  await click("Comment");
  expect(box("New comment")!.value).toBe("Check the audio part");
  expect(page()).toContain("Trying again won't post it twice.");

  // An answer that says no is the same.
  add = async () => ({ error: "Couldn't add the comment." });
  await click("Try again");
  add = async () => ({ error: null });
  await click("Try again");
  expect(sent.map((one) => one.body)).toEqual(Array(3).fill("Check the audio part"));
  expect(sent[0]!.id).toBeTruthy();
  expect(new Set(sent.map((one) => one.id)).size).toBe(1);
  expect(box("New comment")!.value).toBe("");
  expect(page()).not.toContain("Trying again");

  // The same words later are another comment.
  await type("New comment", "Check the audio part");
  await click("Comment");
  expect(sent[3]!.id).not.toBe(sent[0]!.id);
});

test("a changed text is another comment, also after a failure", async () => {
  add = async () => ({ error: "Couldn't add the comment." });
  await show();
  await type("New comment", "First");
  await click("Comment");
  await type("New comment", "Second");
  expect(page()).not.toContain("Trying again");
  await click("Comment");
  expect(sent[1]!.id).not.toBe(sent[0]!.id);
});

test("a reply that failed offers to try again on its own", async () => {
  add = async () => ({ error: "Couldn't add the comment." });
  await show();
  await click("Reply");
  await type("Reply", "Agreed");
  await click("Reply");
  expect(dom.button("Comment")).toBeTruthy();
  await click("Try again");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]!);
});

test("a link scrolls to its comment and marks it for a moment", async () => {
  const scrolled: string[] = [];
  const scroll = spyOn(window.HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    scrolled.push(this.id);
  });
  jest.useFakeTimers();
  try {
    load = async () => ({ error: null, comments: [comment("reply", { parentId: "a" }), comment("a")] });
    await show("reply");
    const marked = () => [...document.querySelectorAll(".ring-2")].map((one) => one.id);
    expect(scrolled).toEqual(["comment-reply"]);
    expect(marked()).toEqual(["comment-reply"]);
    await act(async () => void jest.advanceTimersByTime(5000));
    expect(marked()).toEqual([]);
  } finally {
    jest.useRealTimers();
    scroll.mockRestore();
  }
});

test("a link to a comment that isn't there anymore says so", async () => {
  await show("missing");
  expect(page()).toContain("That comment is gone.");
  await dom.unmount();

  load = async () => ({ error: null, comments: [comment("reply", { parentId: "a" }), comment("a", { deleted: true })] });
  await show("a");
  expect(page()).toContain("That comment is gone.");
  await dom.unmount();

  await show();
  expect(page()).not.toContain("That comment is gone.");
});

const QUOTE = { text: "Open OBS.", before: "First. ", after: "", count: 1, cut: false };

test("a comment on a text goes with its quote, and the next one is about the post again", async () => {
  add = async () => ({ error: "Couldn't add the comment." });
  await show(undefined, { about: { quote: QUOTE, anchor: "audio" }, headings: [{ anchor: "audio", text: "Audio" }] });
  expect(page()).toContain("About this text: Open OBS.");
  expect(document.activeElement).toBe(box("New comment"));
  await type("New comment", "Still true?");
  await click("Comment");
  // It wasn't sent, so all of it is still there.
  expect(page()).toContain("About this text: Open OBS.");
  add = async () => ({ error: null });
  await click("Try again");
  expect(sent[1]).toEqual(sent[0]!);
  expect(sent[0]).toMatchObject({ body: "Still true?", quote: QUOTE, anchor: "audio", parentId: null });

  expect(page()).not.toContain("About this text");
  await type("New comment", "Nice post");
  await click("Comment");
  expect(sent[2]).toMatchObject({ quote: null, anchor: null });
});

test("the same words about another text are another comment", async () => {
  add = async () => ({ error: "Couldn't add the comment." });
  await show(undefined, { about: { quote: QUOTE, anchor: "audio" }, headings: [{ anchor: "audio", text: "Audio" }] });
  await type("New comment", "Still true?");
  await click("Comment");
  await click("Don't quote this text");
  expect(document.activeElement).toBe(box("New comment"));
  // It stays under the heading the text was under.
  expect(document.querySelector("select")!.value).toBe("audio");
  await click("Comment");
  expect(sent[1]).toMatchObject({ body: "Still true?", quote: null, anchor: "audio" });
  expect(sent[1]!.id).not.toBe(sent[0]!.id);
});

test("something without text says that it can't be quoted", async () => {
  await show(undefined, { about: { quote: null, anchor: null, wordless: true } });
  expect(page()).toContain("Only text can be quoted");
});

test("a quote that is there is a button, and one that isn't says why", async () => {
  load = async () => ({
    error: null,
    comments: [
      comment("here", { quote: QUOTE, anchor: "audio" }),
      comment("gone", { quote: { ...QUOTE, text: "<b>Close</b> OBS", cut: true } }),
      comment("twice", { quote: { ...QUOTE, text: "Wait." } }),
    ],
  });
  const asked: unknown[] = [];
  await show(undefined, {
    findQuote: (quote, anchor) => {
      asked.push([quote.text, anchor]);
      if (quote.text === "Open OBS.") return { found: true, part: { doc: null as never }, from: 1, to: 2 };
      return { found: false, why: quote.text === "Wait." ? "unclear" : "gone" };
    },
  });
  expect(asked).toContainEqual(["Open OBS.", "audio"]);
  const thread = (id: string) => document.getElementById(`comment-${id}`)!;
  expect(dom.button("Open OBS.Show in the text")).toBeTruthy();
  expect(thread("gone").textContent).toContain("<b>Close</b> OBS…This text isn't in the post anymore.");
  expect(thread("twice").textContent).toContain("Can't tell where this is now");
  expect(thread("gone").querySelector("blockquote")).toBeTruthy();
  expect(thread("here").querySelector("blockquote")).toBeNull();
});
