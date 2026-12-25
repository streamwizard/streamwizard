import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  type ClaimedRoleGrant,
  claimRoleGrants,
  finishGivingRole,
  finishTakingRole,
  isRoleStillWanted,
  noteRefusedRole,
  pauseRoleGrantsOf,
  pauseServerRoleGrants,
  postponeRoleGrants,
  startGivingRole,
} from "./role-grant-worker";

const NOW = new Date("2027-03-01T12:00:00.000Z");
const CLAIMED = "2027-03-01T11:59:00.000Z";
const inDays = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

const grant = (id: string, state: string, values: TestRow = {}): TestRow => ({
  id,
  guild_id: "one",
  discord_user_id: "5",
  twitch_user_id: null,
  role_id: "r1",
  source: "workflow",
  source_key: id,
  state,
  already_had: null,
  grant_days: null,
  expires_at: null,
  attempts: 1,
  claimed_at: CLAIMED,
  updated_at: "2027-03-01T11:59:00.000Z",
  ...values,
});

/** `row` is what the worker claimed; the others are in the table as well. */
function setUp(row: TestRow, ...others: TestRow[]) {
  const { client, tables } = createServerTestClient({
    discord_role_grants: [row, ...others],
    discord_servers: [{ guild_id: "one" }],
  });
  return { client, tables, row, claimed: { ...row } as unknown as ClaimedRoleGrant };
}

/** Somebody else changes the grant while the worker has it. */
const meanwhile = (row: TestRow, values: TestRow) =>
  Object.assign(row, { updated_at: "2027-03-01T11:59:30.000Z" }, values);

it("claims with its limits", async () => {
  const { client, calls } = createServerTestClient({}, { claim_discord_role_grants: [grant("a", "give")] });
  expect(await claimRoleGrants(client, { limit: 9, perServer: 3 })).toHaveLength(1);
  expect(calls[0]?.args).toEqual({ p_limit: 9, p_per_server: 3 });
});

describe("startGivingRole", () => {
  it("writes down whether the member had the role, before it is given", async () => {
    for (const hasRole of [true, false]) {
      const { client, row, claimed } = setUp(grant("a", "give"));
      expect(await startGivingRole(client, claimed, hasRole)).toMatchObject({ id: "a", already_had: hasRole });
      expect(row).toMatchObject({ state: "give", already_had: hasRole });
    }
  });

  it("knows a role that is on because of another grant of ours as ours", async () => {
    for (const state of ["give", "active", "take"]) {
      const { client, claimed } = setUp(grant("a", "give"), grant("b", state, { already_had: false }));
      expect(await startGivingRole(client, claimed, true)).toMatchObject({ already_had: false });
    }
  });

  it("doesn't take another role, member, server or finished grant for that", async () => {
    const others = [
      grant("b", "active", { already_had: false, role_id: "r2" }),
      grant("c", "active", { already_had: false, discord_user_id: "6" }),
      grant("d", "active", { already_had: false, guild_id: "two" }),
      grant("e", "done", { already_had: false }),
      grant("f", "active", { already_had: true }),
    ];
    const { client, claimed } = setUp(grant("a", "give"), ...others);
    expect(await startGivingRole(client, claimed, true)).toMatchObject({ already_had: true });
  });

  it("knows on a second try that the role is on because of the first, or was somebody else's", async () => {
    for (const first of [false, true]) {
      const { client, claimed } = setUp(grant("a", "give", { already_had: first }));
      expect(await startGivingRole(client, claimed, true)).toMatchObject({ already_had: first });
    }
  });

  it("answers null for a grant that ended, and frees it for the next round", async () => {
    const { client, row, claimed } = setUp(grant("a", "give"));
    meanwhile(row, { state: "take" });
    expect(await startGivingRole(client, claimed, false)).toBeNull();
    expect(row).toMatchObject({ state: "take", claimed_at: null });
  });
});

describe("noteRefusedRole", () => {
  it("forgets that the role is ours, so one that somebody gives by hand after that stays theirs", async () => {
    const { client, row, claimed } = setUp(grant("a", "give"));
    const started = await startGivingRole(client, claimed, false);
    await noteRefusedRole(client, started!);
    expect(row).toMatchObject({ state: "give", already_had: null, claimed_at: CLAIMED });
    expect(await startGivingRole(client, { ...claimed, ...row }, true)).toMatchObject({ already_had: true });
  });

  it("has nothing to take off when the grant ended meanwhile", async () => {
    const { client, row, claimed } = setUp(grant("a", "give", { already_had: false }));
    meanwhile(row, { state: "take" });
    await noteRefusedRole(client, claimed);
    expect(row).toMatchObject({ state: "done", claimed_at: null });
  });

  it("leaves a grant alone that another worker finished", async () => {
    const { client, row, claimed } = setUp(grant("a", "give", { already_had: false }));
    meanwhile(row, { state: "active" });
    await noteRefusedRole(client, claimed);
    expect(row).toMatchObject({ state: "active", already_had: false });
  });
});

