import { expect, type Page, type Route } from "@playwright/test";
import { storedText } from "./posts";

/** An open post, as the admin sees and uses it. */
export class Editor {
  constructor(readonly page: Page) {}

  get title() {
    return this.page.getByRole("textbox", { name: "Title", exact: true });
  }
  get body() {
    return this.page.getByRole("textbox", { name: "Body", exact: true });
  }
  get saved() {
    return this.page.getByText("Saved", { exact: true });
  }
  /** The post's id, from the address. */
  get id() {
    const id = /\/content\/([0-9a-f-]{36})/.exec(this.page.url())?.[1];
    if (!id) throw new Error(`No post is open on ${this.page.url()}`);
    return id;
  }
  /** The badge in the bar above the text. */
  status(name: "Draft" | "Scheduled" | "Published") {
    return this.page.locator('[data-slot="badge"]').getByText(name, { exact: true });
  }
  toast(text: string | RegExp) {
    return this.page.locator("[data-sonner-toast]").filter({ hasText: text });
  }

  async open(url: string) {
    await this.page.goto(url);
    await expect(this.body).toBeEditable();
  }

  /** Writes at the end of the text. Every key press goes through the editor. */
  async write(text: string) {
    await this.body.click();
    await this.page.keyboard.press("Control+End");
    await this.page.keyboard.type(text);
    await expect(this.body).toContainText(text);
  }

  /** Writes, and waits until it is saved. */
  async writeAndSave(text: string) {
    await this.write(text);
    await this.untilSaved(text);
  }

  /** The database has this text, and the editor says so. "Saved" alone can still be about the save before it. */
  async untilSaved(text: string) {
    await expect.poll(() => storedText(this.id), { message: `saved: ${text}`, timeout: 15_000 }).toContain(text);
    await expect(this.saved).toBeVisible();
  }

  /** The Publish or Update button and its dialog, up to the click that does it. */
  async askToPublish(button: "Publish" | "Update") {
    await this.page.getByRole("button", { name: button, exact: true }).click();
    await this.page.getByRole("dialog").getByRole("button", { name: button, exact: true }).click();
  }

  async publish() {
    await this.askToPublish("Publish");
    await expect(this.toast("Published. It's live.")).toBeVisible();
    await expect(this.status("Published")).toBeVisible();
  }

  async update() {
    await this.askToPublish("Update");
    await expect(this.toast("Updated on the site.")).toBeVisible();
  }

  async choosePublishing(option: string) {
    await this.page.getByRole("button", { name: "More publishing options" }).click();
    await this.page.getByRole("menuitem", { name: option }).click();
  }
}

/** A save, a publish and so on: everything this page asks the server to do. */
const isAction = (route: Route) => route.request().method() === "POST" && "next-action" in route.request().headers();

/** Answers what the page asks the server to do in another way, until the function it returns is called. */
export async function interceptActions(page: Page, handler: (route: Route) => Promise<void>): Promise<() => Promise<void>> {
  const intercept = (route: Route) => (isAction(route) ? handler(route) : route.fallback());
  await page.route(/\/content\//, intercept);
  return () => page.unroute(/\/content\//, intercept);
}
