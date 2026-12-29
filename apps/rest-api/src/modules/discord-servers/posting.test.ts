import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import type { DiscordMessageBody } from "@repo/discord-api";
import type { ClaimedPost } from "./posting";
import { ANSWER_LOST, BOT_TOKEN, CHANNEL_GONE, DISCORD_DOWN, fakeChannels, NO_ACCESS } from "./posts.fixture";

// Sending one claimed post, for alerts, clips and recaps.

const reported = mock((_error: unknown, _context: string) => {});
mock.module("@/env", () => ({ env: { DISCORD_GUILD_ID: "900", DISCORD_BOT_TOKEN: BOT_TOKEN } }));
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
const problemQueries = await import("@repo/supabase/queries/discord/servers/problems");
const pace = await import("./discord-pace");
const { isWaitingForDiscord, pauseOf, resetPostingPauses, sendClaimedPost } = await import("./posting");

const NOW = Date.parse("2027-03-01T12:00:00.000Z");
const minute = (at: number) => new Date(NOW + at * 60_000);
const MESSAGE: DiscordMessageBody = { content: "Look\nAt this", allowed_mentions: { parse: [] } };
const POST: ClaimedPost = {
  ...{ guildId: "1", feature: "clips", channelId: "c1", subjectId: "rule", rowId: ["rule", "clip"], says: "At this", urgency: "rest" },
  ...{ attempts: 1, firstTriedAt: minute(0).toISOString(), dueAt: minute(0).toISOString(), until: minute(600) },
};
/** The same post, tried again after a try without an answer. */
const AGAIN: ClaimedPost = { ...POST, attempts: 2 };

const realFetch = globalThis.fetch;
let discord: ReturnType<typeof fakeChannels>;
let row: string[];
let open: { feature: string; subject_id: string; code: string }[];
let written: string[];

