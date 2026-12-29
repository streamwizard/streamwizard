import { describe, expect, test } from "bun:test";
import type { DiscordChannel, DiscordRole } from "@repo/discord-api";
import { channelKind } from "./channel-kind";
import { toChannelOptions, toRoleOptions } from "./options";

// Discord's own numbers.
const TEXT = 0;
const VOICE = 2;
const CATEGORY = 4;
const NEWS = 5;
const STAGE = 13;
const FORUM = 15;

const channel = (id: string, type: number, position: number, parent_id: string | null = null) =>
  ({ id, type, position, parent_id, name: `name-${id}` }) as DiscordChannel;
const role = (id: string, position: number, color = 0) => ({ id, position, color, name: `role-${id}` }) as DiscordRole;

const channels = [
  channel("chat", TEXT, 1, "community"),
  channel("community", CATEGORY, 2),
  channel("news", NEWS, 0, "info"),
  channel("rules", TEXT, 1, "info"),
  channel("info", CATEGORY, 1),
  channel("lobby", TEXT, 5),
  channel("talk", VOICE, 3, "community"),
  channel("ideas", FORUM, 0, "community"),
];

test("a channel's kind", () => {
  expect([TEXT, NEWS, VOICE, STAGE, CATEGORY, FORUM].map(channelKind)).toEqual(["text", "announcement", "voice", "voice", "category", "forum"]);
});

describe("channel options", () => {
  test("only the kinds asked for, in the order of Discord's sidebar", () => {
    expect(toChannelOptions(channels, ["text"]).map((one) => one.value)).toEqual(["lobby", "rules", "chat"]);
    expect(toChannelOptions(channels, ["text", "announcement"]).map((one) => one.value)).toEqual(["lobby", "news", "rules", "chat"]);
  });

  test("a channel stands under its category's name, and a category has no hash", () => {
    expect(toChannelOptions(channels, ["text"])[1]).toEqual({ value: "rules", label: "#name-rules", group: "name-info" });
    expect(toChannelOptions(channels, ["text"])[0]?.group).toBe("No category");
    expect(toChannelOptions(channels, ["category"])).toEqual([
      { value: "info", label: "name-info", group: "Categories" },
      { value: "community", label: "name-community", group: "Categories" },
    ]);
  });
});

describe("role options", () => {
  const roles = [role("low", 1), role("bot", 5, 0x00ff0a), role("high", 9)];

  test("the highest role first, with its colour", () => {
    expect(toRoleOptions(roles).map((one) => [one.value, one.color])).toEqual([
      ["high", undefined],
      ["bot", "#00ff0a"],
      ["low", undefined],
    ]);
    expect(toRoleOptions(roles).some((one) => one.disabledReason !== undefined)).toBe(false);
  });

  test("a role that can't be picked says why", () => {
    const options = toRoleOptions(roles, (one) => (one.position > 5 ? "Above the bot's own role" : null));
    expect(options.map((one) => one.disabledReason)).toEqual(["Above the bot's own role", undefined, undefined]);
  });
});
