import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  createAlertTarget,
  deleteAlertTarget,
  endAlertPosts,
  endAlertPostsOfServer,
  failAlertPost,
  giveBackAlertPost,
  listActiveTargetsOf,
  listFollowedChannels,
  listOpenAlertPosts,
  listTargetBroadcasterIds,
  markAlertPostEnded,
  markAlertPostLive,
  moveAlertPost,
  sendAlertPostAnew,
  openAlertPost,
  retryAlertPostLater,
  saveAlertPostDetails,
  updateAlertTarget,
} from "./alerts";

const NOW = "2027-03-01T12:00:00.000Z";
const OLD = "2027-01-01T00:00:00.000Z";
beforeEach(() => void setSystemTime(new Date(NOW)));
afterEach(() => void setSystemTime());

const STREAM = { id: "s2", startedAt: "2027-03-01T11:59:00.000Z", title: "Part two", category: "Chess" };

const target = (id: string, values: TestRow = {}): TestRow => ({
  id,
  guild_id: "one",
  broadcaster_id: "1001",
  channel_id: "c1",
  enabled: true,
  post_from: OLD,
  ...values,
});
const post = (id: string, values: TestRow = {}): TestRow => ({
  id,
  target_id: `target-${id}`,
  guild_id: "one",
  broadcaster_id: "1001",
  stream_id: "s1",
  state: "live",
  message_id: "m1",
  ended_at: null,
  claimed_at: null,
  title: "Part one",
  category: "Chess",
  ...values,
});

const SERVERS = {
  discord_servers: [{ guild_id: "one" }, { guild_id: "two" }, { guild_id: "ended", access_lost_at: OLD }, { guild_id: "gone", removed_at: OLD }],
  discord_server_settings: [
    { guild_id: "one", alerts_enabled: true },
    { guild_id: "two", alerts_enabled: true },
    { guild_id: "ended", alerts_enabled: true },
    { guild_id: "gone", alerts_enabled: true },
  ],
};
const withTargets = (...targets: TestRow[]) => createServerTestClient({ ...SERVERS, discord_alert_targets: targets });
const withPosts = (...posts: TestRow[]) => createServerTestClient({ ...SERVERS, discord_alert_posts: posts });

