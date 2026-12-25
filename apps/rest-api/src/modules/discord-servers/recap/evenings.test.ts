import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { ANSWER_LOST, BOT_TOKEN, CHANNEL_GONE, DISCORD_DOWN, fakeChannels, fakeProblems, NO_ACCESS } from "../posts.fixture";
import { createFakeRecaps } from "./recaps.fixture";

// Whole evenings: the real hooks and the real job, with a database, a Discord
// and a Twitch in memory and a clock that the test sets.

const MINUTE_MS = 60_000;
const START = "2027-03-01T19:00:00.000Z";

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: BOT_TOKEN, DISCORD_GUILD_ID: "900" } }));
const reported = mock((_error: unknown, _context: string) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));
let isTwitchDown = false;
/** Clips that Twitch no longer has. */
let deletedClips: string[] = [];
const askTwitch = <T>(answer: T): T => {
  if (isTwitchDown) throw new Error("Twitch is down");
  return answer;
};
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    search = {
      lookupUser: async (id: string) => askTwitch({ id, login: "ann_live", display_name: "Ann", broadcaster_type: "affiliate" }),
    };
    clips = {
      getClipsByIds: async (ids: string[]) =>
        askTwitch(ids.filter((id) => !deletedClips.includes(id)).map((id) => ({ id, view_count: Number(id.split("-")[1]) }))),
      getClips: async () => askTwitch({ data: [{ id: "any" }] }),
    };
  },
}));

const recapQueries = await import("@repo/supabase/queries/discord/servers/recap");
const serverQueries = await import("@repo/supabase/queries/discord/servers/servers");
const problemQueries = await import("@repo/supabase/queries/discord/servers/problems");
const creditQueries = await import("@repo/supabase/queries/stream/credits");
const streamQueries = await import("@repo/supabase/queries/stream/analytics");
const clipQueries = await import("@repo/supabase/queries/clips/clips");
const userQueries = await import("@repo/supabase/queries/users/user");
const identityQueries = await import("@repo/supabase/queries/users/identity");
const pace = await import("@/modules/discord-servers/discord-pace");
const { resetPostingPauses } = await import("@/modules/discord-servers/posting");
const { recapOnStreamStart } = await import("./stream-hooks");
const { sendRecaps } = await import("./send-recaps");

interface Server {
  guildId: string;
  broadcasterId: string;
  isOn: boolean;
  recap_channel_id: string | null;
  recap_text: string | null;
}
let servers: Server[] = [];
let clips: { twitch_clip_id: string; created_at_twitch: string }[] = [];
let db = createFakeRecaps();
let discord = fakeChannels();
let problems = fakeProblems();

