import { beforeEach, describe, expect, it } from "bun:test";
import { ChannelType, MessageType, PermissionFlagsBits, SnowflakeUtil } from "discord.js";
import type { HistoryQuarter } from "@repo/supabase/queries/discord/servers/analytics-history";
import { BOT_ID, discordAnswers, gateway, idsIn, inServer, MEMBER_ID, messagePayload, reported, resetBot, rolePayload, settle, startBot } from "@/test/fake-bot";
import { functions, outage, rowsOf, writes } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// In the real bot: the messages Discord still has are read once, and only totals
// go to the database.

const client = await startBot();
const { beginHistory, historySettled, readOpenHistory } = await import("./history");
const { dropServerAccess } = await import("@/modules/servers/access");

const UNTIL = Date.parse("2027-03-01T12:00:00Z");
const FROM = UNTIL - 30 * 86_400_000;
const THREAD = "77700000000000001";

let nextServer = 170;
let guildId: string;
let ids: ReturnType<typeof idsIn>;
let saved: { p_channel_id: string; p_under_id: string; p_quarters: HistoryQuarter[] }[];
/** What Discord has, by channel, the newest first. */
let messages: Record<string, Record<string, unknown>[]>;
let refused: Record<string, number>;
let asked: string[];

const old = (minutesBefore: number, patch: Record<string, unknown> = {}) => {
  const timestamp = UNTIL - minutesBefore * 60_000;
  return { ...messagePayload(guildId, "a secret"), id: String(SnowflakeUtil.generate({ timestamp })), timestamp: new Date(timestamp).toISOString(), ...patch };
};
const settings = () => rowsOf("discord_server_settings").find((row) => row.guild_id === guildId)!;
const history = () => rowsOf("discord_analytics_history").find((row) => row.guild_id === guildId)!;
const totals = (channel: string) => {
  const quarters = saved.find(({ p_channel_id }) => p_channel_id === channel)?.p_quarters ?? [];
  return quarters.reduce((total, { messages: written }) => total + written, 0);
};
const allowReading = (allowed: boolean) =>
  gateway("GUILD_ROLE_UPDATE", { guild_id: guildId, role: rolePayload(guildId, PermissionFlagsBits.ViewChannel | (allowed ? PermissionFlagsBits.ReadMessageHistory : 0n)) });
async function read(): Promise<void> {
  await readOpenHistory(client);
  await historySettled();
}

beforeEach(async () => {
  resetBot();
  saved = [];
  messages = {};
  refused = {};
  asked = [];
  guildId = `900000000000000${nextServer++}`;
  ids = idsIn(guildId);
  functions.add_discord_history = (args) => {
    saved.push(structuredClone(args) as (typeof saved)[number]);
    (history().done_channels as string[]).push(String(args.p_channel_id));
    return true;
  };
  discordAnswers.with = (method, path) => {
    if (method !== "GET") return null;
    const [, channel = "", query = ""] = /^\/channels\/(\d+)\/messages\?(.*)$/.exec(path) ?? [];
    if (channel) {
      asked.push(channel);
      if (refused[channel]) return Response.json({ code: refused[channel], message: "no" }, { status: 403 });
      const before = BigInt(new URLSearchParams(query).get("before") ?? 0);
      return Response.json((messages[channel] ?? []).filter(({ id }) => BigInt(String(id)) < before).slice(0, 100));
    }
    if (path.endsWith("/threads/active")) return Response.json({ threads: [], members: [] });
    if (path.includes("/threads/archived/public")) {
      const mine = path.includes(ids.general);
      const thread = (id: string, archived: number) => ({
        id, guild_id: guildId, parent_id: ids.general, type: ChannelType.PublicThread, name: "thread", owner_id: MEMBER_ID, message_count: 1, member_count: 1,
        thread_metadata: { archived: true, auto_archive_duration: 60, archive_timestamp: new Date(archived).toISOString(), locked: false },
      });
      return Response.json({ threads: mine ? [thread(THREAD, UNTIL - 1), thread(`${THREAD}9`, FROM - 1)] : [], members: [], has_more: false });
    }
    return null;
  };
  inServer(guildId);
  // What everybody has in Discord, unless somebody took it away.
  allowReading(true);
  linkServer(guildId);
  settings().analytics_enabled = true;
  dropServerAccess(guildId);
  await settle();
  rowsOf("discord_analytics_history").length = 0;
  rowsOf("discord_analytics_history").push({
    guild_id: guildId, from_at: new Date(FROM).toISOString(), until_at: new Date(UNTIL).toISOString(), channels_total: null, done_channels: [], finished_at: null,
  });
});

