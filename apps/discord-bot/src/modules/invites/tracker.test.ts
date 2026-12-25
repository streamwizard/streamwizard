import { beforeEach, describe, expect, it } from "bun:test";
import { createInviteTracker } from "./tracker";
import { DELAYS, FakeClock, FakeServer, GUILD, randomFrom, VANITY } from "./test-support";

let clock: FakeClock;
let server: FakeServer;

beforeEach(() => {
  clock = new FakeClock();
  server = new FakeServer(clock, randomFrom(7));
});

const wait = (seconds: number) => clock.run(clock.now + seconds * 1000);
/** The tracker has its first list. */
async function begin(...codes: string[]) {
  for (const code of codes) server.addLink(code);
  void server.tracker.refresh(GUILD);
  await wait(5);
}
const answers = () => Object.fromEntries(server.saved.map((join) => [join.discordUserId, join.code]));

describe("somebody joins", () => {
  it("records the link they came through", async () => {
    await begin("bio", "panel");
    server.join("panel", "ann");
    await clock.run();
    expect(answers()).toEqual({ ann: "panel" });
  });

  it("knows the server's own address", async () => {
    server.addLink(VANITY, { uses: 812, vanity: true });
    await begin("bio");
    server.join(VANITY, "ann");
    await clock.run();
    expect(answers()).toEqual({ ann: VANITY });
  });

  it("knows a link that went away with its last use, told about or not", async () => {
    await begin("bio");
    server.addLink("once", { maxUses: 1, told: true });
    await wait(30);
    server.join("once", "ann");
    await wait(30);
    expect(answers()).toEqual({ ann: "once" });
  });

  it("asks a second time when no count went up, and then says unknown", async () => {
    await begin("bio");
    server.join(null, "ann");
    await clock.run();
    expect(answers()).toEqual({ ann: null });
    expect(server.asked).toBe(3);
  });

  it("counts somebody who comes back as a new join", async () => {
    await begin("bio", "panel");
    server.join("bio", "ann");
    await wait(30);
    await server.tracker.left(GUILD, "ann");
    await wait(30);
    server.join("panel", "ann");
    await clock.run();
    expect(server.saved.map((join) => join.code)).toEqual(["bio", "panel"]);
    expect(server.left.map((leave) => leave.discordUserId)).toEqual(["ann"]);
  });

  it("saves a leave together with the join when they are gone before the answer", async () => {
    await begin("bio");
    server.join("bio", "ann");
    await clock.run(clock.now + DELAYS.event[1] + 10);
    await server.tracker.left(GUILD, "ann");
    await clock.run();
    expect(server.saved).toMatchObject([{ discordUserId: "ann", code: "bio", leftAt: expect.any(Date) }]);
    expect(server.left).toEqual([]);
  });

  it("keeps the leave of somebody it never saw join, also with the tracker off", async () => {
    server.on = false;
    await server.tracker.left(GUILD, "ann");
    expect(server.left).toMatchObject([{ discordUserId: "ann" }]);
  });
});