describe("targets", () => {
  it("answers null for a channel the server follows already", async () => {
    const { client, tables } = withTargets(target("t1"));
    const input = { broadcaster_id: "1001", broadcaster_login: "a", broadcaster_name: "A", channel_id: "c2" };
    expect(await createAlertTarget(client, "one", input)).toBeNull();
    expect(await createAlertTarget(client, "two", input)).toMatchObject({ guild_id: "two", broadcaster_id: "1001" });
    expect(tables.discord_alert_targets).toHaveLength(2);
  });

  it("counts from now when it is switched on again, not on another change", async () => {
    const { client, tables } = withTargets(target("t1", { enabled: false }));
    await updateAlertTarget(client, "one", "t1", { text: "Hi" });
    expect(tables.discord_alert_targets?.[0]).toMatchObject({ text: "Hi", post_from: OLD });
    await updateAlertTarget(client, "one", "t1", { enabled: true });
    expect(tables.discord_alert_targets?.[0]).toMatchObject({ enabled: true, post_from: NOW });
    setSystemTime(new Date("2027-04-01T00:00:00.000Z"));
    await updateAlertTarget(client, "one", "t1", { enabled: true });
    expect(tables.discord_alert_targets?.[0]?.post_from).toBe(NOW);
  });

  it("tries what couldn't go out again right away when another channel is picked", async () => {
    const LATER = "2027-03-01T12:14:00.000Z";
    const waits = (id: string, values: TestRow = {}) =>
      post(id, { target_id: "t1", stream_id: id, state: "sending", message_id: null, attempts: 0, next_attempt_at: LATER, ...values });
    const { client, tables } = withTargets(target("t1"));
    tables.discord_alert_posts = [waits("p1"), waits("other", { target_id: "t2" }), waits("maybe there", { attempts: 2 }), waits("live", { state: "live" })];
    await updateAlertTarget(client, "one", "t1", { text: "Hi", channel_id: "c1" });
    expect(tables.discord_alert_posts.map((row) => row.next_attempt_at)).toEqual([LATER, LATER, LATER, LATER]);
    await updateAlertTarget(client, "one", "t1", { channel_id: "c2" });
    expect(tables.discord_alert_posts.map((row) => row.next_attempt_at)).toEqual([NOW, LATER, LATER, LATER]);
  });

  it("can't change or delete a target through another server", async () => {
    const { client, tables } = withTargets(target("t1"));
    expect(await updateAlertTarget(client, "two", "t1", { text: "Hi" })).toBeNull();
    await deleteAlertTarget(client, "two", "t1");
    expect(tables.discord_alert_targets).toEqual([target("t1")]);
  });

  it("takes its problems along when it is deleted", async () => {
    const { client, tables } = withTargets(target("t1"));
    tables.discord_server_problems = ["t1", "t2"].map((id) => ({ guild_id: "one", feature: "alerts", code: "x", subject_id: id }));
    await deleteAlertTarget(client, "one", "t1");
    expect(tables.discord_alert_targets).toEqual([]);
    expect(tables.discord_server_problems.map((row) => row.subject_id)).toEqual(["t2"]);
  });

  it("only hands the jobs targets that are on, in servers that may post", async () => {
    const { client } = withTargets(
      target("t1"),
      target("t2", { guild_id: "two" }),
      target("t3", { guild_id: "two", broadcaster_id: "1002" }),
      target("off", { enabled: false, broadcaster_id: "1003" }),
      target("ended", { guild_id: "ended", broadcaster_id: "1004" }),
      target("gone", { guild_id: "gone" }),
    );
    expect((await listActiveTargetsOf(client, "1001")).map((row) => row.id)).toEqual(["t1", "t2"]);
    expect(await listActiveTargetsOf(client, "1003")).toEqual([]);
    const followed = await listFollowedChannels(client);
    expect([...followed].map(([id, targets]) => [id, targets.map((row) => row.id)])).toEqual([
      ["1001", ["t1", "t2"]],
      ["1002", ["t3"]],
    ]);
    expect(await listTargetBroadcasterIds(client)).toEqual(expect.arrayContaining(["1001", "1002", "1003", "1004"]));
  });

  it("finds every server, also with more than fit in one answer of the database", async () => {
    const { client } = withTargets(...Array.from({ length: 1200 }, (_, i) => target(`t${i}`)));
    expect(await listActiveTargetsOf(client, "1001")).toHaveLength(1200);
  });

  it("leaves out a server whose alerts are switched off", async () => {
    const { client, tables } = withTargets(target("t1"));
    tables.discord_server_settings![0] = { guild_id: "one", alerts_enabled: false };
    expect(await listActiveTargetsOf(client, "1001")).toEqual([]);
    expect(await listFollowedChannels(client)).toEqual(new Map());
  });
});

