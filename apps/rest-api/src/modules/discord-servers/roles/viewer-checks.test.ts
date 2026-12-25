import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";

// The real checks with a Twitch that knows who follows, subs, moderates and is
// a VIP, and counts what it is asked. The roles themselves are the worker's:
// here it is about which ones are asked for.

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" } }));
const reported = mock((_error: unknown, _context: string, _extra?: unknown) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  reportBroadcasterError: (_client: unknown, error: unknown, context: string) => reported(error, context),
}));

/** What Twitch says about the channel "chan". */
const twitch = {
  followers: new Set<string>(),
  subs: new Map<string, string>(),
  vips: new Set<string>(),
  moderators: new Set<string>(),
  /** Every request, with what it was for. */
  requests: [] as { at: number; list: string; ids: string[] }[],
  /** Thrown instead of an answer. */
  fails: (_list: string, _id: string): Error | null => null,
};
function ask<T>(list: string, ids: string[], answer: () => T): T {
  if (ids.length > 100) throw new Error("Twitch takes 100 ids at most");
  twitch.requests.push({ at: Date.now(), list, ids });
  const error = twitch.fails(list, ids[0] ?? "");
  if (error) throw error;
  return answer();
}
const listed = (ids: string[], who: ReadonlySet<string>) =>
  ids.filter((id) => who.has(id)).map((user_id) => ({ user_id }));
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    constructor(broadcasterId: string) {
      if (broadcasterId !== "chan") throw new Error(`Another channel: ${broadcasterId}`);
    }
    followers = {
      getFollowInfo: async (id: string) =>
        ask("followers", [id], () => (twitch.followers.has(id) ? { followed_at: "2027-01-01T00:00:00Z" } : null)),
    };
    subscriptions = {
      getSubscribersAmong: async (ids: string[]) =>
        ask("subs", ids, () =>
          ids.flatMap((user_id) => (twitch.subs.has(user_id) ? [{ user_id, tier: twitch.subs.get(user_id) }] : [])),
        ),
    };
    moderation = {
      getVipsAmong: async (ids: string[]) => ask("vips", ids, () => listed(ids, twitch.vips)),
      getModeratorsAmong: async (ids: string[]) => ask("moderators", ids, () => listed(ids, twitch.moderators)),
    };
  },
}));

const { createDatabase } = await import("./database.fixture");
const { forgetKnownProblems } = await import("./problems");
const { checkViewers } = await import("./viewer-checks");

const START = Date.parse("2027-03-01T12:00:00.000Z");
const MINUTE = 60_000;
const ROUND = 20_000;
const ALL_SCOPES = ["moderator:read:followers", "channel:read:subscriptions", "channel:read:vips", "moderation:read"];

/** An axios error, as @repo/twitch-api throws them. */
const helixError = (status: number, message: string) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { message } },
  });

let db: ReturnType<typeof createDatabase>;
const pass = () => checkViewers(new AbortController().signal);
async function run(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; setSystemTime(Date.now() + ROUND)) await pass();
}
/** The roles that are asked for now, as "anna 10". */
const wanted = () =>
  db.grants
    .filter((grant) => ["give", "active"].includes(grant.state))
    .map((grant) => `${grant.discord_user_id} ${grant.role_id}`)
    .sort();
/** The worker has put every role on. */
const giveAll = () => {
  for (const grant of db.grants)
    if (grant.state === "give") Object.assign(grant, { state: "active", already_had: false });
};
const asked = (list: string) => twitch.requests.filter((request) => request.list === list);

beforeEach(() => {
  setSystemTime(START);
  forgetKnownProblems();
  reported.mockClear();
  twitch.followers = new Set();
  twitch.subs = new Map();
  twitch.vips = new Set();
  twitch.moderators = new Set();
  twitch.requests = [];
  twitch.fails = () => null;
  db = createDatabase();
  db.connect();
  db.addServer("1", { userId: "user", twitchRoles: true });
  db.twitch.set("user", { id: "chan", scopes: ALL_SCOPES });
  for (const id of ["anna", "ben"]) db.addViewer("1", id);
});
afterEach(() => {
  mock.restore();
  setSystemTime();
});

