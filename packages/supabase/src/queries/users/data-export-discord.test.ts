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

  test("doesn't name whoever added the bot to one", async () => {
    const { client, reads } = fakeClient(tables);
    await exportUserData(client, OWNER);
    const servers = reads.filter((read) => read.table === "discord_servers").map((read) => read.columns);
    expect(servers.length).toBeGreaterThan(0);
    expect(servers.filter((columns) => columns === "*" || columns.includes("added_by"))).toEqual([]);
  });

  test("reads no server's tables for somebody without one: they also hold our own server's", async () => {
    const { client, reads } = fakeClient({ ...tables, discord_servers: [] });
    const data = await exportUserData(client, OWNER);
    expect(Object.keys(data)).not.toContain("discord_built_messages");
    expect(reads.filter((read) => read.owner[0].endsWith("guild_id"))).toEqual([]);
  });
});

describe("exportUserData: by the user's Discord accounts", () => {
  const LINK = { discord_user_id: "301", twitch_user_id: "100" };
  const exported = async (discordUserIds: string[]) => {
    const { client, reads, calls } = fakeClient({ discord_viewer_links: [LINK] }, discordUserIds);
    const data = await exportUserData(client, OWNER);
    return { data, calls, reads, ownersOf: (table: string) => reads.filter((read) => read.table === table).map((read) => read.owner) };
  };

  test("finds everything by all of them, in our own server and in other streamers' servers", async () => {
    const { data, calls, ownersOf } = await exported(["300", "301"]);
    expect(calls).toEqual([{ name: "discord_accounts_of_user", args: { p_user_id: "user-1" } }]);
    expect(data.discord_viewer_link).toEqual([LINK]);
    for (const table of ["discord_viewer_links", "discord_server_viewers", "discord_invite_joins", "discord_voice_owner_prefs"]) {
      expect(ownersOf(table)).toEqual([["discord_user_id", ["300", "301"]]]);
    }
    for (const table of ["discord_guild_members", "discord_daily_activity", "discord_voice_sessions"]) {
      expect(ownersOf(table)).toEqual([["user_id", ["300", "301"]]]);
    }
    expect(ownersOf("discord_invite_links")).toEqual([["inviter_discord_user_id", ["300", "301"]]]);
    // Their own servers, and the ones of others that they added the bot to.
    expect(ownersOf("discord_servers")).toContainEqual(["added_by_discord_user_id", ["300", "301"]]);
    // A role that waits for a link only knows the Twitch account.
    expect(ownersOf("discord_role_grants")).toEqual([
      ["discord_user_id", ["300", "301"]],
      ["twitch_user_id", "100"],
    ]);
  });

  test("goes by who a ticket was opened for with what its form holds, and by who it belongs to now with the rest", async () => {
    const accounts = ["300", "301"];
    const { reads, ownersOf } = await exported(accounts);
    expect(ownersOf("discord_tickets")).toEqual([
      ["form_discord_user_id", accounts],
      ["opener_discord_user_id", accounts],
    ]);
    expect(ownersOf("discord_ticket_answers")).toEqual([["discord_tickets.form_discord_user_id", accounts]]);
    // The files of the form, which the bot posted, and what they posted themselves.
    expect(ownersOf("discord_ticket_messages")).toEqual([
      ["discord_tickets.form_discord_user_id", accounts],
      ["author_discord_id", accounts],
    ]);
    expect(reads.filter((read) => read.table === "discord_ticket_messages").map((read) => read.only)).toEqual([
      [["author_is_bot", "eq", true], ["attachments", "neq", "[]"]],
      [],
    ]);

    // Somebody who was handed a ticket doesn't get the form of the first opener, or who that was.
    const FORM_ONLY = ["subject", "description", "references_message_url", "form_discord_user_id", "form_user_id"];
    const [form, rest] = reads.filter((read) => read.table === "discord_tickets").map((read) => read.columns.split(", "));
    expect(form).toEqual(expect.arrayContaining(FORM_ONLY));
    expect(rest!.filter((column) => column === "*" || FORM_ONLY.includes(column))).toEqual([]);
  });

  test("reads nobody's rows without one", async () => {
    const { data, ownersOf } = await exported([]);
    expect(ownersOf("discord_invite_joins")).toEqual([]);
    expect(ownersOf("discord_guild_members")).toEqual([]);
    expect(data).not.toHaveProperty("discord_viewer_link");
  });

  test("gives no file when the accounts can't be read", async () => {
    const { client } = fakeClient({});
    const broken = Object.assign(client, { rpc: async () => ({ data: null, error: { message: "db down" } }) });
    await expect(exportUserData(broken as typeof client, OWNER)).rejects.toThrow("Discord accounts lookup failed");
  });
});
