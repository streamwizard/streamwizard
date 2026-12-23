import { interceptActions, Editor } from "./support/editor";
import { DEPLOY_URL } from "./support/env";
import { revisionTexts, storedText } from "./support/posts";
import { startAdmin } from "./support/servers";
import { expect, test } from "./support/test";

test("1. a new post still has its text after a reload", { tag: "@pr" }, async ({ page, editor }) => {
  await page.goto("/content");
  await page.getByRole("button", { name: "New blog post" }).click();
  await page.getByRole("button", { name: /^Blank/ }).click();
  await expect(editor.body).toBeEditable();

  // The first save is held on its way, so more is typed while it runs.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let saving = false;
  await interceptActions(page, async (route) => {
    saving = true;
    await held;
    await route.fallback();
  });
  await editor.title.fill("Written in the browser");
  await editor.write("Sent with the first save.");
  await expect.poll(() => saving).toBe(true);
  await editor.write(" Typed while it was on its way.");
  release();
  await editor.untilSaved("Typed while it was on its way.");

  await page.reload();
  await expect(editor.title).toHaveValue("Written in the browser");
  await expect(editor.body).toHaveText("Sent with the first save. Typed while it was on its way.");
});

test("2. text typed right before leaving is not lost", async ({ page, editor, post }) => {
  await editor.open(post.editorUrl);

  // To another page of the admin, before autosave had its pause.
  await editor.write(" Then I left.");
  await page.getByRole("navigation", { name: "breadcrumb" }).getByRole("link", { name: "Posts" }).click();
  await expect(page.getByRole("heading", { name: "Posts" })).toBeVisible();
  await expect.poll(() => storedText(post.id)).toContain("Then I left.");

  // Away from the admin, while the server can't be reached. The browser asks first.
  await editor.open(post.editorUrl);
  await expect(editor.body).toContainText("Then I left.");
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  const restore = await interceptActions(page, (route) => route.abort());
  await editor.write(" And then the tab closed.");
  await page.goto("about:blank");
  expect(asked).toEqual(["beforeunload"]);
  expect(await storedText(post.id)).not.toContain("And then the tab closed.");
  await restore();

  await page.goto(post.editorUrl);
  await page.getByRole("button", { name: "Restore my changes" }).click();
  await expect(editor.body).toContainText("Then I left. And then the tab closed.");
  await editor.untilSaved("And then the tab closed.");
});

test("6. the same post in two tabs loses no text", { tag: "@pr" }, async ({ context, editor, post }) => {
  const other = new Editor(await context.newPage());
  await editor.open(post.editorUrl);
  await other.open(post.editorUrl);

  // Different parts: both are kept, without a question.
  await editor.title.fill("The title from the first tab");
  await editor.untilSaved("The title from the first tab");
  await other.writeAndSave(" From the second tab.");
  await expect(other.toast("The changes from both tabs are in.")).toBeVisible();
  await expect(other.title).toHaveValue("The title from the first tab");
  expect(await storedText(post.id)).toContain("The title from the first tab");

  // The same part: the first tab still has the text from before that save.
  await editor.write(" From the first tab.");
  const conflict = editor.page.getByRole("alert").filter({ hasText: "You saved this post in another tab" });
  await expect(conflict).toContainText("Both tabs changed the text.");
  await expect(editor.body).toContainText("From the first tab.");
  expect(await storedText(post.id)).toContain("From the second tab.");

  await conflict.getByRole("button", { name: "Keep this tab's" }).click();
  await editor.untilSaved("From the first tab.");
  await expect(conflict).toBeHidden();
  expect(await storedText(post.id)).not.toContain("From the second tab.");
  const history = await revisionTexts(post.id);
  expect(history.some((text) => text.includes("From the second tab."))).toBe(true);
  expect(history.some((text) => text.includes("From the first tab."))).toBe(true);
});

