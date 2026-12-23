import type { Json } from "@repo/supabase/types/supabase";
import { publishCmsContent, saveCmsDraft } from "@repo/supabase/queries/cms/content";
import { finishCmsScheduled, scheduleCmsContent } from "@repo/supabase/queries/cms/schedule";
import { database, type TestAdmin } from "./support/admins";
import { makeDue, readyDraft, storedPost } from "./support/posts";
import { expect, test } from "./support/test";

// 5:45 ahead of UTC, so its midnight is in the middle of a day of the server.
const ZONE = "Asia/Kathmandu";
test.use({ timezoneId: ZONE });

const DAY = 24 * 60 * 60_000;
const dateIn = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: ZONE });
/** Without the weekday and the year: how a browser puts those next to it differs. */
const headingOf = (date: string) =>
  new RegExp(`\\b${new Date(date).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "long" })}\\b`);

async function must<T extends { error: unknown }>(answer: Promise<T>): Promise<T> {
  const result = await answer;
  if (result.error) throw result.error;
  return result;
}

const lockOf = async (id: string) => (await storedPost(id)).lock_version;

async function scheduled(admin: TestAdmin, at: Date) {
  const post = await readyDraft(admin);
  await must(scheduleCmsContent(database(), post.id, admin.id, await lockOf(post.id), at.toISOString()));
  return post;
}

async function published(admin: TestAdmin) {
  const post = await readyDraft(admin);
  await must(publishCmsContent(database(), post.id, admin.id, await lockOf(post.id), false));
  return post;
}

/** A live post that gets another title at this time. */
async function withPlannedUpdate(admin: TestAdmin, at: Date) {
  const post = await published(admin);
  const title = `${post.title}, updated`;
  await must(
    saveCmsDraft(database(), {
      contentId: post.id,
      actorId: admin.id,
      expected: { lockVersion: await lockOf(post.id) },
      fields: { title } as Record<string, Json>,
      sections: null,
      authorIds: null,
      categoryIds: null,
      tagIds: null,
      relatedIds: null,
      revision: "none",
    }),
  );
  await must(scheduleCmsContent(database(), post.id, admin.id, await lockOf(post.id), at.toISOString()));
  return { ...post, title };
}

async function failed(admin: TestAdmin) {
  const post = await scheduled(admin, new Date(Date.now() + DAY));
  await makeDue(post.id);
  await must(
    finishCmsScheduled(database(), {
      contentId: post.id,
      lockVersion: await lockOf(post.id),
      revisionId: null,
      outcome: "not_ready",
      problems: ["Pick a cover image."],
    }),
  );
  return post;
}

test("23. the calendar has every post on its day in another time zone", { tag: "@pr" }, async ({ page, admin, post }) => {
  // A day the browser is on, whatever day it is for the server. Its midnight is 18:15 UTC the day before.
  const day = dateIn(Date.now() + 5 * DAY);
  const midnight = Date.parse(`${day}T00:00:00+05:45`);
  const [before, after, planned, live, wrong] = await Promise.all([
    scheduled(admin, new Date(midnight - 5 * 60_000)),
    scheduled(admin, new Date(midnight + 5 * 60_000)),
    withPlannedUpdate(admin, new Date(midnight + 10 * 60_000)),
    published(admin),
    failed(admin),
  ]);

  await page.goto("/content/calendar");
  const on = (date: string) => page.getByRole("region", { name: headingOf(date) }).getByRole("listitem");
  const line = (date: string, title: string) => on(date).filter({ has: page.getByRole("link", { name: title, exact: true }) });
  const today = dateIn(Date.now());
  await expect(line(dateIn(midnight - 1), before.title)).toContainText("23:55");
  await expect(line(day, after.title)).toContainText("00:05");
  await expect(line(day, planned.title)).toContainText("Update planned");
  await expect(line(today, live.title)).toContainText("Went live");
  await expect(line(today, wrong.title)).toContainText("Schedule failed");
  await expect(on(day).filter({ hasText: before.title })).toHaveCount(0);

  const problems = page.getByRole("region", { name: /didn't go live on time$/ });
  await expect(problems.getByRole("listitem").filter({ hasText: wrong.title })).toContainText("Pick a cover image.");
  const ready = page.getByRole("region", { name: "Ready, no date yet" });
  await expect(ready.getByRole("row").filter({ hasText: post.title })).toContainText("worth a look");
  await expect(ready.getByRole("row").filter({ hasText: after.title })).toHaveCount(0);

  await page.getByRole("link", { name: "Later" }).click();
  await expect(page).toHaveURL(/\?from=\d{4}-\d{2}-\d{2}$/);
  await expect(page.getByRole("link", { name: after.title })).toHaveCount(0);
  await page.getByRole("link", { name: "Today", exact: true }).click();
  await line(day, after.title).getByRole("link").click();
  await expect(page).toHaveURL(after.editorUrl);
});
