import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import type { FocusPoint } from "@repo/cms/focus-point";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { installDom } from "@/lib/test-dom";

// What replacing an image says about its focus point: up front, and once it has moved.

const dom = await installDom();

const item = (focus: FocusPoint): CmsMediaItem & { uses: [] } => ({
  ...{ id: "a", url: "https://cdn.example/cms/a.png", fileName: "a.png", mimeType: "image/png", sizeBytes: 1 },
  ...{ width: 4, height: 3, alt: "A", decorative: false, createdAt: "2026-12-22T10:00:00Z", uses: [] },
  focus,
});
const LEFT = { x: 20, y: 50 };
const MIDDLE = { x: 50, y: 50 };

spyOn(await import("@/hooks/use-file-preview"), "useFilePreview").mockReturnValue(null);
const uploads = await import("./upload-from-dialog");
const upload = spyOn(uploads, "uploadFromDialog");
const said = spyOn(toast, "success").mockReturnValue(1);
const { ReplaceImageDialog } = await import("./replace-image-dialog");

const show = (focus: FocusPoint) => dom.render(<ReplaceImageDialog item={item(focus)} onClose={() => {}} />);
const replace = async () => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "b.png", { type: "image/png" })] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await dom.click("Replace everywhere");
};

beforeEach(() => said.mockClear());
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("mentions the focus point only when someone set one", async () => {
  await show(MIDDLE);
  expect(dom.text()).not.toContain("focus point");
  await dom.unmount();
  await show(LEFT);
  expect(dom.text()).toContain("The focus point stays if the new file has the same shape.");
});

test("says when the focus point went back to the middle", async () => {
  upload.mockResolvedValue({ error: null, asset: item(MIDDLE) });
  await show(LEFT);
  await replace();
  expect(said.mock.calls).toEqual([["Replaced. The focus point is back in the middle."]]);
});

test("and not when it stayed", async () => {
  upload.mockResolvedValue({ error: null, asset: item(LEFT) });
  await show(LEFT);
  await replace();
  expect(said.mock.calls).toEqual([["Replaced."]]);
});
