import { describe, expect, it } from "bun:test";
import { GONE_FROM_TWITCH, reported, setUpEvening, stream } from "./evening.fixture";

// Evenings when Discord, Twitch or somebody in the server gets in the way.

const evening = setUpEvening();
const down = () => new Response("<html>", { status: 503 });

describe("Discord doesn't answer", () => {
  it("is tried again and posted once", async () => {
    evening.follow("1");
    evening.discord.rules.instead = down;
    await evening.goesLive(stream("s1"));
    for (const at of [0.25, 0.5, 1]) {
      evening.at(at);
      await evening.work();
    }
    evening.discord.rules.instead = () => null;
    evening.at(1.5);
    await evening.work();
    expect(evening.message("1").pinged).toEqual(["everyone"]);
    expect(evening.discord.requests).toHaveLength(5);
    expect([...evening.db.problems]).toEqual([]);
  });

  it("waits as long as Discord asks", async () => {
    evening.follow("1");
    evening.discord.rules.instead = () => Response.json({ retry_after: 90, global: false }, { status: 429 });
    await evening.goesLive(stream("s1"));
    evening.discord.rules.instead = () => null;
    evening.at(1);
    await evening.work();
    expect(evening.discord.requests).toHaveLength(1);
    evening.at(1.5);
    await evening.work();
    expect(evening.messages("1")).toHaveLength(1);
  });

  for (const [back, pinged] of [[40, ["everyone"]], [150, []]] as const) {
    it(`is posted when Discord is back after ${back} minutes and the stream still runs${pinged.length ? "" : ", without a ping by then"}`, async () => {
      evening.follow("1");
      evening.discord.rules.instead = down;
      await evening.goesLive(stream("s1"));
      for (let at = 1; at < back; at++) {
        evening.at(at);
        await evening.work();
      }
      evening.discord.rules.instead = () => null;
      evening.at(back + 5);
      await Promise.all([evening.work(), evening.work(), evening.goesLive(stream("s1"))]);
      expect(evening.message("1")).toMatchObject({ pinged, text: expect.stringContaining("is live on Twitch") });
      expect([...evening.db.problems]).toEqual([]);
    });
  }

  it("isn't posted any more when the stream is over by then, and the dashboard says so until the next post", async () => {
    evening.follow("1");
    evening.discord.rules.instead = down;
    await evening.goesLive(stream("s1"));
    evening.at(30);
    await evening.stops("s1", 30);
    evening.discord.rules.instead = () => null;
    evening.at(40);
    await evening.work();
    expect(evening.messages("1")).toEqual([]);
    expect(evening.db.posts[0]?.state).toBe("failed");
    expect([...evening.db.problems]).toEqual(["1 not_sent target-1"]);
    evening.at(60);
    await evening.goesLive(stream("s2", 60));
    expect(evening.messages("1")).toHaveLength(1);
    expect([...evening.db.problems]).toEqual([]);
  });

  it("goes on in the same message after a short drop, with the right length, also when Discord was away for an hour", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    await evening.goesLive(stream("s1"));
    evening.discord.rules.instead = (method) => (method === "PATCH" ? new Response("<html>", { status: 502 }) : null);
    evening.onTwitch = [stream("s1")];
    for (let at = 5; at <= 60; at++) {
      evening.at(at);
      await poll();
    }
    // Nobody hears that it stopped, and two minutes later it is back.
    evening.onTwitch = [stream("s2", 62)];
    evening.at(62.5);
    await poll();
    expect(evening.message("1").pinged).toEqual(["everyone"]);
    evening.discord.rules.instead = () => null;
    evening.at(63.5);
    await poll();
    expect(evening.message("1").text).toContain("is live on Twitch");

    evening.at(80);
    await evening.stops("s2", 80);
    evening.at(100);
    await evening.goesLive(stream("s3", 100));
    expect(evening.messages("1")).toHaveLength(2);
  });

  it("is one post with one ping when the stream drops and is back before Discord answers again", async () => {
    evening.follow("1");
    evening.discord.rules.instead = () => "unsure";
    await evening.goesLive(stream("s1"));
    evening.discord.rules.instead = () => new Response("<html>", { status: 502 });
    evening.at(10);
    await evening.stops("s1", 10);
    evening.discord.rules.instead = (method) => (method === "GET" ? new Response("<html>", { status: 502 }) : "unsure");
    evening.at(12);
    await evening.goesLive(stream("s2", 12, { title: "Second try" }));
    evening.discord.rules.instead = () => null;
    evening.at(18);
    await evening.work();
    evening.onTwitch = [stream("s2", 12, { title: "Second try" })];
    await evening.newPoll()();
    expect(evening.message("1")).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("Second try") });
  });

  it("writes the ending later", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.discord.rules.instead = down;
    evening.at(60);
    await evening.stops("s1", 60);
    evening.discord.rules.instead = () => null;
    evening.at(61);
    await evening.work();
    expect(evening.message("1").text).toContain("was live for 1h\n");
  });
});

