import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { installDom } from "@/lib/test-dom";

// Writing the missing alt texts one after the other, with a small library
// behind it that answers two images at a time.

const dom = await installDom();
const PAGE = 2;

const image = (id: string): CmsMediaItem => ({
  ...{ id, url: `https://cdn.example/cms/${id}`, fileName: id, mimeType: "image/png", sizeBytes: 1, width: 4, height: 3 },
  ...{ alt: "", decorative: false, focus: { x: 50, y: 50 }, createdAt: "2026-12-22T10:00:00Z" },
});
let missing: string[] = [];
let saved: unknown[] = [];
let refuse: string | null = null;
let offline = false;

const actions = await import("@/actions/cms/media");
spyOn(actions, "listImagesWithoutAltAction").mockImplementation(async ({ skip }) => {
  if (offline) return { error: "Couldn't load the images. Try again?", items: [], total: 0, nextPage: null };
  const from = Math.floor(skip / PAGE) * PAGE;
  return { error: null, items: missing.slice(from, from + PAGE).map(image), total: missing.length, nextPage: null };
});
spyOn(actions, "updateCmsAssetAction").mockImplementation(async (id, input) => {
  if (refuse) return { error: refuse };
  saved.push([id, input]);
  missing = missing.filter((one) => one !== id);
  return { error: null };
});
spyOn(toast, "error").mockReturnValue(1);
const { FillAltDialog } = await import("./fill-alt-dialog");

const show = (...ids: string[]) => {
  missing = ids;
  return dom.render(<FillAltDialog onClose={() => {}} />);
};
const field = () => document.querySelector("textarea")!;
const write = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field()), "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
const current = () => document.querySelector("label")!.textContent;
const status = () => document.querySelector('[role="status"]')!.textContent;

beforeEach(() => {
  saved = [];
  refuse = null;
  offline = false;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("goes through every image, past the first page, and starts each with an empty field", async () => {
  await show("a", "b", "c");
  expect(status()).toBe("3 to go");
  for (const id of ["a", "b", "c"]) {
    expect(current()).toBe(`Alt text of ${id}`);
    expect(field().value).toBe("");
    expect(field().matches(":focus")).toBe(true);
    await write(`Shows ${id}`);
    await dom.click("Save and next");
  }
  expect(saved).toEqual(["a", "b", "c"].map((id) => [id, { alt: `Shows ${id}`, decorative: false }]));
  expect(status()).toBe("Every image has alt text.");
});

test("a skipped image doesn't come back, and hides none of the others", async () => {
  await show("a", "b", "c", "d");
  await dom.click("Skip");
  await write("Shows b");
  await dom.click("Save and next");
  expect([current(), status()]).toEqual(["Alt text of c", "2 to go"]);
  await dom.click("Skip");
  await dom.click("Skip");
  expect(status()).toBe("That's all of them. You skipped 3.");
});

test("needs a text or the decorative mark, and stays on an image that wasn't saved", async () => {
  await show("a");
  expect(dom.button("Save and next").disabled).toBe(true);
  await act(async () => document.querySelector<HTMLElement>("[role=checkbox]")!.click());
  refuse = "That image doesn't exist anymore.";
  await dom.click("Save and next");
  expect(current()).toBe("Alt text of a");
  refuse = null;
  await dom.click("Save and next");
  expect(saved).toEqual([["a", { alt: "", decorative: true }]]);
});

test("a failed load isn't the same as nothing left", async () => {
  offline = true;
  await show("a");
  expect(status()).toBe("The images didn't load.");
  offline = false;
  await dom.click("Try again");
  expect(current()).toBe("Alt text of a");
});

test("nor is one that fails halfway", async () => {
  await show("a", "b", "c");
  offline = true;
  await dom.click("Skip");
  await dom.click("Skip");
  expect(status()).toBe("The images didn't load.");
  offline = false;
  await dom.click("Try again");
  expect(current()).toBe("Alt text of c");
});
