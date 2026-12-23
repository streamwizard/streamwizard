import { randomUUID } from "node:crypto";
import type { APIResponse, Page } from "@playwright/test";
import { ADMIN_URL, SITE_URL } from "./support/env";
import { expect, test } from "./support/test";

/** What the site answers at an address, before a browser follows it. */
const answerAt = (reader: Page, path: string) => reader.request.get(`${SITE_URL}${path}`, { maxRedirects: 0 });
const sentTo = (response: APIResponse) => [response.status(), response.headers().location];
const STAYS = [200, undefined];
const NOWHERE = [404, undefined];

test("an author's old address redirects from the save on, until someone else has it", async ({ page, editor, post, admin, reader }) => {
  await editor.open(post.editorUrl);
  await editor.publish();
  const [first, second, third] = [admin.name, `${admin.name}-b`, `${admin.name}-c`];
  const path = (slug: string) => `/authors/${slug}`;
  // Every address is in the site's cache as it was.
  expect(sentTo(await answerAt(reader, path(first)))).toEqual(STAYS);
  for (const slug of [second, third]) expect(sentTo(await answerAt(reader, path(slug)))).toEqual(NOWHERE);

  await page.goto(`${ADMIN_URL}/content/authors`);
  await page.getByRole("link", { name: admin.name }).first().click();
  const slug = page.getByLabel("Slug", { exact: true });
  const move = async (to: string) => {
    await slug.fill(to);
    await expect(page.getByText(`streamwizard.org/authors/${to}. The old address will redirect here.`)).toBeVisible();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(editor.toast("Author saved.").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  };

  await move(second);
  expect(sentTo(await answerAt(reader, path(second)))).toEqual(STAYS);
  expect(sentTo(await answerAt(reader, path(first)))).toEqual([308, path(second)]);
  await move(third);
  for (const old of [first, second]) expect(sentTo(await answerAt(reader, path(old)))).toEqual([308, path(third)]);
  await reader.goto(post.siteUrl);
  await expect(reader.getByRole("link", { name: admin.name }).first()).toHaveAttribute("href", path(third));
  await reader.goto(`${SITE_URL}${path(first)}`);
  expect(new URL(reader.url()).pathname).toBe(path(third));
  await expect(reader.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`${path(third)}$`));
  const sitemap = await (await answerAt(reader, "/sitemap.xml")).text();
  expect(sitemap).toContain(`${path(third)}<`);
  for (const old of [first, second]) expect(sitemap).not.toContain(`${path(old)}<`);

  // A new author whose name makes the first slug.
  await page.goto(`${ADMIN_URL}/content/authors`);
  await page.getByRole("button", { name: "New author" }).first().click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill(first);
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/content\/authors\/[0-9a-f-]{36}/);
  expect(sentTo(await answerAt(reader, path(first)))).toEqual(STAYS);
  expect(sentTo(await answerAt(reader, path(second)))).toEqual([308, path(third)]);
});

test("a category's old address redirects from the save on, and is a 404 once the category is deleted", async ({ page, editor, admin, reader }) => {
  void admin;
  const first = `e2e-${randomUUID().slice(0, 8)}`;
  const second = `${first}-b`;
  const path = (slug: string) => `/categories/${slug}`;
  for (const slug of [first, second]) expect(sentTo(await answerAt(reader, path(slug)))).toEqual(NOWHERE);

  await page.goto(`${ADMIN_URL}/content/categories`);
  await page.getByRole("button", { name: "New category" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(first);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(editor.toast("Category added.")).toBeVisible();
  expect(sentTo(await answerAt(reader, path(first)))).toEqual(STAYS);

  await page.getByRole("button", { name: `Edit ${first}` }).click();
  await dialog.getByLabel("Slug", { exact: true }).fill(second);
  await expect(dialog.getByText("The old address will redirect here.")).toBeVisible();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(editor.toast("Category saved.")).toBeVisible();
  expect(sentTo(await answerAt(reader, path(second)))).toEqual(STAYS);
  expect(sentTo(await answerAt(reader, path(first)))).toEqual([308, path(second)]);
  // An author's address is another one.
  expect(sentTo(await answerAt(reader, `/authors/${first}`))).toEqual(NOWHERE);

  await page.getByRole("button", { name: `Delete ${first}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(editor.toast("Category deleted.")).toBeVisible();
  for (const slug of [first, second]) expect(sentTo(await answerAt(reader, path(slug)))).toEqual(NOWHERE);
});
