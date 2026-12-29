import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import type { ActiveClipRule, ClipToPost, DiscordClipPost, DiscordClipRule } from "@repo/supabase/queries/discord/servers/clips";
import { ANSWER_LOST, BOT_TOKEN, CHANNEL_GONE, DISCORD_DOWN, fakeChannels, fakeProblems, NO_ACCESS, postStates } from "../posts.fixture";

// The real passes, with a database, a Discord and a Twitch in memory.

const NOW = Date.parse("2027-03-01T20:00:00.000Z");
const MINUTE_MS = 60_000;
const DAY = 24 * 60;

mock.module("@/env", () => ({ env: { DISCORD_BOT_TOKEN: BOT_TOKEN, DISCORD_GUILD_ID: "900" } }));
const reported = mock((_error: unknown, _context: string) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

/** What Twitch has: the views of every clip that is still there. */
let atTwitch = new Map<string, { views: number; channel: string }>();
let isTwitchDown = false;
const twitchClip = (id: string) => {
  const clip = atTwitch.get(id);
  return clip ? [{ id, broadcaster_id: clip.channel, view_count: clip.views, game_id: "" }] : [];
};
const askTwitch = <T>(answer: T): T => {
  if (isTwitchDown) throw new Error("Twitch is down");
  return answer;
};
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    clips = {
      getClipsByIds: async (ids: string[]) => askTwitch(ids.flatMap(twitchClip)),
      getClips: async () => askTwitch({ data: [...atTwitch.keys()].slice(0, 1).flatMap(twitchClip) }),
    };
    search = { lookupGames: async () => [] };
  },
}));

const clipQueries = await import("@repo/supabase/queries/discord/servers/clips");
const storedClips = await import("@repo/supabase/queries/clips/clips");
const problemQueries = await import("@repo/supabase/queries/discord/servers/problems");
const userQueries = await import("@repo/supabase/queries/users/user");
const channelOwner = await import("@repo/supabase/queries/users/broadcaster-user");
const pace = await import("@/modules/discord-servers/discord-pace");
const { resetPostingPauses } = await import("@/modules/discord-servers/posting");
const { postClips, refreshWaitingClips } = await import("./post-clips");

interface StoredClip {
  id: string;
  madeAt: number;
  filedAt: number | null;
  views: number;
}
let clips: StoredClip[] = [];
let rules: DiscordClipRule[] = [];
let posts: DiscordClipPost[] = [];
let isSyncOn = true;
let discord = fakeChannels();
let problems = fakeProblems();
let saved: { userId: string; ids: string[] }[] = [];

const ago = (minutes: number) => Date.now() - minutes * MINUTE_MS;
const rule = (values: Partial<DiscordClipRule> = {}): DiscordClipRule => ({
  id: "rule",
  guild_id: "1",
  channel_id: "11",
  enabled: true,
  scope: "all",
  folder_id: null,
  min_views: 0,
  send_to_followers: false,
  text: "",
  post_from: new Date(ago(30 * DAY)).toISOString(),
  created_at: new Date(ago(30 * DAY)).toISOString(),
  updated_at: new Date(ago(30 * DAY)).toISOString(),
  ...values,
});
function addClip(id: string, minutesAgo: number, { views = 0, filed = false, isAtTwitch = true } = {}): void {
  clips.push({ id, madeAt: ago(minutesAgo), filedAt: filed ? Date.now() : null, views });
  if (isAtTwitch) atTwitch.set(id, { views, channel: "ann" });
}

const toPost = ({ id, madeAt, views }: StoredClip): ClipToPost => ({
  twitch_clip_id: id,
  title: `Title of ${id}`,
  url: `https://clips.twitch.tv/${id}`,
  creator_name: "Bob",
  broadcaster_name: "Ann",
  game_name: null,
  thumbnail_url: null,
  duration: 20,
  view_count: views,
  created_at_twitch: new Date(madeAt).toISOString(),
});
const postOf = (key: { rule_id: string; twitch_clip_id: string }) =>
  posts.find((post) => post.rule_id === key.rule_id && post.twitch_clip_id === key.twitch_clip_id);