beforeEach(() => {
  setSystemTime(minute(0));
  process.env.DISCORD_BOT_TOKEN = BOT_TOKEN;
  resetPostingPauses();
  reported.mockClear();
  [discord, row, open, written] = [fakeChannels(), [], [], []];
  globalThis.fetch = discord.fetch;
  spyOn(pace, "takeTurn").mockResolvedValue(true);
  spyOn(problemQueries, "listProblems").mockImplementation(async () => open as never);
  spyOn(problemQueries, "reportProblem").mockImplementation(async (_, { guildId, feature, subjectId, code }) => {
    written.push(`${guildId} ${feature} ${subjectId} ${code}`);
  });
  spyOn(problemQueries, "clearProblems").mockImplementation(async (_, { guildId, feature, subjectId, code }) => {
    written.push(`cleared ${guildId} ${feature} ${subjectId} ${code}`);
  });
});
afterEach(() => {
  mock.restore();
  setSystemTime();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const inSeconds = (at: Date) => (at.getTime() - Date.now()) / 1000;
const send = (post: ClaimedPost = POST, message = MESSAGE) =>
  sendClaimedPost(post, message, {
    sent: async (id) => row.push(`sent ${id}`),
    retryAt: async (at) => row.push(`again in ${inSeconds(at)}s`),
    notThere: async (at) => row.push(`starts over in ${inSeconds(at)}s`),
    failed: async () => row.push("failed"),
  });

describe("a post", () => {
  it("has the same nonce every time it is tried, and another one than any other post", async () => {
    await send();
    await send();
    await send({ ...POST, rowId: ["rule", "other"] });
    await send({ ...POST, feature: "alerts" });
    expect(new Set(discord.messages.map((message) => message.nonce)).size).toBe(3);
    expect(row).toEqual(["sent 700", "sent 700", "sent 701", "sent 702"]);
  });

  it("clears what kept its own posts out, and nothing else", async () => {
    const problem = (values: Partial<(typeof open)[number]>) => ({ feature: "clips", subject_id: "rule", code: "not_sent", ...values });
    open = [problem({}), problem({ code: "folder_gone" }), problem({ subject_id: "other" }), problem({ feature: "alerts" })];
    expect(await send()).toBe("sent");
    expect(written).toEqual(["cleared 1 clips rule not_sent"]);
  });

  it("goes to the servers that follow the channel when that is on", async () => {
    await send();
    expect(discord.published).toEqual([]);
    await send({ ...POST, rowId: ["rule", "other"], sendToFollowers: true });
    expect(discord.published).toEqual(["701"]);
  });

  it("is sent all the same when Discord publishes nothing more this hour", async () => {
    discord.rules.hourIsFull = true;
    expect(await send({ ...POST, sendToFollowers: true })).toBe("sent");
    expect([row, discord.messages.length, discord.published, written]).toEqual([["sent 700"], 1, [], []]);
    expect(reported).not.toHaveBeenCalled();
  });

  it("whose answer got lost is still published once it is found", async () => {
    discord.answer("c1", ANSWER_LOST);
    expect(await send({ ...POST, sendToFollowers: true })).toBe("later");
    discord.answer("c1", null);
    setSystemTime(minute(10));
    expect(await send({ ...AGAIN, sendToFollowers: true })).toBe("sent");
    expect([discord.messages.length, discord.published]).toEqual([1, ["700"]]);
  });

  it("never goes to StreamWizard's own server", async () => {
    await expect(send({ ...POST, guildId: "900" })).rejects.toThrow("StreamWizard's own");
    expect(discord.requests).toEqual([]);
  });

  it("is left for later when it gets no turn to go out", async () => {
    spyOn(pace, "takeTurn").mockResolvedValue(false);
    expect([await send(), await send(AGAIN)]).toEqual(["later", "later"]);
    expect([row, discord.requests]).toEqual([["starts over in 15s", "again in 15s"], []]);
  });
});

describe("no usable answer", () => {
  const cases = [
    ["Discord is down", () => new Response("", { status: 502 }), "again in 15s"],
    ["our token isn't accepted", () => Response.json({ code: 0 }, { status: 401 }), "again in 15s"],
    ["a rate limit", () => Response.json({ retry_after: 40.5 }, { status: 429 }), "again in 40.5s"],
    ["a very short rate limit", () => Response.json({ retry_after: 0 }, { status: 429 }), "again in 1s"],
  ] as const;
  for (const [what, response, expected] of cases) {
    it(`is tried again later, without a problem on the dashboard: ${what}`, async () => {
      globalThis.fetch = (async () => response()) as unknown as typeof fetch;
      expect(await send()).toBe("later");
      expect(row).toEqual([expected]);
      expect(written).toEqual([]);
      expect([pauseOf(POST), isWaitingForDiscord(POST)]).toEqual([null, true]);
    });
  }

  it("is asked for less and less often", async () => {
    discord.answer("c1", DISCORD_DOWN);
    for (const at of [0.5, 6, 60]) {
      setSystemTime(minute(at));
      await send(AGAIN);
    }
    expect(row).toEqual(["again in 15s", "again in 120s", "again in 300s"]);
  });

  for (const [when, at] of [["right after", 1], ["when Discord no longer knows the nonce", 30]] as const) {
    it(`is posted once when the message did get through, ${when}`, async () => {
      discord.answer("c1", ANSWER_LOST);
      await send();
      discord.answer("c1", null);
      setSystemTime(minute(at));
      expect(await send(AGAIN)).toBe("sent");
      expect([row.at(-1), discord.messages.length, isWaitingForDiscord(POST)]).toEqual(["sent 700", 1, false]);
    });

    it(`is posted once when it didn't, ${when}`, async () => {
      discord.answer("c1", DISCORD_DOWN);
      await send();
      discord.answer("c1", null);
      setSystemTime(minute(at));
      expect(await send(AGAIN)).toBe("sent");
      expect(discord.messages).toHaveLength(1);
    });
  }

  it("isn't posted again when the channel doesn't show whether it is there, and that is on the dashboard", async () => {
    discord.rules.canReadHistory = false;
    setSystemTime(minute(30));
    expect(await send({ ...AGAIN, dueAt: minute(29).toISOString() })).toBe("failed");
    expect([row, discord.messages, written]).toEqual([["failed"], [], ["1 clips rule not_sent"]]);
  });
});

describe("a post whose time is over", () => {
  it("isn't sent, and is a problem unless it was left alone for long", async () => {
    setSystemTime(minute(700));
    expect(await send({ ...POST, dueAt: minute(698).toISOString() })).toBe("failed");
    expect(await send({ ...POST, guildId: "2" })).toBe("failed");
    expect([row, discord.requests, written]).toEqual([["failed", "failed"], [], ["1 clips rule not_sent"]]);
  });

  it("is still found when it was in Discord all along", async () => {
    discord.answer("c1", ANSWER_LOST);
    await send();
    setSystemTime(minute(700));
    expect(await send(AGAIN)).toBe("later");
    discord.answer("c1", null);
    expect(await send(AGAIN)).toBe("sent");
    expect(row).toEqual(["again in 15s", "again in 300s", "sent 700"]);
  });

  it("is no longer looked for after another day", async () => {
    discord.answer("c1", DISCORD_DOWN);
    setSystemTime(minute(600 + 24 * 60));
    expect(await send(AGAIN)).toBe("failed");
    expect([discord.requests, written]).toEqual([[], []]);
  });
});

describe("a refusal", () => {
  for (const [answer, problem] of [
    [{ status: 403, code: 50013 }, "missing_permission"],
    [NO_ACCESS, "missing_permission"],
    [CHANNEL_GONE, "channel_gone"],
  ] as const) {
    it(`says why, leaves only that channel alone for 15 minutes, and keeps the post for after that (${answer.code})`, async () => {
      discord.answer("c1", answer);
      expect(await send()).toBe("later");
      expect(written).toEqual([`1 clips rule ${problem}`]);
      expect([pauseOf(POST)?.problem, pauseOf({ ...POST, channelId: "c2" })]).toEqual([problem, null]);

      discord.answer("c1", null);
      setSystemTime(minute(14));
      expect(await send({ ...POST, rowId: ["rule", "next"] })).toBe("later");
      expect(discord.requests).toHaveLength(1);
      setSystemTime(minute(15));
      expect(await send()).toBe("sent");
      expect(row).toEqual(["starts over in 900s", "starts over in 60s", "sent 700"]);
      expect(reported).not.toHaveBeenCalled();
    });
  }

  it("of a second try says nothing about the first, unless the channel is gone with everything in it", async () => {
    discord.answer("c1", NO_ACCESS);
    await send(AGAIN);
    discord.answer("c2", CHANNEL_GONE);
    await send({ ...AGAIN, channelId: "c2" });
    expect(row).toEqual(["again in 900s", "starts over in 900s"]);
  });

  it("replaces the reason before it, so the dashboard shows what is wrong now", async () => {
    const about = (code: string) => ({ feature: "clips", subject_id: "rule", code });
    open = [about("missing_permission"), about("not_sent"), about("folder_gone")];
    discord.answer("c1", CHANNEL_GONE);
    await send();
    expect(written).toEqual(["1 clips rule channel_gone", "cleared 1 clips rule missing_permission", "cleared 1 clips rule not_sent"]);
  });

  it("stays on the dashboard, and is the only thing there, when that post is given up", async () => {
    open = [{ feature: "clips", subject_id: "rule", code: "missing_permission" }];
    setSystemTime(minute(600));
    expect(await send({ ...POST, dueAt: minute(600).toISOString() })).toBe("failed");
    expect(written).toEqual([]);
  });

  it("of the message itself is reported to us, and doesn't stop the next post", async () => {
    discord.answer("c1", { status: 400, code: 50035 });
    expect(await send()).toBe("failed");
    expect(written).toEqual(["1 clips rule message_refused"]);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(pauseOf(POST)).toBeNull();
  });
});

it("passes on a fault of the database, so the row stays claimed for the next try", async () => {
  const failing = sendClaimedPost(POST, MESSAGE, {
    sent: async () => {
      throw new Error("database down");
    },
    retryAt: async () => {},
    notThere: async () => {},
    failed: async () => {},
  });
  await expect(failing).rejects.toThrow("database down");
  expect(written).toEqual([]);
});
