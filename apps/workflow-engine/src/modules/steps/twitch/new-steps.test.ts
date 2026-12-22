import { describe, expect, test } from "bun:test";
import { twitchAutoModHoldTrigger } from "@repo/workflows/catalog/twitch-automod";
import { twitchUnbanRequestTrigger } from "@repo/workflows/catalog/twitch-bans";
import { bioHandler, pickChatColor, whisperHandler } from "./account";
import { autoModMessageHandler, autoModSettings, blockedTermHandler } from "./automod";
import { banHandler, moderatorHandler, resolveUnbanRequestHandler } from "./bans";
import { labelChanges, parseTags } from "./channel-info";
import { parseVodTime, vodSeconds } from "./clip";
import { percentOf, randomChatterHandler } from "./lookups";
import { cancelScheduledHandler } from "./schedule";
import { BROADCASTER, ctx, httpError, scope, servicesWith } from "./test-kit";

describe("new Twitch steps", () => {
  test("ban and unban act on the person, never on you; a mod or not-banned is a skip", async () => {
    const calls: unknown[] = [];
    const services = servicesWith({
      moderation: { banUser: async (p: unknown) => void calls.push(["ban", p]), unbanUser: async (id: string) => void calls.push(["unban", id]) },
    });
    await banHandler.run({ config: { userId: "{{ event.from.id }}", state: "ban", reason: "spam" }, scope, ctx, services });
    await banHandler.run({ config: { userId: "{{ event.from.id }}", state: "unban", reason: "" }, scope, ctx, services });
    expect(calls).toEqual([["ban", { userId: "67890", reason: "spam" }], ["unban", "67890"]]);
    expect(await banHandler.run({ config: { userId: BROADCASTER, state: "ban", reason: "" }, scope, ctx, services })).toMatchObject({ skip: expect.any(String) });
    const refused = servicesWith({ moderation: { unbanUser: async () => Promise.reject(httpError(400)) } });
    expect(await banHandler.run({ config: { userId: "67890", state: "unban", reason: "" }, scope, ctx, services: refused })).toEqual({ skip: "They weren't banned." });
  });

  test("a VIP can't be made a mod: a skip that says so", async () => {
    const services = servicesWith({ moderation: { setModerator: async () => Promise.reject(httpError(422)) } });
    expect(await moderatorHandler.run({ config: { userId: "67890", state: "add" }, scope, ctx, services })).toMatchObject({ skip: expect.stringContaining("VIP") });
  });

  test("held messages and unban requests only work with their own trigger", async () => {
    const services = servicesWith({
      moderation: { resolveHeldMessage: async () => {}, resolveUnbanRequest: async () => {} },
    });
    expect(await autoModMessageHandler.run({ config: { action: "allow" }, scope, ctx, services })).toMatchObject({ skip: expect.stringContaining("AutoMod trigger") });
    const held = { event: twitchAutoModHoldTrigger.sample.data, steps: {} };
    expect(await autoModMessageHandler.run({ config: { action: "allow" }, scope: held, ctx, services })).toMatchObject({ ok: true });
    expect(await resolveUnbanRequestHandler.run({ config: { state: "approve", note: "" }, scope, ctx, services })).toMatchObject({ skip: expect.stringContaining("unban request trigger") });
    const request = { event: twitchUnbanRequestTrigger.sample.data, steps: {} };
    expect(await resolveUnbanRequestHandler.run({ config: { state: "approve", note: "" }, scope: request, ctx, services })).toMatchObject({ ok: true });
  });

  test("a blocked term is removed by its text, case aside", async () => {
    const removed: string[] = [];
    const services = servicesWith({
      moderation: { getBlockedTerms: async () => [{ id: "t1", text: "BadWord" }], removeBlockedTerm: async (id: string) => void removed.push(id) },
    });
    await blockedTermHandler.run({ config: { term: "badword", state: "remove" }, scope, ctx, services });
    expect(removed).toEqual(["t1"]);
    expect(await blockedTermHandler.run({ config: { term: "other", state: "remove" }, scope, ctx, services })).toMatchObject({ skip: expect.any(String) });
    expect(await blockedTermHandler.run({ config: { term: "x", state: "add" }, scope, ctx, services })).toMatchObject({ skip: expect.stringContaining("at least") });
  });

  test("a value that turned out empty doesn't clear the bio or cancel just any stream", async () => {
    const calls: string[] = [];
    const services = servicesWith({
      users: { updateDescription: async (bio: string) => void calls.push(`bio:${bio}`) },
      schedule: {
        getUpcomingSegments: async () => [{ id: "s1", title: "Any stream", start_time: "2999-01-01T00:00:00Z", canceled_until: null }],
        cancelSegment: async (id: string) => void calls.push(`cancel:${id}`),
      },
    });
    const empty = { event: scope.event, steps: { l: { title: null } } };
    const run = (handler: typeof bioHandler, config: Record<string, unknown>) => handler.run({ config, scope: empty, ctx, services });
    expect(await run(bioHandler, { bio: "{{ steps.l.title }}" })).toMatchObject({ skip: expect.any(String) });
    expect(await run(cancelScheduledHandler, { titleHas: "{{ steps.l.title }}" })).toMatchObject({ skip: expect.any(String) });
    expect(calls).toEqual([]);
    // Left empty on purpose, both still do what they say.
    await run(bioHandler, { bio: "" });
    await run(cancelScheduledHandler, { titleHas: "" });
    expect(calls).toEqual(["bio:", "cancel:s1"]);
  });

  test("Try it runs leave chat, the bio, AutoMod and the schedule alone", async () => {
    const services = servicesWith({});
    const test = { ...ctx, test: true };
    const { clearChatHandler } = await import("./moderation-actions");
    const { vacationHandler } = await import("./schedule");
    const { autoModLevelHandler } = await import("./automod");
    expect(await clearChatHandler.run({ config: {}, scope, ctx: test, services })).toMatchObject({ skip: expect.any(String) });
    expect(await bioHandler.run({ config: { bio: "x" }, scope, ctx: test, services })).toMatchObject({ skip: expect.any(String) });
    expect(await vacationHandler.run({ config: { state: "on", startInDays: 0, days: 3 }, scope, ctx: test, services })).toMatchObject({ skip: expect.any(String) });
    expect(await autoModLevelHandler.run({ config: { mode: "overall", level: "2" }, scope, ctx: test, services })).toMatchObject({ skip: expect.any(String) });
  });

  test("a whisper at Twitch's daily limit is a skip, not a retry loop", async () => {
    const services = servicesWith({ chat: { sendWhisper: async () => Promise.reject(httpError(429)) } });
    expect(await whisperHandler.run({ config: { userId: "67890", message: "hi" }, scope, ctx, services })).toMatchObject({ skip: expect.stringContaining("40") });
  });

  test("a whisper without a verified phone fails with a reason", async () => {
    const services = servicesWith({ chat: { sendWhisper: async () => Promise.reject(httpError(401)) } });
    const run = whisperHandler.run({ config: { userId: "67890", message: "hi" }, scope, ctx, services });
    await expect(run).rejects.toMatchObject({ retryable: false, message: expect.stringContaining("verified phone") });
  });

  test("a dead Twitch login says to reconnect, for a whisper and for steps that skip on other refusals", async () => {
    const dead = async () => Promise.reject(Object.assign(httpError(401), { response: { status: 401, data: { message: "Invalid OAuth token" } } }));
    const services = servicesWith({ chat: { sendWhisper: dead }, moderation: { banUser: dead } });
    const reconnect = { retryable: false, note: "reconnect_twitch", message: "Reconnect Twitch to use this step." };
    await expect(whisperHandler.run({ config: { userId: "67890", message: "hi" }, scope, ctx, services })).rejects.toMatchObject(reconnect);
    await expect(banHandler.run({ config: { userId: "67890", state: "ban", reason: "" }, scope, ctx, services })).rejects.toMatchObject(reconnect);
  });

  test("a random chatter is never you or the bot", async () => {
    const chatters = [
      { user_id: BROADCASTER, user_login: "me", user_name: "Me" },
      { user_id: "956066753", user_login: "bot", user_name: "Bot" },
      { user_id: "1", user_login: "a", user_name: "A" },
    ];
    const services = servicesWith({ chat: { getChatters: async () => ({ chatters, total: 3 }) } });
    for (let i = 0; i < 5; i++) {
      expect(await randomChatterHandler.run({ config: { skipStarter: false }, scope, ctx, services })).toMatchObject({ outputs: { id: "1", name: "A", chatters: 3 } });
    }
  });

  test("parsing: tags, labels, VOD times, colors, percent", () => {
    expect(parseTags("English, chill vibes, english, Speed-run!")).toEqual(["English", "chillvibes", "Speedrun"]);
    expect(parseTags(Array.from({ length: 12 }, (_, i) => `t${i}`).join(","))).toHaveLength(10);
    // A letter that takes two units isn't cut in half.
    expect(parseTags(`${"x".repeat(24)}\u{1D49C}`)).toEqual(["x".repeat(24)]);
    expect(labelChanges({ branded: "on", labelGambling: "off", labelSexualThemes: "keep" })).toEqual({
      content_classification_labels: [{ id: "Gambling", is_enabled: false }],
      is_branded_content: true,
    });
    expect(labelChanges({ branded: "keep" })).toEqual({});
    expect(parseVodTime("1:23:45")).toBe(5025);
    expect(parseVodTime("83:20")).toBe(5000);
    expect(parseVodTime("90")).toBe(90);
    expect(parseVodTime("soon")).toBeNull();
    expect(vodSeconds("3h2m1s")).toBe(10921);
    expect(vodSeconds("45s")).toBe(45);
    expect(pickChatColor("red")).toBe("red");
    expect(pickChatColor("random", () => 0)).toBe("blue");
    expect(percentOf(50, 200)).toBe(25);
    expect(percentOf(5, 0)).toBe(0);
    expect(autoModSettings({ mode: "overall", level: "3" })).toEqual({ overall_level: 3 });
    expect(autoModSettings({ mode: "categories", cat_swearing: "4" })).toMatchObject({ swearing: 4, aggression: 0, bullying: 0 });
  });
});
