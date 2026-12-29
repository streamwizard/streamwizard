import { buttonPressed } from "@repo/workflows/catalog/button";
import { describe, expect, test } from "bun:test";
import { twitchChatMessage, twitchRaid, twitchRedemption, twitchSubscribe } from "@repo/workflows/catalog/twitch";
import { discordButtonClicked, discordCommandUsed, discordMemberJoined, discordRoleGained, discordVoiceJoined, discordVoiceLeft } from "@repo/workflows/catalog/discord-triggers";
import type { NeutralEvent, NeutralEventOf } from "@repo/workflows/events/types";
import { commandCooldown, triggerMatches, usageRules } from "./match";
import { flowSchedule } from "@repo/workflows/catalog/schedule";
import { commandUsed } from "@repo/workflows/catalog/command";

const raid = twitchRaid.sample;
const chat = (text: string) => ({ ...twitchChatMessage.sample, data: { ...twitchChatMessage.sample.data, text } }) as NeutralEvent;

describe("triggerMatches", () => {
  test("the trigger type must listen to the event", () => {
    expect(triggerMatches({ trigger_type: "twitch.raid", config: {} }, raid)).toBe(true);
    expect(triggerMatches({ trigger_type: "twitch.follow", config: {} }, raid)).toBe(false);
    expect(triggerMatches({ trigger_type: "nope", config: {} }, raid)).toBe(false);
  });

  test("a filter narrows it", () => {
    const filter = { field: "event.viewers", op: "gte", value: 100 };
    expect(triggerMatches({ trigger_type: "twitch.raid", config: { filter } }, raid)).toBe(false);
    expect(triggerMatches({ trigger_type: "twitch.raid", config: { filter: { ...filter, value: 10 } } }, raid)).toBe(true);
  });

  test("a chat command matches the first word, any case", () => {
    const t = { trigger_type: "twitch.chat_message", config: { command: "!hype" } };
    expect(triggerMatches(t, chat("!HYPE let's go"))).toBe(true);
    expect(triggerMatches(t, chat("!hypetrain"))).toBe(false);
    expect(triggerMatches(t, chat("say !hype"))).toBe(false);
    expect(triggerMatches({ trigger_type: "twitch.chat_message", config: {} }, chat("anything"))).toBe(true);
  });

  test("a cleared chat command matches every message", () => {
    const t = { trigger_type: "twitch.chat_message", config: { command: "" } };
    expect(triggerMatches(t, chat("anything"))).toBe(true);
    expect(triggerMatches(t, chat("!hype"))).toBe(true);
    expect(usageRules(t, chat("anything"))?.who?.roles).toEqual(["everyone"]);
  });

  test("a command starts only the workflow picked in it, whatever its filter lets through", () => {
    const used = commandUsed.sample as NeutralEventOf<"command.used">;
    const event = { ...used, data: { ...used.data, workflowId: "w1" } };
    const trigger = (workflow_id: string, config = {}) => ({ workflow_id, trigger_type: "command.used", config });
    expect([triggerMatches(trigger("w1"), event), triggerMatches(trigger("w2"), event)]).toEqual([true, false]);
    expect(triggerMatches(trigger("w1", { filter: { field: "event.platform", op: "eq", value: "discord" } }), event)).toBe(false);
    expect(usageRules(trigger("w1"), event)).toBeNull();
  });

  test("a button starts only its own workflow", () => {
    const pressed = buttonPressed.sample as NeutralEventOf<"button.pressed">;
    const event = { ...pressed, data: { ...pressed.data, workflowId: "w1" } };
    const trigger = (workflow_id: string) => ({ workflow_id, trigger_type: "button.pressed", config: { name: "Hype" } });
    expect([triggerMatches(trigger("w1"), event), triggerMatches(trigger("w2"), event)]).toEqual([true, false]);
  });

  test("a reward id must match", () => {
    expect(triggerMatches({ trigger_type: "twitch.redemption", config: { rewardId: "sample-reward" } }, twitchRedemption.sample)).toBe(true);
    expect(triggerMatches({ trigger_type: "twitch.redemption", config: { rewardId: "other" } }, twitchRedemption.sample)).toBe(false);
  });

  test("a stored config that no longer parses never matches", () => {
    expect(triggerMatches({ trigger_type: "twitch.chat_message", config: { command: "no bang" } }, chat("no bang"))).toBe(false);
  });

  test("gifted subs only when switched on", () => {
    const gifted = { ...twitchSubscribe.sample, data: { ...twitchSubscribe.sample.data, isGift: true } } as NeutralEvent;
    expect(triggerMatches({ trigger_type: "twitch.subscribe", config: {} }, gifted)).toBe(false);
    expect(triggerMatches({ trigger_type: "twitch.subscribe", config: { includeGifted: true } }, gifted)).toBe(true);
    expect(triggerMatches({ trigger_type: "twitch.subscribe", config: {} }, twitchSubscribe.sample)).toBe(true);
  });

  test("chat rules come with defaults; other triggers have none", () => {
    expect(usageRules({ trigger_type: "twitch.chat_message", config: {} }, chat("hi"))?.who?.roles).toEqual(["everyone"]);
    expect(usageRules({ trigger_type: "twitch.raid", config: {} }, raid)).toBeNull();
  });
});

