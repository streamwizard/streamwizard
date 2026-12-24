import { describe, expect, it } from "bun:test";
import { createViewerTestClient } from "../../../lib/viewer-test-client";
import {
  createRoleRule,
  deleteRoleRule,
  getRoleRule,
  listActiveRewardRules,
  listRoleRules,
  updateRoleRule,
} from "./role-rules";

const rule = (id: string, guildId: string, kind: string) => ({
  id,
  guild_id: guildId,
  kind,
  sub_tier: null,
  reward_id: kind === "reward" ? `reward-${id}` : null,
  role_id: "1",
  created_at: `2027-01-0${id}T00:00:00Z`,
});
const setUp = () =>
  createViewerTestClient({
    discord_servers: [
      { guild_id: "one", user_id: "u1" },
      { guild_id: "off", user_id: "u1" },
      { guild_id: "other", user_id: "u2" },
    ],
    discord_server_settings: [
      { guild_id: "one", twitch_roles_enabled: true },
      { guild_id: "off", twitch_roles_enabled: false },
      { guild_id: "other", twitch_roles_enabled: true },
    ],
    discord_role_rules: [
      rule("2", "one", "reward"),
      rule("1", "one", "follower"),
      rule("3", "off", "reward"),
      rule("4", "other", "reward"),
    ],
    discord_server_problems: [
      { guild_id: "one", feature: "twitch_roles", code: "missing_permission", subject_id: "1" },
      { guild_id: "one", feature: "twitch_roles", code: "missing_permission", subject_id: "2" },
    ],
  });

describe("listActiveRewardRules", () => {
  it("only has rewards of this account, in servers that give Twitch roles", async () => {
    const { client } = setUp();
    expect((await listActiveRewardRules(client, "u1")).map((found) => found.id)).toEqual(["2"]);
    expect((await listActiveRewardRules(client, "u2")).map((found) => found.id)).toEqual(["4"]);
    expect(await listActiveRewardRules(client, "u3")).toEqual([]);
  });
});

describe("the rules of a server", () => {
  it("lists them oldest first", async () => {
    expect((await listRoleRules(setUp().client, "one")).map((found) => found.id)).toEqual(["1", "2"]);
  });

  it("takes one rule for each reason", async () => {
    const { client, tables } = setUp();
    expect(await createRoleRule(client, "one", { kind: "follower", role_id: "9" })).toBeNull();
    expect(
      await createRoleRule(client, "one", {
        kind: "reward",
        reward_id: "reward-2",
        reward_title: "Role",
        role_id: "9",
      }),
    ).toBeNull();
    expect(await createRoleRule(client, "one", { kind: "subscriber", sub_tier: null, role_id: "9" })).toMatchObject({
      role_id: "9",
      guild_id: "one",
    });
    expect(await createRoleRule(client, "one", { kind: "subscriber", sub_tier: "3000", role_id: "8" })).toMatchObject({
      sub_tier: "3000",
    });
    expect(tables.discord_role_rules).toHaveLength(6);
  });

  it("reads, changes and deletes nothing of another server", async () => {
    const { client, tables } = setUp();
    expect(await getRoleRule(client, "other", "1")).toBeNull();
    expect(await updateRoleRule(client, "other", "1", { role_id: "9" })).toBeNull();
    await deleteRoleRule(client, "other", "1");
    expect(tables.discord_role_rules?.find((found) => found.id === "1")).toMatchObject({ role_id: "1" });

    expect(await updateRoleRule(client, "one", "1", { role_id: "9" })).toMatchObject({ role_id: "9" });
  });

  it("drops the problems of a deleted rule with it", async () => {
    const { client, tables } = setUp();
    await deleteRoleRule(client, "one", "1");
    expect(await getRoleRule(client, "one", "1")).toBeNull();
    expect(tables.discord_server_problems?.map((problem) => problem.subject_id)).toEqual(["2"]);
  });
});
