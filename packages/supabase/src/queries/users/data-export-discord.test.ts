import { describe, expect, test } from "bun:test";
import { exportUserData } from "./data-export";
import { fakeClient } from "./data-export-test-client";

// The Discord part of "Download my data": the servers somebody added our bot
// to, and what other streamers' servers know about them.

const OWNER = { userId: "user-1", broadcasterId: "100" };

describe("exportUserData: the user's own Discord servers", () => {
  const tables = {
    discord_servers: [{ guild_id: "1" }, { guild_id: "2" }],
    discord_server_settings: [{ guild_id: "1", alerts_enabled: true }],
    discord_built_messages: [{ id: "m1", guild_id: "2", name: "Rules" }],
    discord_ticket_form_fields: [{ id: "f1", category_id: "c1", label: "What happened?" }],
    discord_workflow_messages: [{ channel_id: "5", message_id: "6" }],
  };

  test("holds what is set up in them, narrowed to those servers", async () => {
    const { client, reads } = fakeClient(tables);
    expect(await exportUserData(client, OWNER)).toMatchObject(tables);

    const owners = Object.fromEntries(reads.map((read) => [read.table, read.owner]));
    expect(owners.discord_servers).toEqual(["user_id", "user-1"]);
    for (const table of ["discord_server_settings", "discord_built_messages", "discord_voice_hubs", "discord_alert_targets"]) {
      expect(owners[table]).toEqual(["guild_id", ["1", "2"]]);
    }
    expect(owners.discord_ticket_form_fields).toEqual(["discord_ticket_categories.guild_id", ["1", "2"]]);
    expect(owners.discord_workflow_messages).toEqual(["user_id", "user-1"]);
  });

  test("reads no server's tables for somebody without one: they also hold our own server's", async () => {
    const { client, reads } = fakeClient({ ...tables, discord_servers: [] });
    const data = await exportUserData(client, OWNER);
    expect(Object.keys(data)).not.toContain("discord_built_messages");
    expect(reads.filter((read) => read.owner[0].endsWith("guild_id"))).toEqual([]);
  });
});

describe("exportUserData: as a viewer in other servers", () => {
  const LINK = { discord_user_id: "301", twitch_user_id: "100" };
  const exported = async (tables: Parameters<typeof fakeClient>[0], discordUserId: string | null) => {
    const { client, reads } = fakeClient(tables, discordUserId);
    const data = await exportUserData(client, OWNER);
    // The first read only finds the account's link.
    const ownersOf = (table: string) => reads.filter((read) => read.table === table && read.columns !== "discord_user_id").map((read) => read.owner);
    return { data, ownersOf };
  };

  test("finds everything by the Discord account of the profile and the one linked to the Twitch account", async () => {
    const { data, ownersOf } = await exported({ discord_viewer_links: [LINK] }, "300");
    expect(data.discord_viewer_link).toEqual([LINK]);
    for (const table of ["discord_viewer_links", "discord_server_viewers", "discord_invite_joins"]) {
      expect(ownersOf(table)).toEqual([["discord_user_id", ["300", "301"]]]);
    }
    expect(ownersOf("discord_invite_links")).toEqual([["inviter_discord_user_id", ["300", "301"]]]);
    // A role that waits for a link only knows the Twitch account.
    expect(ownersOf("discord_role_grants")).toEqual([
      ["discord_user_id", ["300", "301"]],
      ["twitch_user_id", "100"],
    ]);
  });

  test("with one of the two, by that one", async () => {
    expect((await exported({ discord_viewer_links: [LINK] }, null)).ownersOf("discord_invite_joins")).toEqual([["discord_user_id", ["301"]]]);
    expect((await exported({}, "300")).ownersOf("discord_invite_joins")).toEqual([["discord_user_id", ["300"]]]);
    expect((await exported({ discord_viewer_links: [LINK] }, "301")).ownersOf("discord_invite_joins")).toEqual([["discord_user_id", ["301"]]]);
  });

  test("reads nobody's rows without either", async () => {
    const { data, ownersOf } = await exported({}, null);
    expect(ownersOf("discord_invite_joins")).toEqual([]);
    expect(data).not.toHaveProperty("discord_viewer_link");
  });
});
