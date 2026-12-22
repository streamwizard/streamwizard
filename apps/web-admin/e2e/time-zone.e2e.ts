import type { Page } from "@playwright/test";
import { storedPost } from "./support/posts";
import { expect, test } from "./support/test";

// 5:45 ahead of UTC: a time in UTC, or in whole hours, can't pass for a local one.
const ZONE = "Asia/Kathmandu";
test.use({ timezoneId: ZONE });

/** Every moment on the page, against what the clock in this zone says then. */
async function expectLocalTimes(page: Page) {
  const times = page.locator("main time[datetime]");
  await expect(times.first()).toBeVisible();
  for (const time of await times.all()) {
    const moment = new Date((await time.getAttribute("datetime")) ?? "");
    const clock = moment.toLocaleTimeString("en-GB", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" });
    // The short ones, like "5m ago", have the full time in their title.
    await expect.poll(async () => `${await time.innerText()} ${await time.getAttribute("title")}`).toContain(clock);
  }
}

test("11. every time is local in another time zone", { tag: "@pr" }, async ({ page, editor, post }) => {
  await editor.open(post.editorUrl);
  await editor.write(" A version to list.");
  await page.keyboard.press("Control+s");
  await expect(editor.toast("Version saved.")).toBeVisible();

  const day = new Date(Date.now() + 10 * 24 * 60 * 60_000).toLocaleDateString("en-CA", { timeZone: ZONE });
  await editor.choosePublishing("Schedule…");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Goes live").fill(`${day}T09:15`);
  await dialog.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(editor.toast(/^Scheduled for .*, 09:15\./)).toBeVisible();
  await expect(page.getByText(/^Goes live .*, 09:15$/)).toBeVisible();
  expect(new Date((await storedPost(post.id)).publish_at ?? "").toISOString()).toBe(`${day}T03:30:00.000Z`);

  // Rendered by the server, which is in another zone.
  await page.reload();
  await expect(page.getByText(/^Goes live .*, 09:15$/)).toBeVisible();
  await expectLocalTimes(page);
  await page.goto(`/content/${post.id}/revisions`);
  await expectLocalTimes(page);
  await page.goto(`/content?q=${post.slug}`);
  await expect(page.getByRole("row").filter({ hasText: post.title })).toContainText(", 09:15");
  await expectLocalTimes(page);
});
