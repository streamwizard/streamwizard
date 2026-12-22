import { expect, test } from "bun:test";
import { listSteps } from "./catalog/registry";
import { SAMPLE_USER, twitchChatMessage, twitchCheer, twitchGiftSub, twitchRaid, twitchRedemption } from "./catalog/twitch";
import { eventPerson } from "./events/person";
import { NeutralEventSchema } from "./events/types";
import { tryItEvent } from "./messages";
import { sampleValues } from "./try-it";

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

test("no trigger's test event keeps the sample's person: the streamer stands in, so steps act on a real account", () => {
  const triggers = listSteps({ kind: "trigger", includeHidden: true }).filter((step) => step.kind === "trigger");
  const kept = triggers.filter((trigger) => {
    const event = JSON.stringify(tryItEvent(trigger.sample, {}, ME));
    return Object.values(SAMPLE_USER).some((value) => event.includes(value));
  });
  expect(kept.map((trigger) => trigger.type)).toEqual([]);
  for (const trigger of triggers) {
    expect(eventPerson(tryItEvent(trigger.sample, {}, ME))).toEqual(eventPerson(trigger.sample) ? ME : null);
  }
});

test("the test values for gifted subs name the streamer as the gifter", () => {
  const values = sampleValues(twitchGiftSub, tryItEvent(twitchGiftSub.sample, {}, ME));
  expect(values.find((v) => v.key === "gifter.name")?.value).toBe("Streamer");
});
