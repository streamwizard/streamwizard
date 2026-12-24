import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import type { DiscordRecapPost } from "@repo/supabase/queries/discord/servers/recap";
import { CHANNEL_GONE, DISCORD_DOWN, fakeChannels, fakeProblems, postStates } from "../posts.fixture";

// Whole evenings: the real hooks and the real job, with a database, a Discord
// and a Twitch in memory and a clock that the test sets.

const MINUTE_MS = 60_000;
const START = "2027-03-01T19:00:00.000Z";

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" } }));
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
const liveQueries = await import("@repo/supabase/queries/stream/live-status");
const clipQueries = await import("@repo/supabase/queries/clips/clips");
const userQueries = await import("@repo/supabase/queries/users/user");
const identityQueries = await import("@repo/supabase/queries/users/identity");
const { resetPostingPauses } = await import("@/modules/discord-servers/posting");
const { recapOnStreamEnd, recapOnStreamStart } = await import("./stream-hooks");
const { sendRecaps } = await import("./send-recaps");

interface Server {
  guildId: string;
  broadcasterId: string;
  isOn: boolean;
  recap_channel_id: string | null;
  recap_text: string | null;
}
interface Stream {
  id: string;
  startedAt: string;
  endedAt: string | null;
  peak: number | null;
}
let servers: Server[] = [];
let streams: Stream[] = [];
let clips: { twitch_clip_id: string; created_at_twitch: string }[] = [];
let recaps: DiscordRecapPost[] = [];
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
const recapOf = (key: { guild_id: string; stream_id: string }) =>
  recaps.find((post) => post.guild_id === key.guild_id && post.stream_id === key.stream_id)!;
