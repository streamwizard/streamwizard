import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

const upload = await import("./upload-image");
let calls: string[] = [];
let refuse = "";
/** Holds the upload of this file until it resolves. */
let hold: { name: string; until: Promise<void> } | null = null;
spyOn(upload, "uploadCmsImage").mockImplementation(async (file, { alt, decorative }) => {
  calls.push(file.name);
  if (file.name === hold?.name) await hold.until;
  if (file.name === refuse) return { error: "That image is too big.", asset: null };
  return { error: null, asset: { id: file.name, alt, decorative } as CmsMediaItem };
});
// The test DOM can't read files.
spyOn(await import("@/hooks/use-file-preview"), "useFilePreview").mockReturnValue(null);
const { ImagesUploadDialog } = await import("./images-upload-dialog");

const file = (name: string) => new File(["x"], name, { type: "image/png" });
let added: string[] | null = null;
let closed = 0;

const open = (names: string[], refused: string[] = []) =>
  dom.render(
    <ImagesUploadDialog
      files={names.map(file)}
      refused={refused}
      onClose={() => closed++}
      onUploaded={(assets) => (added = assets.map((asset) => asset.id))}
    />,
  );
const markAllDecorative = () =>
  act(async () => document.querySelectorAll<HTMLElement>("[role=checkbox]").forEach((box) => box.click()));

beforeEach(() => {
  calls = [];
  refuse = "";
  hold = null;
  added = null;
  closed = 0;
});
afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("asks for alt text on every image before anything uploads", async () => {
  await open(["a.png", "b.png"], ["photo.heic can't be added. Save it as JPG first."]);
  expect(dom.text()).toContain("photo.heic can't be added.");
  await dom.click("Add 2 images");
  expect(dom.text().split("Add alt text, or mark it as decorative.")).toHaveLength(3);
  expect(calls).toEqual([]);
});

test("adds all of them at once, in the order they came", async () => {
  await open(["a.png", "b.png", "c.png"]);
  await markAllDecorative();
  await dom.click("Add 3 images");
  expect(added).toEqual(["a.png", "b.png", "c.png"]);
  expect(closed).toBe(1);
});

test("one that fails keeps the rest waiting, and only that one is tried again", async () => {
  refuse = "b.png";
  await open(["a.png", "b.png", "c.png"]);
  await markAllDecorative();
  await dom.click("Add 3 images");
  expect(added).toBeNull();
  expect(dom.text()).toContain("That image is too big.");
  refuse = "";
  await dom.click("Try again");
  expect(calls).toEqual(["a.png", "b.png", "c.png", "b.png"]);
  expect(added).toEqual(["a.png", "b.png", "c.png"]);
});

test("one that fails can be left out", async () => {
  refuse = "b.png";
  await open(["a.png", "b.png", "c.png"]);
  await markAllDecorative();
  await dom.click("Add 3 images");
  await dom.click("Leave out b.png");
  await dom.click("Add 2 images");
  expect(added).toEqual(["a.png", "c.png"]);
});

test("none can be left out while they upload: what goes in is what the list shows", async () => {
  let release = () => {};
  hold = { name: "b.png", until: new Promise((resolve) => (release = resolve)) };
  await open(["a.png", "b.png"]);
  await markAllDecorative();
  await dom.click("Add 2 images");
  const leaveOut = [...document.querySelectorAll<HTMLButtonElement>("[aria-label^='Leave out']")];
  expect(calls).toEqual(["a.png", "b.png"]);
  expect(leaveOut.map((button) => button.disabled)).toEqual([true, true]);
  await act(async () => release());
  expect(added).toEqual(["a.png", "b.png"]);
});
