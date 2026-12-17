import { describe, expect, test } from "bun:test";
import { twitchChatMessage, twitchRaid, twitchRedemption, twitchSubscribe } from "@repo/workflows/catalog/twitch";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { chatRules, triggerMatches } from "./match";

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
    expect(chatRules({ trigger_type: "twitch.chat_message", config: {} }, chat("hi"))?.who.roles).toEqual(["everyone"]);
    expect(chatRules({ trigger_type: "twitch.raid", config: {} }, raid)).toBeNull();
  });
});
