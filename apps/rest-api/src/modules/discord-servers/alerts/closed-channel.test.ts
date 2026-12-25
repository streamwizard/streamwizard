import { describe, expect, it } from "bun:test";
import { setUpEvening, stream } from "./evening.fixture";

// The channel of an alert was deleted, or the bot may not post there.

const evening = setUpEvening();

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
    await evening.changeTarget(evening.db.targets[0]!, { channel_id: "c9" });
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
    await evening.work();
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
    await evening.changeTarget(target, { channel_id: "c9" });
    evening.at(70);
    await evening.work();
    expect(evening.discord.in("c9")).toHaveLength(1);
  });

  it("posts a stream whose alert was refused once the streamer gives the permission, and takes the problem away", async () => {
    evening.follow("1");
    evening.discord.rules.closed.add("c1");
    await evening.goesLive(stream("s1"));
    for (let at = 1; at < 45; at++) {
      evening.at(at);
      await evening.work();
    }
    expect([...evening.db.problems]).toEqual(["1 missing_permission target-1"]);
    expect(evening.discord.requests).toEqual(["POST c1", "POST c1", "POST c1"]);
    evening.discord.rules.closed.clear();
    evening.at(45);
    await evening.work();
    expect(evening.message("1")).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("is live on Twitch") });
    expect([...evening.db.problems]).toEqual([]);
    evening.at(60);
    await evening.stops("s1", 60);
    expect(evening.message("1").text).toContain("was live for 1h\n");
  });

  it("posts a stream whose channel was deleted right away in the one that is picked, also when another stream was on before", async () => {
    const target = evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.discord.rules.deletedChannels.add("c1");
    evening.at(60);
    await evening.stops("s1", 60);
    evening.at(65);
    await evening.goesLive(stream("s2", 65));
    evening.at(66);
    await evening.changeTarget(target, { channel_id: "c9" });
    await evening.work();
    expect(evening.discord.in("c9")).toMatchObject([{ pinged: ["everyone"], text: expect.stringContaining("is live on Twitch") }]);
    expect([...evening.db.problems]).toEqual([]);
  });

  it("says why, and not that Discord was away, when the channel stays closed for a whole stream", async () => {
    evening.follow("1");
    evening.discord.rules.closed.add("c1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    await evening.stops("s1", 60);
    expect(evening.db.posts[0]?.state).toBe("failed");
    expect([...evening.db.problems]).toEqual(["1 missing_permission target-1"]);
  });

  it("doesn't post a refused alert any more when it was switched off, also when it is on again later", async () => {
    const target = evening.follow("1");
    evening.discord.rules.closed.add("c1");
    await evening.goesLive(stream("s1"));
    evening.discord.rules.closed.clear();
    evening.at(5);
    await evening.changeTarget(target, { enabled: false });
    await evening.changeTarget(target, { enabled: true });
    evening.at(20);
    await evening.work();
    expect(evening.messages("1")).toEqual([]);
    expect(evening.db.posts[0]?.state).toBe("failed");
  });

  for (const [what, change] of [
    ["another channel is picked", () => evening.changeTarget(evening.db.targets[0]!, { channel_id: "c9" })],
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
      await change();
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
    await evening.changeTarget(target, { channel_id: "c9" });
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