const server = (values: Partial<Server> = {}): Server => ({
  guildId: "1",
  broadcasterId: "ann",
  isOn: true,
  recap_channel_id: "11",
  recap_text: null,
  ...values,
});
const asState = (of: Server) => ({ server: { guild_id: of.guildId, user_id: "user-ann" }, settings: of, broadcasterId: of.broadcasterId }) as never;
const realFetch = globalThis.fetch;
beforeEach(() => {
  setSystemTime(new Date(START));
  process.env.DISCORD_BOT_TOKEN = BOT_TOKEN;
  [servers, clips, deletedClips, isTwitchDown] = [[server()], [], [], false];
  [db, discord, problems] = [createFakeRecaps(), fakeChannels(), fakeProblems()];
  globalThis.fetch = discord.fetch;
  resetPostingPauses();
  reported.mockClear();

  spyOn(pace, "takeTurn").mockResolvedValue(true);
  spyOn(problemQueries, "listProblems").mockImplementation(problems.listProblems);
  spyOn(problemQueries, "reportProblem").mockImplementation(problems.reportProblem);
  spyOn(problemQueries, "clearProblems").mockImplementation(problems.clearProblems);
  spyOn(serverQueries, "listActiveServers").mockImplementation(async () => servers.filter((row) => row.isOn).map(asState));
  spyOn(serverQueries, "getServerState").mockImplementation(async (_, guildId) => asState(servers.find((row) => row.guildId === guildId)!));

  db.activeServers = () => servers.filter((row) => row.isOn && row.broadcasterId === "ann").map((row) => row.guildId);
  db.install();

  spyOn(creditQueries, "selectCreditsStream").mockImplementation(async (_, _broadcasterId, id) => {
    const stream = db.streams.find((row) => row.id === id);
    return stream ? { stream_id: stream.id, is_live: false, started_at: stream.startedAt } : null;
  });
  spyOn(creditQueries, "selectCreditsEventRows").mockImplementation(async (_, id) => {
    const endedAt = db.streams.find((row) => row.id === id)?.endedAt;
    return endedAt ? [{ event_type: "stream.offline", event_data: {}, created_at: endedAt, offset_seconds: 0 }] : [];
  });
  spyOn(creditQueries, "selectStreamPeakViewers").mockImplementation(async (_, id) => db.streams.find((row) => row.id === id)?.peak ?? null);
  spyOn(streamQueries, "getLastViewerSample").mockImplementation(async () => null);
  spyOn(streamQueries, "getLatestStreamForBroadcaster").mockImplementation(async () => null);
  spyOn(clipQueries, "getRecentClipsByBroadcaster").mockImplementation((async () => ({ data: clips, error: null })) as never);
  spyOn(userQueries, "getTwitchLinkByUserId").mockImplementation(async () => ({ twitch_user_id: "ann", twitch_scopes: null }));
  spyOn(userQueries, "getTwitchUserIdByUserId").mockImplementation(async () => "ann");
  spyOn(identityQueries, "getUserIdentity").mockImplementation(
    (async () => ({ userId: "user-ann", twitch: { username: "Ann", broadcasterType: "affiliate" } })) as never,
  );
});
afterEach(() => {
  mock.restore();
  setSystemTime();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const channel = { broadcasterId: "ann", userId: "user-ann" };
const goTo = (iso: string) => setSystemTime(new Date(iso));
const later = (minutes: number) => setSystemTime(new Date(Date.now() + minutes * MINUTE_MS));
const pass = () => sendRecaps(new AbortController().signal);

/** The stream is on at Twitch, and our live row says so. */
function isOn(id: string, peak: number | null = null): void {
  db.streams.push({ id, startedAt: new Date().toISOString(), endedAt: null, peak });
  db.live = { streamId: id, isLive: true, endedAt: null };
}
async function start(id: string, peak: number | null = null): Promise<void> {
  isOn(id, peak);
  await recapOnStreamStart({ ...channel, streamId: id });
}
/** The stream is over. `isHeard`: stream.offline came in, so the live row has it. */
function end(id: string, isHeard = true): void {
  const endedAt = new Date().toISOString();
  db.streams.find((stream) => stream.id === id)!.endedAt = endedAt;
  if (isHeard && db.live?.streamId === id) db.live = { streamId: id, isLive: false, endedAt };
}
/** A pass every minute, as the job does it. */
async function passes(minutes: number): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    later(1);
    await pass();
  }
}
/** Saved with other views than Twitch counts by now, which is the number in the id. */
const addClip = (id: string) =>
  clips.push({ twitch_clip_id: id, title: `Title of ${id}`, creator_name: "Bob", view_count: 1000, created_at_twitch: new Date().toISOString() } as never);

/** The texts of a recap, in the order they are shown. */
const textsOf = (part: unknown): string[] => {
  if (Array.isArray(part)) return part.flatMap(textsOf);
  if (typeof part !== "object" || part === null) return [];
  return Object.entries(part).flatMap(([key, value]) => (key === "content" ? [String(value)] : textsOf(value)));
};
const recapIn = (channelId = "11") => discord.messages.filter((message) => message.channelId === channelId).map(({ body }) => textsOf(body).join("\n"));

