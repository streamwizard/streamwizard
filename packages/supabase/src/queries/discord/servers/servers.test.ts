import { describe, expect, it, setSystemTime, beforeEach, afterEach } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  blockServer,
  getServerOfUser,
  getServerState,
  linkServer,
  listActiveServerIds,
  listActiveServers,
  listOpenServers,
  listServersOfUser,
  markServerRemoved,
  markServerReturned,
  restartServersOfUser,
  setAccessLost,
  unblockServer,
} from "./servers";

const NOW = "2027-03-01T12:00:00.000Z";
const LONG_AGO = "2027-01-01T00:00:00.000Z";
beforeEach(() => void setSystemTime(new Date(NOW)));
afterEach(() => void setSystemTime());

const server = (guildId: string, values: TestRow = {}): TestRow => ({
  guild_id: guildId,
  user_id: "ann",
  name: guildId,
  icon_hash: null,
  added_by_discord_user_id: "ann-discord",
  removed_at: null,
  access_lost_at: null,
  ended_at: null,
  created_at: LONG_AGO,
  ...values,
});
const settings = (guildId: string, values: TestRow = {}): TestRow => ({ guild_id: guildId, alerts_enabled: false, ...values });

function setUp(servers: TestRow[], tables: Record<string, TestRow[]> = {}) {
  return createServerTestClient(
    {
      discord_servers: servers,
      discord_server_settings: servers.map((row) => settings(String(row.guild_id))),
      integrations_twitch: [{ user_id: "ann", twitch_user_id: "1001" }],
      ...tables,
    },
    { discord_limits_for_user: { max_servers: 3 }, link_discord_server: "linked" },
  );
}

describe("getServerState", () => {
  it("answers active with the settings, the limits and the owner's channel", async () => {
    const { client, calls } = setUp([server("one")]);
    const state = await getServerState(client, "one");
    expect(state).toMatchObject({
      state: "active",
      server: { guild_id: "one" },
      settings: { guild_id: "one", alerts_enabled: false },
      limits: { max_servers: 3 },
      broadcasterId: "1001",
    });
    expect(state?.server).not.toHaveProperty("discord_server_settings");
    expect(calls).toContainEqual({ name: "discord_limits_for_user", args: { p_user_id: "ann" } });
  });

  it("answers ended for a server the database no longer calls active", async () => {
    const { client } = setUp([server("one", { access_lost_at: LONG_AGO })]);
    expect((await getServerState(client, "one"))?.state).toBe("ended");
  });

  it("answers null for a server that isn't a streamer's and for one the bot left", async () => {
    const { client } = setUp([server("one", { removed_at: LONG_AGO })]);
    expect(await getServerState(client, "one")).toBeNull();
    expect(await getServerState(client, "streamwizard")).toBeNull();
  });

  it("answers no channel when the owner has no Twitch account connected", async () => {
    const { client } = setUp([server("one", { user_id: "bob" })]);
    expect((await getServerState(client, "one"))?.broadcasterId).toBeNull();
  });
});

describe("lists of servers", () => {
  it("lists active servers, for a feature only those with its switch on", async () => {
    const { client } = setUp([server("one"), server("two"), server("gone", { removed_at: LONG_AGO })], {
      discord_server_settings: [settings("one", { alerts_enabled: true }), settings("two"), settings("gone", { alerts_enabled: true })],
    });
    expect(await listActiveServerIds(client)).toEqual(new Set(["one", "two"]));
    expect(await listActiveServerIds(client, "alerts")).toEqual(new Set(["one"]));
    const [active, ...others] = await listActiveServers(client, { feature: "alerts" });
    expect(active).toMatchObject({ server: { guild_id: "one" }, settings: { alerts_enabled: true }, broadcasterId: "1001" });
    expect(others).toEqual([]);
  });

  it("reads past the API's cap of 1000 rows", async () => {
    const { client } = setUp(Array.from({ length: 1001 }, (_, i) => server(`guild-${i}`)));
    expect((await listActiveServerIds(client)).size).toBe(1001);
  });

  it("lists one account's active servers only", async () => {
    const { client } = setUp([server("one"), server("bobs", { user_id: "bob" })]);
    expect((await listActiveServers(client, { userId: "bob" })).map((row) => row.server.guild_id)).toEqual(["bobs"]);
  });

  it("keeps ended servers in the open ones, and drops the ones the bot left", async () => {
    const { client } = setUp([server("one"), server("ended", { access_lost_at: LONG_AGO }), server("gone", { removed_at: LONG_AGO })]);
    expect((await listOpenServers(client)).map((row) => [row.server.guild_id, row.state])).toEqual([
      ["ended", "ended"],
      ["one", "active"],
    ]);
  });

  it("shows an account its removed servers too, but nobody else's", async () => {
    const { client } = setUp([
      server("one"),
      server("gone", { removed_at: LONG_AGO, created_at: "2026-01-01T00:00:00.000Z" }),
      server("bobs", { user_id: "bob" }),
    ]);
    expect((await listServersOfUser(client, "ann")).map((row) => [row.server.guild_id, row.state])).toEqual([
      ["gone", "removed"],
      ["one", "active"],
    ]);
    expect(await getServerOfUser(client, "ann", "bobs")).toBeNull();
  });
});

