import { expect, test } from "bun:test";
import { twitchChatMessage, twitchCheer, twitchRaid, twitchRedemption } from "./catalog/twitch";
import { NeutralEventSchema } from "./events/types";
import { tryItEvent } from "./messages";

const ME = { id: "111", login: "streamer", name: "Streamer" };

test("tryItEvent puts the streamer in the sample, with a fresh dashboard id", () => {
  const raid = tryItEvent(twitchRaid.sample, {}, ME);
  expect(raid.broadcasterId).toBe("111");
  expect(raid.id.startsWith("try_it-")).toBe(true);
  expect(raid.type === "stream.raid" && raid.data.from).toEqual(ME);

  const chat = tryItEvent(twitchChatMessage.sample, { command: "!lurk" }, ME);
  expect(chat.type === "stream.chat_message" && chat.data.text).toBe("!lurk");
  // A cleared command runs on every message, so any sample text will do.
  const anyChat = tryItEvent(twitchChatMessage.sample, { command: "" }, ME);
  expect(anyChat.type === "stream.chat_message" && anyChat.data.text).toBe("!hype");

  const reward = tryItEvent(twitchRedemption.sample, { rewardId: "r-1" }, ME);
  expect(reward.type === "stream.redemption" && reward.data.reward.id).toBe("r-1");

  for (const event of [raid, chat, reward, tryItEvent(twitchCheer.sample, {}, ME)]) {
    expect(NeutralEventSchema.safeParse(event).success).toBe(true);
  }
});
