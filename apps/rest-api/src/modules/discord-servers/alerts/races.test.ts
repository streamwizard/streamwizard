import { describe, expect, it } from "bun:test";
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

  for (const how of ["ignored", "lost"] as const) {
    it(`still says it ended when the stream was over before anyone could look (${how})`, async () => {
      evening.follow("1");
      await evening.crashWhilePosting(stream("s1"), how);
      evening.at(1);
      await evening.stops("s1", 1);
      evening.at(2);
      await evening.work();
      await evening.work();
      expect(evening.message("1").text).toContain("was live for 1m\n");
      // Only the message that did get through has pinged.
      expect(evening.message("1").pinged).toEqual(how === "lost" ? ["everyone"] : []);
    });
  }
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

  it("is a new post when the first was left behind too long ago to be sent", async () => {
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