describe("many people at once", () => {
  it("knows ten people through one link, and doesn't guess with two", async () => {
    await begin("bio", "panel");
    for (let index = 0; index < 10; index++) server.join("bio");
    await wait(60);
    expect(server.score()).toMatchObject({ joins: 10, right: 10 });

    for (let index = 0; index < 10; index++) server.join(index % 2 ? "bio" : "panel");
    await clock.run();
    expect(server.score()).toMatchObject({ joins: 20, right: 10, unknown: 10, wrong: 0 });
    // How many each link brought in is certain, though.
    expect(server.crowds.map(({ links }) => Object.fromEntries(links))).toEqual([{ bio: 5, panel: 5 }]);
    expect(server.score()).toMatchObject({ counted: 10, miscounted: 0 });
  });

  it("keeps a leave out of a crowd as a leave without a link, before the answer and after it", async () => {
    await begin("bio", "panel");
    for (const [code, person] of [["bio", "ann"], ["panel", "bob"], ["bio", "cas"]] as const) server.join(code, person);
    await clock.run(clock.now + DELAYS.event[1] + 10);
    await server.tracker.left(GUILD, "ann");
    await wait(30);
    await server.tracker.left(GUILD, "bob");
    await clock.run();
    expect(server.saved.find((join) => join.discordUserId === "ann")).toMatchObject({ code: null, leftAt: expect.any(Date) });
    expect(server.left.map((leave) => leave.discordUserId)).toEqual(["bob"]);
    expect(server.score()).toMatchObject({ unknown: 3, counted: 3 });
  });

  it("counts a crowd for its links too when somebody in it came in without one", async () => {
    await begin("bio", "panel");
    for (const code of ["bio", "bio", "panel", null]) server.join(code);
    await clock.run();
    expect(server.score()).toMatchObject({ unknown: 3, noLink: 1, counted: 3, miscounted: 0 });
    expect(server.crowds.map(({ joinedAt, links }) => [joinedAt.length, Object.fromEntries(links)])).toEqual([[4, { bio: 2, panel: 1 }]]);
  });

  it("gets 500 people in 20 seconds with a handful of requests", async () => {
    await begin("bio", "panel");
    const before = server.asked;
    for (let index = 0; index < 500; index++) clock.at(clock.now + index * 40, () => void server.join("bio"));
    await clock.run();
    expect(server.score()).toMatchObject({ joins: 500, wrong: 0, missing: 0 });
    expect(server.score().right).toBeGreaterThan(490);
    expect(server.asked - before).toBeLessThan(15);
  });

  it("spends most of its time not asking when the answers are slow", async () => {
    server = new FakeServer(clock, randomFrom(7), { ...DELAYS, answer: [4000, 4000] });
    for (let index = 0; index < 1000; index++) server.addLink(`link${index}`);
    void server.tracker.refresh(GUILD);
    await wait(10);
    for (let index = 0; index < 60; index++) clock.at(clock.now + index * 1000, () => void server.join("link500"));
    await clock.run();
    expect(server.score()).toMatchObject({ joins: 60, wrong: 0, missing: 0 });
    // A minute of joins, with four seconds of asking and at least twelve of rest each time.
    expect(server.asked).toBeLessThan(8);
  });
});

describe("when Discord doesn't say", () => {
  it("guesses nothing without Manage Server, and says so on the dashboard", async () => {
    server.allowed = false;
    await begin("bio");
    server.join("bio", "ann");
    await clock.run();
    expect(answers()).toEqual({ ann: null });
    expect(server.access).toEqual([false, false]);
    expect(server.lists).toEqual([]);
  });

  it("starts from a new list when the permission is there again", async () => {
    await begin("bio");
    server.allowed = false;
    server.join("bio", "ann");
    await wait(30);
    server.allowed = true;
    void server.tracker.refresh(GUILD);
    await wait(5);
    server.join("bio", "bob");
    await clock.run();
    expect(answers()).toEqual({ ann: null, bob: "bio" });
    expect(server.access).toEqual([true, false, true]);
  });

  it("asks again after an error, and still knows the link", async () => {
    await begin("bio");
    server.failures = [new Error("Discord is away"), new Error("Discord is away")];
    server.join("bio", "ann");
    await clock.run();
    expect(answers()).toEqual({ ann: "bio" });
    // Once per outage, not once per try.
    expect(server.errors).toHaveLength(1);
  });

  it("waits as long as Discord asks for", async () => {
    const tracker = createInviteTracker({ ...server.deps(), retryAfter: () => 20_000 });
    server.tracker = tracker;
    await begin("bio");
    server.failures = [new Error("Slow down")];
    server.join("bio", "ann");
    const asked = server.asked;
    await wait(15);
    expect(server.asked).toBe(asked + 1);
    await clock.run();
    expect(server.asked).toBe(asked + 2);
    expect(answers()).toEqual({ ann: "bio" });
  });

  it("writes people down as unknown when an outage takes too long", async () => {
    await begin("bio");
    server.failures = Array.from({ length: 50 }, () => new Error("Discord is away"));
    server.join("bio", "ann");
    await wait(150);
    expect(answers()).toEqual({ ann: null });
  });

  it("compares nothing while the connection is down: the joins are still to come", async () => {
    await begin("bio");
    server.connected = false;
    server.join("bio", "ann");
    const asked = server.asked;
    await wait(20);
    expect(server.saved).toEqual([]);
    expect(server.asked).toBe(asked);
    server.connected = true;
    await clock.run();
    expect(answers()).toEqual({ ann: "bio" });
  });

  it("reports it when nobody can say whether a server has the tracker on", async () => {
    server.tracker = createInviteTracker({
      ...server.deps(),
      isOn: async () => {
        throw new Error("The database is away");
      },
    });
    server.join(null, "ann");
    await server.tracker.voiceLinkMade(GUILD, server.addLink("voiceA", { maxUses: 1 }));
    await clock.run();
    expect(server.errors).toHaveLength(2);
    expect(server.tracker.servers()).toEqual([]);
  });
});

