import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  BIRTHDAY_POSTS_PER_DAY,
  type ClaimedBirthdayPost,
  countBirthdays,
  deleteBirthday,
  finishBirthdayPost,
  getBirthday,
  listNextBirthdays,
  markCelebrated,
  mayRetryBirthdayPost,
  retryBirthdayPost,
  saveBirthday,
} from "./birthdays";

const birthday = (person: string, month: number, day: number, values: TestRow = {}): TestRow => ({
  guild_id: "one",
  discord_user_id: person,
  month,
  day,
  listed: true,
  celebrated_year: null,
  ...values,
});

describe("somebody's own birthday", () => {
  it("is saved once per server, and another date doesn't make it celebrated twice", async () => {
    const { client, tables } = createServerTestClient({
      discord_birthdays: [birthday("5", 5, 3, { celebrated_year: 2027 }), birthday("5", 5, 3, { guild_id: "two" })],
    });
    await saveBirthday(client, "one", "5", { month: 6, day: 1, listed: false });
    expect(tables.discord_birthdays).toHaveLength(2);
    expect(await getBirthday(client, "one", "5")).toMatchObject({ month: 6, day: 1, listed: false, celebrated_year: 2027 });
    expect(await getBirthday(client, "two", "5")).toMatchObject({ month: 5, day: 3 });
    expect(await getBirthday(client, "one", "6")).toBeNull();
  });

  it("is gone from this server only, and says whether there was one", async () => {
    const { client } = createServerTestClient({ discord_birthdays: [birthday("5", 5, 3), birthday("5", 5, 3, { guild_id: "two" })] });
    expect(await deleteBirthday(client, "one", "5")).toBe(true);
    expect(await deleteBirthday(client, "one", "5")).toBe(false);
    expect([await countBirthdays(client, "one"), await countBirthdays(client, "two")]).toEqual([0, 1]);
  });
});

describe("listNextBirthdays", () => {
  const { client } = createServerTestClient({
    discord_birthdays: [
      birthday("january", 1, 2),
      birthday("yesterday", 12, 28),
      birthday("today", 12, 29),
      birthday("doesn't know", 12, 30, { listed: false }),
      birthday("last day", 12, 31),
      birthday("elsewhere", 12, 30, { guild_id: "two" }),
    ],
  });
  const next = async (limit: number) => (await listNextBirthdays(client, "one", { month: 12, day: 29 }, limit)).map((row) => row.discord_user_id);

  it("goes on over the end of the year, without who doesn't know about the list", async () => {
    expect(await next(5)).toEqual(["today", "last day", "january", "yesterday"]);
    expect(await next(2)).toEqual(["today", "last day"]);
    expect(await next(3)).toEqual(["today", "last day", "january"]);
  });
});

describe("the morning post", () => {
  const NOW = new Date("2027-05-03T10:00:00.000Z");
  const CLAIMED = "2027-05-03T09:59:00.000Z";
  const setUp = (values: TestRow = {}) => {
    const row: TestRow = { guild_id: "one", kind: "birthdays", day: "2027-05-03", posts: 0, claimed_at: CLAIMED, first_tried_at: CLAIMED, next_try_at: CLAIMED, ...values };
    const { client } = createServerTestClient({ discord_birthday_posts: [row] });
    return { client, row, post: { ...row } as unknown as ClaimedBirthdayPost };
  };

  it("leaves room for who fills theirs in later that day, up to a limit", async () => {
    const first = setUp();
    await finishBirthdayPost(first.client, first.post, { posted: true }, NOW);
    expect(first.row).toMatchObject({ posts: 1, claimed_at: null, first_tried_at: null, next_try_at: "2027-05-03T10:10:00.000Z" });

    const last = setUp({ posts: BIRTHDAY_POSTS_PER_DAY - 1 });
    await finishBirthdayPost(last.client, last.post, { posted: true }, NOW);
    expect(last.row).toMatchObject({ posts: BIRTHDAY_POSTS_PER_DAY, next_try_at: null });
  });

  it("doesn't count when nothing went up, and says the years in the server once", async () => {
    const nobody = setUp();
    await finishBirthdayPost(nobody.client, nobody.post, { posted: false }, NOW);
    expect(nobody.row).toMatchObject({ posts: 0, next_try_at: NOW.toISOString() });

    const years = setUp({ kind: "server_birthdays" });
    await finishBirthdayPost(years.client, years.post, { posted: false }, NOW);
    expect(years.row).toMatchObject({ posts: 0, next_try_at: null });
  });

  it("starts over only when Discord surely has nothing", async () => {
    const unsure = setUp();
    await retryBirthdayPost(unsure.client, unsure.post, NOW, { nothingSent: false });
    expect(unsure.row).toMatchObject({ claimed_at: null, first_tried_at: CLAIMED, next_try_at: NOW.toISOString() });
    const refused = setUp();
    await retryBirthdayPost(refused.client, refused.post, NOW, { nothingSent: true });
    expect(refused.row.first_tried_at).toBeNull();
  });

  it("leaves a post alone that somebody else took meanwhile", async () => {
    const { client, row, post } = setUp();
    row.claimed_at = "2027-05-03T10:00:30.000Z";
    await finishBirthdayPost(client, post, { posted: true }, NOW);
    expect(row).toMatchObject({ posts: 0, claimed_at: "2027-05-03T10:00:30.000Z" });
  });

  it("can be sent again for three minutes", () => {
    const { post } = setUp();
    expect(mayRetryBirthdayPost(post, NOW)).toBe(true);
    expect(mayRetryBirthdayPost(post, new Date(Date.parse(CLAIMED) + 3 * 60_000))).toBe(false);
  });

  it("notes the year for who was in it", async () => {
    const { client, tables } = createServerTestClient({ discord_birthdays: [birthday("5", 5, 3), birthday("6", 5, 3), birthday("5", 5, 3, { guild_id: "two" })] });
    await markCelebrated(client, "one", ["5"], "2027-05-03");
    expect(tables.discord_birthdays?.map((row) => row.celebrated_year)).toEqual([2027, null, null]);
  });
});
