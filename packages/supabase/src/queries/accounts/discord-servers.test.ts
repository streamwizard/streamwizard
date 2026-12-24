import { describe, expect, it } from "bun:test";
import { createTestClient } from "../../lib/test-client";
import { ticketFilesPrefix } from "../tickets/purged-files";
import { listOwnedDiscordServers, serverTicketFilesPrefix } from "./discord-servers";

const grant = (guild_id: string, discord_user_id: string | null, role_id: string, state: string, already_had: boolean | null) => ({
  guild_id,
  discord_user_id,
  role_id,
  state,
  already_had,
});

describe("listOwnedDiscordServers", () => {
  const client = createTestClient({
    discord_servers: [
      { guild_id: "1", user_id: "u1", removed_at: null },
      { guild_id: "2", user_id: "u1", removed_at: "2026-12-01T00:00:00Z" },
      { guild_id: "3", user_id: "u2", removed_at: null },
    ],
    discord_role_grants: [
      grant("1", "a", "r1", "active", false),
      grant("1", "a", "r1", "take", false),
      grant("1", "a", "r2", "give", false),
      grant("1", "b", "r1", "active", true),
      grant("1", "c", "r1", "done", false),
      grant("1", null, "r1", "waiting", null),
      grant("2", "d", "r3", "active", false),
      grant("3", "e", "r4", "active", false),
    ],
  });

  it("lists the account's servers with the roles we gave there, each once", async () => {
    expect(await listOwnedDiscordServers(client, "u1")).toEqual([
      {
        guildId: "1",
        botIsIn: true,
        givenRoles: [
          { discordUserId: "a", roleId: "r1" },
          { discordUserId: "a", roleId: "r2" },
        ],
      },
      // The bot can't take a role off in a server it isn't in.
      { guildId: "2", botIsIn: false, givenRoles: [] },
    ]);
  });

  it("is empty for an account without a server", async () => {
    expect(await listOwnedDiscordServers(client, "u9")).toEqual([]);
  });
});

it("puts every ticket's folder in the server's folder, and no other server's", () => {
  expect(ticketFilesPrefix("12", "ticket-1").startsWith(serverTicketFilesPrefix("12"))).toBe(true);
  expect(ticketFilesPrefix("123", "ticket-1").startsWith(serverTicketFilesPrefix("12"))).toBe(false);
});
