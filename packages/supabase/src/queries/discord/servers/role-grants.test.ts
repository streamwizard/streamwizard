import { describe, expect, it } from "bun:test";
import { createViewerTestClient } from "../../../lib/viewer-test-client";
import type { TestRow } from "../../../lib/server-test-client";
import {
  applyTwitchAnswers,
  closeDeletedRoleGrants,
  endRoleGrants,
  redeemRewardRole,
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
    const { client, tables, calls } = createViewerTestClient({});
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
    const { client, tables, calls } = createViewerTestClient({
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
    const { client, calls } = createViewerTestClient({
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
    const { client, tables } = createViewerTestClient({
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
    const { client, tables, calls } = createViewerTestClient({ discord_role_grants: [twitchGrant("5", "active")] });
    await applyTwitchAnswers(client, "one", [answer("5", true, { id: "rule", role_id: "r2" })]);
    expect(brief(tables.discord_role_grants)).toContain("twitch:rule:5:r2 give null");
    expect(ended(calls)).toEqual([["g5"]]);
  });
});

describe("requestLiveRole", () => {
  const live = { guildId: "one", streamId: "s1", discordUserId: "5", roleId: "r1" };

  it("gives the role once a stream, also when it was taken back in between", async () => {
    const { client, tables } = createViewerTestClient({});
    await requestLiveRole(client, live);
    await requestLiveRole(client, live);
    expect(brief(tables.discord_role_grants)).toEqual(["live:one:s1:r1 give null"]);

    tables.discord_role_grants![0]!.state = "done";
    await requestLiveRole(client, live);
    expect(brief(tables.discord_role_grants)).toEqual(["live:one:s1:r1 give null"]);
  });

  it("takes another stream or role as another grant", async () => {
    const { client, tables } = createViewerTestClient({});
    for (const change of [{}, { streamId: "s2" }, { roleId: "r2" }])
      await requestLiveRole(client, { ...live, ...change });
    expect(brief(tables.discord_role_grants)).toHaveLength(3);
  });
});

describe("redeemRewardRole", () => {
  const rule = { id: "rule", guild_id: "one", role_id: "r1", grant_days: 7 as number | null };
  const redeem = (client: ReturnType<typeof createViewerTestClient>["client"], redemptionId: string, of = rule) =>
    redeemRewardRole(client, { redemptionId, rule: of, twitchUserId: "t5" }, NOW);
  const open = (tables: ReturnType<typeof createViewerTestClient>["tables"]) =>
    tables.discord_role_grants?.filter((row) => row.state !== "done");
  const rewardGrant = (values: TestRow) =>
    grant("g1", { source: "reward", rule_id: "rule", source_key: "reward:first:rule", ...values });

  it("waits for the viewer, 30 days at most", async () => {
    const { client, tables } = createViewerTestClient({});
    expect(await redeem(client, "first")).toBe("opened");
    expect(open(tables)).toMatchObject([
      {
        state: "waiting",
        guild_id: "one",
        twitch_user_id: "t5",
        role_id: "r1",
        grant_days: 7,
        give_before: inDays(30),
        expires_at: null,
      },
    ]);
  });

  it("counts every redemption once, however often it is told", async () => {
    const { client, tables } = createViewerTestClient({});
    const answers = [];
    for (const id of ["first", "first", "second", "second", "first"]) answers.push(await redeem(client, id));
    expect(answers).toEqual(["opened", "duplicate", "extended", "duplicate", "duplicate"]);
    expect(open(tables)).toMatchObject([{ grant_days: 14 }]);
  });

  it("adds the days to the end of a role that is on", async () => {
    const { client, tables } = createViewerTestClient({
      discord_role_grants: [rewardGrant({ state: "active", grant_days: 7, already_had: false, expires_at: inDays(3) })],
    });
    expect(await redeem(client, "second")).toBe("extended");
    expect(open(tables)).toMatchObject([{ id: "g1", state: "active", expires_at: inDays(10), already_had: false }]);
  });

  it("counts from now when the end has passed and the role is still on", async () => {
    const { client, tables } = createViewerTestClient({
      discord_role_grants: [rewardGrant({ state: "active", grant_days: 7, expires_at: inDays(-1) })],
    });
    await redeem(client, "second");
    expect(open(tables)).toMatchObject([{ expires_at: inDays(7) }]);
  });

  it("saves up a year at most before the role is given", async () => {
    const { client, tables } = createViewerTestClient({
      discord_role_grants: [rewardGrant({ state: "waiting", grant_days: 360, give_before: inDays(1) })],
    });
    await redeem(client, "second");
    expect(open(tables)).toMatchObject([{ grant_days: 365, give_before: inDays(30) }]);
  });

  it("keeps a role without an end, and takes the end off when the reward has none any more", async () => {
    const forever = createViewerTestClient({ discord_role_grants: [rewardGrant({ state: "active" })] });
    await redeem(forever.client, "second");
    expect(open(forever.tables)).toMatchObject([{ grant_days: null, expires_at: null }]);

    const noEnd = createViewerTestClient({
      discord_role_grants: [rewardGrant({ state: "active", grant_days: 7, expires_at: inDays(3) })],
    });
    await redeem(noEnd.client, "second", { ...rule, grant_days: null });
    expect(open(noEnd.tables)).toMatchObject([{ grant_days: null, expires_at: null }]);
  });

  it("gives a new one when the last one is over", async () => {
    const { client, tables } = createViewerTestClient({
      discord_role_grants: [rewardGrant({ state: "take", already_had: false })],
    });
    expect(await redeem(client, "second")).toBe("opened");
    expect(brief(tables.discord_role_grants)).toEqual([
      "reward:first:rule take false",
      "reward:second:rule waiting null",
    ]);
  });

  /** A client on which some request to the grants goes differently. `requests` starts at the first one. */
  const withRequest = (
    tables: Record<string, TestRow[]>,
    change: (request: number, from: () => unknown) => unknown,
  ) => {
    const test = createViewerTestClient(tables);
    let request = 0;
    const from = test.client.from.bind(test.client);
    const client = Object.assign(Object.create(test.client), {
      from: (table: "discord_role_grants") => change(++request, () => from(table)),
    });
    return { ...test, client: client as typeof test.client };
  };

  it("gives a new one when the last one ends while it is being extended", async () => {
    const tables = { discord_role_grants: [rewardGrant({ state: "active", grant_days: 7, already_had: false })] };
    // The third request looks for the open grant.
    const { client } = withRequest(tables, (request, from) => {
      if (request === 3) tables.discord_role_grants[0]!.state = "take";
      return from();
    });
    expect(await redeem(client, "second")).toBe("opened");
    expect(brief(tables.discord_role_grants)).toEqual([
      "reward:first:rule take false",
      "reward:second:rule waiting null",
    ]);
  });

  it("counts a redemption again whose days couldn't be added", async () => {
    const tables = { discord_role_grants: [rewardGrant({ state: "active", grant_days: 7, expires_at: inDays(3) })] };
    const { client } = withRequest(tables, (request, from) => {
      if (request === 3) throw new Error("no connection");
      return from();
    });
    await expect(redeem(client, "second")).rejects.toThrow("no connection");
    expect(await redeem(client, "second")).toBe("extended");
    expect(open({ discord_role_grants: tables.discord_role_grants })).toMatchObject([{ expires_at: inDays(10) }]);
  });
});

describe("requestWorkflowRole", () => {
  const step = { guildId: "one", runId: "run", stepId: "step", roleId: "r1", days: 3 };

  it("gives it to a member right away, once per step of a run", async () => {
    const { client, tables } = createViewerTestClient({});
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
    const { client, tables } = createViewerTestClient({});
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
    const { client, calls } = createViewerTestClient({}, { end_discord_role_grants: 4 });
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
    const { client, tables } = createViewerTestClient({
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
