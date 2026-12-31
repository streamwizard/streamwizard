import { describe, expect, test } from "bun:test";
import { DiscordRateLimitError, DiscordWebhookGoneError, DiscordWebhookRefusedError, DiscordWebhookRequestError } from "@repo/discord-api";
import { createRateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import { DISCORD_ANSWER_TTL_SECONDS, discordAnswerKey } from "@repo/workflows/command-answer";
import { ctx, scope, servicesWith } from "../twitch/test-kit";
import type { StepContext, StepServices } from "../types";
import { commandAnswerHandler } from "./answer";

const EVENT = "command-123";
const to = { applicationId: "123456789012345678", token: "secret" };
const inDiscord: StepContext = { ...ctx, answerTo: { platform: "discord", eventId: EVENT } };

/** The real Redis part, with Discord as a list of what it got. */
function discord({ kept = true, fails }: { kept?: boolean; fails?: () => Error | null } = {}) {
  const store = memoryStore();
  if (kept) void store.set(discordAnswerKey(EVENT), JSON.stringify(to), "EX", String(DISCORD_ANSWER_TTL_SECONDS));
  const limits = createRateLimits(store);
  const sent: unknown[] = [];
  const services: StepServices = {
    ...servicesWith({}),
    lostAnswers: limits.lostAnswers,
    discordAnswer: {
      find: limits.findDiscordAnswer,
      isFirst: limits.isFirstAnswer,
      send: async (...args) => {
        sent.push(args);
        const error = fails?.();
        if (error) throw error;
      },
    },
  };
  const answer = (message: string, context = inDiscord) => commandAnswerHandler.run({ config: { message }, scope, ctx: context, services });
  return { sent, answer };
}

describe("Answer the command", () => {
  test("used in Twitch chat: the bot says it there", async () => {
    const sent: unknown[] = [];
    const services = servicesWith({ chat: { sendMessage: async (message: unknown) => (sent.push(message), { data: [{ message_id: "m1", is_sent: true }] }) } });
    const run = (context: StepContext) => commandAnswerHandler.run({ config: { message: "Hi {{ event.from.name }}" }, scope, ctx: context, services });
    expect(await run({ ...ctx, answerTo: { platform: "twitch" } })).toEqual({ ok: true, message: "Answered in Twitch chat" });
    expect(sent).toEqual([{ message: "Hi SampleViewer", sender: "bot" }]);
    // Something else started the run.
    expect(await run(ctx)).toHaveProperty("skip");
    expect(sent).toHaveLength(1);
  });

  test("used in Discord: the first answer replaces what the bot said, the next one comes under it", async () => {
    const { sent, answer } = discord();
    expect(await answer("Hi {{ event.from.name }} @everyone")).toEqual({ ok: true, message: "Answered in Discord" });
    expect(await answer("And more", { ...inDiscord, idempotencyKey: "y" })).toMatchObject({ ok: true });
    expect(sent).toEqual([
      [to, expect.stringMatching(/^Hi SampleViewer @.everyone$/), "first"],
      [to, "And more", "more"],
    ]);
  });

  test("a lost first answer is sent again in the same place, a lost second one isn't sent again", async () => {
    let isLost = true;
    const { sent, answer } = discord({ fails: () => (isLost ? new DiscordWebhookRequestError("TimeoutError") : null) });
    await expect(answer("Hi")).rejects.toMatchObject({ retryable: true });
    isLost = false;
    expect(await answer("Hi")).toMatchObject({ ok: true });
    isLost = true;
    const second = { ...inDiscord, idempotencyKey: "y" };
    for (const _ of [1, 2]) expect(await answer("More", second)).toHaveProperty("skip");
    expect(sent.map((args) => (args as unknown[])[2])).toEqual(["first", "first", "more"]);
  });

  test("a second answer isn't sent again after any trouble that leaves it open whether Discord posted it", async () => {
    const triesFor = async (status: number) => {
      const { sent, answer } = discord({ fails: () => (sent.length > 1 ? new DiscordWebhookRequestError("status", status) : null) });
      await answer("Hi");
      for (const _ of [1, 2]) await answer("More", { ...inDiscord, idempotencyKey: "y" }).catch(() => null);
      return sent.length - 1;
    };
    expect(await Promise.all([500, 502, 504, 520, 524].map(triesFor))).toEqual([1, 1, 1, 1, 1]);
    // Too busy to take it: that one may go again.
    expect(await triesFor(503)).toBe(2);
  });

  test("too late, a test and nothing to say are skipped, so the run goes on", async () => {
    for (const late of [discord({ kept: false }), discord({ fails: () => new DiscordWebhookGoneError() })]) {
      expect(JSON.stringify(await late.answer("Hi"))).toContain("too late");
    }
    const { sent, answer } = discord();
    expect(await answer("Hi", { ...inDiscord, test: true })).toHaveProperty("skip");
    expect(await answer("  ")).toHaveProperty("skip");
    expect(sent).toEqual([]);
  });

  test("Discord asking us to wait puts it off, and a no stays a no", async () => {
    expect(await discord({ fails: () => new DiscordRateLimitError(3) }).answer("Hi")).toHaveProperty("retryAt");
    await expect(discord({ fails: () => new DiscordWebhookRefusedError(400) }).answer("Hi")).rejects.toMatchObject({ retryable: false });
  });
});