/** The clips a rule has no post for: from its start and at most a week back, oldest first. */
function unposted({ rule: of }: ActiveClipRule): StoredClip[] {
  const since = Math.max(Date.parse(of.post_from), ago(7 * DAY));
  const at = (clip: StoredClip) => (of.scope === "folder" ? (of.folder_id && clip.filedAt) || 0 : clip.madeAt);
  return clips
    .filter((clip) => at(clip) >= since && !postOf({ rule_id: of.id, twitch_clip_id: clip.id }))
    .sort((a, b) => at(a) - at(b));
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  setSystemTime(new Date(NOW));
  process.env.DISCORD_BOT_TOKEN = BOT_TOKEN;
  [clips, posts, saved, isSyncOn, isTwitchDown] = [[], [], [], true, false];
  [atTwitch, discord, problems] = [new Map(), fakeChannels(), fakeProblems()];
  rules = [rule()];
  globalThis.fetch = discord.fetch;
  resetPostingPauses();
  reported.mockClear();

  spyOn(pace, "takeTurn").mockResolvedValue(true);
  spyOn(problemQueries, "listProblems").mockImplementation(problems.listProblems);
  spyOn(problemQueries, "reportProblem").mockImplementation(problems.reportProblem);
  spyOn(problemQueries, "clearProblems").mockImplementation(problems.clearProblems);
  spyOn(userQueries, "getUserPreferencesByUserId").mockImplementation(async () => ({ sync_clips_on_end: isSyncOn }) as never);
  spyOn(userQueries, "getTwitchUserIdByUserId").mockImplementation(async () => "ann");
  spyOn(clipQueries, "listActiveClipRules").mockImplementation(async () =>
    rules.filter((row) => row.enabled).map((row) => ({ rule: { ...row }, userId: "user-ann" })),
  );
  spyOn(clipQueries, "getClipRule").mockImplementation(async (_, _guildId, id) => rules.find((row) => row.id === id) ?? null);
  spyOn(clipQueries, "getClipToPost").mockImplementation(async (_, id) => clips.filter((clip) => clip.id === id).map(toPost)[0] ?? null);
  spyOn(clipQueries, "listClipsToPost").mockImplementation(async (_, active, limit) =>
    unposted(active).filter((clip) => clip.views >= active.rule.min_views).slice(0, limit).map(toPost),
  );
  spyOn(clipQueries, "listClipsShortOfViews").mockImplementation(async (_, active) =>
    unposted(active).filter((clip) => clip.views < active.rule.min_views).map((clip) => clip.id),
  );
  spyOn(clipQueries, "openClipPost").mockImplementation(async (_, of, twitch_clip_id) => {
    const now = new Date().toISOString();
    const times = { claimed_at: now, first_tried_at: now, next_attempt_at: now, created_at: now, updated_at: now };
    const post = { rule_id: of.id, twitch_clip_id, guild_id: of.guild_id, channel_id: of.channel_id, message_id: null, state: "sending", attempts: 1, ...times };
    if (postOf(post)) return null;
    posts.push(post);
    return { ...post };
  });
  spyOn(clipQueries, "claimClipPosts").mockImplementation(async () => posts.flatMap((post) => postStates.claim(post, false) ?? []));
  spyOn(clipQueries, "markClipPosted").mockImplementation(async (_, key, messageId) => postStates.posted(postOf(key)!, messageId));
  spyOn(clipQueries, "retryClipPostLater").mockImplementation(async (_, key, at) => postStates.later(postOf(key)!, at));
  spyOn(clipQueries, "takeBackClipPost").mockImplementation(async (_, key) => {
    posts = posts.filter((post) => post !== postOf(key) || post.state !== "sending" || post.attempts !== key.attempts);
  });
  spyOn(clipQueries, "failClipPost").mockImplementation(async (_, key) => postStates.failed(postOf(key)!));
  spyOn(channelOwner, "resolveBroadcasterUserId").mockImplementation(async (_, id) => (id === "stranger" ? null : `user-${id}`));
  spyOn(storedClips, "upsertClips").mockImplementation((async (_: unknown, rows: { twitch_clip_id: string; view_count: number; user_id: string }[]) => {
    saved.push({ userId: rows[0]!.user_id, ids: rows.map((row) => row.twitch_clip_id) });
    for (const row of rows) Object.assign(clips.find((clip) => clip.id === row.twitch_clip_id) ?? {}, { views: row.view_count });
  }) as never);
});
afterEach(() => {
  mock.restore();
  setSystemTime();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const { signal } = new AbortController();
const pass = () => postClips(signal);
const later = (minutes: number) => setSystemTime(new Date(Date.now() + minutes * MINUTE_MS));
/** The clips in a channel, in the order they came in. */
const inChannel = (channelId = "11") =>
  discord.messages.filter((message) => message.channelId === channelId).map(({ body }) => body.content?.split("/").at(-1));

describe("new clips", () => {
  it("go out oldest first, as a plain message with the bare link", async () => {
    addClip("second", 30);
    addClip("first", 40);
    rules = [rule({ text: "New one by {creator}:" })];
    await pass();
    expect(inChannel()).toEqual(["first", "second"]);
    expect(discord.messages[0]?.body).toEqual({
      content: "New one by Bob:\n**Title of first**\nClipped by Bob\nhttps://clips.twitch.tv/first",
      allowed_mentions: { parse: [] },
    });
    await pass();
    expect(inChannel()).toHaveLength(2);
  });

  it("stay out when they are from before the rule, or older than a week", async () => {
    addClip("last-year", 8 * DAY);
    addClip("yesterday", DAY);
    addClip("now", 1);
    rules = [rule({ post_from: new Date(ago(8 * DAY)).toISOString() })];
    await pass();
    expect(inChannel()).toEqual(["yesterday", "now"]);
    rules = [rule({ id: "new-rule", channel_id: "12", post_from: new Date(ago(60)).toISOString() })];
    await pass();
    expect(inChannel("12")).toEqual(["now"]);
  });

  it("go out 5 at a time when 200 come in at once, each of them once, with two processes running", async () => {
    for (let i = 0; i < 200; i++) addClip(`clip-${String(i).padStart(3, "0")}`, 300 - i);
    await pass();
    expect(inChannel()).toHaveLength(5);
    for (let i = 0; i < 40; i++) {
      later(1);
      await Promise.all([pass(), pass()]);
    }
    const ids = clips.map((clip) => clip.id);
    expect(inChannel()).toEqual(ids);
    expect(discord.requests).toHaveLength(200);
  });

  it("stay in order when two processes start on them at the same moment and Discord is slow", async () => {
    addClip("first", 10);
    addClip("second", 9);
    const answers = [Bun.sleep(20), Promise.resolve()];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      await answers.shift();
      return discord.fetch(url, init);
    }) as typeof fetch;
    await Promise.all([pass(), pass()]);
    expect(inChannel()).toEqual(["first", "second"]);
  });

  it("only go to the servers of the rules that are on", async () => {
    addClip("one", 5);
    rules = [rule(), rule({ id: "off", channel_id: "12", enabled: false }), rule({ id: "other", guild_id: "2", channel_id: "21" })];
    await pass();
    expect([inChannel(), inChannel("12"), inChannel("21")]).toEqual([["one"], [], ["one"]]);
  });
});

