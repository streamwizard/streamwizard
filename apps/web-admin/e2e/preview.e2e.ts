import { expect, test } from "./support/test";

test("13. a click in the preview puts the cursor there, and the preview follows the cursor", { tag: "@pr" }, async ({ page, editor, post, reader }) => {
  await editor.open(post.editorUrl);
  await editor.write("\nThe second paragraph.");
  await editor.untilSaved("The second paragraph.");

  await page.getByRole("button", { name: "Preview next to the editor" }).click();
  const preview = page.frameLocator('iframe[title="Draft preview"]');
  await expect(page.getByText("Showing your latest changes")).toBeVisible();
  await preview.getByText(post.text).click();
  await expect(editor.body).toBeFocused();
  await page.keyboard.type("Typed after the click. ");
  await expect(editor.body).toHaveText(`Typed after the click. ${post.text}The second paragraph.`);

  // The save brings it to the preview, where the block is still the one with the cursor.
  const current = preview.locator("[data-place-current]");
  await expect(current).toHaveText(`Typed after the click. ${post.text}`);
  await editor.body.getByText("The second paragraph.").click();
  await expect(current).toHaveText("The second paragraph.");
  await expect(editor.body).toBeFocused();

  // The same link, opened by itself.
  const link = await page.getByRole("link", { name: "New tab" }).getAttribute("href");
  await reader.goto(link!);
  await expect(reader.getByText("The second paragraph.")).toBeVisible();
  await expect(reader.locator("[data-place]")).toHaveCount(0);
});
