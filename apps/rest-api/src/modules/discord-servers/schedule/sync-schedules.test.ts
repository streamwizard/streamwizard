import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { DiscordErrorCode, DiscordEventStatus, type DiscordScheduledEvent } from "@repo/discord-api";
import type { DiscordScheduleEvent } from "@repo/supabase/queries/discord/servers/schedule";
import type { ScheduleSegment, UpcomingSchedule } from "@repo/twitch-api";

// The real sync, with a database, a Discord and a Twitch in memory.

const NOW = "2027-03-01T12:00:00.000Z";
const BOT = "111111111111111111";
const TOKEN = `${Buffer.from(BOT).toString("base64")}.x.y`;

const env = { DISCORD_BOT_TOKEN: TOKEN, DISCORD_GUILD_ID: "900" };
mock.module("@/env", () => ({ env }));
const reported = mock((_error: unknown, _context: string) => {});
mock.module("@repo/sentry", () => ({ reportError: reported }));
mock.module("@repo/supabase", () => ({ supabase: {} }));

const twitch = new Map<string, UpcomingSchedule | Error>();
const twitchAsked: string[] = [];
mock.module("@repo/twitch-api", () => ({
  TwitchApi: class {
    schedule: { getUpcoming: () => Promise<UpcomingSchedule> };
    constructor(broadcasterId: string) {
      this.schedule = {
        getUpcoming: async () => {
          twitchAsked.push(broadcasterId);
          const answer = twitch.get(broadcasterId) ?? { segments: [], vacation: null };
          if (answer instanceof Error) throw answer;
          return answer;
        },
      };
    }
  },
}));

const scheduleQueries = await import("@repo/supabase/queries/discord/servers/schedule");
const serverQueries = await import("@repo/supabase/queries/discord/servers/servers");
const problemQueries = await import("@repo/supabase/queries/discord/servers/problems");
const userQueries = await import("@repo/supabase/queries/users/user");
const { syncSchedules } = await import("./sync-schedules");

let rows: DiscordScheduleEvent[] = [];
let problems: string[] = [];
/** Servers with the schedule on, and those where it went off. */
let on: { guildId: string; broadcasterId: string | null }[] = [];
let off: string[] = [];

type Event = DiscordScheduledEvent & { guildId: string };
let events: Event[] = [];
/** What went to Discord, reading aside. */
let sent: string[] = [];
/** Makes Discord answer this to a request instead of doing it. */
let answerInstead: (method: string, path: string) => Response | Error | null = () => null;

const refuse = (status: number, code: number) => Response.json({ message: "Refused", code }, { status });
const isKey = (key: { guild_id: string; twitch_segment_id: string }) => (row: DiscordScheduleEvent) =>
  row.guild_id === key.guild_id && row.twitch_segment_id === key.twitch_segment_id;

function discord(url: string, init: RequestInit = {}): Response {
  const path = url.replace("https://discord.com/api/v10", "");
  const method = init.method ?? "GET";
  const [, guildId = "", eventId] = /^\/guilds\/(\d+)\/scheduled-events(?:\/(\d+))?$/.exec(path) ?? [];
  if (!guildId) throw new Error(`Not a request for events: ${method} ${path}`);
  const { entity_metadata, ...body } = init.body ? JSON.parse(String(init.body)) : {};
  if (method !== "GET") sent.push(`${method} ${guildId} ${body.name ?? eventId}`);
  const answer = answerInstead(method, path);
  if (answer instanceof Error) throw answer;
  if (answer) return answer;

  if (method === "GET") return Response.json(events.filter((event) => event.guildId === guildId));
  if (method === "POST") {
    const made: Event = {
      id: String(events.length + 501),
      guildId,
      creator_id: BOT,
      status: 1,
      description: null,
      entity_metadata,
      ...body,
    };
    events.push(made);
    return Response.json(made);
  }
  const event = events.find((other) => other.id === eventId && other.guildId === guildId);
  if (!event) return refuse(404, DiscordErrorCode.UnknownScheduledEvent);
  if (method === "PATCH") return Response.json(Object.assign(event, body, { entity_metadata }));
  events = events.filter((other) => other !== event);
  return new Response(null, { status: 204 });
}

/** Discord does what these requests ask, but the answer gets lost. */
const loseAnswersTo = (lost: string) => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const answer = discord(url, init);
    if (init?.method === lost) throw new Error("connection lost");
    return answer;
  }) as typeof fetch;
};
const answerAgain = () => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => discord(url, init)) as typeof fetch;
};

