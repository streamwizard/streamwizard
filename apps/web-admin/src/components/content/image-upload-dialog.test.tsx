import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { installDom } from "@/lib/test-dom";

// Uploading a file that is in the library already. The library and the upload
// itself are answered from here.

const dom = await installDom();
// The preview isn't looked at here.
const realReader = globalThis.FileReader;
globalThis.FileReader = class {
  readAsDataURL() {}
} as never;

const image = (id: string, alt = "The OBS settings"): CmsMediaItem => ({
  id,
  url: `https://cdn.example/cms/${id}.png`,
  fileName: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 1,
  width: 4,
  height: 3,
  alt,
  decorative: alt === "",
  focus: { x: 50, y: 50 },
  createdAt: "2026-12-22T10:00:00Z",
});

/** What the library answers, one after the other; the last one stays. */
let library: (CmsMediaItem | null | Error)[] = [];
let uploads = 0;
let used: string[] = [];
let closed = 0;

const actions = await import("@/actions/cms/media");
spyOn(actions, "findCmsImageAction").mockImplementation(async () => {
  const answer = library.length > 1 ? library.shift()! : (library[0] ?? null);
  if (answer instanceof Error) throw answer;
  return { error: null, asset: answer };
});
const uploader = await import("./upload-image");
spyOn(uploader, "uploadCmsImage").mockImplementation(async () => {
  uploads += 1;
  return { error: null, asset: image("new") };
});
const { ImageUploadDialog } = await import("./image-upload-dialog");

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
async function show({ defaultAlt = "A new alt", existing }: Partial<Parameters<typeof ImageUploadDialog>[0]> = {}) {
  await dom.render(
    <ImageUploadDialog
      open
      onOpenChange={() => void (closed += 1)}
      purpose="content"
      defaultAlt={defaultAlt}
      initialFile={new File(["picture"], "a.png", { type: "image/png" })}
      onUploaded={(asset) => used.push(asset.id)}
      existing={existing}
    />,
  );
  await settle();
}
const press = async (name: string) => {
  await dom.click(name);
  await settle();
};

const NOTICE = "This image is already in the library.";

beforeEach(() => {
  library = [null];
  uploads = 0;
  used = [];
  closed = 0;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  globalThis.FileReader = realReader;
  await dom.restore();
});

test("offers the image that is there, with its alt text", async () => {
  library = [image("known")];
  await show();
  expect(dom.text()).toContain(NOTICE);
  expect(dom.text()).toContain("Its alt text is “The OBS settings”. Check that it fits here too.");
  await press("Use it");
  expect([used, uploads, closed]).toEqual([["known"], 0, 1]);
});

test("uploads it again when they want that", async () => {
  library = [image("known", "")];
  await show();
  expect(dom.text()).toContain("marked as decorative");
  await press("Upload anyway");
  expect([used, uploads]).toEqual([["new"], 1]);
});

test("Upload anyway without an alt text goes there first", async () => {
  library = [image("known")];
  await show({ defaultAlt: "" });
  await press("Upload anyway");
  expect(uploads).toBe(0);
  expect(dom.text()).not.toContain(NOTICE);
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
});

test("looks once more before the upload: someone may have just added it", async () => {
  library = [null, image("known")];
  await show();
  expect(dom.text()).not.toContain(NOTICE);
  await press("Upload");
  expect(dom.text()).toContain(NOTICE);
  expect(uploads).toBe(0);
});

test("a check that fails doesn't stop the upload", async () => {
  library = [new Error("offline")];
  await show();
  await press("Upload");
  expect([used, uploads]).toEqual([["new"], 1]);
});

test("the library page shows the image instead of using it", async () => {
  library = [image("known")];
  const shown: string[] = [];
  await show({ existing: { label: "Show it", use: (one) => shown.push(one.id) } });
  await press("Show it");
  expect([shown, used]).toEqual([["known"], []]);
});
