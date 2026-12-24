import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import * as bot from "@/test/fake-bot";
import { functions, outage, rowsOf, type Row } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";
import { design, designOfTwo, embed, fault, messageAnswers, postsIn, refusal, resetMessages, serverForMessages, takeFromBot, textsIn } from "@/test/fake-messages";

const client = await bot.startBot();
const { sendDueMessages, startMessageSchedules, stopMessageSchedules } = await import("./jobs");
const { dropServerAccess } = await import("@/modules/servers/access");

const GUILD = "90000000000000002";
const OTHER_GUILD = "90000000000000003";
const { general } = bot.idsIn(GUILD);

const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const scheduleRow = (id = "s1") => rowsOf("discord_message_schedules").find((row) => row.id === id)!;
const problems = () => rowsOf("discord_server_problems").map(({ feature, subject_id, code }) => [feature, subject_id, code]);

function addMessage(id: string, draft: unknown, guild_id = GUILD): void {
  rowsOf("discord_built_messages").push({ id, guild_id, name: id, draft, published: null, channel_id: null, message_ids: [] });
}

function addSchedule(patch: Row = {}): void {
  rowsOf("discord_message_schedules").push({
    id: "s1",
    guild_id: GUILD,
    message_id: "m1",
    channel_id: general,
    every_minutes: 60,
    timezone: "UTC",
    next_run_at: ago(1000),
    enabled: true,
    delete_previous: false,
    last_message_ids: [],
    claimed_at: null,
    attempts: 0,
    first_tried_at: null,
    last_run_at: null,
    failures: 0,
    last_error: null,
    ...patch,
  });
}

/** What the database function does: the due ones nobody works on, or that somebody left more than a minute ago. */
function claim(): Row[] {
  const now = Date.now();
  const due = rowsOf("discord_message_schedules").filter(
    (row) =>
      row.enabled && Date.parse(String(row.next_run_at)) <= now && (row.claimed_at === null || Date.parse(String(row.claimed_at)) <= now - 60_000),
  );
  for (const row of due) {
    const at = new Date(now).toISOString();
    Object.assign(row, { claimed_at: at, attempts: Number(row.attempts) + 1, first_tried_at: row.first_tried_at ?? at });
  }
  return structuredClone(due);
}

const round = (signal = new AbortController().signal) => sendDueMessages(client, signal);

/** The process stopped in the middle of a run: the claim is still there, a minute old. */
const leaveClaim = (run: Row) => Object.assign(scheduleRow(), run, { claimed_at: ago(61_000), first_tried_at: ago(61_000) });

beforeEach(() => {
  bot.resetBot();
  resetMessages();
  serverForMessages(GUILD);
  for (const id of [GUILD, OTHER_GUILD]) {
    linkServer(id);
    dropServerAccess(id);
  }
  functions.claim_discord_message_schedules = claim;
  addMessage("m1", design(embed("e", "Welcome to [server.name]")));
});

describe("a timed message", () => {
  test("goes out when it is due, and then waits for its next moment", async () => {
    addSchedule();
    const before = structuredClone(scheduleRow());
    await round();
    await round();
    expect(textsIn(general)).toEqual(["Welcome to Server 2"]);
    expect(scheduleRow()).toMatchObject({ claimed_at: null, first_tried_at: null, enabled: true, failures: 0, last_message_ids: [postsIn(general)[0]!.id] });
    expect(Date.parse(String(scheduleRow().next_run_at))).toBe(Date.parse(String(before.next_run_at)) + HOUR);
  });

  test("that goes out once is off after that", async () => {
    addSchedule({ every_minutes: null });
    await round();
    await round();
    expect(postsIn(general)).toHaveLength(1);
    expect(scheduleRow()).toMatchObject({ enabled: false, last_error: null });
  });

  test("after a day without the bot goes out once, not for every hour it missed", async () => {
    addSchedule({ next_run_at: ago(24 * HOUR + 1000) });
    await round();
    await round();
    expect(postsIn(general)).toHaveLength(1);
    expect(Date.parse(String(scheduleRow().next_run_at))).toBeGreaterThan(Date.now());
  });

  test("goes out as it is saved now, not as it was published", async () => {
    addSchedule();
    Object.assign(rowsOf("discord_built_messages")[0]!, { published: design(embed("e", "Old")), draft: design(embed("e", "New")) });
    await round();
    expect(textsIn(general)).toEqual(["New"]);
  });

  test("leaves the message that was published by hand alone", async () => {
    addSchedule();
    Object.assign(rowsOf("discord_built_messages")[0]!, { channel_id: general, message_ids: ["1"] });
    await round();
    expect(rowsOf("discord_built_messages")[0]).toMatchObject({ channel_id: general, message_ids: ["1"] });
  });

  test("isn't sent when its message was deleted a moment ago", async () => {
    addSchedule({ message_id: "gone" });
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(problems()).toEqual([]);
  });

  test("clears what was wrong before, and only of itself", async () => {
    addSchedule({ failures: 2, last_error: "Old" });
    const old = { guild_id: GUILD, feature: "messages", code: "channel_gone" };
    rowsOf("discord_server_problems").push({ ...old, subject_id: "s1" }, { ...old, subject_id: "s2" }, { ...old, subject_id: "s1", feature: "welcome" });
    await round();
    expect(problems()).toEqual([
      ["messages", "s2", "channel_gone"],
      ["welcome", "s1", "channel_gone"],
    ]);
    expect(scheduleRow()).toMatchObject({ failures: 0, last_error: null });
  });
});