describe("somebody changes something during the stream", () => {
  it("doesn't post again when a moderator deletes the message", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    await evening.goesLive(stream("s1"));
    evening.discord.clear("c1");
    evening.onTwitch = [stream("s1")];
    for (const at of [5, 6, 7]) {
      evening.at(at);
      await poll();
    }
    expect(evening.messages("1")).toEqual([]);
    expect(evening.discord.requests).toEqual(["POST c1", "PATCH c1"]);

    // A stream that comes back has no message to go on in.
    evening.at(60);
    await evening.stops("s1", 60);
    evening.at(65);
    await evening.goesLive(stream("s2", 65));
    expect(evening.message("1").text).toContain("is live on Twitch");
  });

  it("posts a stream that came back while the message was gone and Discord didn't answer, once", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    await evening.goesLive(stream("s1"));
    evening.at(60);
    await evening.stops("s1", 60);
    evening.discord.clear("c1");
    evening.at(65);
    evening.discord.rules.instead = () => new Response("<html>", { status: 502 });
    await evening.goesLive(stream("s2", 65));
    evening.discord.rules.instead = () => null;
    evening.onTwitch = [stream("s2", 65)];
    evening.at(66);
    await poll();
    await evening.work();
    expect(evening.message("1")).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("is live on Twitch") });

    // This one was about the stream that is on, so it stays away.
    evening.discord.clear("c1");
    for (const at of [77, 78]) {
      evening.at(at);
      await poll();
      await evening.work();
    }
    expect(evening.messages("1")).toEqual([]);
  });

  for (const [what, change] of [
    ["the alert is switched off", () => void (evening.db.targets[0]!.enabled = false)],
    ["the server's plan ends", () => void evening.db.ended.add("1")],
    ["the channel is no longer followed", () => void ((evening.db.targets.length = 0), (evening.db.posts[0]!.target_id = null))],
  ] as const) {
    it(`leaves the post alone and still ends it when ${what}`, async () => {
      evening.follow("1");
      const poll = evening.newPoll();
      await evening.goesLive(stream("s1"));
      change();
      evening.at(30);
      evening.onTwitch = [stream("s1", 0, { title: "Finals" })];
      await poll();
      await evening.changes({ title: "Finals" });
      expect(evening.message("1").edits).toBe(0);
      evening.onTwitch = [];
      for (const at of [60, 61, 62]) {
        evening.at(at);
        await poll();
      }
      expect(evening.message("1").text).toBe("### Chess night\n**Ann** was live for 1h\nChess");
      await evening.goesLive(stream("s2", 62));
      expect(evening.messages("1")).toHaveLength(1);
    });
  }
});

it("takes a post away at the end when it is no longer followed and the channel is gone from Twitch", async () => {
  evening.follow("1", { broadcaster_id: GONE_FROM_TWITCH });
  await evening.goesLive(stream("s1", 0, { broadcasterId: GONE_FROM_TWITCH }));
  evening.db.targets.length = 0;
  evening.db.posts[0]!.target_id = null;
  evening.at(60);
  await evening.stops("s1", 60, GONE_FROM_TWITCH);
  expect(evening.messages("1")).toEqual([]);
  expect(evening.db.posts[0]?.state).toBe("ended");
});