describe("what a viewer is on Twitch", () => {
  it("decides about their roles, again every 15 minutes or so", async () => {
    db.addRule({ id: "f", kind: "follower", role_id: "10" });
    db.addRule({ id: "v", kind: "vip", role_id: "11" });
    db.addRule({ id: "m", kind: "moderator", role_id: "12" });
    twitch.followers.add("t-anna");
    twitch.vips.add("t-anna");
    twitch.moderators.add("t-ben");
    await pass();
    expect(wanted()).toEqual(["anna 10", "anna 11", "ben 12"]);

    giveAll();
    twitch.followers.delete("t-anna");
    await run(14 * MINUTE);
    expect(wanted()).toEqual(["anna 10", "anna 11", "ben 12"]);
    await run(4 * MINUTE);
    expect(wanted()).toEqual(["anna 11", "ben 12"]);
    expect(asked("vips")).toHaveLength(asked("moderators").length);
    expect(reported).not.toHaveBeenCalled();
  });

  it("only asks about the kinds that have a rule, and a list once for everybody", async () => {
    db.addRule({ id: "v", kind: "vip" });
    db.addRule({ id: "r", kind: "reward", reward_id: "x" });
    await pass();
    expect(twitch.requests).toEqual([{ at: START, list: "vips", ids: ["t-anna", "t-ben"] }]);
  });
});

describe("tiers of a sub", () => {
  beforeEach(() => {
    db.addRule({ id: "any", kind: "subscriber", role_id: "10" });
    db.addRule({ id: "one", kind: "subscriber", sub_tier: "1000", role_id: "11" });
    db.addRule({ id: "three", kind: "subscriber", sub_tier: "3000", role_id: "12" });
  });

  it("gives the role for every sub and the one for exactly their tier", async () => {
    twitch.subs = new Map([
      ["t-anna", "3000"],
      ["t-ben", "2000"],
    ]);
    await pass();
    expect(wanted()).toEqual(["anna 10", "anna 12", "ben 10"]);
  });

  it("swaps the tier's role after an upgrade and keeps the one for every sub", async () => {
    twitch.subs.set("t-anna", "1000");
    await pass();
    giveAll();
    expect(wanted()).toEqual(["anna 10", "anna 11"]);
    twitch.subs.set("t-anna", "3000");
    await run(18 * MINUTE);
    expect(wanted()).toEqual(["anna 10", "anna 12"]);
    twitch.subs.clear();
    giveAll();
    await run(18 * MINUTE);
    expect(wanted()).toEqual([]);
  });
});

