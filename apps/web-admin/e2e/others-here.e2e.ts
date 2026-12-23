import type { Browser, Page, WebSocketRoute } from "@playwright/test";
import { database, signedInAdmin, type TestAdmin } from "./support/admins";
import { Editor } from "./support/editor";
import type { TestPost } from "./support/posts";
import { blockRealtime, bridgeRealtime } from "./support/realtime";
import { expect, test } from "./support/test";
import type { Watch } from "./support/watch";

/** Without a name of their own, a new account has its email address there, which nobody gets to see. */
async function nameAccount({ id, name }: TestAdmin) {
  const { error } = await database().from("users").update({ name }).eq("id", id);
  if (error) throw error;
}

/** Another admin, in a browser of their own, with the post open. */
async function join(browser: Browser, watch: Watch, post: TestPost) {
  const context = await browser.newContext();
  await watch.add(context);
  const sockets: WebSocketRoute[] = [];
  await bridgeRealtime(context, (socket) => sockets.push(socket));
  const admin = await signedInAdmin(context);
  await nameAccount(admin);
  const editor = new Editor(await context.newPage());
  // Their clock runs as usual, until the test moves it.
  await editor.page.clock.install();
  await editor.open(post.editorUrl);
  return { ...admin, context, editor, sockets };
}

const others = (page: Page) => page.getByRole("button", { name: /Who else is here$/ });

test("19. two admins in one post see each other, what the other does, and that they leave", async ({
  admin,
  browser,
  editor,
  page,
  post,
  watch,
}) => {
  await nameAccount(admin);
  await editor.open(post.editorUrl);
  const textAt = async () => (await editor.body.boundingBox())!.y;
  const before = await textAt();
  const sam = await join(browser, watch, post);
  await expect(others(page)).toHaveText(`${sam.name.charAt(0).toUpperCase()}${sam.name} has this open`);
  await expect(others(sam.editor.page)).toContainText(`${admin.name} has this open`);

  // Nobody's text moves when someone comes in.
  expect(await textAt()).toBe(before);

  // My own second tab isn't somebody else.
  const tab = await page.context().newPage();
  await tab.goto(post.editorUrl);
  await expect(others(tab)).toContainText(`${sam.name} has this open`);
  await expect(others(sam.editor.page)).toContainText(`${admin.name} has this open`);
  await tab.close();

  await sam.editor.write(" Sam was here.");
  await expect(others(page)).toContainText(`${sam.name} is editing`);
  await expect(editor.toast(`${sam.name} is editing this post too.`)).toBeVisible();
  await sam.editor.page.clock.fastForward(61_000);
  await expect(others(page)).toContainText(`${sam.name} has this open`);

  await sam.context.close();
  await expect(others(page)).toHaveCount(0, { timeout: 30_000 });
});

test("20. a lost connection to Realtime is nothing the editor or the others notice", async ({ admin, browser, editor, page, post, watch }) => {
  await nameAccount(admin);
  await editor.open(post.editorUrl);
  const sam = await join(browser, watch, post);
  await expect(others(page)).toContainText(sam.name);
  await others(page).evaluate((button) => {
    const seen = window as unknown as { gone: boolean };
    seen.gone = false;
    new MutationObserver(() => (seen.gone ||= !button.isConnected)).observe(document.body, { childList: true, subtree: true });
  });

  const before = sam.sockets.length;
  await sam.sockets.at(-1)!.close();
  await expect.poll(() => sam.sockets.length).toBeGreaterThan(before);
  // Said over the new connection.
  await sam.editor.writeAndSave(" Back again.");
  await expect(others(page)).toContainText(`${sam.name} is editing`);
  expect(await page.evaluate(() => (window as unknown as { gone: boolean }).gone)).toBe(false);

  // And with no connection at all, from the start.
  await blockRealtime(sam.context);
  await sam.editor.open(post.editorUrl);
  await sam.editor.writeAndSave(" Alone.");
  await expect(others(sam.editor.page)).toHaveCount(0);
  await expect(sam.editor.page.getByText(/who else is here/)).toHaveCount(0);
  await sam.context.close();
});