describe("the previous post", () => {
  const due = () => Object.assign(scheduleRow(), { next_run_at: ago(1000) });

  test("goes when that was chosen", async () => {
    addSchedule({ delete_previous: true });
    await round();
    const [first] = postsIn(general);
    due();
    await round();
    expect(postsIn(general)).toHaveLength(1);
    expect(postsIn(general)[0]!.id).not.toBe(first!.id);
  });

  test("stays when it wasn't", async () => {
    addSchedule();
    await round();
    due();
    await round();
    expect(postsIn(general)).toHaveLength(2);
  });

  test("is no problem when somebody already deleted it", async () => {
    addSchedule({ delete_previous: true, last_message_ids: ["1"] });
    await round();
    expect(scheduleRow().last_message_ids).toEqual([postsIn(general)[0]!.id]);
    expect(problems()).toEqual([]);
  });

  test("is tried again next time when Discord didn't delete it", async () => {
    addSchedule({ delete_previous: true });
    await round();
    due();
    messageAnswers.with = (method) => (method === "DELETE" ? fault() : null);
    await round();
    expect(postsIn(general)).toHaveLength(2);
    due();
    messageAnswers.with = null;
    await round();
    expect(postsIn(general)).toHaveLength(1);
  });

  test("is only taken away once the new one is there", async () => {
    addSchedule({ delete_previous: true });
    await round();
    due();
    messageAnswers.with = (method) => (method === "POST" ? refusal(403, 50013) : null);
    await round();
    expect(postsIn(general)).toHaveLength(1);
  });
});

describe("never twice", () => {
  test("when the bot stopped after posting and before saving", async () => {
    addSchedule({ delete_previous: true });
    const run = structuredClone(scheduleRow());
    await round();
    const [post] = postsIn(general);
    leaveClaim({ ...run, last_message_ids: scheduleRow().last_message_ids });
    await round();
    expect(postsIn(general)).toEqual([post!]);
    expect(scheduleRow()).toMatchObject({ claimed_at: null, last_message_ids: [post!.id] });
  });

  test("when saving fails after posting", async () => {
    addSchedule();
    outage.of = (name) => name === "discord_message_schedules";
    await round();
    expect(postsIn(general)).toHaveLength(1);
    outage.of = null;
    Object.assign(scheduleRow(), { claimed_at: ago(61_000) });
    await round();
    expect(postsIn(general)).toHaveLength(1);
    expect(scheduleRow()).toMatchObject({ claimed_at: null, last_message_ids: [postsIn(general)[0]!.id] });
  });

  test("but two moments of one message are two posts", async () => {
    addSchedule();
    await round();
    Object.assign(scheduleRow(), { next_run_at: ago(500) });
    await round();
    expect(new Set(postsIn(general).map(({ body }) => body.nonce)).size).toBe(2);
  });
});

describe("what goes wrong", () => {
  const failed = async (code: string) => {
    await round();
    expect(problems()).toEqual([["messages", "s1", code]]);
    expect(scheduleRow()).toMatchObject({ claimed_at: null, failures: 1 });
    expect(scheduleRow().last_error).toBeTruthy();
    expect(rowsOf("discord_server_problems")[0]!.detail).toBe(scheduleRow().last_error);
    expect(Date.parse(String(scheduleRow().next_run_at))).toBeGreaterThan(Date.now());
  };

  test("a channel that is gone", async () => {
    addSchedule({ channel_id: `${GUILD}77` });
    bot.discordAnswers.with = () => refusal(404, 10003);
    await failed("channel_gone");
  });

  test("a channel of another server", async () => {
    serverForMessages(OTHER_GUILD);
    addSchedule({ channel_id: bot.idsIn(OTHER_GUILD).general });
    await failed("channel_gone");
    expect(postsIn(bot.idsIn(OTHER_GUILD).general)).toEqual([]);
  });

  test("a permission that is missing", async () => {
    addSchedule();
    takeFromBot(GUILD, PermissionFlagsBits.SendMessages);
    await failed("missing_permission");
    expect(scheduleRow().last_error).toContain("Send Messages");
  });

  test("a message that can't be sent as it is saved", async () => {
    addSchedule();
    Object.assign(rowsOf("discord_built_messages")[0]!, { draft: design(embed("e", "[streamer.name]")) });
    await failed("design");
  });

  test("a message Discord doesn't take leaves no half of it behind", async () => {
    addSchedule();
    Object.assign(rowsOf("discord_built_messages")[0]!, { draft: designOfTwo("One", "Two") });
    messageAnswers.with = (method, _path, body) => (method === "POST" && body.embeds?.[0]?.description === "Two" ? refusal(400, 50035) : null);
    await failed("message_refused");
    expect(postsIn(general)).toEqual([]);
  });

  test("another problem takes the place of the old one", async () => {
    addSchedule();
    rowsOf("discord_server_problems").push({ guild_id: GUILD, feature: "messages", subject_id: "s1", code: "channel_gone" });
    takeFromBot(GUILD, PermissionFlagsBits.SendMessages);
    await failed("missing_permission");
  });
});

