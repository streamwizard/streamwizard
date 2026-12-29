import { describe, expect, test } from "bun:test";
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

describe("a test of a workflow that starts in Discord", () => {
  const discord = { server: { id: "111111111111111111", name: "Mine" }, member: { id: "222222222222222222", name: "Me" }, channel: { id: "333333333333333333", name: "bots" } };
  const samples = listSteps({ kind: "trigger", provider: "discord", includeHidden: true }).flatMap((step) => (step.kind === "trigger" ? [step] : []));

  test("happens in the streamer's own server, by themselves", () => {
    expect(samples.length).toBe(12);
    for (const trigger of samples) {
      const event = tryItEvent(trigger.sample, {}, { ...ME, discord });
      expect(NeutralEventSchema.safeParse(event).success).toBe(true);
      expect(event.broadcasterId).toBe(ME.id);
      expect(event.data).toMatchObject({ server: discord.server });
      // Nobody ends a poll: its time runs out.
      expect("member" in event.data ? event.data.member : null).toEqual(event.type === "discord.poll_ended" ? null : expect.objectContaining(discord.member));
      if ("channel" in event.data) expect(event.data.channel).toEqual(discord.channel);
      if ("user" in event.data) expect(event.data.user).toEqual(ME);
    }
  });

  test("uses the command, button, role and voice channel of the trigger", () => {
    const start = (type: string, config: Record<string, unknown>) => {
      const trigger = samples.find((step) => step.type === type);
      if (!trigger) throw new Error(`no ${type}`);
      return tryItEvent(trigger.sample, config, { ...ME, discord }).data;
    };
    expect(start("discord.command_used", { commandName: "guess", takesText: "required" })).toMatchObject({ command: "guess", text: "Mario Kart" });
    // A command that takes no text never has one.
    expect(start("discord.command_used", { commandName: "guess" })).toMatchObject({ text: "" });
    expect(start("discord.button_clicked", { buttonName: "leave" })).toMatchObject({ button: "leave" });
    expect(start("discord.role_gained", { roleId: "444444444444444444" })).toMatchObject({ role: { id: "444444444444444444" } });
    expect(start("discord.voice_joined", { voiceId: "444444444444444445" })).toMatchObject({ voice: { id: "444444444444444445" } });
    expect(start("discord.voice_left", { voiceId: "444444444444444445" })).toMatchObject({ voice: { id: "444444444444444445" } });
    expect(start("discord.role_lost", { roleId: "444444444444444444" })).toMatchObject({ role: { id: "444444444444444444" } });
  });
});