describe("a rule for a folder", () => {
  it("posts what is put in it, also an old clip, and nothing twice after it was for all clips", async () => {
    addClip("posted", 30);
    await pass();
    // What the dashboard does when the streamer picks a folder.
    rules = [rule({ scope: "folder", folder_id: "folder", post_from: new Date().toISOString() })];
    later(1);
    addClip("not-filed", 0);
    addClip("from-last-month", 30 * DAY, { filed: true });
    clips.find((clip) => clip.id === "posted")!.filedAt = Date.now();
    await pass();
    expect(inChannel()).toEqual(["posted", "from-last-month"]);
  });

  it("says so when the folder is deleted, until another one is picked", async () => {
    rules = [rule({ scope: "folder", folder_id: null })];
    addClip("one", 5, { filed: true });
    await pass();
    expect([problems.list(), inChannel()]).toEqual([["1 rule folder_gone"], []]);
    rules = [rule({ scope: "folder", folder_id: "folder" })];
    await pass();
    expect([problems.list(), inChannel()]).toEqual([[], ["one"]]);
  });

  it("doesn't need clip sync, which one for all clips does", async () => {
    isSyncOn = false;
    rules = [rule({ id: "all" }), rule({ id: "folder", scope: "folder", folder_id: "folder" })];
    await pass();
    expect(problems.list()).toEqual(["1 all clip_sync_off"]);
    isSyncOn = true;
    await pass();
    expect(problems.list()).toEqual([]);
  });
});

