import { describe, expect, test } from "bun:test";
import { getStep } from "@repo/workflows/catalog/registry";
import { getHandler } from "../registry";
import { StepError, type StepResult } from "../types";
import { ctx, httpError, scope as raid, servicesWith } from "./test-kit";

/* What the history says when Twitch refuses a step: it has to be true and say what to do. */

/** Runs a step whose every Twitch call fails with `error`; gives its result, or the StepError it threw. */
async function failWith(error: unknown, type: string, config: Record<string, unknown> = {}, scope: { event: unknown; steps: object } = raid): Promise<StepResult | StepError> {
  const group = new Proxy({}, { get: () => async () => Promise.reject(error) });
  const services = servicesWith(new Proxy({}, { get: () => group }) as Record<string, unknown>);
  const handler = getHandler(type);
  if (!handler) throw new Error(`no handler for ${type}`);
  const parsed = getStep(type)?.config.parse(config);
  return handler.run({ config: parsed, scope: scope as never, ctx, services }).catch((e: unknown) => {
    if (e instanceof StepError) return e;
    throw e;
  });
}

const RECONNECT = { userMessage: "Reconnect Twitch to use this step.", retryable: false, note: "reconnect_twitch" };
const person = { userId: "67890", reason: "Spam" };
const redemption = { event: { redemptionId: "r", reward: { id: "x" } }, steps: {} };
const weekly = { when: { days: [1], time: "19:00", timeZone: "Europe/Amsterdam" }, minutes: 60 };

