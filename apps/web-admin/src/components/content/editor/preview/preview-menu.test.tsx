import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { installDom } from "@/lib/test-dom";
import type { CmsPreviewLink } from "@/types/cms";

const dom = await installDom();

const link = (id: string, label: string | null, lastOpenedAt: string | null = null): CmsPreviewLink => ({
  id,
  label,
  madeBy: "Alex",
  expiresAt: "2026-12-28T14:00:00+00:00",
  lastOpenedAt,
});

let links: CmsPreviewLink[] = [];
const actions = await import("@/actions/cms/preview");
spyOn(actions, "listPreviewLinksAction").mockImplementation(async () => ({ error: null, links }));
const revokeAll = spyOn(actions, "revokeAllPreviewLinksAction").mockImplementation(async () => ({ error: null }));
spyOn(actions, "revokePreviewLinkAction").mockImplementation(async () => ({ error: null }));
const { PreviewMenu } = await import("./preview-menu");

const open = async (live = false) => {
  await dom.render(<PreviewMenu contentId="post" live={live} flush={async () => true} readOnly={false} canShare />);
  await dom.click("Share a preview link");
};
const canTurnOffAll = () => [...document.querySelectorAll("button")].some((one) => one.textContent === "Turn off all");

beforeEach(() => {
  revokeAll.mockClear();
  links = [link("1", "Review by Sam", "2026-12-22T09:12:00+00:00"), link("2", null)];
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("each link says what it's for, who made it and whether it was opened", async () => {
  await open();
  const rows = [...document.querySelectorAll("li")].map((row) => row.textContent);
  expect(rows[0]).toMatch(/^Review by SamMade by Alex · Until .+ · Last opened /);
  expect(rows[1]).toMatch(/^Shared linkMade by Alex · Until .+ · Not opened yet$/);
});

test("turns off all of them at once, when there are two or more", async () => {
  await open();
  await dom.click("Turn off all");
  expect(revokeAll).toHaveBeenCalledWith("post");
  expect(dom.text()).toContain("None.");
});

test("one link has only its own button", async () => {
  await open();
  await dom.click('Turn off the link "Review by Sam"');
  expect(document.querySelectorAll("li")).toHaveLength(1);
  expect(canTurnOffAll()).toBe(false);
});

test("says that a link to a live post also shows later drafts", async () => {
  const note = "It keeps showing new drafts after you publish, until it expires.";
  await open();
  expect(dom.text()).not.toContain(note);
  await dom.unmount();
  await open(true);
  expect(dom.text()).toContain(note);
});