describe("saving", () => {
  it("tries again, and keeps the order", async () => {
    await begin("bio");
    server.savingFails = 2;
    server.join("bio", "ann");
    await wait(5);
    const leaving = server.tracker.left(GUILD, "ann");
    expect(server.saved).toEqual([]);
    await clock.run();
    await leaving;
    expect(answers()).toEqual({ ann: "bio" });
    expect(server.left).toHaveLength(1);
    expect(server.errors).toEqual([]);
  });

  it("reports what it couldn't save and goes on", async () => {
    await begin("bio");
    server.savingFails = 3;
    server.join("bio", "ann");
    await wait(30);
    server.join("bio", "bob");
    await clock.run();
    expect(answers()).toEqual({ bob: "bio" });
    expect(server.errors).toHaveLength(1);
  });

  describe("a crowd", () => {
    const comeIn = async () => {
      await begin("bio", "panel");
      for (const code of ["bio", "bio", "panel"]) server.join(code);
    };

    it("tries again, after the joins it is about", async () => {
      server.savingFails = 2;
      server.savingCrowdFails = 2;
      await comeIn();
      await clock.run();
      expect(server.score()).toMatchObject({ joins: 3, unknown: 3, counted: 3, missing: 0 });
      expect(server.errors).toEqual([]);
    });

    it("leaves its people unknown when it can't be saved", async () => {
      server.savingCrowdFails = 3;
      await comeIn();
      await clock.run();
      expect(server.score()).toMatchObject({ joins: 3, unknown: 3, counted: 0, missing: 0 });
      expect(server.errors).toHaveLength(1);
    });

    it("isn't counted when one of its joins couldn't be saved", async () => {
      server.savingFails = 3;
      await comeIn();
      await clock.run();
      expect(server.score()).toMatchObject({ joins: 3, unknown: 2, counted: 0, missing: 1 });
      expect(server.errors).toHaveLength(1);
    });
  });

  it("saves the whole list only when something changed", async () => {
    await begin("bio");
    for (let round = 0; round < 3; round++) {
      void server.tracker.refresh(GUILD);
      await wait(600);
    }
    expect(server.lists).toHaveLength(1);
    server.join("bio");
    await wait(60);
    void server.tracker.refresh(GUILD);
    await clock.run();
    expect(server.lists).toHaveLength(2);
  });

  it("saves links as they come and go", async () => {
    await begin("bio");
    server.addLink("fresh", { told: true });
    await wait(5);
    server.deleteLink("fresh");
    await clock.run();
    expect([...server.links.keys()]).toEqual(["fresh"]);
    expect(server.gone).toEqual(["fresh"]);
  });
});

describe("links for a temporary voice channel", () => {
  it("count as one, so two people through two of them are known", async () => {
    await begin("bio");
    for (const code of ["voiceA", "voiceB"]) await server.tracker.voiceLinkMade(GUILD, server.addLink(code, { maxUses: 1 }));
    server.join("voiceA", "ann");
    server.join("voiceB", "bob");
    await clock.run();
    expect(server.links.get("voiceA")).toEqual({ source: "voice" });
    expect(Object.values(answers()).every((code) => code?.startsWith("voice"))).toBe(true);
  });

  it("count as one in a crowd too", async () => {
    await begin("bio");
    for (const code of ["voiceA", "voiceB"]) await server.tracker.voiceLinkMade(GUILD, server.addLink(code, { maxUses: 1 }));
    for (const code of ["voiceA", "voiceB", "bio"]) server.join(code);
    await clock.run();
    const [crowd] = server.crowds;
    expect([...crowd!.links].map(([code, people]) => [code.replace(/[AB]$/, ""), people]).sort()).toEqual([["bio", 1], ["voice", 2]]);
  });

  it("aren't followed in a server without the tracker", async () => {
    server.on = false;
    await server.tracker.voiceLinkMade(GUILD, server.addLink("voiceA", { maxUses: 1 }));
    expect(server.links.size).toBe(0);
    expect(server.tracker.servers()).toEqual([]);
  });
});