describe("why a Twitch step failed", () => {
  test("a missing permission says to reconnect, as a 401 or a 403", async () => {
    for (const type of ["twitch.shoutout", "twitch.vip"]) {
      expect(await failWith(httpError(401, { message: "Missing scope: x" }), type, { ...person, state: "add" })).toMatchObject(RECONNECT);
      expect(await failWith(httpError(403, { message: "Missing scope: x" }), type, { ...person, state: "add" })).toMatchObject(RECONNECT);
    }
  });

  test("without a Twitch link it says to reconnect at once: no retry, so no error report either", async () => {
    const noRow = { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" };
    expect(await failWith(noRow, "twitch.shoutout", person)).toMatchObject(RECONNECT);
    expect(await failWith(new Error("No access token found for channel"), "twitch.shoutout", person)).toMatchObject(RECONNECT);
    // Any other trouble reading the token may pass.
    expect(await failWith({ code: "57014", message: "timeout" }, "twitch.shoutout", person)).toMatchObject({ retryable: true });
  });

  const notAllowed: [string, Record<string, unknown>, string][] = [
    ["twitch.send_chat", { message: "hi" }, "Twitch doesn't let the StreamWizard bot chat in your channel. Check that it isn't banned or timed out."],
    ["twitch.send_chat", { message: "hi", sendAs: "broadcaster" }, "Twitch doesn't let your account chat in your channel. Check that it isn't banned or timed out."],
    ["twitch.schedule_stream", weekly, "One-off streams on your schedule need Twitch Affiliate or Partner. A stream that repeats every week works without."],
    ["twitch.charity_now", {}, "Charity campaigns need Twitch Affiliate or Partner."],
    ["twitch.channel_info", { labelGambling: "on" }, "Twitch doesn't let your channel use those content labels."],
    ["twitch.create_clip", {}, "Clips are turned off for this channel on Twitch."],
    ["twitch.vip", { ...person, state: "remove" }, "Twitch doesn't let you take VIP away from them."],
    ["twitch.marker", {}, "Twitch doesn't allow the stream marker on your channel."],
  ];
  for (const [type, config, message] of notAllowed) {
    test(`${type} ${JSON.stringify(config)}: a 403 says what isn't allowed, not to reconnect`, async () => {
      expect(await failWith(httpError(403), type, config)).toMatchObject({ userMessage: message, retryable: false, note: undefined });
    });
  }

  test("an everyday no from Twitch skips the step, so the run goes on", async () => {
    const poll = { title: "Next?", choices: ["A", "B"], outcomes: ["A", "B"] };
    const refusals: [string, Record<string, unknown>, number, string][] = [
      ["twitch.shoutout", person, 400, "Twitch didn't give the shoutout: it only works while you're live and have viewers."],
      ["twitch.shoutout", person, 403, "Twitch doesn't let you give that channel a shoutout."],
      ["twitch.timeout", person, 400, "Twitch didn't time them out: they may be a mod or already banned."],
      ["twitch.warn", person, 400, "Twitch didn't warn them: they may be a mod, or can't be warned."],
      ["twitch.poll", poll, 400, "Twitch didn't start the poll: another one is probably still running."],
      ["twitch.prediction", poll, 400, "Twitch didn't start the prediction: another one is probably still running."],
      ["twitch.announcement", { message: "hi" }, 400, "Twitch refused that announcement: the text may not be allowed."],
      ["twitch.create_clip", {}, 400, "Twitch didn't make the clip: the title may not be allowed, or your category can't be clipped."],
      ["twitch.vip", { ...person, state: "add" }, 400, "Twitch won't make them a VIP: they may be blocked or banned."],
      ["twitch.vip", { ...person, state: "add" }, 404, "That Twitch account doesn't exist anymore."],
      ["twitch.vip", { ...person, state: "add" }, 425, "Your channel doesn't have VIPs yet. Twitch unlocks them later."],
      ["twitch.whisper", { ...person, message: "hi" }, 400, "Twitch wouldn't deliver it: they may not take whispers from you."],
      ["twitch.whisper", { ...person, message: "hi" }, 403, "Twitch doesn't let your account send whispers right now."],
      ["twitch.whisper", { ...person, message: "hi" }, 429, "Twitch's whisper limit is reached (40 new people a day). Try again tomorrow."],
      ["twitch.start_raid", { to: "67890" }, 400, "Twitch didn't start the raid: that channel may not take raids from you, or you have too many viewers for it."],
      ["twitch.start_raid", { to: "67890" }, 404, "That channel doesn't exist anymore."],
      ["twitch.end_poll", {}, 400, "The poll had just ended."],
      ["twitch.end_prediction", { action: "cancel" }, 400, "The prediction had just ended or was locked."],
    ];
    for (const [type, config, status, skip] of refusals) expect(await failWith(httpError(status), type, config)).toEqual({ skip });
  });

  test("an empty general limit makes a whisper wait: that isn't the limit of people a day", async () => {
    const empty = httpError(429, { headers: { "ratelimit-remaining": "0", "ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 5) } });
    expect(await failWith(empty, "twitch.whisper", { ...person, message: "hi" })).toHaveProperty("retryAt");
  });

  test("what only makes sense right now isn't done a minute later", async () => {
    for (const [type, config] of [["twitch.start_raid", { to: "67890" }], ["twitch.cancel_raid", {}], ["twitch.create_clip", {}], ["twitch.marker", {}]] as const) {
      expect(await failWith(httpError(429), type, config)).toEqual({ skip: expect.stringContaining("in a short time") });
    }
  });

  test("a 409 means two requests got in each other's way: it's tried again", async () => {
    for (const [type, state] of [["twitch.ban", "ban"], ["twitch.ban", "unban"], ["twitch.timeout"], ["twitch.warn"]] as const) {
      expect(await failWith(httpError(409), type, { ...person, ...(state ? { state } : {}) })).toMatchObject({ retryable: true });
    }
  });

  test("a clip from a VOD with clips off says so", async () => {
    const vod = { id: "1", user_id: ctx.broadcasterId, duration: "1h0m0s" };
    const services = servicesWith({
      videos: { getVods: async () => ({ data: [vod] }) },
      clips: { createClipFromVod: async () => Promise.reject(httpError(403)) },
    });
    const run = getHandler("twitch.clip_vod")?.run({ config: getStep("twitch.clip_vod")?.config.parse({ title: "Best bit" }), scope: raid, ctx, services });
    await expect(run).rejects.toMatchObject({ userMessage: "Clips are turned off for this channel on Twitch.", retryable: false });
  });

  test("rewards: not Affiliate, someone else's reward and a closed redemption each have their own reason", async () => {
    const affiliate = await failWith(httpError(403, { message: "The broadcaster must have partner or affiliate status." }), "twitch.reward_state", { rewardId: "r1", state: "on" });
    expect(affiliate).toMatchObject({ userMessage: "Channel point rewards need Twitch Affiliate or Partner.", note: undefined });
    expect(await failWith(httpError(403), "twitch.redemption_status", { status: "complete" }, redemption)).toMatchObject({ note: "reward_not_ours" });
    expect(await failWith(httpError(404), "twitch.redemption_status", { status: "complete" }, redemption)).toMatchObject({
      userMessage: "Twitch has no open redemption to change: it was already completed or refunded, or its reward is gone.",
      retryable: false,
      note: undefined,
    });
  });

  test("stream info: a 400 only blames what the step changed", async () => {
    expect(await failWith(httpError(400), "twitch.channel_info", { delay: 60 })).toEqual({ skip: "Twitch refused the change: only Partners can set a stream delay." });
    expect(await failWith(httpError(400), "twitch.channel_info", { title: "x", tags: "English" })).toEqual({ skip: "Twitch refused the change: a tag may not be allowed." });
    expect(await failWith(httpError(400), "twitch.channel_info", { title: "x" })).toEqual({ skip: "Twitch refused the change." });
  });

  test("a failure that is retried doesn't promise another try: it's also the last line in the history", async () => {
    expect(await failWith(httpError(503), "twitch.marker")).toMatchObject({ userMessage: "Stream marker failed.", retryable: true });
    const services = servicesWith({ clips: { createClip: async () => ({ data: [] }) } });
    const clip = getHandler("twitch.create_clip")?.run({ config: getStep("twitch.create_clip")?.config.parse({}), scope: raid, ctx, services });
    await expect(clip).rejects.toMatchObject({ userMessage: "Twitch didn't make the clip.", retryable: true });
  });
});
