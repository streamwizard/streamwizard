import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { countLimitUsage, isDiscordLimitError, readDiscordLimitError } from "./limits";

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

  it("counts switched-on workflows with a slash command", async () => {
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
  });

  it("counts everything else in a table of its own, of this server only", async () => {
    const rows = (here: number) => [...Array.from({ length: here }, () => ({ guild_id: "one" })), { guild_id: "other" }];
    const { client } = createServerTestClient({
      discord_clip_rules: rows(1),
      discord_ticket_panels: rows(2),
      discord_voice_hubs: rows(3),
      discord_built_messages: rows(4),
      discord_message_schedules: rows(5),
      discord_stat_channels: rows(6),
    });
    const limits = ["max_clip_rules", "max_ticket_panels", "max_voice_hubs", "max_messages", "max_message_schedules", "max_stat_channels"] as const;
    expect(await Promise.all(limits.map((limit) => countLimitUsage(client, OWNER, limit)))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("counts invite links that do something for as long as they work", async () => {
    const codes = ["works", "gone"];
    const { client } = createServerTestClient({
      discord_invite_links: codes.map((code) => ({ guild_id: "one", code, gone_at: code === "gone" ? "2027-03-01T12:00:00Z" : null })),
      discord_invite_extras: codes.map((code) => ({ guild_id: "one", code, role_id: "1" })),
    });
    expect(await countLimitUsage(client, OWNER, "max_invite_extras")).toBe(1);
  });
});
