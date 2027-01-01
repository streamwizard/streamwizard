import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  type ActiveClipRule,
  type DiscordClipRule,
  deleteClipRule,
  failClipPost,
  getClipOf,
  getClipToPost,
  listActiveClipRules,
  listClipsShortOfViews,
  listClipsToPost,
  listPostedClips,
  markClipPosted,
  openClipPost,
  pickBestClip,
  searchClips,
  takeBackClipPost,
  updateClipRule,
} from "./clips";

const NOW = "2027-03-10T12:00:00.000Z";
const OLD = "2027-01-01T00:00:00.000Z";
beforeEach(() => void setSystemTime(new Date(NOW)));
afterEach(() => void setSystemTime());

const RULE: DiscordClipRule = {
  id: "r1",
  guild_id: "one",
  channel_id: "c1",
  enabled: true,
  scope: "all",
  folder_id: null,
  min_views: 0,
  send_to_followers: false,
  text: "",
  post_from: "2027-03-08T00:00:00.000Z",
  created_at: OLD,
  updated_at: OLD,
};
const active = (values: Partial<DiscordClipRule> = {}): ActiveClipRule => ({ rule: { ...RULE, ...values }, userId: "ann" });
const clip = (id: string, madeAt: string, values: TestRow = {}): TestRow => ({
  id: `row-${id}`,
  twitch_clip_id: id,
  user_id: "ann",
  view_count: 10,
  gone_from_twitch: false,
  created_at_twitch: madeAt,
  ...values,
});
const ids = (clips: { twitch_clip_id: string }[]) => clips.map((row) => row.twitch_clip_id);

describe("rules", () => {
  const setUp = (values: Partial<DiscordClipRule> = {}) => createServerTestClient({ discord_clip_rules: [{ ...RULE, ...values }] });

  it("starts from now when it is switched on or picks other clips", async () => {
    for (const patch of [{ enabled: true }, { scope: "folder" as const, folder_id: "f1" }, { min_views: 5 }]) {
      const { client } = setUp({ enabled: false });
      expect((await updateClipRule(client, "one", "r1", patch))?.post_from).toBe(NOW);
    }
  });

  it("keeps its starting point when only the channel, the text or nothing changes", async () => {
    for (const patch of [{ channel_id: "c2", text: "Look" }, { enabled: true, scope: "all" as const, min_views: 0, folder_id: null }]) {
      const { client } = setUp();
      expect(await updateClipRule(client, "one", "r1", patch)).toMatchObject({ ...patch, post_from: RULE.post_from });
    }
  });

  it("can't be changed or deleted through another server, and takes its problems along", async () => {
    const { client, tables } = setUp();
    tables.discord_server_problems = [{ guild_id: "one", feature: "clips", code: "x", subject_id: "r1" }];
    expect(await updateClipRule(client, "two", "r1", { text: "Hi" })).toBeNull();
    await deleteClipRule(client, "two", "r1");
    expect([tables.discord_clip_rules?.length, tables.discord_server_problems.length]).toEqual([1, 1]);
    await deleteClipRule(client, "one", "r1");
    expect([tables.discord_clip_rules?.length, tables.discord_server_problems.length]).toEqual([0, 0]);
  });

  it("hands the job switched-on rules of servers that may post clips, with whose clips they are", async () => {
    const { client } = createServerTestClient({
      discord_servers: [
        { guild_id: "one", user_id: "ann" },
        { guild_id: "off", user_id: "bob" },
        { guild_id: "ended", user_id: "bob", access_lost_at: OLD },
      ],
      discord_server_settings: [
        { guild_id: "one", clips_enabled: true },
        { guild_id: "off", clips_enabled: false },
        { guild_id: "ended", clips_enabled: true },
      ],
      discord_clip_rules: [
        { ...RULE },
        { ...RULE, id: "r2", enabled: false },
        { ...RULE, id: "r3", guild_id: "off" },
        { ...RULE, id: "r4", guild_id: "ended" },
      ],
    });
    expect(await listActiveClipRules(client)).toEqual([{ rule: RULE, userId: "ann" }]);
  });
});

