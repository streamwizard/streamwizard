import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { LinkedFrom } from "@/lib/cms/publish/linked-from";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

type Answer = { error: string | null; linked: LinkedFrom | null };
let lookup: () => Promise<Answer>;
const actions = await import("@/actions/cms/links");
spyOn(actions, "linkedFromAction").mockImplementation(() => lookup());
const { LinkedFromList, TakeDownCheck } = await import("./linked-from");

const show = () =>
  dom.render(
    <TakeDownCheck contentId="post">
      {({ checking, breaks }) => <button disabled={checking}>{breaks ? "Take it down anyway" : "Unpublish"}</button>}
    </TakeDownCheck>,
  );
const FAILED: Answer = { error: "Couldn't check which posts link here.", linked: null };
const NOTHING: Answer = { error: null, linked: { live: true, posts: [], pinned: [] } };

beforeEach(() => {
  lookup = async () => NOTHING;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("the dialog lists the posts whose links break, and still lets you", async () => {
  lookup = async () => ({
    error: null,
    linked: {
      live: true,
      posts: [{ id: "a", type: "guide", title: "Set up alerts", status: "published", place: "live" }],
      pinned: [],
    },
  });
  await show();
  expect(dom.text()).toContain("1 live post links to this one. That link stops working.");
  expect(document.querySelector("a")!.getAttribute("href")).toBe("/content/a");
  expect(dom.button("Take it down anyway").disabled).toBe(false);
});

test("the button waits for the answer, and a failed lookup frees it again", async () => {
  let answer: (value: Answer) => void = () => {};
  lookup = () => new Promise((resolve) => (answer = resolve));
  await show();
  expect(dom.button("Unpublish").disabled).toBe(true);

  answer(FAILED);
  await show();
  expect(dom.text()).toContain("Couldn't check which posts link here.");
  expect(dom.button("Unpublish").disabled).toBe(false);
});

test("a request that never got through counts as a failed lookup", async () => {
  lookup = () => Promise.reject(new Error("Failed to fetch"));
  await show();
  expect(dom.text()).toContain("Couldn't check which posts link here.");
  expect(dom.button("Unpublish").disabled).toBe(false);
});

test("the Details tab never calls a failed lookup \"no links\", and can try again", async () => {
  lookup = async () => FAILED;
  await dom.render(<LinkedFromList contentId="post" />);
  expect(dom.text()).toContain("Couldn't check which posts link here.");
  expect(dom.text()).not.toContain("No other post links here.");

  lookup = async () => NOTHING;
  await dom.click("Try again");
  expect(dom.text()).toBe("No other post links here.");
});