const realFetch = globalThis.fetch;
beforeEach(() => {
  setSystemTime(new Date(NOW));
  process.env.DISCORD_BOT_TOKEN = TOKEN;
  answerAgain();
  [rows, problems, events, sent, off] = [[], [], [], [], []];
  on = [{ guildId: "1", broadcasterId: "ann" }];
  answerInstead = () => null;
  twitch.clear();
  twitchAsked.length = 0;
  reported.mockClear();

  spyOn(scheduleQueries, "listScheduleEvents").mockImplementation(async (_, guildId) =>
    rows.filter((row) => row.guild_id === guildId).map((row) => ({ ...row })),
  );
  spyOn(scheduleQueries, "openScheduleEvent").mockImplementation(async (_, key, startsAt) => {
    if (rows.some(isKey(key))) return null;
    const row = rowOf(key.twitch_segment_id, {
      ...key,
      state: "creating",
      starts_at: startsAt,
      claimed_at: new Date().toISOString(),
    });
    rows.push(row);
    return { ...row };
  });
  spyOn(scheduleQueries, "claimStaleScheduleEvent").mockImplementation(async (_, key, before) => {
    const row = rows.find(isKey(key));
    if (row?.state !== "creating" || (row.claimed_at && Date.parse(row.claimed_at) >= before.getTime())) return false;
    row.claimed_at = new Date().toISOString();
    return true;
  });
  spyOn(scheduleQueries, "saveScheduleEvent").mockImplementation(
    async (_, key, { discordEventId, startsAt, fingerprint }) => {
      const saved = {
        state: "ready",
        discord_event_id: discordEventId,
        starts_at: startsAt,
        fingerprint,
        claimed_at: null,
      };
      Object.assign(rows.find(isKey(key)) ?? {}, saved);
    },
  );
  spyOn(scheduleQueries, "markScheduleEventGone").mockImplementation(async (_, key) => {
    Object.assign(rows.find(isKey(key)) ?? {}, { state: "gone", claimed_at: null });
  });
  spyOn(scheduleQueries, "deleteScheduleEvent").mockImplementation(async (_, key) => {
    rows = rows.filter((row) => !isKey(key)(row));
  });
  spyOn(scheduleQueries, "listScheduleEventsToRemove").mockImplementation(async () =>
    rows.filter((row) => off.includes(row.guild_id)),
  );
  spyOn(serverQueries, "listActiveServers").mockImplementation(
    async () =>
      on.map(({ guildId, broadcasterId }) => ({
        server: { guild_id: guildId, user_id: broadcasterId ?? "nobody" },
        broadcasterId,
      })) as never,
  );
  spyOn(userQueries, "getTwitchUsernames").mockImplementation(
    async (_, userIds) => new Map(userIds.map((id) => [id, id])),
  );
  spyOn(problemQueries, "listProblems").mockImplementation(
    async (_, guildId) =>
      problems
        .filter((code) => code.startsWith(`${guildId} `))
        .map((code) => ({ feature: "schedule", code: code.split(" ")[1], subject_id: "" })) as never,
  );
  spyOn(problemQueries, "reportProblem").mockImplementation(
    async (_, { guildId, code }) => void (problems = [...new Set([...problems, `${guildId} ${code}`])]),
  );
  spyOn(problemQueries, "clearProblems").mockImplementation(
    async (_, { guildId, code }) => void (problems = problems.filter((open) => open !== `${guildId} ${code}`)),
  );
});
afterEach(() => {
  mock.restore();
  setSystemTime();
  globalThis.fetch = realFetch;
  delete process.env.DISCORD_BOT_TOKEN;
});

const hoursFromNow = (hours: number) => new Date(Date.parse(NOW) + hours * 3_600_000).toISOString();
const segment = (id: string, hours: number, values: Partial<ScheduleSegment> = {}): ScheduleSegment => ({
  id,
  start_time: hoursFromNow(hours),
  end_time: hoursFromNow(hours + 3),
  title: `Stream ${id}`,
  canceled_until: null,
  category: null,
  is_recurring: false,
  ...values,
});
function rowOf(id: string, values: Partial<DiscordScheduleEvent> = {}): DiscordScheduleEvent {
  return {
    guild_id: "1",
    twitch_segment_id: id,
    state: "ready",
    claimed_at: null,
    discord_event_id: null,
    starts_at: NOW,
    fingerprint: null,
    created_at: NOW,
    updated_at: NOW,
    ...values,
  };
}
const onTwitch = (...segments: ScheduleSegment[]) => void twitch.set("ann", { segments, vacation: null });
const pass = () => syncSchedules(new AbortController().signal);
const names = (guildId = "1") => events.filter((event) => event.guildId === guildId).map((event) => event.name);
const states = () => rows.map((row) => `${row.twitch_segment_id} ${row.state}`);