describe("Discord triggers", () => {
  const command = { commandName: "vote", description: "Vote" };
  const { data } = discordRoleGained.sample as NeutralEventOf<"discord.role_gained">;
  const server = data.server.id;
  const role = data.role.id;
  const other = "100000000000000099";

  test("a slash command starts the workflow with that name, in that server", () => {
    const wants = (config: object) => triggerMatches({ trigger_type: "discord.command_used", config: { ...command, ...config } }, discordCommandUsed.sample);
    expect(wants({})).toBe(true);
    expect(wants({ commandName: "votes" })).toBe(false);
    expect(wants({ serverId: server })).toBe(true);
    expect(wants({ serverId: other })).toBe(false);
  });

  test("a button by its name, capitals or not", () => {
    const wants = (config: object) => triggerMatches({ trigger_type: "discord.button_clicked", config }, discordButtonClicked.sample);
    expect(wants({ buttonName: "Join" })).toBe(true);
    expect(wants({ buttonName: "leave" })).toBe(false);
    expect(wants({ buttonName: "join", serverId: other })).toBe(false);
  });

  test("a role by its id, and a join by its server", () => {
    expect(triggerMatches({ trigger_type: "discord.role_gained", config: { roleId: role } }, discordRoleGained.sample)).toBe(true);
    expect(triggerMatches({ trigger_type: "discord.role_gained", config: { roleId: other } }, discordRoleGained.sample)).toBe(false);
    for (const { type, sample } of [discordVoiceJoined, discordVoiceLeft]) {
      const voiceId = (sample as NeutralEventOf<"discord.voice_joined">).data.voice.id;
      expect(triggerMatches({ trigger_type: type, config: { voiceId } }, sample)).toBe(true);
      expect(triggerMatches({ trigger_type: type, config: { voiceId: other } }, sample)).toBe(false);
    }
    expect(triggerMatches({ trigger_type: "discord.role_lost", config: { roleId: role } }, discordRoleGained.sample)).toBe(false);
    expect(triggerMatches({ trigger_type: "discord.member_joined", config: {} }, discordMemberJoined.sample)).toBe(true);
    expect(triggerMatches({ trigger_type: "discord.member_joined", config: { serverId: other } }, discordMemberJoined.sample)).toBe(false);
    const daysOld = (value: number) => ({ filter: { field: "event.member.accountDays", op: "gte" as const, value } });
    expect(triggerMatches({ trigger_type: "discord.member_joined", config: daysOld(1) }, discordMemberJoined.sample)).toBe(true);
    expect(triggerMatches({ trigger_type: "discord.member_joined", config: daysOld(100_000) }, discordMemberJoined.sample)).toBe(false);
  });

  test("a command has a cooldown and no audience", () => {
    expect(usageRules({ trigger_type: "discord.command_used", config: { ...command, cooldown: { userSeconds: 30 } } }, discordCommandUsed.sample)).toMatchObject({ who: null, cooldown: { userSeconds: 30 } });
    expect(usageRules({ trigger_type: "discord.member_joined", config: {} }, discordMemberJoined.sample)).toBeNull();
  });
});

test("a command's cooldown ends a little before the bot's, so what the bot lets through starts", () => {
  const at = Date.parse(commandUsed.sample.occurredAt);
  const used = (seconds: { globalSeconds: number; userSeconds: number }) =>
    ({ ...commandUsed.sample, data: { ...commandUsed.sample.data, cooldown: { commandId: "c1", ...seconds } } }) as NeutralEvent;
  expect(commandCooldown(used({ globalSeconds: 0, userSeconds: 43_200 }), at + 2_000)).toEqual({ commandId: "c1", cooldown: { globalSeconds: 0, userSeconds: 43_188 } });
  expect(commandCooldown(used({ globalSeconds: 5, userSeconds: 0 }), at)).toBeNull();
  expect(commandCooldown(commandUsed.sample, at)).toBeNull();
  expect(commandCooldown(discordCommandUsed.sample, at)).toBeNull();
});

test("a schedule event starts only the workflow it's aimed at", () => {
  const event = { ...flowSchedule.sample, data: { ...flowSchedule.sample.data, workflowId: "w1" } } as NeutralEvent;
  const config = { schedule: { days: [5], time: "20:00", timeZone: "UTC" } };
  expect(triggerMatches({ trigger_type: "flow.schedule", config, workflow_id: "w1" }, event)).toBe(true);
  expect(triggerMatches({ trigger_type: "flow.schedule", config, workflow_id: "w2" }, event)).toBe(false);
});
