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

  it("gives up after 3 minutes, says so on the dashboard, and is over that at the next stream", async () => {
    evening.follow("1");
    evening.discord.rules.instead = down;
    await evening.goesLive(stream("s1"));
    evening.at(3);
    await evening.work();
    expect([...evening.db.problems]).toEqual(["1 not_sent target-1"]);
    evening.discord.rules.instead = () => null;
    evening.at(4);
    await Promise.all([evening.work(), evening.goesLive(stream("s1"))]);
    expect(evening.messages("1")).toEqual([]);

    evening.at(60);
    await evening.goesLive(stream("s2", 60));
    expect(evening.messages("1")).toHaveLength(1);
    expect([...evening.db.problems]).toEqual([]);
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

describe("the bot can't use the channel", () => {
  it("shows a deleted channel on the dashboard, and the other servers don't notice", async () => {
    evening.follow("1");
    evening.follow("2");
    await evening.goesLive(stream("s1"));
    evening.discord.rules.deletedChannels.add("c1");
    evening.at(30);
    await evening.changes({ title: "Finals" });
    expect([...evening.db.problems]).toEqual(["1 channel_gone target-1"]);
    expect(evening.message("2").text).toContain("Finals");

    evening.at(60);
    await evening.stops("s1", 60);
    expect(evening.message("2").text).toContain("was live for 1h\n");
    expect(evening.db.posts.find((post) => post.guild_id === "1")?.state).toBe("ended");

    // Another channel is picked, and the next stream is in it.
    evening.db.targets[0]!.channel_id = "c9";
    evening.at(80);
    await evening.goesLive(stream("s2", 80));
    expect(evening.discord.in("c9")).toHaveLength(1);
    expect([...evening.db.problems]).toEqual([]);
  });

  it("asks at most every 15 minutes while a permission is gone, and goes on when it is back", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    await evening.goesLive(stream("s1"));
    evening.discord.rules.closed.add("c1");
    evening.onTwitch = [stream("s1", 0, { title: "Finals" })];
    for (let at = 5; at < 20; at++) {
      evening.at(at);
      await poll();
    }
    expect(evening.discord.requests).toEqual(["POST c1", "PATCH c1"]);
    expect([...evening.db.problems]).toEqual(["1 missing_permission target-1"]);

    evening.discord.rules.closed.clear();
    evening.at(20);
    await poll();
    expect(evening.message("1").text).toContain("Finals");
    expect([...evening.db.problems]).toEqual([]);
  });

  it("posts a stream that started meanwhile once the permission is back", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.discord.rules.closed.add("c1");
    evening.at(20);
    await evening.changes({ title: "Finals" });
    await evening.stops("s1", 20);
    evening.at(31);
    await evening.goesLive(stream("s2", 31));
    evening.discord.rules.closed.clear();
    evening.at(36);
    evening.onTwitch = [stream("s2", 31)];
    await evening.newPoll()();
    expect(evening.messages("1").at(-1)).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("is live") });
    expect(evening.messages("1")).toHaveLength(2);
  });

  it("posts a stream that came back in the channel that is picked after the old one was deleted", async () => {
    const target = evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    await evening.stops("s1", 60);
    evening.discord.rules.deletedChannels.add("c1");
    evening.at(65);
    await evening.goesLive(stream("s2", 65));
    expect([...evening.db.problems]).toEqual(["1 channel_gone target-1"]);
    target.channel_id = "c9";
    evening.at(70);
    evening.onTwitch = [stream("s2", 65)];
    await evening.newPoll()();
    expect(evening.discord.in("c9")).toHaveLength(1);
  });

  for (const [what, change] of [
    ["another channel is picked", () => void (evening.db.targets[0]!.channel_id = "c9")],
    ["the alert is switched off", () => void (evening.db.targets[0]!.enabled = false)],
    ["all alerts are switched off", () => void evening.db.ended.add("1")],
  ] as const) {
    it(`doesn't say so again about a message from before ${what}`, async () => {
      evening.follow("1");
      await evening.goesLive(stream("s1"));
      evening.discord.rules.closed.add("c1");
      evening.at(30);
      await evening.changes({ title: "Finals" });
      expect([...evening.db.problems]).toEqual(["1 missing_permission target-1"]);

      // The dashboard takes the problem away with that change.
      change();
      evening.db.problems.clear();
      evening.at(60);
      await evening.stops("s1", 60);
      expect(evening.discord.requests.at(-1)).toBe("PATCH c1");
      expect([...evening.db.problems]).toEqual([]);
    });
  }

  it("keeps the problem of the channel that is picked now when an older message in another one still works", async () => {
    const target = evening.follow("1", { on_end: "delete" });
    await evening.goesLive(stream("s1"));
    target.channel_id = "c9";
    evening.discord.rules.closed.add("c9");
    evening.at(60);
    await evening.stops("s1", 60);
    await evening.goesLive(stream("s2", 60));
    expect([...evening.db.problems]).toEqual(["1 missing_permission target-1"]);
    evening.at(72);
    await evening.work();
    expect(evening.messages("1")).toEqual([]);
    expect([...evening.db.problems]).toEqual(["1 missing_permission target-1"]);
  });

  it("writes the ending once the permission is back", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.discord.rules.closed.add("c1");
    evening.at(60);
    await evening.stops("s1", 60);
    evening.discord.rules.closed.clear();
    evening.at(75);
    await evening.work();
    expect(evening.message("1").text).toContain("was live for 1h\n");
    expect([...evening.db.problems]).toEqual([]);
  });

  it("stops trying to end a post a day after the stream", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.discord.rules.closed.add("c1");
    evening.at(60);
    await evening.stops("s1", 60);
    evening.at(25 * 60);
    await evening.work();
    expect(evening.db.posts[0]?.state).toBe("ended");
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
