import { describe, expect, test } from "bun:test";
import { createServerTestClient, type TestRow } from "../../lib/server-test-client";
import {
  deleteVoiceChannels,
  deleteVoiceHub,
  deleteVoiceOwnerPrefs,
  getVoiceOwnerPrefs,
  listAllVoiceChannels,
  staffRolesFor,
  updateVoiceChannel,
} from "./voice";

describe("staffRolesFor", () => {
  test("a hub's own list wins, even when it's empty", () => {
    expect(staffRolesFor({ staff_role_ids: ["hub"] }, { staff_role_ids: ["server"] })).toEqual(["hub"]);
    expect(staffRolesFor({ staff_role_ids: [] }, { staff_role_ids: ["server"] })).toEqual([]);
  });

  test("falls back to the server's list, then to none", () => {
    expect(staffRolesFor({ staff_role_ids: null }, { staff_role_ids: ["server"] })).toEqual(["server"]);
    expect(staffRolesFor(null, { staff_role_ids: ["server"] })).toEqual(["server"]);
    expect(staffRolesFor(null, null)).toEqual([]);
  });
});

const channel = (id: string, guild_id = "one"): TestRow => ({ channel_id: id, guild_id, locked: false });

test("every channel is listed, also past the thousand the database gives at once", async () => {
  const rows = Array.from({ length: 1001 }, (_, n) => channel(String(n).padStart(4, "0")));
  const { client } = createServerTestClient({ discord_voice_channels: rows });
  const listed = await listAllVoiceChannels(client);
  expect(new Set(listed.map(({ channel_id }) => channel_id)).size).toBe(1001);
});

describe("a channel, a lobby and what an owner saved are only found in their own server", () => {
  test("channels", async () => {
    const tables = { discord_voice_channels: [channel("a"), channel("b", "two")] };
    const { client } = createServerTestClient(tables);
    expect(await updateVoiceChannel(client, "two", "a", { locked: true })).toBeNull();
    expect(await updateVoiceChannel(client, "one", "a", { locked: true })).toMatchObject({ channel_id: "a", locked: true });
    await deleteVoiceChannels(client, "one", ["a", "b"]);
    expect(tables.discord_voice_channels).toMatchObject([{ channel_id: "b" }]);
  });

  test("saved settings", async () => {
    const { client } = createServerTestClient({ discord_voice_owner_prefs: [{ guild_id: "one", hub_id: "hub", discord_user_id: "ann" }] });
    expect(await getVoiceOwnerPrefs(client, "two", "hub", "ann")).toBeNull();
    expect(await deleteVoiceOwnerPrefs(client, "two", "hub", "ann")).toBe(false);
    expect(await deleteVoiceOwnerPrefs(client, "one", "hub", "ann")).toBe(true);
  });
});

test("deleting a lobby takes its problems off the dashboard, and leaves the others", async () => {
  const problem = (subject_id: string, feature = "voice"): TestRow => ({ guild_id: "one", feature, code: "missing_permission", subject_id });
  const tables = {
    discord_voice_hubs: [{ id: "hub", guild_id: "one" }],
    discord_server_problems: [problem("hub"), problem("other"), problem("hub", "clips")],
  };
  const { client } = createServerTestClient(tables);
  expect(await deleteVoiceHub(client, "one", "hub")).toBe(true);
  expect(tables.discord_server_problems).toEqual([problem("other"), problem("hub", "clips")]);
});
