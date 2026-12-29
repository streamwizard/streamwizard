import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import type { DiscordRoleRule } from "@repo/supabase/queries/discord/servers/role-rules";

// Redemptions as Twitch sends them, through the bot's own event handling, with
// the database in memory. What becomes of a grant is tested with the queries.

mock.module("@repo/supabase", () => ({ supabase: {} }));
let reported: string[] = [];
mock.module("@repo/sentry", () => ({ reportError: (_error: unknown, context: string) => void reported.push(context) }));
mock.module("@repo/supabase/queries/users/broadcaster-error", () => ({
  reportBroadcasterError: (_client: unknown, _error: unknown, context: string) => void reported.push(context),
}));
/** Message ids the database has seen. Null: it doesn't answer, and a bot then lets every message through. */
let seenMessages: Set<string> | null;
mock.module("@repo/supabase/queries/stream/events", () => ({
  claimTwitchEventMessage: async (_client: unknown, id: string) => {
    if (!seenMessages) return { data: null, error: new Error("no answer") };
    const isFirst = !seenMessages.has(id);
    seenMessages.add(id);
    return { data: isFirst ? [{ message_id: id }] : [], error: null };
  },
}));
mock.module("@repo/logger", () => ({ streamEventsLogger: { logTwitchEvent: async () => {} } }));
mock.module("@repo/metrics", () => ({ trackEventSubReceived: () => {} }));
mock.module("@repo/twitch-api", () => ({ TwitchApi: class {} }));
mock.module("../../functions/broadcastOverlayEvent", () => ({ broadcastOverlayEvent: async () => {} }));
mock.module("../../functions/recordStreamLabels", () => ({ recordStreamLabels: async () => {} }));
mock.module("../chat-commands/handle", () => ({ handleChatCommand: async () => {} }));
mock.module("../timers/chat-counter", () => ({ timerChat: { count: () => {} } }));

const grantQueries = await import("@repo/supabase/queries/discord/servers/role-grants");
const ruleQueries = await import("@repo/supabase/queries/discord/servers/role-rules");
const broadcasterQueries = await import("@repo/supabase/queries/users/broadcaster-user");
const { HandlerRegistry } = await import("../../handlers/eventHandler");
const { forgetRewardRules } = await import("./redeem");

const TYPE = "channel.channel_points_custom_reward_redemption.add";
let rules: DiscordRoleRule[];
/** Counted redemptions, as "rule redemption viewer". */
let counted: string[];
let ruleReads: number;
/** Called before each query; throw to be a database that fails. */
let onQuery: (name: string, ruleId?: string) => void;
let waited: number[];

const rule = (id: string, reward_id: string, guild_id = "1"): DiscordRoleRule => ({
  id,
  guild_id,
  reward_id,
  kind: "reward",
  role_id: "10",
  reward_title: null,
  sub_tier: null,
  grant_days: 30,
  created_at: "",
  updated_at: "",
});

let messages = 0;
function redemption(
  id: string,
  { reward = "vip-week", viewer = "anna", status = "unfulfilled", messageId = `m${++messages}` } = {},
) {
  return {
    metadata: { message_id: messageId, message_type: "notification", message_timestamp: "2027-03-01T12:00:00Z" },
    payload: {
      subscription: { type: TYPE, condition: { broadcaster_user_id: "chan" } },
      event: {
        id,
        broadcaster_user_id: "chan",
        broadcaster_user_login: "chan",
        broadcaster_user_name: "Chan",
        user_id: viewer,
        user_login: viewer,
        user_name: viewer,
        user_input: "",
        status,
        reward: { id: reward, title: "A role", cost: 500, prompt: "" },
        redeemed_at: "2027-03-01T12:00:00Z",
      },
    },
  } as never;
}
const send = (message: never, bot = new HandlerRegistry()) => bot.processTwitchEvent(TYPE, message);

