import { describe, expect, test } from "bun:test";
import {
  createDiscordForumPost,
  createDiscordInvite,
  createDiscordThread,
  deleteDiscordThread,
  DiscordChannelType,
  DiscordErrorCode,
  DiscordForbiddenError,
  DiscordMessageFlag,
  DiscordUnknownChannelError,
  forumNeedsTag,
  getDiscordChannel,
  getDiscordChannelMemberPermissions,
  renameDiscordChannel,
} from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();

test("a deleted channel is told apart from a hidden one", async () => {
  discord.answer(200, { id: "4", name: "general" });
  expect(await getDiscordChannel("4")).toMatchObject({ name: "general" });
  expect(discord.last()).toMatchObject({ method: "GET", path: "/channels/4" });
  discord.refuse(404, DiscordErrorCode.UnknownChannel);
  await expect(getDiscordChannel("4")).rejects.toBeInstanceOf(DiscordUnknownChannelError);
  discord.refuse(403, DiscordErrorCode.MissingAccess);
  await expect(getDiscordChannel("4")).rejects.toBeInstanceOf(DiscordForbiddenError);
});

test("a rename changes only the name", async () => {
  discord.answer(200, { id: "4", name: "Members: 13" });
  await renameDiscordChannel("4", "Members: 13", "Statistics");
  expect(discord.last()).toMatchObject({ method: "PATCH", path: "/channels/4" });
  expect(discord.last().body).toEqual({ name: "Members: 13" });
  expect(discord.last().headers.get("x-audit-log-reason")).toBe("Statistics");
});

test("a member's permissions in a channel come as Discord worked them out", async () => {
  discord.answer(200, { permissions: "2048" });
  expect(await getDiscordChannelMemberPermissions("4", "2")).toBe("2048");
  expect(discord.last()).toMatchObject({ method: "GET", path: "/channels/4/permissions/member/2" });
});

test("an invite is always a new link, with the end and limit that were given", async () => {
  discord.answer(200, { code: "abc", uses: 0 });
  expect(await createDiscordInvite("4", { max_age: 0, max_uses: 0, reason: "For Instagram" })).toMatchObject({ code: "abc" });
  expect(discord.last()).toMatchObject({ method: "POST", path: "/channels/4/invites" });
  expect(discord.last().body).toEqual({ max_age: 0, max_uses: 0, unique: true });
  expect(discord.last().headers.get("x-audit-log-reason")).toBe("For%20Instagram");
});

describe("threads", () => {
  test("on their own are public unless a type is given", async () => {
    discord.answer(201, { id: "9" });
    expect(await createDiscordThread("4", { name: "Tonight", auto_archive_duration: 1440 })).toMatchObject({ id: "9" });
    expect(discord.last()).toMatchObject({ method: "POST", path: "/channels/4/threads" });
    expect(discord.last().body).toEqual({ name: "Tonight", auto_archive_duration: 1440, type: 11 });
    discord.answer(201, { id: "9" });
    await createDiscordThread("4", { name: "News", type: DiscordChannelType.AnnouncementThread });
    expect(discord.last().body).toEqual({ name: "News", type: 10 });
  });

  test("at a message take their type from the channel", async () => {
    discord.answer(201, { id: "5" });
    await createDiscordThread("4", { name: "Tonight", messageId: "5", reason: "Workflow" });
    expect(discord.last()).toMatchObject({ method: "POST", path: "/channels/4/messages/5/threads" });
    expect(discord.last().body).toEqual({ name: "Tonight" });
    expect(discord.last().headers.get("x-audit-log-reason")).toBe("Workflow");
  });

  test("a second one at the same message says so", async () => {
    discord.refuse(400, DiscordErrorCode.ThreadAlreadyExists);
    await expect(createDiscordThread("4", { name: "Again", messageId: "5" })).rejects.toMatchObject({
      kind: "refused",
      code: DiscordErrorCode.ThreadAlreadyExists,
    });
  });

  test("a forum post holds its first message and tags", async () => {
    discord.answer(201, { id: "9", message: { id: "9" } });
    const message = {
      flags: DiscordMessageFlag.IsComponentsV2,
      components: [{ type: 10 as const, content: "Live now" }],
      allowed_mentions: { parse: [] },
    };
    expect(await createDiscordForumPost("4", { name: "Tonight", message, applied_tags: ["70"], reason: "Alert" })).toMatchObject({
      id: "9",
      message: { id: "9" },
    });
    expect(discord.last()).toMatchObject({ method: "POST", path: "/channels/4/threads" });
    expect(discord.last().body).toEqual({ name: "Tonight", message, applied_tags: ["70"] });
  });

  test("a forum asks for a tag only with its own flag for that", () => {
    expect([{}, { flags: 0 }, { flags: 1 << 1 }, { flags: 1 << 4 }, { flags: (1 << 4) | (1 << 15) }].map(forumNeedsTag)).toEqual([false, false, false, true, true]);
  });

  test("go with everything in them, and one that is gone already says so", async () => {
    discord.answer(200, { id: "9" });
    await deleteDiscordThread("9", "Workflow");
    expect(discord.last()).toMatchObject({ method: "DELETE", path: "/channels/9" });
    discord.refuse(404, DiscordErrorCode.UnknownChannel);
    await expect(deleteDiscordThread("9")).rejects.toBeInstanceOf(DiscordUnknownChannelError);
  });
});
