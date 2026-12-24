import { describe, expect, it } from "bun:test";
import { OWN_SERVER, reported, setUpEvening, stream } from "./evening.fixture";

// Whole evenings of a channel that servers follow, when nothing goes wrong.

const evening = setUpEvening();

describe("a stream starts", () => {
  it("is posted once in every server that follows the channel, with the ping each one chose", async () => {
    evening.follow("1");
    evening.follow("2", { ping: null, text: "Come and watch {title}" });
    evening.follow("3", { broadcaster_id: "bob" });
    await evening.goesLive(stream("s1"));

    expect(evening.message("1").text).toBe("@everyone\nAnn is live!\n### Chess night\n**Ann** is live on Twitch\nChess");
    expect(evening.message("1").pinged).toEqual(["everyone"]);
    expect(evening.message("2").text).toStartWith("Come and watch Chess night\n");
    expect(evening.message("2").pinged).toEqual([]);
    expect(evening.messages("3")).toEqual([]);
  });

  it("is posted once however often we hear it, in both processes and from the poll", async () => {
    evening.follow("1");
    evening.onTwitch = [stream("s1")];
    const [one, other] = [evening.newPoll(), evening.newPoll()];
    await Promise.all([evening.goesLive(stream("s1")), evening.goesLive(stream("s1")), one(), other()]);
    evening.at(1);
    await Promise.all([evening.goesLive(stream("s1")), one(), other(), evening.work()]);
    expect(evening.message("1").edits).toBe(0);
  });

  it("is found by the poll for a channel without a StreamWizard account", async () => {
    evening.follow("1");
    evening.onTwitch = [stream("s1")];
    await evening.newPoll()();
    expect(evening.message("1").pinged).toEqual(["everyone"]);
  });

  it("isn't news from before the channel was followed, or from over an hour ago", async () => {
    evening.follow("1", { post_from: "2027-03-01T19:00:30.000Z" });
    evening.follow("2");
    await evening.goesLive(stream("s1"));
    expect(evening.messages("1")).toEqual([]);
    expect(evening.messages("2")).toHaveLength(1);

    evening.follow("3");
    evening.onTwitch = [stream("s1")];
    evening.at(60);
    await evening.newPoll()();
    expect(evening.messages("3")).toEqual([]);
  });

  it("never posts in StreamWizard's own server, which has its own posts", async () => {
    evening.follow(OWN_SERVER);
    await evening.goesLive(stream("s1"));
    expect(evening.discord.requests).toEqual([]);
    expect(evening.db.posts).toEqual([]);
    expect(reported).not.toHaveBeenCalled();
  });
});

describe("while it runs", () => {
  it("shows a new title and category without another ping", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(30);
    await evening.changes({ title: "Finals", category: "Go" });
    expect(evening.message("1")).toMatchObject({ edits: 1, pinged: ["everyone"] });
    expect(evening.message("1").text).toBe("Ann is live!\n### Finals\n**Ann** is live on Twitch\nGo");
    await evening.changes({ title: "Finals", category: "Go" });
    expect(evening.message("1").edits).toBe(1);
  });

  it("keeps the new title while Twitch's list still has the old one, and takes a change that only the list has", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    await evening.goesLive(stream("s1"));
    evening.at(3);
    await evening.changes({ title: "Finals" });
    evening.onTwitch = [stream("s1")];
    evening.at(4);
    await poll();
    expect(evening.message("1").text).toContain("Finals");

    evening.onTwitch = [stream("s1", 0, { title: "After party" })];
    evening.at(8);
    await poll();
    expect(evening.message("1").text).toContain("After party");
  });

  it("starts with the game's cover, then shows the stream itself with a new picture every 10 minutes", async () => {
    evening.follow("1");
    evening.onTwitch = [stream("s1")];
    const polls = [evening.newPoll(), evening.newPoll()];
    await evening.goesLive(stream("s1"));
    expect(evening.message("1").picture).toBe("https://static-cdn.jtvnw.net/ttv-boxart/42-285x380.jpg");

    const editedAt: number[] = [];
    const pictures = new Set<string | null>();
    for (let at = 1; at <= 26; at++) {
      const before = evening.message("1").edits;
      evening.at(at);
      for (const poll of polls) await poll();
      if (evening.message("1").edits > before) editedAt.push(at);
      pictures.add(evening.message("1").picture);
    }
    expect(editedAt).toEqual([5, 15, 25]);
    expect(evening.message("1").edits).toBe(3);
    expect(pictures.size).toBe(4);
    expect(evening.message("1").picture).toStartWith("https://static-cdn.jtvnw.net/previews-ttv/live_user_ann-1280x720.jpg?t=");
  });

  it("leaves a title alone that changed while the channel was offline", async () => {
    evening.follow("1");
    await evening.changes({ title: "Tomorrow at 8" });
    expect(evening.discord.requests).toEqual([]);
  });
});

