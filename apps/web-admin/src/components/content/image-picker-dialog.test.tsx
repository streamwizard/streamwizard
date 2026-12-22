import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { installDom } from "@/lib/test-dom";

// The picker in a small DOM, with the library answered from here.

const dom = await installDom();

const image = (name: string): CmsMediaItem => ({
  id: name,
  url: `https://cdn.example/cms/2026/12/${name}/shot.png`,
  fileName: `${name}.png`,
  mimeType: "image/png",
  sizeBytes: 5_000_000,
  width: 2560,
  height: 1440,
  alt: "",
  decorative: true,
  focus: { x: 50, y: 50 },
  createdAt: "2026-12-22T10:00:00Z",
});

let saved: unknown[] = [];
type Answer = Awaited<ReturnType<typeof actions.listCmsMediaAction>>;
const page = (names: string[], nextPage: number | null, total = names.length): Answer => ({
  error: null,
  items: names.map(image),
  total,
  nextPage,
});

let asked: [number, string | undefined][] = [];
let answer: (page: number, search?: string) => Answer;

const actions = await import("@/actions/cms/media");
spyOn(actions, "listCmsMediaAction").mockImplementation(async (number, search) => {
  asked.push([number, search]);
  return answer(number, search);
});
spyOn(actions, "updateCmsAssetAction").mockImplementation(async (id, input) => {
  saved.push([id, input]);
  return { error: null };
});
const { ImagePickerDialog } = await import("./image-picker-dialog");

let picked: string[] = [];
let pickedAlt: string[] = [];
const pick = (one: CmsMediaItem) => {
  picked.push(one.id);
  pickedAlt.push(one.alt);
};
const show = (open = true, purpose: "content" | "avatar" = "content") =>
  dom.render(<ImagePickerDialog open={open} onOpenChange={() => {}} purpose={purpose} onPick={pick} />);
const names = () => [...document.querySelectorAll("li")].map((one) => one.textContent);
const type = (selector: string, text: string) =>
  act(async () => {
    const field = document.querySelector<HTMLInputElement>(selector)!;
    // Past React's own value tracking, like a keystroke.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const search = async (text: string) => {
  await type('input[aria-label="Search images"]', text);
  await dom.click("Search");
};

beforeEach(() => {
  asked = [];
  picked = [];
  pickedAlt = [];
  saved = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("Load more reaches the last image, and shows none twice", async () => {
  // "b" is on both pages: an image uploaded in between moved it down.
  answer = (number) => (number === 1 ? page(["a", "b"], 2, 4) : page(["b", "c"], null, 4));
  await show();
  expect(names()).toEqual(["a.png", "b.png"]);
  expect(dom.text()).toContain("2 of 4 images");
  await dom.click("Load more");
  expect(names()).toEqual(["a.png", "b.png", "c.png"]);
  expect(() => dom.button("Load more")).toThrow();
  await dom.click("c.png");
  expect(picked).toEqual(["c"]);
});

test("Load more goes on with the search that is shown", async () => {
  answer = (number, term) => (term ? page([`${term}-${number}`], number + 1, 9) : page(["a"], 2, 9));
  await show();
  await search(" obs ");
  expect(names()).toEqual(["obs-1.png"]);
  await dom.click("Load more");
  expect(names()).toEqual(["obs-1.png", "obs-2.png"]);
  expect(asked).toEqual([
    [1, ""],
    [1, "obs"],
    [2, "obs"],
  ]);
});

test("says when a search has no matches, and starts over when it opens again", async () => {
  answer = (_, term) => (term ? page([], null) : page(["a"], null));
  await show();
  await search("nothing");
  expect(dom.text()).toContain("No images match “nothing”.");
  await show(false);
  await show();
  expect(names()).toEqual(["a.png"]);
  expect(document.querySelector("input")!.value).toBe("");
});

test("a failed load isn't an empty library", async () => {
  answer = () => ({ error: "Couldn't load the images. Try again?", items: [], total: 0, nextPage: null });
  await show();
  expect(dom.text()).not.toContain("No images yet.");
  answer = () => page(["a"], null);
  await dom.click("Try again");
  expect(names()).toEqual(["a.png"]);
});

test("shows a small copy, not the original", async () => {
  answer = () => page(["a"], null);
  await show();
  const shown = document.querySelector("li img")!;
  expect(shown.getAttribute("src")).toStartWith("/_next/image?url=");
  expect(shown.getAttribute("srcset")).toContain("w=256&");
  expect(shown.getAttribute("loading")).toBe("lazy");
});

test("an image without alt text gets it first, and then goes in the post", async () => {
  const bare = { ...image("a"), decorative: false };
  answer = () => ({ ...page(["a"], null), items: [bare] });
  await show();
  await dom.click("a.png");
  expect(picked).toEqual([]);
  expect(dom.text()).toContain("This image has no alt text yet.");
  await type("textarea", " OBS settings ");
  await dom.click("Save");
  expect(saved).toEqual([["a", { alt: " OBS settings ", decorative: false }]]);
  expect([picked, pickedAlt]).toEqual([["a"], ["OBS settings"]]);
});

test("an avatar doesn't need its own alt text", async () => {
  answer = () => ({ ...page(["a"], null), items: [{ ...image("a"), decorative: false }] });
  await show(true, "avatar");
  await dom.click("a.png");
  expect(picked).toEqual(["a"]);
});