describe("clips a rule has to post", () => {
  it("are the owner's, made after post_from, oldest first", async () => {
    const { client } = createServerTestClient({
      clips: [
        clip("late", "2027-03-10T10:00:00.000Z"),
        clip("early", "2027-03-08T10:00:00.000Z"),
        clip("before", "2027-03-07T23:59:00.000Z"),
        clip("bobs", "2027-03-09T10:00:00.000Z", { user_id: "bob" }),
      ],
    });
    expect(ids(await listClipsToPost(client, active()))).toEqual(["early", "late"]);
    expect(ids(await listClipsToPost(client, active(), 1))).toEqual(["early"]);
  });

  it("aren't the ones that were deleted on Twitch", async () => {
    const madeAt = "2027-03-09T10:00:00.000Z";
    const { client } = createServerTestClient({ clips: [clip("there", madeAt), clip("deleted", madeAt, { gone_from_twitch: true })] });
    expect(ids(await listClipsToPost(client, active()))).toEqual(["there"]);
    expect(await listClipsShortOfViews(client, active({ min_views: 50 }))).toEqual(["there"]);
    expect((await getClipToPost(client, "there"))?.twitch_clip_id).toBe("there");
    expect(await getClipToPost(client, "deleted")).toBeNull();
  });

  it("are never more than a week old, however long the rule has been on", async () => {
    const { client } = createServerTestClient({
      clips: [clip("eight-days", "2027-03-02T12:00:00.000Z"), clip("six-days", "2027-03-04T12:00:00.000Z")],
    });
    expect(ids(await listClipsToPost(client, active({ post_from: OLD })))).toEqual(["six-days"]);
  });

  it("aren't posted twice by a rule, also not when the post failed", async () => {
    const madeAt = "2027-03-09T10:00:00.000Z";
    const { client } = createServerTestClient({
      clips: [clip("a", madeAt), clip("b", madeAt), clip("c", madeAt)],
      discord_clip_posts: [
        { rule_id: "r1", twitch_clip_id: "a", state: "failed", created_at: NOW },
        { rule_id: "r2", twitch_clip_id: "b", state: "posted", created_at: NOW },
      ],
    });
    expect(ids(await listClipsToPost(client, active()))).toEqual(["b", "c"]);
  });

  it("wait until they have enough views, and are found past many that don't", async () => {
    const few = Array.from({ length: 120 }, (_, i) => clip(`few-${i}`, "2027-03-09T10:00:00.000Z", { view_count: i ? 4 : null }));
    const { client } = createServerTestClient({ clips: [...few, clip("many", "2027-03-09T11:00:00.000Z", { view_count: 5 })] });
    expect(ids(await listClipsToPost(client, active({ min_views: 5 })))).toEqual(["many"]);
    const short = await listClipsShortOfViews(client, active({ min_views: 5 }));
    expect(short).toHaveLength(120);
    expect(short).not.toContain("many");
    expect(await listClipsShortOfViews(client, active())).toEqual([]);
  });

  it("are the ones put in the folder since post_from, in that order", async () => {
    const filed = (id: string, at: string, folderId = "f1") => ({ id: `j-${id}`, clip_id: id, user_id: "ann", folder_id: folderId, created_at: at });
    const { client } = createServerTestClient({
      clips: ["a", "b", "c", "d"].map((id) => clip(id, "2027-02-01T00:00:00.000Z")),
      clip_folder_junction: [
        filed("a", "2027-03-10T09:00:00.000Z"),
        filed("b", "2027-03-09T09:00:00.000Z"),
        filed("c", "2027-03-01T09:00:00.000Z"),
        filed("d", "2027-03-09T09:00:00.000Z", "f2"),
      ],
    });
    expect(ids(await listClipsToPost(client, active({ scope: "folder", folder_id: "f1" })))).toEqual(["b", "a"]);
  });

  it("aren't held up by clips that were posted long before they were put in the folder", async () => {
    const posted = ["a", "b", "c", "d", "e"];
    const { client } = createServerTestClient({
      clips: [...posted, "new"].map((id) => clip(id, "2027-02-01T00:00:00.000Z")),
      clip_folder_junction: [...posted, "new"].map((id, i) => ({
        id: `j-${id}`,
        clip_id: id,
        user_id: "ann",
        folder_id: "f1",
        created_at: `2027-03-09T0${i}:00:00.000Z`,
      })),
      discord_clip_posts: posted.map((id) => ({ rule_id: "r1", twitch_clip_id: id, state: "posted", created_at: "2027-02-02T00:00:00.000Z" })),
    });
    expect(ids(await listClipsToPost(client, active({ scope: "folder", folder_id: "f1" })))).toEqual(["new"]);
  });

  it("are none when the folder was deleted", async () => {
    const { client } = createServerTestClient({ clips: [clip("a", "2027-03-09T10:00:00.000Z")] });
    expect(await listClipsToPost(client, active({ scope: "folder", folder_id: null }))).toEqual([]);
  });
});