describe("from the Twitch schedule to events", () => {
  it("makes each stream once, however often it looks", async () => {
    onTwitch(segment("a", 5), segment("b", 30));
    await pass();
    await pass();
    expect(sent).toEqual(["POST 1 Stream a", "POST 1 Stream b"]);
    expect(events[0]).toMatchObject({
      scheduled_start_time: hoursFromNow(5),
      entity_metadata: { location: "https://twitch.tv/ann" },
    });
    expect(states()).toEqual(["a ready", "b ready"]);
  });

  it("two processes at the same moment make one event", async () => {
    onTwitch(segment("a", 5));
    await Promise.all([pass(), pass()]);
    expect(names()).toEqual(["Stream a"]);
  });

  it("two processes make one event of a stream that is moved after it ran, also when one is slower", async () => {
    rows = [rowOf("a", { discord_event_id: "9", starts_at: hoursFromNow(-1) })];
    onTwitch(segment("a", 5));
    let quick: Promise<unknown> = Promise.resolve();
    let lists = 0;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const answer = discord(url, init);
      if ((init?.method ?? "GET") === "GET" && ++lists === 2) await quick;
      return answer;
    }) as typeof fetch;
    quick = pass();
    await Promise.all([quick, pass()]);
    await pass();
    expect(names()).toEqual(["Stream a"]);
  });

  it("changes the event when the stream changes, once", async () => {
    onTwitch(segment("a", 5));
    await pass();
    onTwitch(segment("a", 7, { title: "Another plan" }));
    await pass();
    await pass();
    expect(sent.slice(1)).toEqual(["PATCH 1 Another plan"]);
    expect(events[0]).toMatchObject({ id: "501", scheduled_start_time: hoursFromNow(7) });
    expect(rows[0]?.starts_at).toBe(hoursFromNow(7));
  });

  it("deletes the event of a stream that was canceled or is gone, and makes it again when it's back", async () => {
    onTwitch(segment("a", 5), segment("b", 6));
    await pass();
    onTwitch(segment("a", 5, { canceled_until: hoursFromNow(8) }));
    await pass();
    expect([names(), rows]).toEqual([[], []]);
    onTwitch(segment("a", 5));
    await pass();
    expect(names()).toEqual(["Stream a"]);
  });

  it("deletes the event of a stream that was moved to the past", async () => {
    onTwitch(segment("a", 5));
    await pass();
    onTwitch(segment("a", -1));
    await pass();
    expect([names(), rows]).toEqual([[], []]);
  });

  it("leaves an event alone that has started, and gives a stream that is moved after that a new one", async () => {
    onTwitch(segment("a", 5));
    await pass();
    setSystemTime(new Date(hoursFromNow(5.1)));
    if (events[0]) events[0].status = DiscordEventStatus.Active;
    onTwitch();
    await pass();
    expect(names()).toEqual(["Stream a"]);
    onTwitch(segment("a", 29));
    await pass();
    await pass();
    expect(events.map((event) => event.scheduled_start_time)).toEqual([hoursFromNow(5), hoursFromNow(29)]);
    expect(rows).toHaveLength(1);
  });

  it("leaves an event alone that somebody started early", async () => {
    onTwitch(segment("a", 5));
    await pass();
    if (events[0]) events[0].status = DiscordEventStatus.Active;
    onTwitch();
    await pass();
    onTwitch(segment("a", 6));
    await pass();
    expect(sent).toEqual(["POST 1 Stream a"]);
  });

  it("never makes an event again that somebody deleted in Discord", async () => {
    onTwitch(segment("a", 5));
    await pass();
    events = [];
    await pass();
    onTwitch();
    await pass();
    onTwitch(segment("a", 6, { title: "Changed" }));
    await pass();
    expect(sent).toEqual(["POST 1 Stream a"]);
    expect(states()).toEqual(["a gone"]);
  });

  it("notices it too when that happens while it is changing the event", async () => {
    onTwitch(segment("a", 5));
    await pass();
    onTwitch(segment("a", 6));
    answerInstead = (method) => (method === "PATCH" ? refuse(404, DiscordErrorCode.UnknownScheduledEvent) : null);
    await pass();
    expect(states()).toEqual(["a gone"]);
  });
});