describe("when it goes out", () => {
  it("once the stream can't start again any more, and one time", async () => {
    await start("s1", 40);
    later(90);
    end("s1");
    later(20);
    await pass();
    expect(recapIn()).toEqual([]);
    later(3);
    await pass();
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 1h 30m\n**Peak viewers:** 40"]);
  });

  it("one time for a stream that dropped and came back, about all its parts and not the time between them", async () => {
    await start("s1", 900);
    later(60);
    end("s1");
    later(19);
    await start("s2", 1200);
    // Longer than the wait after the first part.
    later(120);
    await pass();
    expect(recapIn()).toEqual([]);
    end("s2");
    later(10);
    await start("s3", 30);
    later(5);
    end("s3");
    later(23);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 3h 5m\n**Peak viewers:** 1,200"]);
    expect(db.recaps).toHaveLength(1);
  });

  it("one time for a stream that came back with the same id", async () => {
    await start("s1", 40);
    later(60);
    end("s1");
    await passes(5);
    db.streams[0]!.endedAt = null;
    db.live = { streamId: "s1", isLive: true, endedAt: null };
    await recapOnStreamStart({ ...channel, streamId: "s1" });
    await passes(55);
    expect(recapIn()).toEqual([]);
    end("s1");
    later(23);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 2h\n**Peak viewers:** 40"]);
  });

  it("each on its own for two streams with more time in between", async () => {
    await start("s1", 1);
    later(60);
    end("s1");
    later(23);
    await pass();
    later(60);
    await start("s2", 2);
    later(30);
    end("s2");
    later(23);
    await pass();
    expect(recapIn().map((text) => text.split("\n").slice(1))).toEqual([
      ["**Length:** 1h", "**Peak viewers:** 1"],
      ["**Length:** 30m", "**Peak viewers:** 2"],
    ]);
  });

  it("as one when we never hear of the end of a part, and find the next one on", async () => {
    await start("s1");
    await passes(60);
    end("s1", false);
    await passes(2);
    await start("s2");
    await passes(30);
    expect(recapIn()).toEqual([]);
    end("s2");
    await passes(23);
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 1h 30m"]);
    expect(db.recaps).toHaveLength(1);
  });

  for (const [what, work] of [
    ["at the same moment", (id: string) => [recapOnStreamStart({ ...channel, streamId: id }), pass()]],
    ["with the start last", (id: string) => [pass().then(() => recapOnStreamStart({ ...channel, streamId: id }))]],
    ["with the start lost", () => [pass()]],
  ] as const) {
    it(`as one when a part is so short that its start and end are handled together, ${what}`, async () => {
      await start("s1", 40);
      await passes(60);
      end("s1");
      await passes(5);
      isOn("s2", 3);
      end("s2");
      db.live = { streamId: "s2", isLive: false, endedAt: new Date().toISOString() };
      await Promise.all(work("s2"));
      later(3);
      await start("s3", 50);
      await passes(60);
      end("s3");
      await passes(23);
      expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 2h\n**Peak viewers:** 50"]);
      expect(db.recaps).toHaveLength(1);
      await passes(50 * 60);
      expect(recapIn()).toHaveLength(1);
    });
  }

  it("also when nothing could be written down at the start, and rest-api was away at the end", async () => {
    spyOn(recapQueries, "saveRecapPart").mockRejectedValue(new Error("database down"));
    await start("s1", 40);
    expect(reported.mock.calls.map((call) => call[1])).toEqual(["discord-servers.recap-start"]);
    await passes(10);
    later(50);
    end("s1");
    later(40);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 1h\n**Peak viewers:** 40"]);
  });

  it("with the real length over midnight and the start of summer time", async () => {
    goTo("2027-03-27T23:30:00+01:00");
    await start("s1");
    goTo("2027-03-28T04:00:00+02:00");
    end("s1");
    later(23);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 3h 30m"]);
  });

  it("not for a stream nothing is known about", async () => {
    await recapOnStreamStart({ ...channel, streamId: "unknown" });
    await passes(30);
    expect([recapIn(), db.recaps, problems.list()]).toEqual([[], [], []]);
  });
});

describe("which servers", () => {
  it("those of this channel, where it is on, also when it was switched off while the recap waited", async () => {
    servers = [server(), server({ guildId: "2", recap_channel_id: "21" }), server({ guildId: "3", recap_channel_id: "31", broadcasterId: "old-channel" })];
    await start("s1", 5);
    end("s1");
    servers[1]!.isOn = false;
    later(23);
    await pass();
    expect([recapIn().length, recapIn("21"), recapIn("31")]).toEqual([1, [], []]);
  });

  it("the others when one has no channel, which gets a problem until it has one", async () => {
    servers = [server({ recap_channel_id: null }), server({ guildId: "2", recap_channel_id: "21" })];
    await start("s1", 5);
    end("s1");
    later(23);
    await pass();
    expect([recapIn("21").length, problems.list()]).toEqual([1, ["1 no_channel"]]);
    servers[0]!.recap_channel_id = "11";
    await start("s2", 5);
    end("s2");
    later(23);
    await pass();
    expect([recapIn().length, problems.list()]).toEqual([1, []]);
  });

  it("the others when writing down the recap of one fails", async () => {
    servers = [server(), server({ guildId: "2", recap_channel_id: "21" })];
    spyOn(recapQueries, "saveRecapPart").mockRejectedValueOnce(new Error("No answer"));
    await start("s1", 5);
    expect(db.recaps.map((post) => post.guild_id)).toEqual(["2"]);
    // The next pass still finds the stream, and writes it down for the first.
    await passes(5);
    end("s1");
    await passes(23);
    expect([recapIn().length, recapIn("21").length]).toEqual([1, 1]);
  });
});