describe("posts", () => {
  it("are made once per rule and clip, and a posted one isn't given up", async () => {
    const { client, tables } = createServerTestClient({ discord_clip_posts: [] });
    const post = await openClipPost(client, RULE, "a");
    expect(post).toMatchObject({ rule_id: "r1", twitch_clip_id: "a", guild_id: "one", channel_id: "c1" });
    expect(await openClipPost(client, RULE, "a")).toBeNull();
    await openClipPost(client, RULE, "b");
    await markClipPosted(client, post!, "m1");
    await markClipPosted(client, post!, "m2");
    await failClipPost(client, post!);
    expect(tables.discord_clip_posts?.map((row) => [row.twitch_clip_id, row.state, row.message_id])).toEqual([
      ["a", "posted", "m1"],
      ["b", "sending", undefined],
    ]);
  });

  it("are for the rule to post again when the clip certainly isn't in Discord, unless somebody else is sending it by now", async () => {
    const row = (id: string, values: TestRow) => ({ rule_id: "r1", twitch_clip_id: id, state: "sending", attempts: 1, created_at: NOW, ...values });
    const { client } = createServerTestClient({
      discord_clip_posts: [row("a", {}), row("b", { attempts: 2 }), row("c", { state: "posted" })],
      clips: ["a", "b", "c"].map((id) => clip(id, "2027-03-09T00:00:00Z")),
    });
    expect(await listClipsToPost(client, active())).toEqual([]);
    for (const id of ["a", "b", "c"]) await takeBackClipPost(client, { rule_id: "r1", twitch_clip_id: id, attempts: 1 });
    expect(ids(await listClipsToPost(client, active()))).toEqual(["a"]);
  });

  it("lists what a server really posted, newest first, also when the clip is gone", async () => {
    const post = (id: string, at: string, values: TestRow = {}): TestRow => ({
      rule_id: "r1",
      twitch_clip_id: id,
      guild_id: "one",
      channel_id: "c1",
      message_id: `m-${id}`,
      state: "posted",
      created_at: at,
      ...values,
    });
    const { client } = createServerTestClient({
      discord_clip_posts: [
        post("a", "2027-03-08T00:00:00Z"),
        post("b", "2027-03-10T00:00:00Z"),
        post("gone", "2027-03-09T00:00:00Z"),
        post("waiting", "2027-03-10T01:00:00Z", { state: "sending", message_id: null }),
        post("refused", "2027-03-10T02:00:00Z", { state: "failed", message_id: null }),
        post("elsewhere", "2027-03-10T03:00:00Z", { guild_id: "two" }),
      ],
      clips: [clip("a", OLD, { title: "First" }), clip("b", OLD, { title: "Second", gone_from_twitch: true })],
    });
    const posted = await listPostedClips(client, "one");
    expect(posted.map((row) => [row.twitch_clip_id, row.message_id, row.clip?.title ?? null])).toEqual([
      ["b", "m-b", "Second"],
      ["gone", "m-gone", null],
      ["a", "m-a", "First"],
    ]);
    expect(ids(await listPostedClips(client, "one", 1))).toEqual(["b"]);
  });
});

describe("finding a clip to share", () => {
  const { client } = createServerTestClient({
    clips: [
      clip("few", OLD, { title: "A fall", view_count: 1 }),
      clip("many", OLD, { title: "The FALL", view_count: 90 }),
      clip("percent", OLD, { title: "100% done", view_count: 50 }),
      clip("bens", OLD, { title: "Fall of Ben", view_count: 999, user_id: "ben" }),
      clip("deleted", OLD, { title: "A deleted fall", view_count: 500, gone_from_twitch: true }),
    ],
  });

  it("searches the titles of one account, most viewed first", async () => {
    expect(ids(await searchClips(client, "ann", "fall"))).toEqual(["many", "few"]);
    expect(ids(await searchClips(client, "ann", "0%"))).toEqual(["percent"]);
    expect(ids(await searchClips(client, "ann", "a%l"))).toEqual([]);
    expect(ids(await searchClips(client, "ann", ""))).toEqual(["many", "percent", "few"]);
  });

  it("takes a random one of that account, and none when there are none", async () => {
    const picked = new Set<string>();
    for (let i = 0; i < 100; i++) picked.add((await pickBestClip(client, "ann"))!.twitch_clip_id);
    expect([...picked].sort()).toEqual(["few", "many", "percent"]);
    expect(await pickBestClip(client, "nobody")).toBeNull();
  });

  it("gives a clip by its id only to its own account", async () => {
    expect((await getClipOf(client, "ann", "few"))?.title).toBe("A fall");
    expect(await getClipOf(client, "ann", "bens")).toBeNull();
    expect(await getClipOf(client, "ann", "deleted")).toBeNull();
  });
});
