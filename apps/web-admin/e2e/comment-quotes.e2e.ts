import type { Page } from "@playwright/test";
import { trashCmsContent } from "@repo/supabase/queries/cms/content";
import { database } from "./support/admins";
import { expect, test } from "./support/test";

/** Writes a comment on what is selected, from the menu at the selection. */
async function comment(page: Page, quoted: string, words: string) {
  // Not the toolbar's, which is off in a text that can't be edited.
  await page.getByRole("toolbar", { name: /selection$/i }).getByRole("button", { name: "Comment on this", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Comments" });
  await expect(sheet.getByText(`About this text: ${quoted}`)).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: "New comment" })).toBeFocused();
  await page.keyboard.type(words);
  await sheet.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(sheet.getByRole("button", { name: `${quoted} Show in the text` })).toBeVisible();
  return sheet;
}

test("17. a quote in a comment goes to its text after that moved, and nowhere once it is gone", { tag: "@pr" }, async ({ page, editor, post }) => {
  await editor.open(post.editorUrl);
  await editor.write("\nPick a microphone and wait.");
  // The last three words.
  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+Shift+ArrowLeft");
  const quoted = "and wait.";
  const selected = () => page.evaluate(() => document.getSelection()?.toString());
  await expect.poll(selected).toBe(quoted);
  const sheet = await comment(page, quoted, "How long?");
  await page.keyboard.press("Escape");
  // Back in the text, with the same words selected.
  await expect(editor.body).toBeFocused();
  await expect.poll(selected).toBe(quoted);
  // For 200 ms after it gets focus, ProseMirror takes a jump to the start of the text for a mistake
  // of the browser and undoes it. This timer starts after that focus, so it can't be done too early.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));

  // Enough above it to push it off the screen, and the same words again.
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Open OBS and wait.");
  for (let i = 0; i < 25; i++) await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^Comments/ }).click();
  await sheet.getByRole("button", { name: `${quoted} Show in the text` }).click();
  await expect(sheet).toBeHidden();
  const mark = editor.body.locator("[data-comment-quote]");
  await expect(mark).toHaveText(quoted);
  await expect(mark).toBeInViewport();
  await expect(editor.body).toBeFocused();
  // The cursor is in front of it.
  await page.keyboard.type("now ");
  await expect(editor.body).toContainText("Pick a microphone now and wait.");
  await expect(mark).toHaveCount(0);

  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: /^Comments/ }).click();
  await expect(sheet.getByText("Can't tell where this is now")).toBeVisible();
  await expect(sheet.getByText(quoted, { exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Show in the text$/ })).toHaveCount(0);
});

test("18. a text that can't be edited can be commented on", async ({ page, editor, admin, post }) => {
  const { error } = await trashCmsContent(database(), post.id, admin.id, null);
  if (error) throw error;
  await page.goto(post.editorUrl);
  const word = editor.body.getByText(post.text);
  await expect(word).toBeVisible();
  await expect(page.getByRole("button", { name: "Comment on this", exact: true }).and(page.locator(":enabled"))).toHaveCount(0);

  // With the mouse: three clicks select the paragraph.
  await word.click({ clickCount: 3 });
  const sheet = await comment(page, post.text, "Why is this gone?");
  await sheet.getByRole("button", { name: `${post.text} Show in the text` }).click();
  await expect(editor.body.locator("[data-comment-quote]")).toHaveText(post.text);
  await expect(editor.body).toBeFocused();

  // With the keyboard, on what is still selected.
  await expect(async () => {
    await word.click({ clickCount: 2, position: { x: 10, y: 10 } });
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("The");
  }).toPass();
  await page.keyboard.press("Control+Alt+m");
  await expect(sheet.getByText("About this text: The")).toBeVisible();
});