function queueInMemory({ guildId, streamId, dueAt }: { guildId: string; streamId: string; dueAt: Date }): void {
  const known = recaps.find((post) => post.guild_id === guildId && post.stream_ids.includes(streamId));
  const now = new Date().toISOString();
  if (known?.state === "waiting") known.due_at = dueAt.toISOString();
  if (known) return;
  const times = { due_at: dueAt.toISOString(), claimed_at: null, first_tried_at: null, next_attempt_at: now, created_at: now, updated_at: now };
  recaps.push({ guild_id: guildId, stream_id: streamId, stream_ids: [streamId], channel_id: null, message_id: null, state: "waiting", attempts: 0, ...times });
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  setSystemTime(new Date(START));
  process.env.DISCORD_BOT_TOKEN = "bot";
  [servers, streams, clips, recaps, deletedClips, isTwitchDown] = [[server()], [], [], [], [], false];
  [discord, problems] = [fakeChannels(), fakeProblems()];
  globalThis.fetch = discord.fetch;
  resetPostingPauses();
  reported.mockClear();

  spyOn(problemQueries, "listProblems").mockImplementation(problems.listProblems);
  spyOn(problemQueries, "reportProblem").mockImplementation(problems.reportProblem);
  spyOn(problemQueries, "clearProblems").mockImplementation(problems.clearProblems);
  spyOn(serverQueries, "listActiveServers").mockImplementation(async () => servers.filter((row) => row.isOn).map(asState));
  spyOn(serverQueries, "getServerState").mockImplementation(async (_, guildId) => asState(servers.find((row) => row.guildId === guildId)!));

  spyOn(recapQueries, "joinWaitingRecap").mockImplementation(async (_, { guildId, streamId, startedAt, holdUntil }) => {
    const waiting = recaps.find((post) => post.guild_id === guildId && post.state === "waiting" && Date.parse(post.due_at) >= startedAt.getTime());
    if (waiting && !waiting.stream_ids.includes(streamId)) {
      waiting.stream_ids = [...waiting.stream_ids, streamId];
      waiting.due_at = holdUntil.toISOString();
    }
    return waiting !== undefined;
  });
  spyOn(recapQueries, "queueRecap").mockImplementation(async (_, recap) => queueInMemory(recap));
  spyOn(recapQueries, "claimRecapPosts").mockImplementation(async () =>
    recaps
      .filter((post) => servers.some((row) => row.guildId === post.guild_id && row.isOn))
      .flatMap((post) => postStates.claim(post, Date.parse(post.due_at) <= Date.now()) ?? []),
  );
  spyOn(recapQueries, "markRecapPosted").mockImplementation(async (_, key, { messageId }) => postStates.posted(recapOf(key), messageId));
  spyOn(recapQueries, "retryRecapLater").mockImplementation(async (_, key, at) => postStates.later(recapOf(key), at));
  spyOn(recapQueries, "failRecap").mockImplementation(async (_, key) => postStates.failed(recapOf(key)));

  spyOn(creditQueries, "selectCreditsStream").mockImplementation(async (_, _broadcasterId, id) => {
    const stream = streams.find((row) => row.id === id);
    return stream ? { stream_id: stream.id, is_live: false, started_at: stream.startedAt } : null;
  });
  spyOn(creditQueries, "selectCreditsEventRows").mockImplementation(async (_, id) => {
    const endedAt = streams.find((row) => row.id === id)?.endedAt;
    return endedAt ? [{ event_type: "stream.offline", event_data: {}, created_at: endedAt, offset_seconds: 0 }] : [];
  });
  spyOn(creditQueries, "selectStreamPeakViewers").mockImplementation(async (_, id) => streams.find((row) => row.id === id)?.peak ?? null);
  spyOn(streamQueries, "getLastViewerSample").mockImplementation(async () => null);
  spyOn(streamQueries, "getLatestStreamForBroadcaster").mockImplementation(async () => null);
  spyOn(liveQueries, "getLiveStream").mockImplementation(async () => {
    const live = streams.find((row) => row.endedAt === null);
    return live ? ({ streamId: live.id, startedAt: new Date(live.startedAt) } as never) : null;
  });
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

async function start(id: string, peak: number | null = null): Promise<void> {
  streams.push({ id, startedAt: new Date().toISOString(), endedAt: null, peak });
  await recapOnStreamStart({ ...channel, streamId: id, startedAt: new Date() }, []);
}
async function end(id: string): Promise<void> {
  const endedAt = new Date();
  streams.find((stream) => stream.id === id)!.endedAt = endedAt.toISOString();
  await recapOnStreamEnd({ ...channel, streamId: id, endedAt }, []);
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
    await end("s1");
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
    await end("s1");
    later(19);
    await start("s2", 1200);
    // Longer than the wait after the first part.
    later(120);
    await pass();
    expect(recapIn()).toEqual([]);
    await end("s2");
    later(10);
    await start("s3", 30);
    later(5);
    await end("s3");
    later(23);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 3h 5m\n**Peak viewers:** 1,200"]);
    expect(recaps).toHaveLength(1);
  });

  it("one time for a stream that came back with the same id", async () => {
    await start("s1", 40);
    const startedAt = new Date();
    later(60);
    await end("s1");
    later(5);
    streams[0]!.endedAt = null;
    await recapOnStreamStart({ ...channel, streamId: "s1", startedAt }, []);
    later(55);
    await pass();
    expect(recapIn()).toEqual([]);
    await end("s1");
    later(23);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 2h\n**Peak viewers:** 40"]);
  });

  it("each on its own for two streams with more time in between", async () => {
    await start("s1", 1);
    later(60);
    await end("s1");
    later(23);
    await pass();
    later(60);
    await start("s2", 2);
    later(30);
    await end("s2");
    later(23);
    await pass();
    expect(recapIn().map((text) => text.split("\n").slice(1))).toEqual([
      ["**Length:** 1h", "**Peak viewers:** 1"],
      ["**Length:** 30m", "**Peak viewers:** 2"],
    ]);
  });

  it("as one when the end of a part comes in after the start of the next", async () => {
    await start("s1");
    later(60);
    const endedAt = new Date();
    streams[0]!.endedAt = endedAt.toISOString();
    later(2);
    await start("s2");
    await recapOnStreamEnd({ ...channel, streamId: "s1", endedAt }, []);
    later(30);
    await pass();
    expect(recapIn()).toEqual([]);
    await end("s2");
    later(23);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 1h 30m"]);
  });

  it("with the real length over midnight and the start of summer time", async () => {
    goTo("2027-03-27T23:30:00+01:00");
    await start("s1");
    goTo("2027-03-28T04:00:00+02:00");
    await end("s1");
    later(23);
    await pass();
    expect(recapIn()).toEqual(["### Recap of Ann's stream\n**Length:** 3h 30m"]);
  });

  it("not for a stream we never knew the id of, nor for one nothing is known about", async () => {
    await recapOnStreamEnd({ ...channel, streamId: null, endedAt: new Date() }, []);
    await recapOnStreamEnd({ ...channel, streamId: "unknown", endedAt: new Date() }, []);
    later(23);
    await pass();
    expect([recapIn(), recaps.map((post) => [post.stream_id, post.state]), problems.list()]).toEqual([[], [["unknown", "failed"]], []]);
  });
});

