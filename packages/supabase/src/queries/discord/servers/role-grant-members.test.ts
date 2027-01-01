import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { releaseLeaverGrants, resumeJoinerGrants, syncMemberGrants } from "./role-grant-members";

const NOW = new Date("2027-03-01T12:00:00.000Z");
const LATER = "2027-03-05T12:00:00.000Z";
const EARLIER = "2027-02-28T12:00:00.000Z";

const grant = (id: string, source: string, state: string, values: TestRow = {}): TestRow => ({
  id,
  guild_id: "one",
  discord_user_id: "5",
  role_id: "r1",
  source,
  state,
  already_had: state === "waiting" ? null : false,
  give_before: null,
  expires_at: null,
  attempts: 2,
  claimed_at: EARLIER,
  changed_at: EARLIER,
  ...values,
});
const states = (rows: TestRow[] | undefined) => Object.fromEntries((rows ?? []).map((row) => [row.id, row.state]));

describe("somebody who leaves", () => {
  it("loses what is asked again, and keeps a claim on what they earned", async () => {
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        grant("live", "live", "active"),
        grant("twitch", "twitch", "give"),
        grant("twitch-off", "twitch", "take"),
        grant("birthday", "birthday", "active", { expires_at: LATER }),
        grant("reward", "reward", "active", { expires_at: LATER, give_before: EARLIER }),
        grant("reward-new", "reward", "give", { give_before: LATER }),
        grant("workflow", "workflow", "active"),
        grant("workflow-off", "workflow", "take"),
      ],
    });
    await releaseLeaverGrants(client, "one", "5", NOW);
    expect(states(tables.discord_role_grants)).toEqual({
      live: "done",
      twitch: "done",
      "twitch-off": "done",
      birthday: "done",
      reward: "waiting",
      "reward-new": "waiting",
      workflow: "waiting",
      "workflow-off": "done",
    });
    const reward = (id: string) => tables.discord_role_grants?.find((row) => row.id === id);
    // Its days go on, and the 30 days to claim it are over and done with.
    expect(reward("reward")).toMatchObject({
      expires_at: LATER,
      give_before: null,
      already_had: null,
      attempts: 0,
      claimed_at: null,
    });
    expect(reward("reward-new")).toMatchObject({ give_before: LATER, already_had: null });
  });

  it("is waited for half a year at most, for a role without an end", async () => {
    const HALF_A_YEAR = new Date(NOW.getTime() + 180 * 86_400_000).toISOString();
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        // The 30 days to claim it are long over: they had the role.
        grant("had it", "reward", "active", { give_before: EARLIER }),
        grant("nearly had it", "workflow", "give"),
        grant("ends sooner", "workflow", "give", { expires_at: LATER }),
      ],
    });
    await releaseLeaverGrants(client, "one", "5", NOW);
    expect(tables.discord_role_grants?.map((row) => [row.state, row.give_before, row.expires_at])).toEqual([
      ["waiting", HALF_A_YEAR, null],
      ["waiting", HALF_A_YEAR, null],
      ["waiting", null, LATER],
    ]);
  });

  it("is that person, in that server", async () => {
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        grant("other", "live", "active", { discord_user_id: "6" }),
        grant("elsewhere", "live", "active", { guild_id: "two" }),
      ],
    });
    await releaseLeaverGrants(client, "one", "5", NOW);
    expect(states(tables.discord_role_grants)).toEqual({ other: "active", elsewhere: "active" });
  });
});

describe("somebody who joins", () => {
  it("gets what waited for them, if it still counts", async () => {
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        grant("open", "workflow", "waiting"),
        grant("running", "reward", "waiting", { expires_at: LATER, give_before: LATER }),
        grant("over", "reward", "waiting", { expires_at: EARLIER }),
        grant("too-late", "reward", "waiting", { give_before: EARLIER }),
        grant("done", "workflow", "done"),
        grant("other", "workflow", "waiting", { discord_user_id: "6" }),
      ],
    });
    await resumeJoinerGrants(client, "one", "5", NOW);
    expect(states(tables.discord_role_grants)).toEqual({
      open: "give",
      running: "give",
      over: "waiting",
      "too-late": "waiting",
      done: "done",
      other: "waiting",
    });
    expect(tables.discord_role_grants?.[0]).toMatchObject({
      next_attempt_at: NOW.toISOString(),
      attempts: 0,
      claimed_at: null,
    });
  });
});

describe("syncMemberGrants", () => {
  const ASKED = new Date("2027-03-01T11:59:00.000Z");
  const setUp = () =>
    createServerTestClient({
      discord_role_grants: [
        grant("left", "live", "active"),
        grant("left-reward", "reward", "active"),
        grant("here", "live", "active", { discord_user_id: "6" }),
        grant("back", "workflow", "waiting", { discord_user_id: "6" }),
        grant("away", "workflow", "waiting", { discord_user_id: "7" }),
        grant("unlinked", "reward", "waiting", { discord_user_id: null }),
      ],
    });

  it("finds who left and who came back in the member list", async () => {
    const { client, tables } = setUp();
    await syncMemberGrants(client, "one", ["6", "8"], ASKED, NOW);
    expect(states(tables.discord_role_grants)).toEqual({
      left: "done",
      "left-reward": "waiting",
      here: "active",
      back: "give",
      away: "waiting",
      unlinked: "waiting",
    });
  });

  it("leaves a role alone that was given after the member list was asked for", async () => {
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        grant("before they left", "reward", "active"),
        grant("now they are back", "reward", "active", { changed_at: "2027-03-01T11:59:30.000Z" }),
      ],
    });
    await syncMemberGrants(client, "one", ["6"], ASKED, NOW);
    expect(tables.discord_role_grants?.map((row) => [row.state, row.already_had])).toEqual([
      ["waiting", null],
      ["active", false],
    ]);
  });

  it("changes nothing by a member list that didn't load", async () => {
    const { client, tables } = setUp();
    const before = states(tables.discord_role_grants);
    await expect(syncMemberGrants(client, "one", [], ASKED, NOW)).rejects.toThrow("member list is empty");
    expect(states(tables.discord_role_grants)).toEqual(before);
  });
});