describe("a clip that isn't at Twitch", () => {
  it("is skipped for good when it was deleted", async () => {
    addClip("deleted", 60, { isAtTwitch: false });
    addClip("there", 50);
    await pass();
    expect([inChannel(), problems.list()]).toEqual([["there"], []]);
    atTwitch.set("deleted", { views: 0, channel: "ann" });
    later(2);
    await pass();
    expect(inChannel()).toEqual(["there"]);
  });

  it("waits when it is so new that Twitch may not list it yet", async () => {
    addClip("new", 3, { isAtTwitch: false });
    addClip("there", 2);
    await pass();
    expect(inChannel()).toEqual(["there"]);
    atTwitch.set("new", { views: 0, channel: "ann" });
    await pass();
    expect(inChannel()).toEqual(["there", "new"]);
  });

  it("waits when Twitch shows no clips at all, or doesn't answer", async () => {
    addClip("one", 60);
    const real = atTwitch;
    atTwitch = new Map();
    await pass();
    atTwitch = real;
    isTwitchDown = true;
    await pass();
    expect([discord.requests, posts, reported.mock.calls.at(-1)?.[1]]).toEqual([[], [], "discord-servers.clips"]);
    isTwitchDown = false;
    await pass();
    expect(inChannel()).toEqual(["one"]);
  });
});

describe("a minimum of views", () => {
  it("is looked at again with the counts of now", async () => {
    rules = [rule({ min_views: 50 })];
    addClip("rising", 60, { views: 3 });
    atTwitch.set("rising", { views: 50, channel: "ann" });
    await pass();
    expect(inChannel()).toEqual([]);
    await refreshWaitingClips(signal);
    await pass();
    expect(inChannel()).toEqual(["rising"]);
  });

  it("saves a clip under the account of its own channel, and not the ones of a channel we don't know", async () => {
    rules = [rule({ min_views: 50, scope: "folder", folder_id: "folder" })];
    for (const [id, channel] of [["own", "ann"], ["unknown", "stranger"], ["friends", "bob"]] as const) {
      addClip(id, 60, { filed: true });
      atTwitch.set(id, { views: 1, channel });
    }
    await refreshWaitingClips(signal);
    expect(saved).toEqual([
      { userId: "user-ann", ids: ["own"] },
      { userId: "user-bob", ids: ["friends"] },
    ]);
  });
});