describe("the ping", () => {
  const ROLE = "222222222222222222";
  const cases = [
    ["the bot may not ping everyone", "everyone", [], "0", "ping_not_allowed"],
    ["the role isn't there any more", ROLE, [], "0", "ping_role_gone"],
    ["the role can't be mentioned", ROLE, [{ id: ROLE, mentionable: false }], "0", "ping_not_allowed"],
    ["everyone may mention the role", ROLE, [{ id: ROLE, mentionable: true }], "0", null],
  ] as const;
  for (const [what, ping, roles, permissions, problem] of cases) {
    it(`${problem ? "is left out, with the reason on the dashboard," : "goes along"} when ${what}`, async () => {
      evening.follow("1", { ping });
      Object.assign(evening.discord.rules, { roles, permissions });
      await evening.goesLive(stream("s1"));
      expect(evening.message("1").pinged).toEqual(problem ? [] : [ping]);
      expect([...evening.db.problems]).toEqual(problem ? [`1 ${problem} target-1`] : []);
    });
  }

  it("is left out once the account that added the bot may no longer ping everyone itself, until it may again", async () => {
    evening.follow("1");
    evening.discord.rules.owner = "someone-else";
    await evening.goesLive(stream("s1"));
    expect(evening.message("1").pinged).toEqual([]);
    expect([...evening.db.problems]).toEqual(["1 ping_not_allowed target-1"]);

    evening.follow("2");
    evening.db.problems.add("2 ping_not_allowed target-2");
    evening.discord.rules.adderPermissions = evening.discord.rules.permissions;
    await evening.goesLive(stream("s1"));
    expect(evening.message("2").pinged).toEqual(["everyone"]);
    expect([...evening.db.problems]).toEqual(["1 ping_not_allowed target-1"]);
  });

  it("is left out without a word on the dashboard when Discord doesn't say who may ping", async () => {
    evening.follow("1");
    evening.discord.rules.adderPermissions = "unknown";
    await evening.goesLive(stream("s1"));
    expect(evening.message("1")).toMatchObject({ pinged: [], text: expect.stringContaining("is live") });
    expect([...evening.db.problems]).toEqual([]);
    expect(reported).not.toHaveBeenCalled();
  });
});

describe("Twitch doesn't answer", () => {
  it("ends nothing, and says it once", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    await evening.goesLive(stream("s1"));
    evening.onTwitch = new Error("503");
    for (let at = 1; at <= 10; at++) {
      evening.at(at);
      await poll();
    }
    expect(evening.message("1").text).toContain("is live on Twitch");
    expect(reported.mock.calls.map(([, context]) => context)).toEqual(["discord-servers.alert-poll.streams"]);
  });

  for (const onEnd of ["update", "delete"]) {
    it(`goes on with a stream that was only missing from the list for a while (${onEnd})`, async () => {
      evening.follow("1", { on_end: onEnd });
      const poll = evening.newPoll();
      await evening.goesLive(stream("s1"));
      const look = async (from: number, to: number) => {
        for (let at = from; at <= to; at++) {
          evening.at(at);
          await poll();
          await evening.work();
        }
      };
      await look(90, 93);
      expect(evening.message("1").text).toContain("was live for 1h 30m");
      evening.onTwitch = [stream("s1")];
      await look(94, 120);
      expect(evening.message("1")).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("is live on Twitch") });
      evening.onTwitch = [];
      await look(121, 124);
      expect(evening.message("1").text).toContain("was live for 2h 1m");
    });
  }

  it("asks a streamer's own login about a stream that isn't in the list", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    await evening.goesLive(stream("s1"));
    evening.own = { stream: stream("s1") };
    const look = async (from: number, to: number) => {
      for (let at = from; at <= to; at++) {
        evening.at(at);
        await poll();
      }
    };
    await look(1, 10);
    expect(evening.message("1").text).toContain("is live on Twitch");
    // The login needs a new sign-in: only the list is left, and it gets half an hour.
    evening.own = new Error("401");
    await look(11, 35);
    expect(evening.message("1").text).toContain("is live on Twitch");
    await look(36, 45);
    expect(evening.message("1").text).toContain("was live for 10m\n");
  });
});

it("holds nobody up when the message of one server is refused, and reports that", async () => {
  evening.follow("1");
  evening.follow("2");
  evening.discord.rules.instead = (_, channelId) => (channelId === "c1" ? Response.json({ code: 50035 }, { status: 400 }) : null);
  await evening.goesLive(stream("s1"));
  expect(evening.messages("2")).toHaveLength(1);
  expect([...evening.db.problems]).toEqual(["1 message_refused target-1"]);
  expect(reported.mock.calls.map(([, context]) => context)).toEqual(["discord-servers.message-refused"]);
});
