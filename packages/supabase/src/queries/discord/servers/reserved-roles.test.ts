import { describe, expect, it } from "bun:test";
import { createServerTestClient } from "../../../lib/server-test-client";
import { listReservedRoleIds } from "./reserved-roles";

describe("listReservedRoleIds", () => {
  it("collects every staff and command role of this server once", async () => {
    const { client } = createServerTestClient({
      discord_ticket_settings: [
        { guild_id: "one", staff_role_id: "tickets" },
        { guild_id: "two", staff_role_id: "elsewhere" },
      ],
      discord_ticket_categories: [
        { guild_id: "one", staff_role_ids: ["billing", "tickets"] },
        { guild_id: "one", staff_role_ids: [] },
        { guild_id: "two", staff_role_ids: ["elsewhere"] },
      ],
      discord_voice_settings: [{ guild_id: "one", staff_role_ids: ["voice"] }],
      discord_voice_hubs: [
        { guild_id: "one", staff_role_ids: ["music"] },
        { guild_id: "one", staff_role_ids: null },
      ],
      discord_command_permissions: [
        { guild_id: "one", role_id: "clear" },
        { guild_id: "two", role_id: "elsewhere" },
      ],
    });
    expect((await listReservedRoleIds(client, "one")).sort()).toEqual(["billing", "clear", "music", "tickets", "voice"]);
  });

  it("is empty for a server without tickets, voice channels or permissions", async () => {
    const { client } = createServerTestClient({});
    expect(await listReservedRoleIds(client, "one")).toEqual([]);
  });
});
