import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { imageUses } from "@/lib/cms/media/usage";
import { installDom } from "@/lib/test-dom";

// What the library says about where an image is used, and which delete that leads to.

const dom = await installDom();

const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ refresh: () => {} }) }));
const actions = await import("@/actions/cms/media");
let deleted: string[] = [];
spyOn(actions, "deleteCmsAssetAction").mockImplementation(async () => {
  deleted.push("unused");
  return { error: null };
});
spyOn(actions, "deleteCmsAssetFromVersionsAction").mockImplementation(async () => {
  deleted.push("from versions");
  return { error: null };
});
const { MediaLibrary } = await import("./media-library");

const show = (...posts: { title: string; places: string[] }[]) => showLibrary(posts);
const showLibrary = (posts: { title: string; places: string[] }[], uploadsEnabled = true) => {
  const rows = posts.map(({ title, places }) => ({
    asset_id: "a",
    used_by: title,
    type: "blog",
    title,
    status: "draft",
    deleted: false,
    places,
    sections: [],
    versions: 2,
  }));
  const item = {
    id: "a",
    url: "https://cdn.example/cms/a.png",
    fileName: "a.png",
    mimeType: "image/png",
    sizeBytes: 1,
    width: 4,
    height: 3,
    alt: "A",
    decorative: false,
    focus: { x: 50, y: 50 },
    createdAt: "2026-12-22T10:00:00Z",
    uses: imageUses(rows).get("a") ?? [],
  };
  return dom.render(<MediaLibrary items={[item]} total={1} page={1} pageSize={24} uploadsEnabled={uploadsEnabled} />);
};

beforeEach(() => {
  deleted = [];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("lists the posts with a link and the spot, and offers no delete", async () => {
  await show({ title: "Alerts", places: ["cover", "live"] }, { title: "Old", places: ["version"] });
  expect(() => dom.button("Delete a.png")).toThrow();
  await dom.click("Used in 1 place");
  expect([...document.querySelectorAll('[role="dialog"] a')].map((one) => one.getAttribute("href"))).toEqual([
    "/content/Alerts",
    "/content/Old/revisions",
  ]);
  expect(dom.text()).toContain("Cover, live version");
});

test("an image that only old versions have can go, after saying what that costs", async () => {
  await show({ title: "Old", places: ["version"] });
  await dom.click("Delete a.png");
  expect(dom.text()).toContain("If you delete it, restoring one of them leaves a gap.");
  await dom.click("Delete anyway");
  expect(deleted).toEqual(["from versions"]);
});

test("an unused image takes the plain delete", async () => {
  await show();
  expect(dom.text()).toContain("Unused");
  await dom.click("Delete a.png");
  await dom.click("Delete");
  expect(deleted).toEqual(["unused"]);
});

test("replacing says that it changes every post, and is off with uploads", async () => {
  await show({ title: "Alerts", places: ["cover"] });
  await dom.click("Replace a.png");
  expect(dom.text()).toContain("This changes the image in every post, including old versions. Used in 1 place.");
  expect(dom.text()).toContain("The alt text stays: “A”.");
  await dom.click("Cancel");
  await showLibrary([], false);
  expect(() => dom.button("Replace a.png")).toThrow();
});
