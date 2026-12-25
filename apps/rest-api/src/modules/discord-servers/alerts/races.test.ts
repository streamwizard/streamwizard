import { describe, expect, it } from "bun:test";
import type { DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";
import { setUpEvening, stream } from "./evening.fixture";

// Two copies of rest-api run side by side during a deploy, and one of them
// stops: what one leaves behind, and what both do at the same moment.

const evening = setUpEvening();

describe("a process stops while it posts", () => {
  it("is posted by the other one when Discord never got it", async () => {
    evening.follow("1");
    await evening.crashWhilePosting(stream("s1"), "ignored");
    expect(evening.messages("1")).toEqual([]);

    evening.at(0.5);
    await evening.work();
    expect(evening.messages("1")).toEqual([]);
    evening.at(1);
    await Promise.all([evening.work(), evening.work(), evening.goesLive(stream("s1"))]);
    expect(evening.message("1")).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("Chess night") });
  });

  it("isn't posted again when Discord did get it", async () => {
    evening.follow("1");
    await evening.crashWhilePosting(stream("s1"), "lost");
    evening.at(1);
    await evening.work();
    await evening.changes({ title: "Finals" });
    expect(evening.message("1").text).toContain("Finals");
  });

  it("still says it ended when the stream was over before anyone could look", async () => {
    evening.follow("1");
    await evening.crashWhilePosting(stream("s1"), "lost");
    evening.at(1);
    await evening.stops("s1", 1);
    await evening.work();
    expect(evening.message("1").text).toContain("was live for 1m\n");
  });

  it("says nothing any more about a stream that was over before anyone could post it", async () => {
    evening.follow("1");
    await evening.crashWhilePosting(stream("s1"), "ignored");
    evening.at(1);
    await evening.stops("s1", 1);
    await evening.work();
    expect(evening.messages("1")).toEqual([]);
    expect(evening.db.posts[0]?.state).toBe("failed");
  });
});

describe("a post that got through while Discord's answer was lost", () => {
  const isUnsure = async (values = {}) => {
    const target = evening.follow("1", values);
    evening.discord.rules.instead = () => "unsure";
    await evening.goesLive(stream("s1"));
    evening.discord.rules.instead = () => null;
    return target;
  };

  for (const [what, change] of [
    ["the alert is switched off", (target: DiscordAlertTarget) => void (target.enabled = false)],
    ["all alerts are switched off", (target: DiscordAlertTarget) => void evening.db.ended.add(target.guild_id)],
    ["the channel is no longer followed", () => void ((evening.db.targets.length = 0), (evening.db.posts[0]!.target_id = null))],
    ["another channel is picked", (target: DiscordAlertTarget) => evening.changeTarget(target, { channel_id: "c9" })],
  ] as const) {
    for (const lookAt of [1, 30]) {
      it(`still ends when ${what} before the next try, ${lookAt} minutes later`, async () => {
        await change(await isUnsure());
        evening.at(lookAt);
        await evening.work();
        evening.at(60);
        await evening.stops("s1", 60);
        expect(evening.message("1").text).toContain("was live for 1h\n");
        expect(evening.discord.in("c9")).toEqual([]);
        expect([...evening.db.problems]).toEqual([]);
      });
    }
  }

  for (const [onEnd, texts] of [["update", ["was live for 1h"]], ["delete", []], ["keep", ["is live on Twitch"]]] as const) {
    it(`is found and ended when Discord was away until after the stream (${onEnd})`, async () => {
      await isUnsure({ on_end: onEnd });
      evening.discord.rules.instead = () => new Response("<html>", { status: 503 });
      for (const at of [1, 10, 30]) {
        evening.at(at);
        await evening.work();
      }
      evening.at(60);
      await evening.stops("s1", 60);
      evening.discord.rules.instead = () => null;
      evening.at(180);
      await evening.work();
      expect(evening.messages("1").map(({ text }) => texts.find((part) => text.includes(part)))).toEqual([...texts]);
      expect(evening.db.posts[0]?.state).toBe("ended");
    });
  }

  it("goes on as one post when Discord is back after half an hour", async () => {
    await isUnsure();
    evening.at(30);
    await evening.work();
    await evening.changes({ title: "Finals" });
    expect(evening.message("1")).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("Finals") });
  });

  it("goes to the channel that is picked when it didn't get through after all", async () => {
    const target = await isUnsure();
    evening.discord.clear("c1");
    await evening.changeTarget(target, { channel_id: "c9" });
    evening.at(1);
    await evening.work();
    expect([evening.messages("1").length, evening.discord.in("c9").length]).toEqual([0, 1]);
    evening.at(60);
    await evening.stops("s1", 60);
    expect(evening.discord.in("c9")[0]?.text).toContain("was live for 1h\n");
  });
});