describe("no answer is never a no", () => {
  beforeEach(async () => {
    db.addRule({ id: "f", kind: "follower", role_id: "10" });
    db.addRule({ id: "s", kind: "subscriber", role_id: "11" });
    twitch.followers.add("t-anna").add("t-ben");
    twitch.subs.set("t-anna", "1000");
    await pass();
    giveAll();
    setSystemTime(Date.now() + 18 * MINUTE);
  });
  const everything = ["anna 10", "anna 11", "ben 10"];

  it("asks no further after the first follower without an answer", async () => {
    for (let i = 0; i < 90; i++) db.addViewer("1", `v${i}`);
    twitch.requests = [];
    twitch.fails = (list) => (list === "followers" ? helixError(429, "Too Many Requests") : null);
    await pass();
    // Five are asked at the same time.
    expect(asked("followers").length).toBeLessThanOrEqual(5);
  });

  it("keeps every role when Twitch is down, and asks again soon", async () => {
    twitch.fails = () => helixError(503, "Service Unavailable");
    await run(10 * MINUTE);
    expect(wanted()).toEqual(everything);
    expect(db.shown()).toEqual([]);
    expect(reported).toHaveBeenCalledTimes(1);

    twitch.fails = () => null;
    twitch.followers.delete("t-ben");
    await run(3 * MINUTE);
    expect(wanted()).toEqual(["anna 10", "anna 11"]);
  });

  it("uses the answers it did get", async () => {
    twitch.fails = (list, id) => (list === "followers" && id === "t-ben" ? helixError(500, "") : null);
    twitch.followers.clear();
    twitch.subs.clear();
    await pass();
    expect(wanted()).toEqual(["ben 10"]);
  });

  it("asks nothing without the permission, says so per rule, and takes nothing", async () => {
    db.twitch.set("user", { id: "chan", scopes: ["channel:read:subscriptions"] });
    twitch.requests = [];
    twitch.followers.clear();
    await run(40 * MINUTE);
    expect(asked("followers")).toEqual([]);
    expect(asked("subs").length).toBeGreaterThan(0);
    expect(wanted()).toEqual(everything);
  });

  it("asks nothing while the permissions aren't known yet", async () => {
    db.twitch.set("user", { id: "chan", scopes: null });
    twitch.requests = [];
    await pass();
    expect(twitch.requests).toEqual([]);
    expect(wanted()).toEqual(everything);
    expect(db.shown()).toEqual([]);
  });

  it("shows a permission that Twitch misses after all, until it has it", async () => {
    twitch.fails = (list) => (list === "followers" ? helixError(401, "Missing scope: moderator:read:followers") : null);
    await pass();
    expect(db.shown()).toEqual(["1 twitch_roles f twitch_permission_missing"]);
    twitch.fails = () => null;
    await run(18 * MINUTE);
    expect(db.shown()).toEqual([]);
    expect(wanted()).toEqual(everything);
  });

  it("asks for a new login once per 15 minutes for the whole server, and goes on after it", async () => {
    for (let i = 0; i < 400; i++) db.addViewer("1", `v${i}`);
    twitch.fails = () => helixError(401, "Invalid OAuth token");
    twitch.requests = [];
    await run(30 * MINUTE);
    expect(db.shown()).toEqual(["1 twitch_roles twitch_login_expired"]);
    expect(asked("subs").length).toBeLessThanOrEqual(3);
    expect(wanted()).toEqual(everything);
    expect(reported).not.toHaveBeenCalled();

    twitch.fails = () => null;
    await run(18 * MINUTE);
    expect(db.shown()).toEqual([]);
  });

  it("says that a channel has no subs yet, and still does the followers", async () => {
    twitch.fails = (list) =>
      list === "subs" ? helixError(400, "The broadcaster must be a partner or affiliate") : null;
    twitch.followers.delete("t-ben");
    await pass();
    expect(db.shown()).toEqual(["1 twitch_roles s not_affiliate"]);
    expect(wanted()).toEqual(["anna 10", "anna 11"]);

    // No answer says nothing about it either.
    twitch.fails = () => helixError(503, "Service Unavailable");
    await run(18 * MINUTE);
    expect(db.shown()).toEqual(["1 twitch_roles s not_affiliate"]);
    twitch.fails = () => null;
    await run(18 * MINUTE);
    expect(db.shown()).toEqual([]);
  });

  it("doesn't blame the streamer for a question that Twitch doesn't understand", async () => {
    twitch.fails = (list) => (list === "followers" ? helixError(400, "Bad Request") : null);
    await pass();
    expect(db.shown()).toEqual([]);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(wanted()).toEqual(everything);
  });

  it("asks for a Twitch channel when there is none any more", async () => {
    db.twitch.clear();
    await pass();
    expect(db.shown()).toEqual(["1 twitch_roles twitch_not_connected"]);
    expect(wanted()).toEqual(everything);
    db.twitch.set("user", { id: "chan", scopes: ALL_SCOPES });
    await run(18 * MINUTE);
    expect(db.shown()).toEqual([]);
  });
});

