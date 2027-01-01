import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  applyTwitchAnswers,
  closeDeletedRoleGrants,
  endRoleGrants,
  redeemRewardRole,
  requestBirthdayRoles,
  requestLiveRole,
  requestWorkflowRole,
} from "./role-grants";

const NOW = new Date("2027-03-01T12:00:00.000Z");
const inDays = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

const grant = (id: string, values: TestRow): TestRow => ({
  id,
  guild_id: "one",
  discord_user_id: "5",
  twitch_user_id: "t5",
  role_id: "r1",
  already_had: null,
  grant_days: null,
  give_before: null,
  expires_at: null,
  attempts: 3,
  claimed_at: null,
  ...values,
});
const brief = (rows: TestRow[] | undefined) =>
  rows?.map((row) => `${row.source_key} ${row.state} ${row.already_had}`).sort();

describe("requestBirthdayRoles", () => {
  const request = { guildId: "one", discordUserIds: ["5", "6"], roleId: "r1", year: 2027 };

  it("asks for a role for 24 hours, once a year per person", async () => {
    const { client, tables } = createServerTestClient({});
    await requestBirthdayRoles(client, request, NOW);
    await requestBirthdayRoles(client, request, new Date(inDays(2)));
    expect(brief(tables.discord_role_grants)).toEqual(["birthday:one:5:2027 give null", "birthday:one:6:2027 give null"]);
    expect(tables.discord_role_grants?.map((row) => row.expires_at)).toEqual([inDays(1), inDays(1)]);
    await requestBirthdayRoles(client, { ...request, year: 2028 }, NOW);
    expect(tables.discord_role_grants).toHaveLength(4);
  });
});

describe("applyTwitchAnswers", () => {
  const rule = { id: "rule", role_id: "r1" };
  const answer = (person: string, applies: boolean, of = rule) => ({
    rule: of,
    discordUserId: person,
    twitchUserId: `t${person}`,
    applies,
  });
  const twitchGrant = (person: string, state: string, values: TestRow = {}) =>
    grant(`g${person}`, {
      source: "twitch",
      rule_id: "rule",
      discord_user_id: person,
      source_key: `twitch:rule:${person}:r1`,
      state,
      ...values,
    });
  const ended = (calls: { name: string; args: TestRow }[]) =>
    calls.filter((call) => call.name === "end_discord_grants").map((call) => call.args.p_ids);

  it("asks for a role once per person and rule", async () => {
    const { client, tables, calls } = createServerTestClient({});
    await applyTwitchAnswers(client, "one", [answer("5", true), answer("6", false)]);
    await applyTwitchAnswers(client, "one", [answer("5", true)]);
    expect(tables.discord_role_grants).toHaveLength(1);
    expect(tables.discord_role_grants?.[0]).toMatchObject({
      guild_id: "one",
      discord_user_id: "5",
      twitch_user_id: "t5",
      role_id: "r1",
      rule_id: "rule",
      source: "twitch",
      state: "give",
      already_had: null,
    });
    expect(ended(calls)).toEqual([]);
  });

  it("leaves a role alone that is on or on its way", async () => {
    const { client, tables, calls } = createServerTestClient({
      discord_role_grants: [
        twitchGrant("5", "active", { already_had: true }),
        twitchGrant("6", "give", { already_had: false }),
      ],
    });
    await applyTwitchAnswers(client, "one", [answer("5", true), answer("6", true)]);
    expect(brief(tables.discord_role_grants)).toEqual(["twitch:rule:5:r1 active true", "twitch:rule:6:r1 give false"]);
    expect(tables.discord_role_grants?.every((row) => row.attempts === 3)).toBe(true);
    expect(ended(calls)).toEqual([]);
  });

  it("ends the role of who no longer has it, and of nobody Twitch wasn't asked about", async () => {
    const { client, calls } = createServerTestClient({
      discord_role_grants: [
        twitchGrant("5", "active"),
        twitchGrant("6", "active"),
        twitchGrant("7", "done"),
        grant("g-other-rule", { source: "twitch", rule_id: "vip", source_key: "twitch:vip:5:r2", state: "active" }),
        grant("g-workflow", { source: "workflow", source_key: "workflow:run:step", state: "active" }),
      ],
    });
    await applyTwitchAnswers(client, "one", [answer("5", false), answer("7", false)]);
    expect(ended(calls)).toEqual([["g5"]]);
  });

  it("knows a role that was about to come off as ours, and starts one that was done from nothing", async () => {
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        twitchGrant("5", "take", { already_had: false }),
        twitchGrant("6", "done", { already_had: false }),
      ],
    });
    await applyTwitchAnswers(client, "one", [answer("5", true), answer("6", true)]);
    expect(brief(tables.discord_role_grants)).toEqual(["twitch:rule:5:r1 give false", "twitch:rule:6:r1 give null"]);
    expect(tables.discord_role_grants?.map((row) => row.attempts)).toEqual([0, 0]);
  });

  it("swaps the role when the rule got another one", async () => {
    const { client, tables, calls } = createServerTestClient({ discord_role_grants: [twitchGrant("5", "active")] });
    await applyTwitchAnswers(client, "one", [answer("5", true, { id: "rule", role_id: "r2" })]);
    expect(brief(tables.discord_role_grants)).toContain("twitch:rule:5:r2 give null");
    expect(ended(calls)).toEqual([["g5"]]);
  });
});

