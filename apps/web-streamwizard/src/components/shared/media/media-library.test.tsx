import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AssetListing } from "@/types/media";
import { MediaLibrary } from "./media-library";

const MB = 1024 * 1024;
const show = (listing: AssetListing | null) => renderToStaticMarkup(<MediaLibrary initialListing={listing} />);

test("shows how much of the storage is used", () => {
  const html = show({ files: [], used_bytes: 25 * MB, quota_bytes: 100 * MB });
  expect(html).toContain("25.0 MB / 100.0 MB");
  expect(html).toContain('role="progressbar"');
  expect(html).toContain("Nothing here yet");
});

test("a usage that couldn't be read is not shown as 0", () => {
  const html = show({ files: [], used_bytes: null, quota_bytes: 100 * MB });
  expect(html).toContain("— / 100.0 MB");
  expect(html).not.toContain('role="progressbar"');
});

test("a library that couldn't be read doesn't look empty", () => {
  const html = show(null);
  expect(html).toContain("Couldn&#x27;t load your media.");
  expect(html).not.toContain("Nothing here yet");
});