describe("finishGivingRole", () => {
  it("starts the days when the role is on", async () => {
    const { client, row, claimed } = setUp(grant("a", "give", { already_had: false, grant_days: 7 }));
    expect(await finishGivingRole(client, claimed, NOW)).toBe(true);
    expect(row).toMatchObject({ state: "active", expires_at: inDays(7), attempts: 0, claimed_at: null });
  });

  it("lets days that were running go on, and a role without days stay", async () => {
    const running = setUp(grant("a", "give", { already_had: false, grant_days: 7, expires_at: inDays(2) }));
    await finishGivingRole(running.client, running.claimed, NOW);
    expect(running.row.expires_at).toBe(inDays(2));

    const forever = setUp(grant("a", "give", { already_had: false }));
    await finishGivingRole(forever.client, forever.claimed, NOW);
    expect(forever.row).toMatchObject({ state: "active", expires_at: null });
  });

  it("counts days that were added while the role was being given", async () => {
    const { client, row, claimed } = setUp(grant("a", "give", { already_had: false, grant_days: 7 }));
    meanwhile(row, { grant_days: 14 });
    expect(await finishGivingRole(client, claimed, NOW)).toBe(true);
    expect(row.expires_at).toBe(inDays(14));
  });

  it("doesn't bring back a grant that ended meanwhile", async () => {
    const { client, row, claimed } = setUp(grant("a", "give", { already_had: false }));
    meanwhile(row, { state: "take" });
    expect(await finishGivingRole(client, claimed, NOW)).toBe(false);
    expect(row).toMatchObject({ state: "take", claimed_at: null });
  });

  it("leaves the claim of another worker alone", async () => {
    const { client, row, claimed } = setUp(grant("a", "give", { already_had: false }));
    meanwhile(row, { state: "take", claimed_at: "2027-03-01T12:05:00.000Z" });
    await finishGivingRole(client, claimed, NOW);
    expect(row.claimed_at).toBe("2027-03-01T12:05:00.000Z");
  });
});

describe("taking a role off", () => {
  it("is done, unless the role was asked for again", async () => {
    const gone = setUp(grant("a", "take", { already_had: false }));
    expect(await finishTakingRole(gone.client, gone.claimed)).toBe(true);
    expect(gone.row).toMatchObject({ state: "done", claimed_at: null });

    const again = setUp(grant("a", "take", { already_had: false }));
    meanwhile(again.row, { state: "give" });
    expect(await finishTakingRole(again.client, again.claimed)).toBe(false);
    expect(again.row).toMatchObject({ state: "give", claimed_at: null });
  });

  // In a server that ended, a role that was still to be given doesn't keep it on.
  it("forgets for every reason that the role is ours, so one that somebody gives by hand after that stays theirs", async () => {
    const { client, tables, row, claimed } = setUp(
      grant("a", "take", { already_had: false }),
      grant("b", "give", { already_had: false, claimed_at: null }),
      grant("c", "give", { already_had: false, claimed_at: null, role_id: "r2" }),
    );
    await finishTakingRole(client, claimed);
    const [, next, other] = tables.discord_role_grants as TestRow[];
    expect(row.state).toBe("done");
    expect(other?.already_had).toBe(false);
    expect(await startGivingRole(client, { ...next } as unknown as ClaimedRoleGrant, true)).toMatchObject({ already_had: true });
  });

  it("only happens when nobody wants the role on any more", async () => {
    const wanted = (...others: TestRow[]) => {
      const { client, claimed } = setUp(grant("a", "take", { already_had: false }), ...others);
      return isRoleStillWanted(client, claimed);
    };
    expect(await wanted(grant("b", "active"))).toBe(true);
    expect(await wanted(grant("b", "give"))).toBe(true);
    expect(await wanted()).toBe(false);
    const again = setUp(grant("a", "take", { already_had: false }));
    meanwhile(again.row, { state: "give" });
    expect(await isRoleStillWanted(again.client, again.claimed)).toBe(true);
    expect(await wanted(grant("b", "waiting"), grant("c", "take"), grant("d", "done"))).toBe(false);
    expect(
      await wanted(
        grant("b", "active", { role_id: "r2" }),
        grant("c", "active", { discord_user_id: "6" }),
        grant("d", "active", { guild_id: "two" }),
      ),
    ).toBe(false);
  });

  it("doesn't wait in a server that ended for a role that can't be given there any more", async () => {
    const ended = (...others: TestRow[]) => {
      const { client, tables, claimed } = setUp(grant("a", "take", { already_had: false }), ...others);
      tables.discord_servers = [{ guild_id: "one", access_lost_at: CLAIMED }, { guild_id: "two" }];
      return isRoleStillWanted(client, claimed);
    };
    expect(await ended(grant("b", "give"))).toBe(false);
    expect(await ended(grant("b", "give"), grant("c", "active"))).toBe(true);
  });
});

describe("trying later", () => {
  const later = new Date("2027-03-01T12:15:00.000Z");

  it("gives back only the grants it names", async () => {
    const { client, row, tables } = setUp(grant("a", "give"), grant("b", "give"));
    await postponeRoleGrants(client, ["a"], later);
    expect(row).toMatchObject({ next_attempt_at: later.toISOString(), claimed_at: null, state: "give" });
    expect(tables.discord_role_grants?.[1]?.claimed_at).toBe(CLAIMED);
  });

  it("pauses what is waiting for Discord in one server", async () => {
    const { client, tables } = setUp(
      grant("a", "give"),
      grant("b", "take"),
      grant("c", "active"),
      grant("d", "give", { guild_id: "two" }),
    );
    await pauseServerRoleGrants(client, "one", later);
    expect(tables.discord_role_grants?.map((row) => row.next_attempt_at === later.toISOString())).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("leaves one role of a server alone, only to give or only to take", async () => {
    const { client, tables } = createServerTestClient({
      discord_role_grants: [
        grant("same", "give"),
        grant("coming off", "take", { already_had: false }),
        grant("is on", "active", { already_had: false }),
        grant("other role", "give", { role_id: "r2" }),
        grant("other server", "give", { guild_id: "two" }),
      ],
    });
    await pauseRoleGrantsOf(client, { guildId: "one", roleId: "r1", state: "give" }, later);
    const paused = tables.discord_role_grants?.filter((row) => row.next_attempt_at === later.toISOString());
    expect(paused?.map((row) => [row.id, row.claimed_at])).toEqual([["same", null]]);
  });
});