describe("room for events", () => {
  it("has 25 at most, and doesn't swap one for a stream that is added in between", async () => {
    const weeks = Array.from({ length: 30 }, (_, i) => segment(`s${i}`, 10 + i));
    onTwitch(...weeks);
    await pass();
    expect(names()).toEqual(weeks.slice(0, 25).map(({ title }) => title));
    onTwitch(segment("new", 5), ...weeks);
    await pass();
    expect(names()).toHaveLength(25);
    onTwitch(segment("new", 5), ...weeks.slice(1));
    await pass();
    expect(names()).toHaveLength(25);
    expect(names()).toContain("Stream new");
  });

  it("says that the server is full, stops trying, and still changes what is there", async () => {
    onTwitch(segment("a", 5));
    await pass();
    answerInstead = (method) => (method === "POST" ? refuse(400, DiscordErrorCode.MaxScheduledEvents) : null);
    onTwitch(segment("b", 4), segment("c", 4.5), segment("a", 5, { title: "Changed" }));
    await pass();
    expect(sent.slice(1)).toEqual(["PATCH 1 Changed", "POST 1 Stream b"]);
    expect(problems).toEqual(["1 server_full"]);
    expect(states()).toEqual(["a ready"]);

    answerInstead = () => null;
    await pass();
    expect(names()).toEqual(["Changed", "Stream b", "Stream c"]);
    expect(problems).toEqual([]);
  });
});

describe("when something doesn't work", () => {
  it("changes nothing when Twitch can't be asked", async () => {
    onTwitch(segment("a", 5));
    await pass();
    twitch.set("ann", new Error("Twitch is down"));
    await pass();
    expect(names()).toEqual(["Stream a"]);
    expect(states()).toEqual(["a ready"]);
    expect(problems).toEqual([]);
  });

  it("changes nothing when Discord doesn't give its events", async () => {
    onTwitch(segment("a", 5));
    await pass();
    answerInstead = (method) => (method === "GET" ? new Response("busy", { status: 503 }) : null);
    onTwitch(segment("b", 5));
    await pass();
    expect(sent).toHaveLength(1);
    expect(states()).toEqual(["a ready"]);
  });

  it("asks for the permission once a pass, until it works or something else is wrong", async () => {
    onTwitch(segment("a", 5), segment("b", 6));
    answerInstead = (method) => (method === "POST" ? refuse(403, DiscordErrorCode.MissingPermissions) : null);
    await pass();
    expect(sent).toEqual(["POST 1 Stream a"]);
    expect([problems, rows]).toEqual([["1 missing_permission"], []]);

    answerInstead = (method) => (method === "POST" ? refuse(400, DiscordErrorCode.MaxScheduledEvents) : null);
    await pass();
    expect(problems).toEqual(["1 server_full"]);
    answerInstead = () => null;
    await pass();
    expect(names()).toEqual(["Stream a", "Stream b"]);
    expect(problems).toEqual([]);
  });

  it("goes on in the next pass after a rate limit, without a problem", async () => {
    onTwitch(segment("a", 5), segment("b", 6));
    answerInstead = (method) =>
      method === "POST" && sent.length > 1 ? Response.json({ retry_after: 60 }, { status: 429 }) : null;
    await pass();
    expect([names(), problems]).toEqual([["Stream a"], []]);
    answerInstead = () => null;
    await pass();
    expect(names()).toEqual(["Stream a", "Stream b"]);
  });

  it("finds the event back that Discord made without telling us", async () => {
    onTwitch(segment("a", 5));
    loseAnswersTo("POST");
    await pass();
    expect(states()).toEqual(["a creating"]);

    answerAgain();
    await pass(); // too soon: the other process may still be busy with it
    expect(states()).toEqual(["a creating"]);
    setSystemTime(new Date(hoursFromNow(0.2)));
    await pass();
    expect(names()).toEqual(["Stream a"]);
    expect(rows[0]).toMatchObject({ state: "ready", discord_event_id: "501" });
  });

  it("keeps to one event when Discord moved it without telling us", async () => {
    onTwitch(segment("a", 5));
    await pass();
    onTwitch(segment("a", 29));
    loseAnswersTo("PATCH");
    await pass();

    answerAgain();
    setSystemTime(new Date(hoursFromNow(5.1)));
    await pass();
    expect(events.map(({ id, scheduled_start_time }) => [id, scheduled_start_time])).toEqual([
      ["501", hoursFromNow(29)],
    ]);
    expect(rows[0]).toMatchObject({ discord_event_id: "501", starts_at: hoursFromNow(29) });
  });

  it("makes the event again of a stream that is back, when Discord deleted it without telling us", async () => {
    onTwitch(segment("a", 5));
    await pass();
    onTwitch();
    loseAnswersTo("DELETE");
    await pass();
    answerAgain();
    await pass();
    onTwitch(segment("a", 5));
    await pass();
    expect(names()).toEqual(["Stream a"]);
  });

  it("doesn't delete an event that starts while it is busy with another", async () => {
    onTwitch(segment("a", 5), segment("b", 5.001));
    await pass();
    onTwitch();
    setSystemTime(new Date(hoursFromNow(4.999)));
    answerInstead = (method) => {
      if (method === "DELETE") setSystemTime(new Date(hoursFromNow(5.002)));
      return null;
    };
    await pass();
    expect(names()).toEqual(["Stream b"]);
  });

  it("doesn't take the event of somebody else for its own, and makes the one that was never made", async () => {
    const event = { id: "7", guildId: "1", creator_id: "222", name: "Watch party", description: null, status: 1 };
    const [scheduled_start_time, scheduled_end_time] = [hoursFromNow(5), hoursFromNow(8)];
    events = [
      { ...event, scheduled_start_time, scheduled_end_time, entity_metadata: { location: "https://twitch.tv/ann" } },
    ];
    rows = [rowOf("a", { state: "creating", starts_at: hoursFromNow(5), claimed_at: hoursFromNow(-1) })];
    onTwitch(segment("a", 5));
    await pass();
    expect(names()).toEqual(["Watch party", "Stream a"]);
  });

  it("one server, or one event, doesn't hold up the others", async () => {
    on = ["1", "2", "3"].map((guildId) => ({ guildId, broadcasterId: "ann" }));
    onTwitch(segment("a", 5), segment("b", 6));
    answerInstead = (method, path) => {
      if (path.startsWith("/guilds/1/")) return new Error("no network");
      return method === "POST" && path.startsWith("/guilds/2/") && sent.at(-1)?.endsWith("a")
        ? refuse(400, 50035)
        : null;
    };
    await pass();
    expect([names("1"), names("2"), names("3")]).toEqual([[], ["Stream b"], ["Stream a", "Stream b"]]);
    expect(reported.mock.calls.map(([, context]) => context)).toEqual([
      "discord-servers.schedule",
      "discord-servers.schedule",
    ]);
    expect(twitchAsked).toEqual(["ann"]);
  });

  it("says that Twitch isn't connected", async () => {
    on = [{ guildId: "1", broadcasterId: null }];
    await pass();
    expect(problems).toEqual(["1 twitch_not_connected"]);
  });
});