describe("who has a server", () => {
  it("links with what Discord said and passes the answer on", async () => {
    const { client, calls } = setUp([]);
    const link = { guildId: "one", userId: "ann", name: "One", iconHash: null, addedByDiscordUserId: "d1" };
    expect(await linkServer(client, link)).toBe("linked");
    expect(calls).toEqual([
      {
        name: "link_discord_server",
        args: { p_guild_id: "one", p_user_id: "ann", p_name: "One", p_added_by_discord_user_id: "d1", p_icon_hash: undefined },
      },
    ]);
  });

  it("goes on for the same account when the bot is back, and knows no account for a new server", async () => {
    const { client, calls } = setUp([server("one", { removed_at: LONG_AGO })]);
    expect(await markServerReturned(client, { guildId: "one", name: "New name", iconHash: "abc" })).toBe("linked");
    expect(calls[0]?.args).toMatchObject({ p_user_id: "ann", p_added_by_discord_user_id: "ann-discord", p_name: "New name" });
    expect(await markServerReturned(client, { guildId: "other", name: "X", iconHash: null })).toBe("unknown");
    expect(calls).toHaveLength(1);
  });

  it("stays without access when whoever added the bot deleted their account", async () => {
    const { client, tables, calls } = setUp([server("one", { added_by_discord_user_id: null, access_lost_at: LONG_AGO })]);
    expect(await markServerReturned(client, { guildId: "one", name: "X", iconHash: null })).toBe("unknown");
    expect(await setAccessLost(client, "one", false)).toBe(false);
    expect(tables.discord_servers?.[0]?.access_lost_at).toBe(LONG_AGO);
    expect(calls).toEqual([]);
  });

  it("marks a server removed once", async () => {
    const { client, tables } = setUp([server("one")]);
    expect(await markServerRemoved(client, "one")).toBe(true);
    expect(tables.discord_servers?.[0]?.removed_at).toBe(NOW);
    setSystemTime(new Date("2027-04-01T00:00:00.000Z"));
    expect(await markServerRemoved(client, "one")).toBe(false);
    expect(tables.discord_servers?.[0]?.removed_at).toBe(NOW);
  });
});

describe("a server that starts again", () => {
  it("moves the posting points before the access comes back, and only on a change", async () => {
    const { client, tables, calls } = setUp([server("one")]);
    expect(await setAccessLost(client, "one", false)).toBe(false);
    expect(await setAccessLost(client, "one", true)).toBe(true);
    expect(tables.discord_servers?.[0]?.access_lost_at).toBe(NOW);
    expect(calls).toEqual([]);
    expect(await setAccessLost(client, "one", false)).toBe(true);
    expect(tables.discord_servers?.[0]?.access_lost_at).toBeNull();
    expect(calls).toEqual([{ name: "restart_discord_posting", args: { p_guild_id: "one" } }]);
  });

  it("restarts the servers of one account that the bot is still in", async () => {
    const { client, tables, calls } = setUp([
      server("one", { ended_at: LONG_AGO }),
      server("gone", { ended_at: LONG_AGO, removed_at: LONG_AGO }),
      server("bobs", { user_id: "bob", ended_at: LONG_AGO }),
    ]);
    await restartServersOfUser(client, "ann");
    expect(calls.map((call) => call.args.p_guild_id)).toEqual(["one"]);
    expect(tables.discord_servers?.map((row) => row.ended_at)).toEqual([null, LONG_AGO, LONG_AGO]);
  });

  it("moves the posting points when staff lift a block", async () => {
    const { client, tables, calls } = setUp([server("one")]);
    await blockServer(client, { guildId: "one", blockedBy: "staff", reason: "spam" });
    await blockServer(client, { guildId: "one", blockedBy: "staff", reason: "more spam" });
    expect(tables.discord_blocked_servers).toMatchObject([{ guild_id: "one", reason: "more spam" }]);
    await unblockServer(client, "one");
    expect(tables.discord_blocked_servers).toEqual([]);
    expect(calls.map((call) => call.name)).toEqual(["restart_discord_posting"]);
  });
});
