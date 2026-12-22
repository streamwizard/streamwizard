import { test as base, type Page } from "@playwright/test";
import { signedInAdmin, type TestAdmin } from "./admins";
import { Editor } from "./editor";
import { readyDraft, type TestPost } from "./posts";
import { Watch } from "./watch";

interface Fixtures {
  /** Runs for every test. Say what a test breaks on purpose with `watch.expect`. */
  watch: Watch;
  /** Signed in in this test's browser. */
  admin: TestAdmin;
  /** A saved draft that can go live. */
  post: TestPost;
  editor: Editor;
  /** A visitor of the site, in a browser of their own. */
  reader: Page;
}

export const test = base.extend<Fixtures>({
  watch: [
    async ({ context }, provide) => {
      const watch = new Watch();
      await watch.add(context);
      await provide(watch);
      base.expect(watch.problems(), "Nothing may break on the way").toEqual([]);
    },
    { auto: true },
  ],
  admin: async ({ context }, provide) => provide(await signedInAdmin(context)),
  post: async ({ admin }, provide) => provide(await readyDraft(admin)),
  editor: async ({ page, admin }, provide) => {
    // Only there for its sign-in: without one there is no editor.
    void admin;
    await provide(new Editor(page));
  },
  reader: async ({ browser, watch }, provide) => {
    const context = await browser.newContext();
    await watch.add(context);
    await provide(await context.newPage());
    await context.close();
  },
});

export { expect } from "@playwright/test";