describe("the days before the counting started", () => {
  it("adds up what people wrote and reacted, per quarter of an hour, and nothing about who or what", async () => {
    messages[ids.general] = [
      old(1),
      old(2, { type: MessageType.Reply, attachments: [{ id: "1", filename: "a.png", size: 1, url: "https://x.test/a", proxy_url: "https://x.test/a" }] }),
      old(20, { reactions: [
        { count: 3, me: true, emoji: { id: null, name: "👍" }, count_details: { burst: 0, normal: 3 }, burst_colors: [], me_burst: false },
        { count: 1, me: true, emoji: { id: null, name: "✅" }, count_details: { burst: 0, normal: 1 }, burst_colors: [], me_burst: false },
      ] }),
      old(21, { author: { id: BOT_ID, username: "bot", discriminator: "0", avatar: null, bot: true } }),
      old(22, { type: MessageType.UserJoin }),
    ];
    await read();
    const { p_under_id, p_quarters } = saved.find(({ p_channel_id }) => p_channel_id === ids.general)!;
    expect(p_under_id).toBe(ids.general);
    expect(p_quarters).toEqual([
      { at: "2027-03-01T11:45:00.000Z", messages: 2, reactions: 0, replies: 1, files: 1, thread_messages: 0, emoji: [] },
      { at: "2027-03-01T11:30:00.000Z", messages: 1, reactions: 2, replies: 0, files: 0, thread_messages: 0, emoji: [{ emoji: "👍", times: 2 }] },
    ]);
    expect(JSON.stringify(saved)).not.toContain(MEMBER_ID);
    expect(JSON.stringify(saved)).not.toContain("secret");
    expect(history().finished_at).toBeString();
    expect(history().channels_total).toBe(saved.length);
  });

  it("goes back page by page, and stops at the first day", async () => {
    messages[ids.general] = [...Array.from({ length: 230 }, (_, index) => old(index + 1)), old(31 * 24 * 60), old(32 * 24 * 60)];
    await read();
    expect(totals(ids.general)).toBe(230);
    expect(asked.filter((id) => id === ids.general)).toHaveLength(3);
  });

  it("counts a thread under its channel, and leaves out one that closed before", async () => {
    messages[THREAD] = [old(5, { channel_id: THREAD })];
    messages[`${THREAD}9`] = [old(5)];
    await read();
    expect(saved.find(({ p_channel_id }) => p_channel_id === ids.general)!.p_quarters).toMatchObject([{ messages: 1, thread_messages: 1 }]);
    expect(asked).not.toContain(`${THREAD}9`);
  });

  it("never opens a private channel", async () => {
    gateway("CHANNEL_CREATE", { id: "77700000000000050", guild_id: guildId, type: ChannelType.GuildText, name: "staff", position: 0, parent_id: null,
      permission_overwrites: [{ id: guildId, type: 0, allow: "0", deny: String(PermissionFlagsBits.ViewChannel) }] });
    await settle();
    await read();
    expect(asked).toContain(ids.general);
    expect(asked).not.toContain("77700000000000050");
  });

  it("asks nothing where the bot may not look back", async () => {
    allowReading(false);
    await settle();
    await read();
    expect(asked).toEqual([]);
    expect(history().finished_at).toBeString();
  });

  it("skips a channel the bot may not read, and still finishes", async () => {
    refused[ids.general] = 50001;
    messages[ids.lobby] = [old(5)];
    messages[THREAD] = [old(5, { channel_id: THREAD })];
    await read();
    expect(totals(ids.lobby)).toBe(1);
    expect(totals(ids.general)).toBe(1);
    expect(history().finished_at).toBeString();
    expect(reported).toEqual([]);
  });
});

describe("when it can't finish", () => {
  it("goes on where it was", async () => {
    outage.of = (name) => name === "add_discord_history" && saved.length === 1;
    await read();
    expect(saved).toHaveLength(1);
    expect(history().finished_at).toBeNull();
    outage.of = null;
    const [first] = saved;
    asked = [];
    await read();
    expect(asked).not.toContain(first!.p_channel_id);
    expect(new Set(saved.map(({ p_channel_id }) => p_channel_id)).size).toBe(saved.length);
    expect(history().finished_at).toBeString();
  });

  it("reads nothing where the counting is off", async () => {
    settings().analytics_enabled = false;
    dropServerAccess(guildId);
    await read();
    expect(asked).toEqual([]);
    expect(history().finished_at).toBeNull();
  });

  it("reads a server once", async () => {
    await read();
    asked = [];
    await read();
    expect(asked).toEqual([]);
  });
});

describe("preparing a server", () => {
  const prepared = () => writes.filter((write) => write === "call open_discord_history").length;

  it("happens when the counting starts", async () => {
    writes.length = 0;
    await beginHistory(client.guilds.cache.get(guildId)!);
    expect(prepared()).toBe(1);
  });

  it("happens by itself when the bot missed that, and not every minute", async () => {
    writes.length = 0;
    await read();
    await read();
    expect(prepared()).toBe(1);
  });
});