describe("what the streamer changes while Twitch is being asked", () => {
  /** Happens once, between the questions and the answers. */
  const meanwhile = (change: () => void) => {
    let happened = false;
    twitch.fails = () => {
      if (!happened) change();
      happened = true;
      return null;
    };
  };

  beforeEach(async () => {
    db.addRule({ id: "f", kind: "follower", role_id: "10" });
    db.addRule({ id: "v", kind: "vip", role_id: "11" });
    twitch.followers.add("t-anna");
    twitch.vips.add("t-anna");
    await pass();
    giveAll();
    twitch.followers.add("t-ben");
    twitch.vips.add("t-ben");
    setSystemTime(Date.now() + 18 * MINUTE);
  });

  it("gives nothing any more once it is switched off, and doesn't keep what has to come off", async () => {
    meanwhile(() => db.turnOffTwitchRoles("1"));
    await pass();
    expect(wanted()).toEqual([]);
  });

  it("does the same for a rule that is deleted, and goes on with the others", async () => {
    meanwhile(() => db.deleteRule("f"));
    await pass();
    expect(wanted()).toEqual(["anna 11", "ben 11"]);
  });

  it("looks at everybody again for a rule that got another role, and for a new one", async () => {
    meanwhile(() => {
      for (const rule of db.rules) if (rule.id === "f") rule.role_id = "12";
      db.addRule({ id: "s", kind: "subscriber", role_id: "13" });
      twitch.subs.set("t-anna", "1000");
    });
    await pass();
    await pass();
    expect(wanted()).toEqual(["anna 11", "anna 12", "anna 13", "ben 11", "ben 12"]);
  });
});

describe("Twitch's limit", () => {
  /** The most points one minute took: each request is one. */
  const busiestMinute = () => {
    const times = twitch.requests.map(({ at }) => at);
    return Math.max(
      ...[...new Set(times)].map((from) => times.filter((at) => at >= from && at < from + MINUTE).length),
    );
  };

  it("stays far away from it with 5,000 viewers, who all get their turn in 20 minutes", async () => {
    for (const kind of ["follower", "subscriber", "vip", "moderator"]) db.addRule({ id: kind, kind });
    for (let i = 0; i < 4_998; i++) db.addViewer("1", `v${i}`);
    // Two copies of the process, as during a deploy.
    for (let round = 0; round < 51; round++, setSystemTime(Date.now() + ROUND)) await Promise.all([pass(), pass()]);
    expect(busiestMinute()).toBeLessThanOrEqual(618);

    twitch.requests = [];
    await run(20 * MINUTE);
    expect(new Set(asked("followers").flatMap(({ ids }) => ids)).size).toBe(5_000);
    expect(busiestMinute()).toBeLessThanOrEqual(309);
  });

  it("holds for all servers of a channel together, and each gets its share", async () => {
    db.addServer("2", { userId: "user", twitchRoles: true });
    for (const guild_id of ["1", "2"]) db.addRule({ id: `f${guild_id}`, guild_id, kind: "follower" });
    for (let i = 0; i < 1_000; i++) db.addViewer("1", `v${i}`);
    for (let i = 0; i < 30; i++) db.addViewer("2", `w${i}`);
    // Somebody who is in both is asked about once.
    db.addViewer("2", "anna");
    await pass();
    expect(asked("followers").length).toBeLessThanOrEqual(100);
    const about = asked("followers").flatMap(({ ids }) => ids);
    expect(about.filter((id) => id.startsWith("t-w"))).toHaveLength(30);
    expect(about.filter((id) => id === "t-anna")).toHaveLength(1);
    expect(busiestMinute()).toBeLessThanOrEqual(100);
  });
});

it("does the other servers when one fails, and that one later", async () => {
  db.addServer("2", { userId: "user", twitchRoles: true });
  db.addViewer("2", "carl");
  for (const guild_id of ["1", "2"]) db.addRule({ id: `v${guild_id}`, guild_id, kind: "vip" });
  twitch.vips = new Set(["t-anna", "t-carl"]);
  let fails = 1;
  db.onQuery = (name) => {
    if (name === "applyTwitchAnswers" && fails-- > 0) throw new Error("a query that failed");
  };
  await pass();
  expect(wanted()).toHaveLength(1);
  await run(6 * MINUTE);
  expect(wanted()).toEqual(["anna 10", "carl 10"]);
});
