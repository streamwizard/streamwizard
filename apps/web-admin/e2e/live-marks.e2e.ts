import type { Page } from "@playwright/test";
import { expect, test } from "./support/test";

/** The top of a mark and of the block it is about. */
const tops = async (page: Page, words: string, text: string) => {
  const [mark, block] = await Promise.all([
    page.getByRole("button", { name: words, exact: true }).last().boundingBox(),
    page.getByRole("textbox", { name: "Body", exact: true }).locator("p", { hasText: text }).boundingBox(),
  ]);
  return { mark: Math.round(mark!.y), block: Math.round(block!.y) };
};

test("16. what isn't on the site yet has a mark next to it, until the post is updated", async ({ page, editor, post }) => {
  await editor.open(post.editorUrl);
  await editor.publish();
  const marks = page.locator("[data-live-mark]");
  await expect(marks).toHaveCount(0);

  await editor.body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Changed.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A paragraph that is new.");
  const changed = page.getByRole("button", { name: "Changed paragraph", exact: true });
  await expect(changed).toBeVisible();
  await expect(page.getByRole("button", { name: "New paragraph", exact: true })).toBeVisible();

  // A line above it moves the block, and its mark goes along.
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => {
      const { mark, block } = await tops(page, "New paragraph", "A paragraph that is new.");
      return Math.abs(mark - block);
    })
    .toBeLessThanOrEqual(1);

  await changed.click();
  await expect(page.getByRole("dialog", { name: "Changed paragraph" }).locator("ins")).toContainText("Changed.");
  await page.keyboard.press("Escape");
  await expect(changed).toBeFocused();

  await editor.untilSaved("A paragraph that is new.");
  await editor.update();
  await expect(marks).toHaveCount(0);
});