describe("the end", () => {
  it("says how long it was, deletes the post, or leaves it, as each server chose", async () => {
    evening.follow("1");
    evening.follow("2", { on_end: "delete" });
    evening.follow("3", { on_end: "keep" });
    await evening.goesLive(stream("s1"));
    evening.at(180);
    await evening.stops("s1", 180);
    expect(evening.message("1").text).toBe("### Chess night\n**Ann** was live for 3h\nChess");
    expect(evening.message("3").edits).toBe(0);

    // First the end is shown, in case the stream comes back.
    expect(evening.message("2").text).toContain("was live for 3h");
    evening.at(191);
    await evening.work();
    expect(evening.messages("2")).toHaveLength(1);
    evening.at(192);
    await evening.work();
    expect(evening.messages("2")).toEqual([]);
    expect(evening.db.posts.map((post) => post.state)).toEqual(["ended", "ended", "ended"]);
  });

  it("is written once when both processes hear it, and stays as it is after that", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    await Promise.all([evening.stops("s1", 60), evening.stops("s1", 60), evening.work()]);
    evening.at(61);
    await Promise.all([evening.stops("s1", 61), evening.changes({ title: "Offline now" }), evening.goesLive(stream("s1"))]);
    expect(evening.message("1")).toMatchObject({ edits: 1 });
    expect(evening.message("1").text).toContain("was live for 1h\n");
  });

  it("is seen by the poll after three looks without the stream, and counts from the first", async () => {
    evening.follow("1");
    const poll = evening.newPoll();
    evening.onTwitch = [stream("s1")];
    await poll();
    evening.onTwitch = [];
    for (const at of [60, 61]) {
      evening.at(at);
      await poll();
    }
    // It was only left out of two answers.
    evening.onTwitch = [stream("s1")];
    evening.at(62);
    await poll();
    evening.onTwitch = [];
    for (const at of [120, 121]) {
      evening.at(at);
      await poll();
    }
    expect(evening.message("1").text).toContain("is live on Twitch");
    evening.at(122);
    await poll();
    expect(evening.message("1").text).toContain("was live for 2h\n");
  });
});

describe("the stream drops and comes back", () => {
  for (const onEnd of ["update", "delete", "keep"]) {
    it(`goes on in the same message within 10 minutes, without a second ping (${onEnd})`, async () => {
      evening.follow("1", { on_end: onEnd });
      const poll = evening.newPoll();
      await evening.goesLive(stream("s1"));
      const { id } = evening.message("1");
      evening.at(60);
      await evening.stops("s1", 60);
      evening.at(69);
      evening.onTwitch = [stream("s2", 69)];
      await Promise.all([evening.goesLive(stream("s2", 69)), evening.goesLive(stream("s2", 69)), poll(), evening.work()]);
      const { edits } = evening.message("1");
      evening.at(70);
      await poll();
      expect(evening.message("1").edits).toBe(edits);
      evening.at(75);
      await Promise.all([poll(), evening.work()]);
      expect(evening.message("1").id).toBe(id);
      expect(evening.message("1").text).toContain("is live on Twitch");

      evening.at(129);
      await evening.stops("s2", 129);
      evening.at(141);
      await evening.work();
      if (onEnd === "update") expect(evening.message("1").text).toContain("was live for 1h\n");
      else expect(evening.messages("1")).toHaveLength(onEnd === "keep" ? 1 : 0);
    });
  }

  it("is posted in the other channel when that was chosen in between", async () => {
    const target = evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    await evening.stops("s1", 60);
    target.channel_id = "c9";
    evening.at(65);
    await evening.goesLive(stream("s2", 65));
    expect(evening.message("1").text).toContain("was live for 1h\n");
    expect(evening.discord.in("c9")).toHaveLength(1);
  });

  it("is a new stream with a new post after 10 minutes", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    await evening.stops("s1", 60);
    evening.at(71);
    await evening.goesLive(stream("s2", 71));
    expect(evening.messages("1").map(({ text, pinged }) => [text.includes("was live"), pinged])).toEqual([
      [true, ["everyone"]],
      [false, ["everyone"]],
    ]);
  });
});

describe("events that come late or in the wrong order", () => {
  it("ignores the start and the end of a stream before this one", async () => {
    evening.follow("1");
    evening.at(30);
    await evening.goesLive(stream("s2", 30));
    await evening.goesLive(stream("s1", 0));
    await evening.stops("s1", 29);
    await evening.work();
    // Twitch's list can be behind as well.
    evening.onTwitch = [stream("s1", 0, { title: "Warming up" })];
    evening.at(45);
    await evening.newPoll()();
    expect(evening.message("1").text).toContain("### Chess night\n**Ann** is live on Twitch");
    expect(evening.message("1").edits).toBe(0);
  });

  it("ends what ran at that moment when nobody knows which stream it was", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(60);
    await evening.stops(null, -1);
    expect(evening.message("1").text).toContain("is live on Twitch");
    await evening.stops(null, 60);
    expect(evening.message("1").text).toContain("was live for 1h\n");
  });

  it("ends a stream whose end nobody saw once the next one is on", async () => {
    evening.follow("1");
    await evening.goesLive(stream("s1"));
    evening.at(300);
    evening.onTwitch = [stream("s2", 299)];
    await evening.newPoll()();
    await evening.work();
    const [first, second] = evening.messages("1");
    // It was last seen at the start, so it can't have been live for five hours.
    expect(first?.text).toContain("was live for 10m");
    expect(second?.text).toContain("is live on Twitch");
    expect(reported).not.toHaveBeenCalled();
  });
});