describe("requestLiveRole", () => {
  const live = { guildId: "one", streamId: "s1", discordUserId: "5", roleId: "r1" };

  it("gives the role once a stream, also when it was taken back in between", async () => {
    const { client, tables } = createServerTestClient({});
    await requestLiveRole(client, live);
    await requestLiveRole(client, live);
    expect(brief(tables.discord_role_grants)).toEqual(["live:one:s1:r1 give null"]);

    tables.discord_role_grants![0]!.state = "done";
    await requestLiveRole(client, live);
    expect(brief(tables.discord_role_grants)).toEqual(["live:one:s1:r1 give null"]);
  });

  it("takes another stream or role as another grant", async () => {
    const { client, tables } = createServerTestClient({});
    for (const change of [{}, { streamId: "s2" }, { roleId: "r2" }])
      await requestLiveRole(client, { ...live, ...change });
    expect(brief(tables.discord_role_grants)).toHaveLength(3);
  });
});

describe("redeemRewardRole", () => {
  // What it does with the days is in supabase/tests/database/discord_reward_redemptions.test.sql.
  const redemption = { redemptionId: "first", rule: { id: "rule" }, twitchUserId: "t5" };

  it("lets the database count the redemption, in one call", async () => {
    const { client, calls } = createServerTestClient({}, { redeem_discord_reward_role: "extended" });
    expect(await redeemRewardRole(client, redemption)).toBe("extended");
    expect(calls).toEqual([
      {
        name: "redeem_discord_reward_role",
        args: { p_rule_id: "rule", p_redemption_id: "first", p_twitch_user_id: "t5" },
      },
    ]);
  });
});

describe("requestWorkflowRole", () => {
  const step = { guildId: "one", runId: "run", stepId: "step", roleId: "r1", days: 3 };

  it("gives it to a member right away, once per step of a run", async () => {
    const { client, tables } = createServerTestClient({});
    expect(await requestWorkflowRole(client, { ...step, person: { discordUserId: "5" } }, NOW)).toBe(true);
    expect(await requestWorkflowRole(client, { ...step, person: { discordUserId: "5" } }, NOW)).toBe(false);
    expect(await requestWorkflowRole(client, { ...step, stepId: "other", person: { discordUserId: "5" } }, NOW)).toBe(
      true,
    );
    expect(tables.discord_role_grants).toHaveLength(2);
    expect(tables.discord_role_grants?.[0]).toMatchObject({
      state: "give",
      discord_user_id: "5",
      grant_days: 3,
      source: "workflow",
      give_before: null,
    });
  });

  it("lets a Twitch account wait until it is linked", async () => {
    const { client, tables } = createServerTestClient({});
    await requestWorkflowRole(client, { ...step, person: { twitchUserId: "t5", waitDays: 2 } }, NOW);
    expect(tables.discord_role_grants?.[0]).toMatchObject({
      state: "waiting",
      discord_user_id: null,
      twitch_user_id: "t5",
      give_before: inDays(2),
    });
  });
});

describe("ending grants", () => {
  it("passes every part of the filter on", async () => {
    const { client, calls } = createServerTestClient({}, { end_discord_role_grants: 4 });
    expect(
      await endRoleGrants(client, {
        guildId: "one",
        discordUserId: "5",
        twitchUserId: "t5",
        roleId: "r1",
        ruleId: "rule",
        sources: ["live"],
      }),
    ).toBe(4);
    expect(calls[0]?.args).toEqual({
      p_guild_id: "one",
      p_discord_user_id: "5",
      p_twitch_user_id: "t5",
      p_role_id: "r1",
      p_rule_id: "rule",
      p_sources: ["live"],
    });
  });

  it("closes what is open for a role that is gone, in that server", async () => {
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        grant("a", { source_key: "a", state: "active" }),
        grant("b", { source_key: "b", state: "waiting" }),
        grant("c", { source_key: "c", state: "active", role_id: "r2" }),
        grant("d", { source_key: "d", state: "active", guild_id: "two" }),
      ],
    });
    await closeDeletedRoleGrants(client, "one", "r1");
    expect(brief(tables.discord_role_grants)).toEqual(["a done null", "b done null", "c active null", "d active null"]);
  });
});