describe("which servers", () => {
  it("those of this channel, where it is on, also when it was switched off while the recap waited", async () => {
    servers = [server(), server({ guildId: "2", recap_channel_id: "21" }), server({ guildId: "3", recap_channel_id: "31", broadcasterId: "old-channel" })];
    await start("s1", 5);
    await end("s1");
    servers[1]!.isOn = false;
    later(23);
    await pass();
    expect([recapIn().length, recapIn("21"), recapIn("31")]).toEqual([1, [], []]);
  });

  it("the others when one has no channel, which gets a problem until it has one", async () => {
    servers = [server({ recap_channel_id: null }), server({ guildId: "2", recap_channel_id: "21" })];
    await start("s1", 5);
    await end("s1");
    later(23);
    await pass();
    expect([recapIn("21").length, problems.list()]).toEqual([1, ["1 no_channel"]]);
    servers[0]!.recap_channel_id = "11";
    await start("s2", 5);
    await end("s2");
    later(23);
    await pass();
    expect([recapIn().length, problems.list()]).toEqual([1, []]);
  });

  it("the others when writing down the recap of one keeps failing", async () => {
    servers = [server(), server({ guildId: "2", recap_channel_id: "21" })];
    let tries = 0;
    spyOn(recapQueries, "queueRecap").mockImplementation(async (_, recap) => {
      if (recap.guildId === "1") throw new Error(`No answer ${++tries}`);
      queueInMemory(recap);
    });
    await recapOnStreamEnd({ ...channel, streamId: "s1", endedAt: new Date() }, [1, 1]);
    expect([recaps.map((post) => post.guild_id), tries]).toEqual([["2"], 3]);
    expect(reported.mock.calls.map((call) => call[1])).toEqual(["discord-servers.recap-end"]);
  });
});

describe("sending it", () => {
  const oneIsDue = async () => {
    await start("s1", 5);
    await end("s1");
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
    expect([recapIn().length, recaps[0]?.state]).toEqual([1, "sending"]);
    later(1);
    await pass();
    expect([recapIn().length, recaps[0]?.state, discord.requests.length]).toEqual([1, "posted", 2]);
  });

  it("is tried for some minutes when Discord is down, and then says so", async () => {
    await oneIsDue();
    discord.answer("11", DISCORD_DOWN);
    await pass();
    later(1);
    await pass();
    expect([discord.requests.length, problems.list()]).toEqual([2, []]);
    later(3);
    await pass();
    expect([recaps[0]?.state, problems.list()]).toEqual(["failed", ["1 not_sent"]]);
  });

  it("says when the channel is gone", async () => {
    await oneIsDue();
    discord.answer("11", CHANNEL_GONE);
    await pass();
    expect([recaps[0]?.state, problems.list()]).toEqual(["failed", ["1 channel_gone"]]);
  });

  it("goes on without what Twitch would have added", async () => {
    await start("s1", 5);
    addClip("clip-7");
    await end("s1");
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
  await end("s1");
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
