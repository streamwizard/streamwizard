import type { Page } from "@playwright/test";
import { expect, test } from "./support/test";

const TOGGLE = "Control+Shift+Enter";

/** Where the cursor is on the screen. */
const cursorTop = (page: Page) =>
  page.evaluate(() => {
    const range = getSelection()!.getRangeAt(0);
    return Math.round((range.getClientRects()[0] ?? (range.startContainer as Element).getBoundingClientRect()).top);
  });

test("15. focus mode shows only the text, and the line with the cursor stays where it is", async ({ page, editor, post }) => {
  // The menu as an icon row, to see that it comes back like that.
  await page.goto(post.editorUrl);
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
  const menu = page.locator('[data-slot="sidebar"]');
  await expect(menu).toHaveAttribute("data-state", "collapsed");
  const words = "Alerts show up the moment someone follows, so test them once before you go live. ";
  await editor.body.click();
  await page.keyboard.press("Control+End");
  // One paste instead of thousands of key presses.
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, Array.from({ length: 30 }, (_, line) => `Line ${line}. ${words.repeat(4)}`).join("\n\n"));

  const settings = page.getByRole("tab", { name: "Details" });
  const stays = async () => {
    const before = await cursorTop(page);
    for (const shown of [false, true]) {
      await page.keyboard.press(TOGGLE);
      await expect(menu).toBeVisible({ visible: shown });
      await expect(page.getByRole("navigation", { name: "breadcrumb" })).toBeVisible({ visible: shown });
      await expect(settings).toBeVisible({ visible: shown });
      // After a frame the browser could have moved it as well.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      expect(Math.abs((await cursorTop(page)) - before)).toBeLessThanOrEqual(1);
      await expect(editor.body).toBeFocused();
    }
  };
  // At the end, in the middle and at the start, where nothing is left to scroll.
  await stays();
  await editor.body.getByText("Line 12.").click();
  await stays();
  await page.keyboard.press("Control+Home");
  await page.evaluate(() => scrollTo(0, 0));
  await stays();

  await page.keyboard.press(TOGGLE);
  await page.keyboard.type("Typed in focus mode. ");
  await editor.untilSaved("Typed in focus mode.");
  await editor.body.getByText("Line 20.").click();
  await expect(editor.saved).toBeInViewport();
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeInViewport();

  // Another page has its menus, the way they were.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Revisions" }).click();
  await expect(page.getByRole("heading", { name: "Revisions" })).toBeVisible();
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("data-state", "collapsed");
});