describe("a new post", () => {
  it("is made once per target and stream", async () => {
    const { client, tables } = withPosts();
    const to = { id: "t1", guild_id: "one", broadcaster_id: "1001", channel_id: "c1", on_end: "delete" };
    expect(await openAlertPost(client, to, STREAM)).toMatchObject({ target_id: "t1", stream_id: "s2", on_end: "delete", state: "sending" });
    expect(await openAlertPost(client, to, STREAM)).toBeNull();
    expect(tables.discord_alert_posts).toHaveLength(1);
  });

  it("goes live once, also after another process gave it up", async () => {
    const { client, tables } = withPosts(post("p1", { state: "failed", message_id: null, claimed_at: NOW }));
    expect(await markAlertPostLive(client, "p1", "m9")).toBe(true);
    expect(tables.discord_alert_posts?.[0]).toMatchObject({ state: "live", message_id: "m9", claimed_at: null });
    expect(await markAlertPostLive(client, "p1", "m10")).toBe(false);
    expect(tables.discord_alert_posts?.[0]?.message_id).toBe("m9");
  });

  it("is given back for later, and given up only while it is being sent", async () => {
    const { client, tables } = withPosts(post("p1", { state: "sending", claimed_at: NOW }), post("p2"));
    await retryAlertPostLater(client, "p1", new Date("2027-03-01T12:01:00.000Z"));
    expect(tables.discord_alert_posts?.[0]).toMatchObject({ state: "sending", claimed_at: null, next_attempt_at: "2027-03-01T12:01:00.000Z" });
    await failAlertPost(client, "p1");
    await failAlertPost(client, "p2");
    expect(tables.discord_alert_posts?.map((row) => row.state)).toEqual(["failed", "live"]);
  });

  it("starts over when it certainly isn't in Discord, unless somebody else is sending it by now", async () => {
    const claimed = { state: "sending", message_id: null, claimed_at: NOW };
    const { client, tables } = withPosts(post("p1", { ...claimed, attempts: 1 }), post("p2", { ...claimed, attempts: 2 }));
    const at = new Date("2027-03-01T12:15:00.000Z");
    for (const id of ["p1", "p2"]) await giveBackAlertPost(client, { id, attempts: 1, channel_id: "c9" }, at);
    expect(tables.discord_alert_posts).toMatchObject([
      { state: "sending", attempts: 0, channel_id: "c9", claimed_at: null, next_attempt_at: at.toISOString() },
      { state: "sending", attempts: 2, claimed_at: NOW },
    ]);
  });
});

describe("moveAlertPost", () => {
  it("goes on with the same message, live again and to be written again", async () => {
    const { client } = withPosts(post("p1", { state: "ended", ended_at: OLD }));
    expect(await moveAlertPost(client, { id: "p1", stream_id: "s1", state: "ended" }, STREAM)).toMatchObject({
      stream_id: "s2",
      started_at: STREAM.startedAt,
      state: "live",
      message_id: "m1",
      ended_at: null,
      title: null,
      category: null,
    });
  });

  it("keeps a post without a message in 'sending', with the new stream's title", async () => {
    const { client } = withPosts(post("p1", { state: "sending", message_id: null }));
    expect(await moveAlertPost(client, { id: "p1", stream_id: "s1", state: "sending" }, STREAM)).toMatchObject({
      state: "sending",
      title: "Part two",
    });
  });

  it("gives the post to one of two processes", async () => {
    const { client } = withPosts(post("p1"));
    const seen = { id: "p1", stream_id: "s1", state: "live" };
    const moves = await Promise.all([moveAlertPost(client, seen, STREAM), moveAlertPost(client, seen, STREAM)]);
    expect(moves.filter(Boolean)).toHaveLength(1);
  });

  it("answers null when the post changed state, failed, or the stream has its own post", async () => {
    const { client } = withPosts(post("p1", { target_id: "t" }), post("p2", { target_id: "t", stream_id: "s2" }), post("p3", { state: "failed" }));
    expect(await moveAlertPost(client, { id: "p1", stream_id: "s1", state: "ended" }, { ...STREAM, id: "s3" })).toBeNull();
    expect(await moveAlertPost(client, { id: "p3", stream_id: "s1", state: "failed" }, { ...STREAM, id: "s3" })).toBeNull();
    expect(await moveAlertPost(client, { id: "p1", stream_id: "s1", state: "live" }, STREAM)).toBeNull();
  });
});

