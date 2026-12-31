import { describe, expect, test } from "bun:test";
import { DiscordForbiddenError, DiscordRateLimitError, DiscordUnavailableError, DiscordWebhookRequestError } from "@repo/discord-api";
import { MaybeDoneError } from "../twitch/errors";
import { ctx } from "../twitch/test-kit";
import { answerLost, sendWithNonce } from "./once";
import { discordServices } from "./test-kit";

const noAnswer = (code: string) => new DiscordUnavailableError("no answer", null, { cause: Object.assign(new Error("failed"), { code }) });

describe("whether Discord may have done it", () => {
  test.each([
    ["the connection broke", noAnswer("ECONNRESET"), true],
    ["it took too long", new DiscordUnavailableError("no answer", null, { cause: new DOMException("The operation timed out.", "TimeoutError") }), true],
    ["it said yes in a way we can't read", new DiscordUnavailableError("odd", 200), true],
    ["it had trouble", new DiscordUnavailableError("trouble", 500), true],
    ["a webhook had trouble", new DiscordWebhookRequestError("status", 500), true],
    ["a webhook gave no answer", new DiscordWebhookRequestError("TimeoutError"), true],
    ["a webhook was too busy to take it", new DiscordWebhookRequestError("status", 503), false],
    ["a webhook couldn't be reached at all", new DiscordWebhookRequestError("ConnectionRefused"), false],
    ["it couldn't be reached at all", noAnswer("ConnectionRefused"), false],
    ["our token isn't right", new DiscordUnavailableError("token", 401), false],
    ["it asked us to wait", new DiscordRateLimitError(1), false],
    ["it said no", new DiscordForbiddenError("no", 50013), false],
  ])("%s", (_when, error, lost) => {
    expect(answerLost(error)).toBe(lost);
  });
});

describe("a message with a nonce", () => {
  const input = () => ({ ctx, services: discordServices().services });

  test("has the same one on every try of this step, and another one in the next step", async () => {
    const nonces: string[] = [];
    const send = async ({ nonce }: { nonce: string }) => void nonces.push(nonce);
    await sendWithNonce(input(), send);
    await sendWithNonce(input(), send);
    await sendWithNonce({ ...input(), ctx: { ...ctx, idempotencyKey: "y" } }, send);
    expect(nonces[0]).toBe(nonces[1]);
    expect(nonces[2]).not.toBe(nonces[0]);
  });

  test("isn't sent again once Discord may have forgotten it", async () => {
    const step = input();
    let sent = 0;
    const lose = async () => {
      sent++;
      throw noAnswer("ECONNRESET");
    };
    await expect(sendWithNonce(step, lose)).rejects.toThrow("no answer");
    await expect(sendWithNonce(step, lose)).rejects.toThrow("no answer");
    expect(sent).toBe(2);

    const first = await step.services.lostAnswers.get(ctx.idempotencyKey);
    if (first === null) throw new Error("the lost answer wasn't kept");
    await step.services.lostAnswers.save(ctx.idempotencyKey, first - 3 * 60_000 - 1);
    await expect(sendWithNonce(step, lose)).rejects.toBeInstanceOf(MaybeDoneError);
    expect(sent).toBe(2);
  });

  test("counts from the first try, also when only what follows the message failed", async () => {
    const step = input();
    await expect(sendWithNonce(step, () => Promise.reject(new Error("database down")))).rejects.toThrow("database down");
    expect(await step.services.lostAnswers.get(ctx.idempotencyKey)).toBeGreaterThan(Date.now() - 5_000);
  });

  test("a clear no leaves nothing behind", async () => {
    const step = input();
    await expect(sendWithNonce(step, () => Promise.reject(new DiscordForbiddenError("no", 50013)))).rejects.toThrow("no");
    expect(await step.services.lostAnswers.get(ctx.idempotencyKey)).toBeNull();
  });
});
