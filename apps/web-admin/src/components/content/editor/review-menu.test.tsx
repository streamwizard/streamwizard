import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { emptyDraft, type ContentDraft } from "@/lib/cms/draft";
import type { Review } from "@/lib/cms/review";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

let calls: string[] = [];
const actions = await import("@/actions/cms/comments");
spyOn(actions, "setContentReviewStateAction").mockImplementation(async (_post, state) => {
  calls.push(state);
  return { error: null };
});
const { ReviewMenu } = await import("./review-menu");

const NONE: Review = { state: "none", reviewedAt: null, outdated: false };
const APPROVED: Review = { state: "approved", reviewedAt: "2026-12-22T10:00:00+00:00", outdated: false };
const first: ContentDraft = { ...emptyDraft(), title: "First" };

const show = (review: Review, draft: ContentDraft, saves = true) =>
  dom.render(
    <ReviewMenu
      contentId="post"
      review={review}
      draft={draft}
      flushThen={async (job) => {
        calls.push("save");
        return saves ? job() : null;
      }}
      start={(job) => void job()}
      disabled={false}
    />,
  );
const label = () => document.querySelector("button")!.textContent;
const choose = async (name: string) => {
  const press = (target: Element) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  await press(document.querySelector("button")!);
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent === name);
  if (!item) throw new Error(`"${name}" isn't offered`);
  await press(item);
};

beforeEach(() => {
  calls = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("editing after a review shows, and it can be given again", async () => {
  await show(APPROVED, first);
  expect(label()).toBe("Looks good");
  await show(APPROVED, { ...first });
  expect(label()).toBe("Looks good");

  const edited = { ...first, title: "Second" };
  await show(APPROVED, edited);
  expect(label()).toBe("Looks good, before the last edits");

  await choose("Looks good");
  expect(label()).toBe("Looks good");
});

test("what's on screen is saved before the review is stored", async () => {
  await show(NONE, first);
  await choose("Looks good");
  expect(calls).toEqual(["save", "approved"]);
});

test("no review is stored when the text on screen couldn't be saved", async () => {
  await show(NONE, first, false);
  await choose("Looks good");
  expect(calls).toEqual(["save"]);
  expect(label()).toBe("Not in review");
});

test("a fresh page wins, like after publishing", async () => {
  await show(NONE, first);
  await choose("Looks good");
  expect(label()).toBe("Looks good");
  await show({ ...NONE }, first);
  expect(label()).toBe("Not in review");
});
