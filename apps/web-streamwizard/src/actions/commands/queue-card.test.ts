import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { ActionError } from "@/lib/action-error";
import * as auth from "@/lib/auth";
import * as access from "@/server/discord/servers/access";
import { NOT_YOURS } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import * as ids from "@/server/discord/servers/checked-ids";
import { resetSends } from "@/server/discord/servers/send-limit";

const GUILD = "500000000000000021";
const CHANNEL = "500000000000000031";
const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const signedIn = spyOn(auth, "tryAuthContext");
const check = spyOn(access, "checkDiscordServer");
const channel = spyOn(ids, "checkPostChannel");
const place = spyOn(discordBot, "placeQueueCard");
afterAll(() => {
  for (const spy of [signedIn, check, channel, place]) spy.mockRestore();
  mock.module("next/cache", () => realCache);
});
const { placeQueueCard } = await import("./queue-card");

beforeEach(() => {
  resetSends();
  signedIn.mockReset().mockResolvedValue({ user: { id: "user-1" } } as never);
  check.mockReset().mockResolvedValue({ status: "active", server: { guild_id: GUILD } } as never);
  channel.mockReset().mockResolvedValue({} as never);
  place.mockReset().mockResolvedValue({ ok: true, data: { ok: true, channelId: CHANNEL, messageId: "1" } });
});

test("posts it in a channel the bot can post in, and takes it away", async () => {
  expect(await placeQueueCard({ guildId: GUILD, channelId: CHANNEL })).toEqual({ success: true });
  expect(await placeQueueCard({ guildId: GUILD, channelId: null })).toEqual({ success: true });
  expect(place.mock.calls).toEqual([[GUILD, { channelId: CHANNEL }], [GUILD, { channelId: null }]]);
  expect(channel).toHaveBeenCalledTimes(1);

  channel.mockRejectedValue(new ActionError("The bot can't post in #rules yet."));
  expect(await placeQueueCard({ guildId: GUILD, channelId: CHANNEL })).toEqual({ success: false, error: "The bot can't post in #rules yet." });
  expect(place).toHaveBeenCalledTimes(2);
});

test("says what the bot says, and never asks it about somebody else's server", async () => {
  place.mockResolvedValue({ ok: false, reason: "refused", code: "channel", error: "The bot can't see that channel." });
  expect(await placeQueueCard({ guildId: GUILD, channelId: CHANNEL })).toEqual({ success: false, error: "The bot can't see that channel." });
  check.mockResolvedValue({ status: "not_found" });
  expect(await placeQueueCard({ guildId: GUILD, channelId: null })).toEqual({ success: false, error: NOT_YOURS });
  expect(place).toHaveBeenCalledTimes(1);
});
