import { describe, expect, test } from "bun:test";
import { DiscordApi, DiscordErrorCode, DiscordEventStatus } from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();
const { events } = new DiscordApi({ guildId: "1" });
const stream = {
  name: "Friday stream",
  location: "https://twitch.tv/example",
  scheduled_start_time: "2027-01-01T19:00:00Z",
  scheduled_end_time: "2027-01-01T22:00:00Z",
};

test("the list is read from the server", async () => {
  discord.answer(200, [{ id: "6" }]);
  expect(await events.list()).toMatchObject([{ id: "6" }]);
  expect(discord.last()).toMatchObject({ method: "GET", path: "/guilds/1/scheduled-events" });
});

describe("a new event", () => {
  test("is one outside Discord, with a place and an end", async () => {
    discord.answer(200, { id: "6" });
    expect(await events.create({ ...stream, description: "Come by", reason: "Twitch schedule" })).toMatchObject({ id: "6" });
    expect(discord.last()).toMatchObject({ method: "POST", path: "/guilds/1/scheduled-events" });
    expect(discord.last().body).toEqual({
      name: "Friday stream",
      description: "Come by",
      scheduled_start_time: "2027-01-01T19:00:00Z",
      scheduled_end_time: "2027-01-01T22:00:00Z",
      entity_type: 3,
      entity_metadata: { location: "https://twitch.tv/example" },
      privacy_level: 2,
    });
    expect(discord.last().headers.get("x-audit-log-reason")).toBe("Twitch%20schedule");
  });

  test("goes without a description when there is none: Discord refuses an empty one", async () => {
    for (const description of [undefined, null, ""]) {
      discord.answer(200, { id: "6" });
      await events.create({ ...stream, description });
      expect(discord.last().body).not.toHaveProperty("description");
    }
  });
});

describe("a change", () => {
  test("sends only what changes", async () => {
    discord.answer(200, { id: "6" });
    await events.edit("6", { name: "New name" });
    expect(discord.last()).toMatchObject({ method: "PATCH", path: "/guilds/1/scheduled-events/6" });
    expect(discord.last().body).toEqual({ name: "New name" });
    discord.answer(200, { id: "6" });
    await events.edit("6", { location: "Twitch", status: DiscordEventStatus.Canceled });
    expect(discord.last().body).toEqual({ entity_metadata: { location: "Twitch" }, status: 4 });
  });

  test("can take the description away", async () => {
    for (const description of [null, ""]) {
      discord.answer(200, { id: "6" });
      await events.edit("6", { description });
      expect(discord.last().body).toEqual({ description: null });
    }
  });
});

test("deleting an event that is already gone is done, one the bot may not touch isn't", async () => {
  discord.answer(204);
  await events.delete("6", "Off the schedule");
  expect(discord.last()).toMatchObject({ method: "DELETE", path: "/guilds/1/scheduled-events/6" });
  discord.refuse(404, DiscordErrorCode.UnknownScheduledEvent);
  await expect(events.delete("6")).resolves.toBeUndefined();
  discord.refuse(404, DiscordErrorCode.UnknownGuild);
  await expect(events.delete("6")).rejects.toMatchObject({ kind: "gone", code: DiscordErrorCode.UnknownGuild });
  discord.refuse(403, DiscordErrorCode.MissingPermissions);
  await expect(events.delete("6")).rejects.toMatchObject({ kind: "not_allowed" });
});