describe("sendAlertPostAnew", () => {
  const shown = { title: "Part two", category: "Chess" };

  it("hands the post out as one that isn't in Discord", async () => {
    const { client, tables } = withPosts(post("p1", { attempts: 3, title: null, category: null }));
    await sendAlertPostAnew(client, { id: "p1", stream_id: "s1", message_id: "m1" }, shown);
    expect(tables.discord_alert_posts).toMatchObject([{ state: "sending", message_id: null, attempts: 0, claimed_at: null, ...shown }]);
  });

  it("leaves a post alone whose stream ended, or that is about another stream or message by now", async () => {
    const { client, tables } = withPosts(post("p1", { ended_at: OLD }), post("p2", { stream_id: "s2" }), post("p3", { message_id: "m2" }));
    for (const id of ["p1", "p2", "p3"]) await sendAlertPostAnew(client, { id, stream_id: "s1", message_id: "m1" }, shown);
    expect(tables.discord_alert_posts?.map((row) => row.state)).toEqual(["live", "live", "live"]);
  });
});

describe("the end of a stream", () => {
  it("lists the open posts, also of a server that ended but not of one the bot left", async () => {
    const { client } = withPosts(
      post("p1"),
      post("sending", { state: "sending", broadcaster_id: "1002" }),
      post("in-ended", { guild_id: "ended" }),
      post("in-gone", { guild_id: "gone" }),
      post("over", { ended_at: OLD }),
      post("failed", { state: "failed" }),
    );
    const open = await listOpenAlertPosts(client);
    expect(open.map((row) => row.id)).toEqual(["in-ended", "p1", "sending"]);
    expect(open[0]).not.toHaveProperty("discord_servers");
    expect((await listOpenAlertPosts(client, ["1002", "1003"])).map((row) => row.id)).toEqual(["sending"]);
    expect(await listOpenAlertPosts(client, [])).toEqual([]);
  });

  it("ends the posts of one stream, or of whichever stream ran", async () => {
    const { client, tables } = withPosts(post("p1"), post("p2", { stream_id: "s2" }), post("p3", { broadcaster_id: "1002" }));
    const endedAt = new Date("2027-03-01T11:00:00.000Z");
    expect(await endAlertPosts(client, { broadcasterId: "1001", streamId: "s1", endedAt })).toBe(1);
    expect(tables.discord_alert_posts?.map((row) => row.ended_at)).toEqual([endedAt.toISOString(), null, null]);
    expect(tables.discord_alert_posts?.[0]?.next_attempt_at).toBe(NOW);
    expect(await endAlertPosts(client, { broadcasterId: "1001", streamId: null, endedAt: new Date(NOW) })).toBe(1);
    expect(tables.discord_alert_posts?.map((row) => row.ended_at)).toEqual([endedAt.toISOString(), NOW, null]);
    expect(await endAlertPostsOfServer(client, "one", new Date(NOW))).toBe(1);
  });

  it("doesn't end a post that went on to a new stream", async () => {
    const { client, tables } = withPosts(
      post("running", { stream_id: "s2" }),
      post("over-too", { stream_id: "s2", ended_at: OLD }),
      post("over", { ended_at: OLD }),
    );
    expect(await markAlertPostEnded(client, { id: "running", stream_id: "s2" })).toBe(false);
    expect(await markAlertPostEnded(client, { id: "over-too", stream_id: "s1" })).toBe(false);
    expect(await markAlertPostEnded(client, { id: "over", stream_id: "s1" })).toBe(true);
    expect(tables.discord_alert_posts).toMatchObject([
      { state: "live", title: "Part one" },
      { state: "live", title: "Part one" },
      { state: "ended", title: null, category: null },
    ]);
  });

  it("saves what the message says for the stream it was written for", async () => {
    const { client, tables } = withPosts(post("p1"));
    await saveAlertPostDetails(client, { id: "p1", stream_id: "s0" }, { title: "Late", category: null });
    expect(tables.discord_alert_posts?.[0]?.title).toBe("Part one");
    await saveAlertPostDetails(client, { id: "p1", stream_id: "s1" }, { title: "New", category: null });
    expect(tables.discord_alert_posts?.[0]).toMatchObject({ title: "New", category: null });
  });
});
