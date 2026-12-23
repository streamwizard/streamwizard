import type { Page } from "@playwright/test";
import { docLinks, type Doc } from "@repo/cms";
import { saveCmsDraft } from "@repo/supabase/queries/cms/content";
import { database, type TestAdmin } from "./support/admins";
import { readyDraft, storedPost, type TestPost } from "./support/posts";
import { expect, test } from "./support/test";

const storedLinks = async (post: TestPost) => docLinks((await storedPost(post.id)).body as unknown as Doc);
const linkOn = (reader: Page, name: string) => reader.locator("article").getByRole("link", { name, exact: true }).first();

/** Stores the draft with a link in it that has no id, like every link from before links had one. */
async function linkWithoutId(post: TestPost, admin: TestAdmin, href: string) {
  const { body, lock_version } = await storedPost(post.id);
  const text = { type: "text", text: "Read this", marks: [{ type: "link", attrs: { href } }] };
  const doc = body as unknown as Doc;
  const { error } = await saveCmsDraft(database(), {
    ...{ contentId: post.id, actorId: admin.id, expected: { lockVersion: lock_version }, revision: "none" },
    fields: { body: { ...doc, content: [...doc.content!, { type: "paragraph", content: [text] }] } as never },
    ...{ sections: null, authorIds: null, categoryIds: null, tagIds: null, relatedIds: null },
  });
  if (error) throw error;
}

test("21. after a rename, a link to the post has the new address on the site at once", async ({ page, editor, admin, post, reader }) => {
  const target = await readyDraft(admin);
  await editor.open(target.editorUrl);
  await editor.publish();

  await editor.open(post.editorUrl);
  // With nothing selected, the link gets the title of the post as its text.
  await editor.write(" Read ");
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill(target.title);
  await page.getByRole("dialog").getByRole("option", { name: target.title }).click();
  await editor.untilSaved(target.id);
  await editor.publish();
  await reader.goto(post.siteUrl);
  await expect(linkOn(reader, target.title)).toHaveAttribute("href", `/blog/${target.slug}`);

  const moved = `${target.slug}-moved`;
  await editor.open(target.editorUrl);
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("textbox", { name: "Slug" }).fill(moved);
  await editor.untilSaved(moved);
  // A save doesn't move the live page, so the link stays too.
  await reader.reload();
  await expect(linkOn(reader, target.title)).toHaveAttribute("href", `/blog/${target.slug}`);

  await editor.update();
  await reader.reload();
  await expect(linkOn(reader, target.title)).toHaveAttribute("href", `/blog/${moved}`);
  // The post that links wasn't touched.
  expect(await storedLinks(post)).toMatchObject([{ href: `/blog/${target.slug}`, postId: target.id }]);
});

test("22. an older link gets its id at the next save, and that isn't a change", async ({ page, editor, admin, post, reader }) => {
  const target = await readyDraft(admin);
  await editor.open(target.editorUrl);
  await editor.publish();
  await linkWithoutId(post, admin, `/blog/${target.slug}#more`);
  await editor.open(post.editorUrl);
  await editor.publish();
  expect((await storedLinks(post))[0]!.postId).toBeUndefined();

  // An edit, and then the same text as on the site again.
  const { content_version: before } = await storedPost(post.id);
  await editor.writeAndSave(" Wait.");
  await expect(page.locator("[data-live-mark]")).toHaveCount(1);
  for (let i = 0; i < " Wait.".length; i++) await page.keyboard.press("Backspace");
  await expect.poll(async () => JSON.stringify((await storedPost(post.id)).body), { timeout: 15_000 }).not.toContain("Wait.");
  await expect(editor.saved).toBeVisible();
  expect(await storedLinks(post)).toMatchObject([{ href: `/blog/${target.slug}#more`, postId: target.id }]);
  expect((await storedPost(post.id)).content_version).toBe(before + 2);
  await expect(page.locator("[data-live-mark]")).toHaveCount(0);
  await page.reload();
  await expect(editor.body).toBeEditable();
  await expect(page.locator("[data-live-mark]")).toHaveCount(0);

  await reader.goto(post.siteUrl);
  await expect(linkOn(reader, "Read this")).toHaveAttribute("href", `/blog/${target.slug}#more`);
});
