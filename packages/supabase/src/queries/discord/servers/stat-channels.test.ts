import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { claimStatChannelRename, createStatChannel, deleteStatChannel, listStatChannelsToUpdate, updateStatChannel } from "./stat-channels";

const NOW = "2027-03-01T12:00:00.000Z";
beforeEach(() => void setSystemTime(new Date(NOW)));
afterEach(() => void setSystemTime());

const channel = (id: string, values: TestRow = {}): TestRow => ({
  id,
  guild_id: "one",
  channel_id: `c-${id}`,
  kind: "followers",
  template: "Followers: {value}",
  last_changed_at: null,
  ...values,
});

function setUp(...channels: TestRow[]) {
  return createServerTestClient({
    discord_servers: [
      { guild_id: "one", user_id: "ann" },
      { guild_id: "two", user_id: "bob" },
      { guild_id: "off", user_id: "ann" },
    ],
    discord_server_settings: [
      { guild_id: "one", stats_enabled: true },
      { guild_id: "two", stats_enabled: true },
      { guild_id: "off", stats_enabled: false },
    ],
    integrations_twitch: [{ user_id: "ann", twitch_user_id: "1001" }],
    discord_stat_channels: channels,
  });
}

it("lists channels that may be renamed again, where statistics are on, with the owner's Twitch channel", async () => {
  const { client } = setUp(
    channel("a"),
    channel("b", { guild_id: "two", last_changed_at: "2027-03-01T11:49:00.000Z" }),
    channel("recent", { last_changed_at: "2027-03-01T11:55:00.000Z" }),
    channel("off", { guild_id: "off" }),
  );
  const due = await listStatChannelsToUpdate(client, new Date("2027-03-01T11:50:00.000Z"));
  expect(due.map((row) => [row.channel.id, row.broadcasterId])).toEqual([
    ["a", "1001"],
    ["b", null],
  ]);
});

it("gives one of two processes the rename, the first time and after that", async () => {
  const seen = "2027-03-01T10:00:00.000Z";
  const { client, tables } = setUp(channel("a"), channel("b", { last_changed_at: seen }));
  const first = { id: "a", last_changed_at: null };
  expect([await claimStatChannelRename(client, first), await claimStatChannelRename(client, first)]).toEqual([true, false]);
  const later = { id: "b", last_changed_at: seen };
  expect([await claimStatChannelRename(client, later), await claimStatChannelRename(client, later)]).toEqual([true, false]);
  expect(tables.discord_stat_channels?.map((row) => row.last_changed_at)).toEqual([NOW, NOW]);
});

it("answers null for a channel that is in use, and stays within its server", async () => {
  const { client, tables } = setUp(channel("a"));
  expect(await createStatChannel(client, "two", { channel_id: "c-a", kind: "live", template: "{value}" })).toBeNull();
  expect(await updateStatChannel(client, "two", "a", { template: "{value}" })).toBeNull();
  tables.discord_server_problems = [{ guild_id: "one", feature: "stats", code: "x", subject_id: "a" }];
  await deleteStatChannel(client, "two", "a");
  expect([tables.discord_stat_channels?.length, tables.discord_server_problems.length]).toEqual([1, 1]);
  await deleteStatChannel(client, "one", "a");
  expect([tables.discord_stat_channels?.length, tables.discord_server_problems.length]).toEqual([0, 0]);
});