describe("on, off and restarts", () => {
  it("does nothing in a server that has it off", async () => {
    server.on = false;
    await begin("bio");
    server.join("bio");
    await clock.run();
    expect(server.asked).toBe(0);
    expect(server.saved).toEqual([]);
  });

  it("saves no links any more from the moment it is off", async () => {
    await begin("bio");
    server.on = false;
    server.addLink("fresh", { told: true });
    server.deleteLink("bio");
    await clock.run();
    expect(server.links.size).toBe(0);
    expect(server.gone).toEqual([]);
  });

  it("stops when it goes off, and starts from a new list when it is on again", async () => {
    await begin("bio");
    server.on = false;
    server.tracker.forget(GUILD);
    server.join("bio", "ann");
    await wait(30);
    server.on = true;
    void server.tracker.refresh(GUILD);
    await wait(30);
    server.join("bio", "bob");
    await clock.run();
    expect(answers()).toEqual({ bob: "bio" });
  });

  it("gives nobody the use of who came in just before it started", async () => {
    server.delays.count = [900, 900];
    server.addLink("bio");
    // Nobody tells the bot about this one: it wasn't there yet.
    const { tracker } = server;
    server.tracker = createInviteTracker({ ...server.deps(), isOn: async () => false });
    server.join("bio", "ann");
    server.tracker = tracker;
    void tracker.refresh(GUILD);
    await wait(10);
    server.join(null, "bob");
    await clock.run();
    expect(answers()).toEqual({ bob: null });
    expect(server.crowds).toEqual([]);
  });

  it("gives nobody the uses from a gap in Discord's events", async () => {
    await begin("bio", "panel");
    server.join("bio", "ann");
    await clock.run(clock.now + DELAYS.event[1] + 10);
    void server.tracker.startOver(GUILD);
    await wait(30);
    server.join("panel", "bob");
    await clock.run();
    expect(answers()).toEqual({ ann: null, bob: "panel" });
  });

  it("takes one last look when the bot stops, and saves everybody", async () => {
    await begin("bio");
    server.join("bio", "ann");
    await clock.run(clock.now + 950);
    const stopping = server.tracker.stop();
    await clock.run();
    await stopping;
    expect(server.score()).toMatchObject({ joins: 1, wrong: 0, missing: 0 });
    const asked = server.asked;
    void server.tracker.refresh(GUILD);
    await clock.run();
    expect(server.asked).toBe(asked);
  });

  it("is done within 5 seconds when it stops, also while Discord is slow", async () => {
    const slow = new FakeServer(clock, randomFrom(9), { ...DELAYS, answer: [60_000, 60_000] });
    const from = clock.now;
    let done = Infinity;
    const round = slow.tracker.refresh(GUILD);
    void Promise.all([round, slow.tracker.stop()]).then(() => (done = clock.now - from));
    await clock.run();
    expect(done).toBeLessThanOrEqual(5000);
  });

  it("gives the same answers in two bots during a deploy", async () => {
    const other = new FakeServer(clock, randomFrom(8));
    const deps = other.deps();
    // The new bot sees the same server, and starts in the middle.
    const next = createInviteTracker({ ...deps, listLinks: (guildId) => server.deps().listLinks(guildId) });
    await begin("bio", "panel");
    void next.refresh(GUILD);
    await wait(5);
    const ann = { discordUserId: "ann", joinedAt: new Date(clock.now) };
    server.join("panel", "ann");
    await clock.run(clock.now + DELAYS.event[1] + 10);
    void next.joined(GUILD, ann);
    await clock.run();
    expect(server.saved).toMatchObject([ann]);
    expect(other.saved).toMatchObject([ann]);
    expect([server.saved[0]!.code, other.saved[0]!.code]).toEqual(["panel", "panel"]);
  });
});
