import { describe, expect, test } from "bun:test";
import {
  endDiscordPoll,
  pinDiscordMessage,
  publishToFollowers,
  deleteDiscordChannelMessage,
  DiscordButtonStyle,
  DiscordComponentType,
  DiscordErrorCode,
  DiscordMessageFlag,
  editDiscordChannelMessage,
  sendDiscordChannelMessage,
  sendDiscordDirectMessage,
  type DiscordMessagePayload,
} from "../index";
import { fakeDiscord } from "../test/fake-discord";

const discord = fakeDiscord();

describe("a channel message", () => {
  const newStyle: DiscordMessagePayload = {
    flags: DiscordMessageFlag.IsComponentsV2 | DiscordMessageFlag.SuppressNotifications,
    components: [
      { type: DiscordComponentType.TextDisplay, content: "<@&3>" },
      {
        type: DiscordComponentType.Container,
        accent_color: 0x9146ff,
        components: [
          {
            type: DiscordComponentType.ActionRow,
            components: [
              { type: DiscordComponentType.Button, style: DiscordButtonStyle.Link, label: "Watch", url: "https://twitch.tv/example" },
              { type: DiscordComponentType.Button, style: DiscordButtonStyle.Primary, label: "Remind me", custom_id: "remind:1" },
            ],
          },
        ],
      },
    ],
    allowed_mentions: { parse: [], roles: ["3"] },
    nonce: "abc",
    enforce_nonce: true,
  };

  test("is sent as given, buttons, flags and nonce included, and gives its id", async () => {
    discord.answer(200, { id: "5", content: "" });
    expect(await sendDiscordChannelMessage("4", newStyle)).toEqual({ id: "5" });
    expect(discord.last()).toMatchObject({ method: "POST", path: "/channels/4/messages" });
    expect(discord.last().headers.get("content-type")).toBe("application/json");
    expect(discord.last().body).toEqual({
      flags: 36864,
      components: [
        { type: 10, content: "<@&3>" },
        {
          type: 17,
          accent_color: 0x9146ff,
          components: [
            {
              type: 1,
              components: [
                { type: 2, style: 5, label: "Watch", url: "https://twitch.tv/example" },
                { type: 2, style: 1, label: "Remind me", custom_id: "remind:1" },
              ],
            },
          ],
        },
      ],
      allowed_mentions: { parse: [], roles: ["3"] },
      nonce: "abc",
      enforce_nonce: true,
    });
  });

  test("never pings on an edit, also when the payload would", async () => {
    discord.answer(200, { id: "5" });
    expect(await editDiscordChannelMessage("4", "5", { content: "@everyone", allowed_mentions: { parse: ["everyone"], roles: ["3"] } })).toEqual({ id: "5" });
    expect(discord.last()).toMatchObject({ method: "PATCH", path: "/channels/4/messages/5" });
    expect(discord.last().body).toEqual({ content: "@everyone", allowed_mentions: { parse: [] } });
  });

  test("that is already gone counts as deleted, a channel that is gone doesn't", async () => {
    discord.answer(204);
    await deleteDiscordChannelMessage("4", "5", "Workflow");
    expect(discord.last()).toMatchObject({ method: "DELETE", path: "/channels/4/messages/5" });
    expect(discord.last().headers.get("x-audit-log-reason")).toBe("Workflow");
    discord.refuse(404, DiscordErrorCode.UnknownMessage);
    await expect(deleteDiscordChannelMessage("4", "5")).resolves.toBeUndefined();
    discord.refuse(404, DiscordErrorCode.UnknownChannel);
    await expect(deleteDiscordChannelMessage("4", "5")).rejects.toMatchObject({ kind: "gone", code: DiscordErrorCode.UnknownChannel });
  });
});

describe("a direct message", () => {
  test("opens the channel with somebody and posts there", async () => {
    discord.answer(200, { id: "9" });
    discord.answer(200, { id: "5" });
    await sendDiscordDirectMessage("2", { content: "hi" });
    expect(discord.seen.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
      { method: "POST", path: "/users/@me/channels", body: { recipient_id: "2" } },
      { method: "POST", path: "/channels/9/messages", body: { content: "hi" } },
    ]);
  });

  test("to somebody who takes none is not allowed", async () => {
    discord.answer(200, { id: "9" });
    discord.refuse(403, DiscordErrorCode.CannotMessageUser);
    const error = await sendDiscordDirectMessage("2", { content: "hi" }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "not_allowed", code: DiscordErrorCode.CannotMessageUser });
    expect(String(error)).toContain("Couldn't send DM to 2: 403");
  });
});

describe("publishing to the servers that follow the channel", () => {
  test("asks Discord for that message, and one that was published already counts as done", async () => {
    discord.answer(200, { id: "5" });
    expect(await publishToFollowers("4", "5")).toBe(true);
    expect(discord.last()).toMatchObject({ method: "POST", path: "/channels/4/messages/5/crosspost" });
    discord.refuse(400, DiscordErrorCode.AlreadyPublished);
    expect(await publishToFollowers("4", "5")).toBe(true);
  });

  test("isn't an error when the hour is full, the channel has no followers or the message is gone", async () => {
    discord.answer(429, { retry_after: 1800, message: "You are being rate limited." });
    expect(await publishToFollowers("4", "5")).toBe(false);
    discord.refuse(400, DiscordErrorCode.WrongChannelType);
    expect(await publishToFollowers("4", "5")).toBe(false);
    discord.refuse(404, DiscordErrorCode.UnknownMessage);
    expect(await publishToFollowers("4", "5")).toBe(false);
  });

  test("throws for anything else", async () => {
    discord.refuse(403, DiscordErrorCode.MissingPermissions);
    expect(await publishToFollowers("4", "5").catch((e: unknown) => e)).toMatchObject({ kind: "not_allowed" });
  });
});

describe("pinning a message", () => {
  test("asks Discord for that one, and says what it was when it's gone or the channel is full", async () => {
    discord.answer(204);
    await pinDiscordMessage("4", "5", "Why");
    expect(discord.last()).toMatchObject({ method: "PUT", path: "/channels/4/messages/pins/5" });
    discord.refuse(404, DiscordErrorCode.UnknownMessage);
    expect(String(await pinDiscordMessage("4", "5").catch((e: unknown) => e))).toContain("Discord message 5 in channel 4 no longer exists");
    discord.refuse(400, DiscordErrorCode.MaxPins);
    expect(await pinDiscordMessage("4", "5").catch((e: unknown) => e)).toMatchObject({ kind: "refused", code: DiscordErrorCode.MaxPins });
  });
});

describe("ending a poll", () => {
  test("asks Discord for that one, and a poll that was over already counts as ended", async () => {
    discord.answer(200, { id: "5" });
    await endDiscordPoll("4", "5");
    expect(discord.last()).toMatchObject({ method: "POST", path: "/channels/4/polls/5/expire" });
    discord.refuse(400, DiscordErrorCode.PollExpired);
    await endDiscordPoll("4", "5");
    discord.refuse(404, DiscordErrorCode.UnknownMessage);
    expect(await endDiscordPoll("4", "5").catch((e: unknown) => e)).toMatchObject({ code: DiscordErrorCode.UnknownMessage });
  });
});
