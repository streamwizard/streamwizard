import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { countLimitUsage, countOtherCommands, type DiscordPlanLimits, getLimitUsage, isDiscordLimitError, readDiscordLimitError } from "./limits";

const OWNER = { guildId: "one", userId: "ann" };

describe("readDiscordLimitError", () => {
  it("reads which limit refused a write and how many it allows", () => {
    const error = { code: "23514", message: "discord limit reached: max_clip_rules", details: "3" };
    expect(readDiscordLimitError(error)).toEqual({ limit: "max_clip_rules", allowed: 3 });
    expect(isDiscordLimitError(error)).toBe(true);
  });

  it("doesn't take another refused value for a limit", () => {
    expect(isDiscordLimitError({ code: "23514", message: 'new row violates check constraint "discord_clip_rules_text_check"' })).toBe(false);
    expect(isDiscordLimitError({ code: "P0001", message: "discord limit reached: max_clip_rules" })).toBe(false);
    expect(isDiscordLimitError(new Error("discord limit reached: max_clip_rules"))).toBe(false);
    expect(isDiscordLimitError(null)).toBe(false);
  });
});

describe("what counts for a limit", () => {
  const inServers = (...rows: TestRow[]) => [...rows.map((row) => ({ ...row, guild_id: "one" })), { ...rows[0], guild_id: "other" }];

  it("counts an account's servers without the ones the bot left", async () => {
    const { client } = createServerTestClient({
      discord_servers: [
        { guild_id: "one", user_id: "ann", removed_at: null },
        { guild_id: "gone", user_id: "ann", removed_at: "2027-01-01T00:00:00Z" },
        { guild_id: "bobs", user_id: "bob", removed_at: null },
      ],
    });
    expect(await countLimitUsage(client, OWNER, "max_servers")).toBe(1);
  });

  it("doesn't count the own channel, and only reward roles", async () => {
    const { client } = createServerTestClient({
      discord_alert_targets: inServers({ is_own: false }, { is_own: false }, { is_own: true }),
      discord_role_rules: inServers({ kind: "reward" }, { kind: "subscriber" }),
    });
    expect(await countLimitUsage(client, OWNER, "max_alert_targets")).toBe(2);
    expect(await countLimitUsage(client, OWNER, "max_reward_roles")).toBe(1);
  });

  it("counts switched-on workflows with a slash command, without the one being saved", async () => {
    const trigger = (id: string, enabled: boolean, eventType = "discord.command_used", userId = "ann") => ({
      workflow_id: id,
      user_id: userId,
      event_type: eventType,
      workflows: { enabled },
    });
    const { client } = createServerTestClient({
      workflow_triggers: [
        trigger("on", true),
        trigger("also-on", true),
        trigger("off", false),
        trigger("other-event", true, "stream.online"),
        trigger("bobs", true, "discord.command_used", "bob"),
      ],
    });
    expect(await countLimitUsage(client, OWNER, "max_commands")).toBe(2);
    expect(await countOtherCommands(client, "ann", "on")).toBe(1);
    expect(await countOtherCommands(client, "ann", "off")).toBe(2);
  });

  it("puts every limit next to what is in use", async () => {
    const limits = {
      max_servers: 1,
      max_alert_targets: 2,
      max_clip_rules: 3,
      max_reward_roles: 4,
      max_ticket_panels: 5,
      max_voice_hubs: 6,
      max_messages: 7,
      max_message_schedules: 8,
      max_stat_channels: 9,
      max_commands: 10,
    } as DiscordPlanLimits;
    const one = [{ guild_id: "one" }];
    const { client } = createServerTestClient({
      discord_clip_rules: one,
      discord_ticket_panels: [...one, ...one],
      discord_voice_hubs: one,
      discord_built_messages: [...one, ...one, ...one],
      discord_message_schedules: one,
      discord_stat_channels: [...one, ...one, { guild_id: "other" }],
    });
    expect(await getLimitUsage(client, OWNER, limits)).toEqual({
      max_servers: { used: 0, allowed: 1 },
      max_alert_targets: { used: 0, allowed: 2 },
      max_clip_rules: { used: 1, allowed: 3 },
      max_reward_roles: { used: 0, allowed: 4 },
      max_ticket_panels: { used: 2, allowed: 5 },
      max_voice_hubs: { used: 1, allowed: 6 },
      max_messages: { used: 3, allowed: 7 },
      max_message_schedules: { used: 1, allowed: 8 },
      max_stat_channels: { used: 2, allowed: 9 },
      max_commands: { used: 0, allowed: 10 },
    });
  });
});
