import type { Page } from "@playwright/test";
import { interceptActions } from "./support/editor";
import { SITE_URL } from "./support/env";
import { makeDue, storedPost, storedText, type TestPost } from "./support/posts";
import { startRestApi } from "./support/servers";
import { expect, test } from "./support/test";

const inList = (reader: Page, post: TestPost) => reader.getByRole("link", { name: post.title });

async function expectOnSite(reader: Page, post: TestPost) {
  await reader.goto(post.siteUrl);
  await expect(reader.getByRole("heading", { level: 1, name: post.title })).toBeVisible();
  await expect(reader.getByText(post.text)).toBeVisible();
  await reader.goto(`${SITE_URL}/blog`);
  await expect(inList(reader, post).first()).toBeVisible();
}

async function expectNotOnSite(reader: Page, post: TestPost) {
  const response = await reader.goto(post.siteUrl);
  expect(response?.status()).toBe(404);
  await expect(reader.getByRole("heading", { name: "This page doesn't exist." })).toBeVisible();
  await reader.goto(`${SITE_URL}/blog`);
  await expect(reader.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(inList(reader, post)).toHaveCount(0);
}

test("3. the site changes on Publish and Update, not on a save", { tag: "@pr" }, async ({ editor, post, reader }) => {
  await expectNotOnSite(reader, post);
  await editor.open(post.editorUrl);
  await editor.publish();
  await expectOnSite(reader, post);

  await editor.writeAndSave(" Added after publishing.");
  await reader.goto(post.siteUrl);
  await expect(reader.getByText(post.text)).toBeVisible();
  await expect(reader.getByText("Added after publishing.")).toHaveCount(0);

  await editor.update();
  await reader.reload();
  await expect(reader.getByText("Added after publishing.")).toBeVisible();
});

test("4. unpublishing takes the page off the site", { tag: "@pr" }, async ({ editor, post, reader }) => {
  await editor.open(post.editorUrl);
  await editor.publish();
  await expectOnSite(reader, post);

  await editor.choosePublishing("Unpublish (back to draft)");
  await editor.page.getByRole("dialog").getByRole("button", { name: "Unpublish", exact: true }).click();
  await expect(editor.toast("Taken off the site. It's a draft again.")).toBeVisible();
  await expect(editor.status("Draft")).toBeVisible();
  await expect(editor.body).toContainText(post.text);
  await expectNotOnSite(reader, post);
});

test("5. a scheduled post goes live by itself, and the open editor says so", async ({ page, editor, post, reader }) => {
  // To let the hours until the publish time pass in the open editor.
  await page.clock.install();
  await editor.open(post.editorUrl);
  await editor.choosePublishing("Schedule…");
  await page.getByRole("dialog").getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(editor.toast("Scheduled for")).toBeVisible();
  await expect(editor.status("Scheduled")).toBeVisible();
  await expectNotOnSite(reader, post);

  await makeDue(post.id);
  const scheduler = await startRestApi();
  try {
    await expect.poll(async () => (await storedPost(post.id)).status, { timeout: 40_000 }).toBe("published");
  } finally {
    await scheduler.stop();
  }
  await expectOnSite(reader, post);

  await expect(editor.status("Scheduled")).toBeVisible();
  await page.clock.fastForward("03:00:00");
  await expect(editor.status("Published")).toBeVisible();
  await editor.writeAndSave(" Written after it went live.");
  await editor.update();
});

test("14. a planned update goes live as it was planned, and later changes stay in the draft", async ({ page, editor, post, reader }) => {
  await page.clock.install();
  await editor.open(post.editorUrl);
  await editor.publish();
  await editor.writeAndSave(" In the update.");
  await editor.choosePublishing("Schedule update…");
  await page.getByRole("dialog").getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(editor.toast("Update planned for")).toBeVisible();
  await expect(page.getByText("An update goes live")).toBeVisible();

  await editor.writeAndSave(" Written later.");
  await expect(page.getByText("What you changed after planning it isn't in there.")).toBeVisible();
  await expectOnSite(reader, post);
  await reader.goto(post.siteUrl);
  await expect(reader.getByText("In the update.")).toHaveCount(0);

  await makeDue(post.id);
  const scheduler = await startRestApi();
  try {
    await expect.poll(async () => (await storedPost(post.id)).planned_revision_id, { timeout: 40_000 }).toBeNull();
  } finally {
    await scheduler.stop();
  }
  await reader.goto(post.siteUrl);
  await expect(reader.getByText("In the update.")).toBeVisible();
  await expect(reader.getByText("Written later.")).toHaveCount(0);

  await page.clock.fastForward("03:00:00");
  await expect(page.getByText("An update goes live")).toHaveCount(0);
  await expect(editor.body).toContainText("Written later.");
  await expect(page.getByRole("button", { name: "Unpublished changes" })).toBeVisible();
  await editor.writeAndSave(" And after it went live.");
  await editor.update();
  await reader.goto(post.siteUrl);
  await expect(reader.getByText("And after it went live.")).toBeVisible();
});

test("9. a request that fails during Publish says so and keeps the editor", { tag: "@pr" }, async ({ editor, post, reader }) => {
  await editor.open(post.editorUrl);
  const failure = editor.toast("Couldn't reach the server.");
  // The dialog stays, to try again. Behind it is the editor.
  const backToEditor = async () => {
    await editor.page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(editor.body).toContainText(post.text);
  };

  // It never arrives.
  let restore = await interceptActions(editor.page, (route) => route.abort());
  await editor.askToPublish("Publish");
  await expect(failure).toBeVisible();
  await backToEditor();
  await expect(editor.status("Draft")).toBeVisible();
  await expectNotOnSite(reader, post);
  await restore();
  await editor.page.reload();

  // It arrives, and the answer gets lost.
  restore = await interceptActions(editor.page, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await editor.askToPublish("Publish");
  await expect(failure).toBeVisible();
  await backToEditor();
  await restore();
  await expectOnSite(reader, post);
});

test("10. the old address of a live post redirects to the new one", async ({ editor, post, reader }) => {
  await editor.open(post.editorUrl);
  await editor.publish();
  await expectOnSite(reader, post);

  const moved = { ...post, slug: `${post.slug}-moved`, siteUrl: `${post.siteUrl}-moved` };
  await editor.page.getByRole("tab", { name: "Details" }).click();
  await editor.page.getByRole("textbox", { name: "Slug" }).fill(moved.slug);
  await editor.untilSaved(moved.slug);
  // A save doesn't move the live page.
  await expectOnSite(reader, post);
  await expectNotOnSite(reader, { ...moved, title: moved.slug });

  await editor.update();
  await expectOnSite(reader, moved);
  const old = await reader.request.get(post.siteUrl, { maxRedirects: 0 });
  expect(old.status()).toBe(308);
  await reader.goto(post.siteUrl);
  await expect(reader).toHaveURL(moved.siteUrl);
  await expect(reader.getByText(post.text)).toBeVisible();
});

test("12. a preview link opens, and stops when it is turned off", async ({ editor, post, reader }) => {
  await editor.open(post.editorUrl);
  await editor.page.getByRole("button", { name: "Share a preview link" }).click();
  const dialog = editor.page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Make link" }).click();
  const link = await dialog.locator("code").innerText();
  await dialog.getByRole("button", { name: "Done" }).click();

  await reader.goto(link);
  await expect(reader.getByRole("heading", { level: 1, name: post.title })).toBeVisible();
  await expect(reader.getByText(post.text)).toBeVisible();
  await editor.writeAndSave(" Added after sharing.");
  await reader.reload();
  await expect(reader.getByText("Added after sharing.")).toBeVisible();

  await editor.page.getByRole("button", { name: "Share a preview link" }).click();
  await dialog.getByRole("button", { name: "Turn this link off" }).click();
  await expect(editor.toast("Link turned off.")).toBeVisible();
  await reader.goto(link);
  await expect(reader.getByRole("heading", { name: "This preview link stopped working" })).toBeVisible();
  await expect(reader.getByText(post.text)).toHaveCount(0);
  expect(await storedText(post.id)).toContain("Added after sharing.");
});
