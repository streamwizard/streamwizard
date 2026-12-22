import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { installDom } from "@/lib/test-dom";

// Setting the focus point of an image without a mouse. Clicking and dragging
// need a real layout, which this DOM doesn't have.

const dom = await installDom();

const actions = await import("@/actions/cms/media");
let saved: unknown[] = [];
spyOn(actions, "updateCmsAssetFocusAction").mockImplementation(async (input) => {
  saved.push(input);
  return { error: null };
});
const { FocusDialog } = await import("./focus-dialog");

const item: CmsMediaItem = {
  ...{ id: "a", url: "https://cdn.example/cms/a.png", fileName: "a.png", mimeType: "image/png", sizeBytes: 1 },
  ...{ width: 4, height: 3, alt: "A", decorative: false, createdAt: "2026-12-22T10:00:00Z" },
  focus: { x: 95, y: 2 },
};
let closed: boolean[] = [];

const slider = (direction: string) =>
  document.querySelector<HTMLInputElement>(`input[aria-label="Focus point, ${direction}"]`)!;
const press = (key: string, shiftKey = false) =>
  act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
  });
const read = () => [slider("left to right"), slider("top to bottom")].map((one) => one.getAttribute("aria-valuetext"));

beforeEach(async () => {
  saved = [];
  closed = [];
  await dom.render(<FocusDialog item={item} onClose={(done) => closed.push(done)} />);
  await act(async () => slider("left to right").focus());
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("the arrow keys move the point, up to the edges of the image", async () => {
  expect(read()).toEqual(["95% from the left", "2% from the top"]);
  await press("ArrowLeft");
  await press("ArrowLeft", true);
  expect(read()).toEqual(["84% from the left", "2% from the top"]);
  await press("ArrowUp", true);
  expect(read()).toEqual(["84% from the left", "0% from the top"]);
  await press("ArrowRight", true);
  await press("ArrowRight", true);
  expect(read()).toEqual(["100% from the left", "0% from the top"]);
});

test("the slider that moved has the focus, so a screen reader reads that one", async () => {
  await press("ArrowDown");
  expect(slider("top to bottom").matches(":focus")).toBe(true);
  await press("ArrowLeft");
  expect(slider("left to right").matches(":focus")).toBe(true);
});

test("shows every crop with the new point, and saves it", async () => {
  await press("ArrowDown", true);
  const crops = [...document.querySelectorAll<HTMLImageElement>("li img")].map((one) => one.style.objectPosition);
  expect(crops).toEqual(Array(3).fill("95% 12%"));
  await dom.click("Save");
  expect(saved).toEqual([{ id: "a", x: 95, y: 12 }]);
  expect(closed).toEqual([true]);
});

test("goes back to the middle in one step", async () => {
  await dom.click("Back to the middle");
  expect(read()).toEqual(["50% from the left", "50% from the top"]);
});