beforeEach(() => {
  setSystemTime(Date.parse("2027-03-01T12:00:00.000Z"));
  forgetRewardRules();
  [rules, counted, ruleReads, waited, reported, seenMessages] = [[rule("r1", "vip-week")], [], 0, [], [], new Set()];
  onQuery = () => {};
  spyOn(Bun, "sleep").mockImplementation(async (ms) => void waited.push(Number(ms)));
  spyOn(broadcasterQueries, "resolveBroadcasterUserId").mockImplementation(async (_, id) =>
    id === "chan" ? "user" : null,
  );
  spyOn(ruleQueries, "listActiveRewardRules").mockImplementation(async (_, userId) => {
    onQuery("rules");
    ruleReads++;
    return userId === "user" ? rules : [];
  });
  spyOn(grantQueries, "redeemRewardRole").mockImplementation(
    async (_, { redemptionId, rule: { id }, twitchUserId }) => {
      onQuery("redeem", id);
      const key = `${id} ${redemptionId} ${twitchUserId}`;
      if (counted.includes(key)) return "duplicate";
      counted.push(key);
      return counted.length === 1 ? "opened" : "extended";
    },
  );
});
afterEach(() => {
  mock.restore();
  setSystemTime();
});

describe("a redeemed reward", () => {
  it("asks for its role in every server with a rule for it, also for a viewer who isn't linked", async () => {
    rules.push(rule("r2", "vip-week", "2"), rule("r3", "another", "2"));
    await send(redemption("one"));
    expect(counted.sort()).toEqual(["r1 one anna", "r2 one anna"]);
    expect(reported).toEqual([]);
  });

  it("counts each time when it's redeemed three times", async () => {
    for (const id of ["one", "two", "three"]) await send(redemption(id));
    expect(counted).toEqual(["r1 one anna", "r1 two anna", "r1 three anna"]);
  });

  it("also counts one that Twitch fulfilled right away, not one that was cancelled", async () => {
    await send(redemption("one", { status: "fulfilled" }));
    await send(redemption("two", { status: "canceled" }));
    expect(counted).toEqual(["r1 one anna"]);
  });

  it("does nothing without a rule, and asks for the rules a few times a minute at most", async () => {
    rules = [];
    for (let i = 0; i < 600; i++) {
      await send(redemption(`r${i}`));
      setSystemTime(Date.now() + 100);
    }
    expect(counted).toEqual([]);
    expect(ruleReads).toBe(4);
  });

  it("knows a new rule within 15 seconds", async () => {
    rules = [];
    await send(redemption("one"));
    rules = [rule("new", "vip-week")];
    setSystemTime(Date.now() + 15_000);
    await send(redemption("two"));
    expect(counted).toEqual(["new two anna"]);
  });
});

describe("the same redemption twice", () => {
  it("counts once with two bots during a deploy", async () => {
    const again = redemption("one", { messageId: "same" });
    await Promise.all([send(again, new HandlerRegistry()), send(again, new HandlerRegistry())]);
    expect(counted).toEqual(["r1 one anna"]);
  });

  it("counts once when nobody could tell that the message came before", async () => {
    seenMessages = null;
    const again = redemption("one", { messageId: "same" });
    await send(again);
    await send(again);
    expect(counted).toEqual(["r1 one anna"]);
  });
});

describe("a database that fails", () => {
  it("gets another try, for the rules and for the redemption", async () => {
    let fails = 2;
    onQuery = () => {
      if (fails-- > 0) throw new Error("no answer");
    };
    await send(redemption("one"));
    expect(counted).toEqual(["r1 one anna"]);
    expect(waited).toEqual([1_000, 5_000]);
    expect(reported).toEqual([]);
  });

  it("is reported when it stays that way, and doesn't stop the other servers", async () => {
    rules.push(rule("r2", "vip-week", "2"));
    onQuery = (_, ruleId) => {
      if (ruleId === "r1") throw new Error("no answer");
    };
    await send(redemption("one"));
    expect(counted).toEqual(["r2 one anna"]);
    expect(reported).toEqual(["eventsub: handler"]);
  });

  it("isn't blamed for a rule that was just deleted", async () => {
    onQuery = (name) => {
      if (name === "redeem") throw Object.assign(new Error("no reward rule"), { code: "P0002" });
    };
    await send(redemption("one"));
    expect(waited).toEqual([]);
    expect(reported).toEqual([]);
  });
});