describe("a process stopped while it posted, and the stream starts again", () => {
  it("is one post, for the stream that is on", async () => {
    evening.follow("1");
    await evening.crashWhilePosting(stream("s1"), "ignored");
    evening.at(1);
    await evening.goesLive(stream("s2", 1, { title: "Second try" }));
    await evening.work();
    expect(evening.message("1")).toMatchObject({ pinged: ["everyone"], text: expect.stringContaining("Second try") });
  });

  it("is a new post when the first was left behind a while ago", async () => {
    evening.follow("1");
    await evening.crashWhilePosting(stream("s1"), "ignored");
    evening.at(4);
    await evening.goesLive(stream("s2", 4, { title: "Second try" }));
    await evening.work();
    expect(evening.message("1").text).toContain("Second try");
  });

  it("isn't posted any more when the alert was switched off in between", async () => {
    const target = evening.follow("1");
    await evening.crashWhilePosting(stream("s1"), "ignored");
    target.enabled = false;
    evening.at(1);
    await evening.work();
    expect(evening.messages("1")).toEqual([]);
    expect([...evening.db.problems]).toEqual([]);
  });
});

describe("a stream that many servers follow, while Discord is slow", () => {
  const servers = Array.from({ length: 12 }, (_, i) => String(i + 1));
  const whoPosted = () => servers.filter((guildId) => evening.messages(guildId).length > 0);
  /** The first servers wait for Discord, and the others for them. */
  const startSlowly = async () => {
    const targets = servers.map((guildId) => evening.follow(guildId, { ping: null }));
    const turns = evening.holdTurns();
    const start = evening.goesLive(stream("s1"));
    while (evening.db.posts.length < 8) await Bun.sleep(1);
    return { targets, finish: () => (turns.release(), start) };
  };

  it("starts in no other server once the stream is over", async () => {
    const { finish } = await startSlowly();
    evening.at(0.5);
    await evening.stops("s1", 0.5);
    await finish();
    expect(whoPosted()).toEqual(servers.slice(0, 8));
    evening.at(2);
    await evening.work();
    for (const guildId of whoPosted()) expect(evening.message(guildId).text).toContain("was live");
  });

  it("starts in no server that switched its alert off in the meantime, and in the channel that was picked", async () => {
    const { targets, finish } = await startSlowly();
    evening.at(2);
    await evening.changeTarget(targets[9]!, { enabled: false });
    await evening.changeTarget(targets[10]!, { channel_id: "c99" });
    await finish();
    expect(whoPosted()).toEqual([...servers.slice(0, 9), "12"]);
    expect(evening.discord.in("c99")).toHaveLength(1);
  });
});

describe("two things at the same moment", () => {
  it("ends a post whose stream stopped while it was being changed", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    const edit = evening.discord.holdNextEdit();
    const change = evening.changes({ title: "Finals" });
    await edit.arrived;
    await evening.stops("s1", 60);
    edit.release();
    await change;
    expect(evening.message("1").text).toBe("### Finals\n**Ann** was live for 1h\nChess");
  });

  it("ends that post too when Discord's answer about the change got lost", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    const edit = evening.discord.holdNextEdit();
    evening.discord.rules.instead = () => "unsure";
    const change = evening.changes({ title: "Finals" });
    await edit.arrived;
    evening.discord.rules.instead = () => null;
    await evening.stops("s1", 60);
    edit.release();
    await change;
    expect(evening.message("1").text).toBe("### Finals\n**Ann** was live for 1h\nChess");
  });

  it("goes on trying to end that post when Discord is down right after the change", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    const edit = evening.discord.holdNextEdit();
    const change = evening.changes({ title: "Finals" });
    await edit.arrived;
    await evening.stops("s1", 60);
    evening.discord.rules.instead = () => new Response("<html>", { status: 502 });
    edit.release();
    await change;
    expect(evening.message("1").text).toContain("is live on Twitch");
    evening.discord.rules.instead = () => null;
    evening.at(61);
    await evening.work();
    expect(evening.message("1").text).toBe("### Finals\n**Ann** was live for 1h\nChess");
  });

  for (const onEnd of ["update", "delete"]) {
    it(`shows the stream again when it came back while its end was being written (${onEnd})`, async () => {
      evening.follow("1", { on_end: onEnd });
      await evening.goesLive(stream("s1"));
      evening.at(60);
      const ending = evening.discord.holdNextEdit();
      const stop = evening.stops("s1", 60);
      await ending.arrived;
      await evening.goesLive(stream("s2", 60));
      ending.release();
      await stop;
      evening.at(61);
      evening.onTwitch = [stream("s2", 60)];
      await evening.newPoll()();
      expect(evening.message("1").text).toContain("is live on Twitch");
    });
  }

  it("stays one message when the end is done just before the stream goes on in it", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    const [ending, goingOn] = [evening.discord.holdNextEdit(), evening.discord.holdNextEdit()];
    const stop = evening.stops("s1", 60);
    await ending.arrived;
    const start = evening.goesLive(stream("s2", 60));
    await goingOn.arrived;
    ending.release();
    await stop;
    goingOn.release();
    await start;
    expect(evening.message("1").text).toContain("is live on Twitch");
    expect(evening.db.posts.map((post) => [post.stream_id, post.state])).toEqual([["s2", "live"]]);
  });
});