describe("Discord doesn't answer", () => {
  test("the same run is tried again, and finished without a double", async () => {
    addSchedule();
    Object.assign(rowsOf("discord_built_messages")[0]!, { draft: designOfTwo("One", "Two") });
    messageAnswers.with = (method, _path, body) => (method === "POST" && body.embeds?.[0]?.description === "Two" ? fault() : null);
    await round();
    expect(scheduleRow()).toMatchObject({ claimed_at: null, failures: 0, enabled: true });
    expect(problems()).toEqual([]);
    messageAnswers.with = null;
    await round();
    expect(textsIn(general)).toEqual(["One", "Two"]);
    expect(scheduleRow()).toMatchObject({ failures: 0, last_message_ids: postsIn(general).map(({ id }) => id) });
  });

  test("for three minutes: this one is given up, and what was posted of it goes", async () => {
    addSchedule({ first_tried_at: ago(170_000) });
    Object.assign(rowsOf("discord_built_messages")[0]!, { draft: designOfTwo("One", "Two") });
    messageAnswers.with = (method, _path, body) => (method === "POST" && body.embeds?.[0]?.description === "Two" ? fault() : null);
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(problems()).toEqual([["messages", "s1", "not_sent"]]);
    expect(Date.parse(String(scheduleRow().next_run_at))).toBeGreaterThan(Date.now());
  });

  test("a run that was left behind for longer isn't sent late", async () => {
    addSchedule({ claimed_at: ago(200_000), first_tried_at: ago(200_000) });
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(problems()).toEqual([["messages", "s1", "not_sent"]]);
  });

  test("a server the bot doesn't see right now is no problem yet", async () => {
    addSchedule({ id: "s1", guild_id: OTHER_GUILD });
    addSchedule({ id: "s2" });
    bot.gateway("GUILD_DELETE", { id: GUILD, unavailable: true });
    await round();
    expect(scheduleRow("s2")).toMatchObject({ claimed_at: null, failures: 0, enabled: true });
    expect(scheduleRow()).toMatchObject({ claimed_at: null, failures: 0, enabled: true });
    expect(problems()).toEqual([]);
  });
});

describe("a round", () => {
  test("goes on when one of them fails", async () => {
    addSchedule({ id: "s1", guild_id: OTHER_GUILD, channel_id: "1" });
    addSchedule({ id: "s2" });
    outage.of = (name) => name === "discord_server_problems";
    Object.assign(scheduleRow("s1"), { claimed_at: ago(200_000), first_tried_at: ago(200_000) });
    await round();
    expect(postsIn(general)).toHaveLength(1);
  });

  test("starts nothing new once the bot is stopping", async () => {
    addSchedule();
    await round(AbortSignal.abort());
    expect(postsIn(general)).toEqual([]);
  });

  test("leaves a server alone whose plan ended after the message was claimed", async () => {
    addSchedule();
    rowsOf("discord_servers").find((row) => row.guild_id === GUILD)!.has_plan = false;
    await round();
    expect(postsIn(general)).toEqual([]);
    expect(problems()).toEqual([]);
  });

  test("starts right away, and stopping waits for what is being sent", async () => {
    addSchedule();
    const sending = new Promise<void>((resolve) => {
      messageAnswers.with = () => {
        resolve();
        return null;
      };
    });
    startMessageSchedules(client);
    startMessageSchedules(client);
    await sending;
    expect(scheduleRow().claimed_at).not.toBeNull();
    await stopMessageSchedules();
    expect(postsIn(general)).toHaveLength(1);
    expect(scheduleRow()).toMatchObject({ claimed_at: null, last_message_ids: [postsIn(general)[0]!.id] });
  });

  test("doesn't wait for a server where Discord holds everything up", async () => {
    serverForMessages(OTHER_GUILD);
    addMessage("m2", design(embed("e", "Hi")), OTHER_GUILD);
    addSchedule({ guild_id: OTHER_GUILD, message_id: "m2", channel_id: bot.idsIn(OTHER_GUILD).general });
    const asked = new Promise<void>((resolve) => {
      messageAnswers.with = (method) => {
        if (method !== "POST") return null;
        resolve();
        return Response.json({ message: "slow", retry_after: 60, global: false }, { status: 429, headers: { "retry-after": "60" } });
      };
    });
    const waits: number[] = [];
    const sleeping = spyOn(Bun, "sleep").mockImplementation(async (ms) => void waits.push(Number(ms)));
    startMessageSchedules(client);
    await asked;
    await stopMessageSchedules();
    sleeping.mockRestore();
    expect(waits).toEqual([5000]);
    // Still claimed: a minute later it goes on, with the same nonce.
    expect(scheduleRow().claimed_at).not.toBeNull();
  });
});
