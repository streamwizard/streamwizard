import { describe, expect, it } from "bun:test";
import { createServerTestClient } from "../../../lib/server-test-client";
import { endRoleGrantsById, listOpenLiveRoleGrants } from "./live-role-grants";
import { requestLiveRole } from "./role-grants";

const row = (id: string, source: string, state: string) => ({
  id,
  guild_id: "one",
  discord_user_id: "5",
  role_id: "r1",
  source,
  source_key: `${source}:one:${id}:r1`,
  state,
});

describe("listOpenLiveRoleGrants", () => {
  it("names the server, the person, the role and the stream of a role that was asked for", async () => {
    const { client } = createServerTestClient({});
    await requestLiveRole(client, { guildId: "one", streamId: "stream1", discordUserId: "5", roleId: "r1" });
    expect(await listOpenLiveRoleGrants(client)).toEqual([
      { id: expect.anything(), guildId: "one", discordUserId: "5", roleId: "r1", streamId: "stream1" },
    ]);
  });

  it("leaves out roles for another reason, and those that are coming off or gone", async () => {
    const { client } = createServerTestClient({
      discord_role_grants: [
        row("a", "live", "give"),
        row("b", "live", "active"),
        row("c", "live", "take"),
        row("d", "live", "done"),
        row("e", "twitch", "active"),
      ],
    });
    expect((await listOpenLiveRoleGrants(client)).map(({ streamId }) => streamId)).toEqual(["a", "b"]);
  });
});

describe("endRoleGrantsById", () => {
  it("ends the given grants and says how many", async () => {
    const { client, calls } = createServerTestClient({}, { end_discord_grants: 2 });
    expect(await endRoleGrantsById(client, ["a", "b"])).toBe(2);
    expect(calls).toEqual([{ name: "end_discord_grants", args: { p_ids: ["a", "b"] } }]);
  });

  it("asks nothing for an empty list", async () => {
    const { client, calls } = createServerTestClient({});
    expect(await endRoleGrantsById(client, [])).toBe(0);
    expect(calls).toEqual([]);
  });
});