describe("where the schedule is off or the server ended", () => {
  it("takes the events away that are still to come, and only ours", async () => {
    onTwitch(segment("a", 5), segment("b", 30));
    await pass();
    events.push({ ...events[0]!, id: "7", creator_id: "222", name: "Theirs" });
    [on, off] = [[], ["1"]];
    setSystemTime(new Date(hoursFromNow(5.1)));
    await pass();
    expect(names()).toEqual(["Stream a", "Theirs"]);
    expect(states()).toEqual(["a ready"]);
  });

  it("keeps in mind which ones somebody deleted, for when it's on again", async () => {
    onTwitch(segment("a", 5));
    await pass();
    events = [];
    [on, off] = [[], ["1"]];
    await pass();
    [on, off] = [[{ guildId: "1", broadcasterId: "ann" }], []];
    await pass();
    expect(names()).toEqual([]);
  });

  it("keeps the rows while Discord can't be asked", async () => {
    onTwitch(segment("a", 5));
    await pass();
    [on, off] = [[], ["1"]];
    answerInstead = () => new Error("no network");
    await pass();
    expect(states()).toEqual(["a ready"]);
  });
});

it("never touches StreamWizard's own server", async () => {
  on = [{ guildId: "900", broadcasterId: "ann" }];
  off = ["900"];
  rows = [rowOf("old", { guild_id: "900", discord_event_id: "5", starts_at: hoursFromNow(5) })];
  onTwitch(segment("a", 5));
  answerInstead = () => new Error("asked about the own server");
  await pass();
  expect([sent, states(), twitchAsked]).toEqual([[], ["old ready"], []]);
});