test("7. signed out while writing: it saves after signing in again", async ({ context, admin, editor, post }) => {
  await editor.open(post.editorUrl);

  const other = await context.newPage();
  await other.goto("/content");
  await other.getByRole("button", { name: `Admin ${admin.name}` }).click();
  await other.getByRole("menuitem", { name: "Sign out" }).click();
  await other.waitForURL(/\/login/);
  await other.close();

  await editor.write(" Written while signed out.");
  const banner = editor.page.getByRole("alert").filter({ hasText: "You're signed out." });
  await expect(banner).toContainText("Your text is safe on this device.");
  expect(await storedText(post.id)).not.toContain("Written while signed out.");

  const opened = context.waitForEvent("page");
  await banner.getByRole("link", { name: "Sign in" }).click();
  const signIn = await opened;
  await expect(signIn).toHaveURL(/\/login\?next=/);
  // Twitch isn't here. After it, the admin asks for the authenticator code.
  await admin.signInFirstStep(context);
  await signIn.goto("/signed-in");
  await expect(signIn.getByRole("heading", { name: "One more step" })).toBeVisible();
  await signIn.keyboard.type(admin.code());
  await expect(signIn.getByRole("heading", { name: "You're signed in" })).toBeVisible();
  await signIn.close();

  // Playwright's pages always have the focus, so going back to one doesn't fire the event.
  await editor.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await editor.untilSaved("Written while signed out.");
  await expect(banner).toBeHidden();
  await expect(editor.body).toContainText("Written while signed out.");
});

test("8. a new version goes live while writing", async ({ page, editor, post }) => {
  test.slow();
  const url = `${DEPLOY_URL}/content/${post.id}`;
  // To let the 15 minutes pass after which an open tab asks for the version.
  await page.clock.install();
  let server = await startAdmin({ name: "admin-deploy", build: "admin", url: DEPLOY_URL });
  try {
    await editor.open(url);
    await editor.writeAndSave(" Before the deploy.");

    await server.stop();
    await editor.write(" While it restarts.");
    await expect(page.getByText("kept on this device, trying again")).toBeVisible();
    server = await startAdmin({ name: "admin-deploy", build: "admin-next", url: DEPLOY_URL });
    await editor.untilSaved("While it restarts.");

    await page.clock.fastForward("16:00");
    const notice = editor.toast("A new version of the admin is out.");
    await expect(notice).toBeVisible();
    await editor.writeAndSave(" From the old tab.");

    await notice.getByRole("button", { name: "Reload" }).click();
    await expect(notice).toBeHidden();
    await expect(editor.body).toContainText("Before the deploy. While it restarts. From the old tab.");
    await editor.writeAndSave(" In the new version.");
  } finally {
    await server.stop();
  }
});

// ProseMirror reads what a browser typed from the page itself, which the tests of these rules can't show.
test("typing Markdown and quotes, and taking it back", async ({ page, post, editor }) => {
  await editor.open(post.editorUrl);
  await editor.body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n## Why it doesn't work\nSay "hi" in **chat** or [clip it](/pricing), not !title "it's"`);

  await expect(editor.body.getByRole("heading", { level: 2 })).toHaveText("Why it doesn’t work");
  await expect(editor.body.locator("strong")).toHaveText("chat");
  await expect(editor.body.getByRole("link", { name: "clip it" })).toHaveAttribute("href", "/pricing");
  await expect(editor.body).toContainText(`Say “hi” in chat or clip it, not !title "it's"`);
  await editor.untilSaved("Say “hi” in ");

  await page.keyboard.type(" don'");
  await expect(editor.body).toContainText(" don’");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("t");
  await expect(editor.body).toContainText(` don't`);
  await page.keyboard.type(" **x**");
  await expect(editor.body.locator("strong")).toHaveText(["chat", "x"]);
  await page.keyboard.press("Control+z");
  await editor.untilSaved(" don't **x**");
});