describe("when a post doesn't get through", () => {
  it("is sent again after the process stopped halfway, and is in the channel once", async () => {
    addClip("one", 10);
    spyOn(clipQueries, "markClipPosted").mockImplementationOnce(() => Promise.reject(new Error("Stopped here")));
    await pass();
    expect([inChannel(), posts[0]?.state]).toEqual([["one"], "sending"]);
    later(1);
    await pass();
    expect([inChannel(), posts[0]?.state, posts[0]?.message_id, discord.requests.length]).toEqual([["one"], "posted", "700", 2]);
  });

  for (const [what, answer] of [["none gets through", DISCORD_DOWN], ["the first one does", ANSWER_LOST]] as const) {
    it(`keeps every clip of an outage of hours, and goes on with them in order (${what})`, async () => {
      for (let i = 1; i <= 9; i++) addClip(`clip${i}`, 60 - i);
      discord.answer("11", answer);
      await pass();
      // One that waits is enough: the others would get ahead of it.
      expect(posts.map((post) => post.twitch_clip_id)).toEqual(["clip1"]);
      discord.answer("11", DISCORD_DOWN);
      for (let minute = 0; minute < 180; minute++) {
        later(1);
        await pass();
      }
      expect(problems.list()).toEqual([]);
      discord.answer("11", null);
      for (let minute = 0; minute < 10; minute++) {
        later(1);
        await pass();
      }
      expect(inChannel()).toEqual(["clip1", "clip2", "clip3", "clip4", "clip5", "clip6", "clip7", "clip8", "clip9"]);
    });
  }

  it("isn't sent when the rule was switched off or deleted while it waited", async () => {
    for (const [id, after] of [["one", [rule({ enabled: false })]], ["two", []]] as const) {
      rules = [rule()];
      addClip(id, 10);
      discord.answer("11", DISCORD_DOWN);
      await pass();
      discord.answer("11", null);
      rules = [...after];
      later(1);
      await pass();
      expect([inChannel(), posts.at(-1)?.state, problems.list()]).toEqual([[], "failed", []]);
      clips = [];
    }
  });

  it("goes to the channel that is picked while it waited, unless it is in the old one after all", async () => {
    addClip("lost", 10);
    addClip("there", 9);
    discord.answer("11", DISCORD_DOWN);
    await pass();
    rules = [rule({ channel_id: "12" })];
    discord.answer("11", null);
    discord.answer("12", ANSWER_LOST);
    later(1);
    await pass();
    expect([inChannel(), inChannel("12")]).toEqual([[], ["lost"]]);
    rules = [rule({ channel_id: "13" })];
    discord.answer("12", null);
    later(1);
    await pass();
    expect([inChannel("12"), inChannel("13")]).toEqual([["lost"], ["there"]]);
  });

  it("shows why Discord refuses, leaves the channel alone for a while and posts all of them when it works again", async () => {
    for (const [answer, code] of [[NO_ACCESS, "missing_permission"], [CHANNEL_GONE, "channel_gone"]] as const) {
      addClip(`${code}-1`, 10);
      addClip(`${code}-2`, 9);
      discord.answer("11", answer);
      discord.requests.length = 0;
      for (let minute = 0; minute < 50; minute++) {
        await pass();
        later(1);
      }
      expect([problems.list(), discord.requests]).toEqual([[`1 rule ${code}`], ["11", "11", "11", "11"]]);
      discord.answer("11", null);
      later(10);
      await pass();
      expect([problems.list(), inChannel().slice(-2)]).toEqual([[], [`${code}-1`, `${code}-2`]]);
    }
  });

  it("goes out right away in the channel that is picked after the old one was deleted", async () => {
    addClip("one", 10);
    discord.answer("11", CHANNEL_GONE);
    await pass();
    rules = [rule({ channel_id: "12" })];
    later(1);
    await pass();
    expect([problems.list(), inChannel("12")]).toEqual([[], ["one"]]);
  });

  it("holds up no other server", async () => {
    addClip("one", 10);
    rules = [rule({ id: "broken" }), rule({ id: "closed", guild_id: "2", channel_id: "21" }), rule({ id: "fine", guild_id: "3", channel_id: "31" })];
    discord.answer("21", NO_ACCESS);
    spyOn(clipQueries, "listClipsToPost").mockImplementation(async (client, active, limit) => {
      if (active.rule.id === "broken") throw new Error("The database gave up on this one");
      return unposted(active).slice(0, limit).map(toPost);
    });
    await pass();
    expect(inChannel("31")).toEqual(["one"]);
    expect(reported.mock.calls.map(([error, context]) => [String(error), context])).toEqual([
      ["Error: The database gave up on this one", "discord-servers.clips"],
    ]);
  });
});