describe("sending it", () => {
  const oneIsDue = async () => {
    await start("s1", 5);
    end("s1");
    later(23);
  };

  it("is done by one of two processes", async () => {
    await oneIsDue();
    await Promise.all([pass(), pass()]);
    expect(discord.requests).toEqual(["11"]);
  });

  it("happens again after the process stopped halfway, and is in the channel once", async () => {
    await oneIsDue();
    spyOn(recapQueries, "markRecapPosted").mockImplementationOnce(() => Promise.reject(new Error("Stopped here")));
    await pass();
    expect([recapIn().length, db.recaps[0]?.state]).toEqual([1, "sending"]);
    later(1);
    await pass();
    expect([recapIn().length, db.recaps[0]?.state, discord.requests.length]).toEqual([1, "posted", 2]);
  });

  for (const [what, answer] of [["it doesn't get through", DISCORD_DOWN], ["only the answer gets lost", ANSWER_LOST]] as const) {
    it(`waits for Discord for hours, and is in the channel once (${what})`, async () => {
      await oneIsDue();
      discord.answer("11", answer);
      await pass();
      discord.answer("11", DISCORD_DOWN);
      await passes(6 * 60);
      expect([db.recaps[0]?.state, problems.list()]).toEqual(["sending", []]);
      discord.answer("11", null);
      await passes(10);
      expect([recapIn().length, db.recaps[0]?.state]).toEqual([1, "posted"]);
    });
  }

  for (const [what, hours, canReadHistory] of [
    ["Discord stays away half a day", 13, true],
    ["the channel doesn't show whether it is there", 1, false],
  ] as const) {
    it(`is given up when ${what}, and the dashboard says so`, async () => {
      await oneIsDue();
      discord.answer("11", DISCORD_DOWN);
      await passes(hours * 60);
      expect(problems.list()).toEqual([]);
      discord.answer("11", null);
      discord.rules.canReadHistory = canReadHistory;
      await passes(10);
      expect([recapIn(), db.recaps[0]?.state, problems.list()]).toEqual([[], "failed", ["1 not_sent"]]);
    });
  }

  for (const [answer, code] of [[CHANNEL_GONE, "channel_gone"], [NO_ACCESS, "missing_permission"]] as const) {
    it(`says why the bot can't use the channel, and goes out once another one is picked (${code})`, async () => {
      await oneIsDue();
      discord.answer("11", answer);
      await passes(40);
      expect([problems.list(), discord.requests.length]).toEqual([[`1 ${code}`], 3]);
      servers[0]!.recap_channel_id = "12";
      await passes(15);
      expect([recapIn("12").length, problems.list()]).toEqual([1, []]);
    });
  }

  it("isn't posted in another channel when it is in the first one after all", async () => {
    await oneIsDue();
    discord.answer("11", ANSWER_LOST);
    await pass();
    discord.answer("11", null);
    servers[0]!.recap_channel_id = "12";
    await passes(5);
    expect([recapIn().length, recapIn("12").length, db.recaps[0]?.state]).toEqual([1, 0, "posted"]);
  });

  it("goes on without what Twitch would have added", async () => {
    await start("s1", 5);
    addClip("clip-7");
    end("s1");
    isTwitchDown = true;
    later(23);
    await pass();
    expect(recapIn()[0]).toContain("[Title of clip-7]");
  });
});

it("shows the streamer's own text and the 5 most watched clips of the stream that are still there", async () => {
  servers = [server({ recap_text: "That was {streamer} at {url}" })];
  addClip("clip-9000");
  later(1);
  await start("s1");
  for (const views of [3, 80, 12, 500, 7, 41]) addClip(`clip-${views}`);
  deletedClips = ["clip-500"];
  later(60);
  end("s1");
  later(23);
  addClip("clip-9001");
  await pass();
  expect(recapIn()).toEqual([
    [
      "That was Ann at https://www.twitch.tv/ann_live",
      "### Recap of Ann's stream",
      "**Length:** 1h",
      ...[80, 41, 12, 7, 3].map((views, i) => `${i + 1}. [Title of clip-${views}](https://clips.twitch.tv/clip-${views}), by Bob, ${views} views`),
    ].join("\n"),
  ]);
});
