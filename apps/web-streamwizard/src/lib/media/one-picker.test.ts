import { expect, test } from "bun:test";
import { Glob } from "bun";

const COMPONENTS = new URL("../../components/", import.meta.url).pathname;
/** What a window to pick or upload a file is made of. */
const PICKER_PARTS = /import[^;]*\b(listAssets|useMediaUploads)\b[^;]*from/;
const ALLOWED = [
  "media/media-page.tsx",
  "shared/media/asset-picker-dialog.tsx",
  "shared/media/asset-picker.tsx",
  // Lists the uploaded fonts between the Google ones. Adding one opens the window.
  "overlays/inspector-fields/google-font-select.tsx",
];

test("there is one window to pick or upload a file: AssetPickerDialog", async () => {
  const found: string[] = [];
  for await (const path of new Glob("**/*.{ts,tsx}").scan(COMPONENTS)) {
    if (PICKER_PARTS.test(await Bun.file(COMPONENTS + path).text())) found.push(path);
  }
  expect(found.filter((path) => !ALLOWED.includes(path))).toEqual([]);
  expect(found).toContain("shared/media/asset-picker.tsx");
});
