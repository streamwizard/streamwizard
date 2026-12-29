import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AssetPicker } from "@/components/shared/media/asset-picker";
import type { AssetListing } from "@/types/media";
import { MediaPage } from "./media-page";

const MB = 1024 * 1024;
const EMPTY: AssetListing = { files: [], folders: [], used_bytes: 25 * MB, quota_bytes: 100 * MB };
const FILLED: AssetListing = {
  ...EMPTY,
  folders: [{ id: "alerts", name: "Alerts", parent_folder_id: null }],
  files: ["logo", "ding"].map((id, i) => ({
    id,
    file_name: i === 0 ? "logo.png" : "ding.mp3",
    kind: i === 0 ? "image" : "audio",
    mime_type: "",
    size_bytes: 10,
    url: `https://cdn.example.com/${id}`,
    created_at: "2027-01-01T00:00:00Z",
    folder_id: i === 0 ? null : "alerts",
  })),
};
const show = (listing: AssetListing | null) => renderToStaticMarkup(<MediaPage initialListing={listing} />);

test("shows how much of the storage is used", () => {
  const html = show(EMPTY);
  expect(html).toContain("25.0 MB of 100.0 MB used");
  expect(html).toContain('role="progressbar"');
  expect(html).toContain("Nothing here yet");
});

test("a usage that couldn't be read is not shown as 0", () => {
  const html = show({ ...EMPTY, used_bytes: null });
  expect(html).toContain("— of 100.0 MB used");
  expect(html).not.toContain('role="progressbar"');
});

test("a library that couldn't be read doesn't look empty", () => {
  const html = show(null);
  expect(html).toContain("Couldn&#x27;t load your media.");
  expect(html).toContain("Try again");
  expect(html).not.toContain("Nothing here yet");
});

test("the top level shows its own files, and the folders with what is in them", () => {
  const html = show(FILLED);
  expect(html).toContain("logo.png");
  expect(html).not.toContain("ding.mp3");
  expect(html).toContain("Alerts");
  expect(html).toContain("1 file");
});

test("a picker for one kind of file counts only those", () => {
  const html = renderToStaticMarkup(
    <AssetPicker listing={FILLED} onListing={() => {}} onSelect={() => {}} kindFilter={["image"]} />,
  );
  expect(html).toContain("logo.png");
  expect(html).toContain("Empty");
  expect(html).not.toContain("Type of file");
  expect(html).toContain('accept="image/*"');
  expect(html).toContain("Images, up to 10MB each.");
});
