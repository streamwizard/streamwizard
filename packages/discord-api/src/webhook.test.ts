import { afterEach, describe, expect, test } from "bun:test";
import { DiscordRateLimitError } from "./channel";
import { DiscordWebhookGoneError, DiscordWebhookRefusedError, executeDiscordWebhook } from "./webhook";

const webhook = { id: "123456789012345678", token: "t".repeat(68) };
const realFetch = globalThis.fetch;
let calls: { url: string; init: RequestInit }[] = [];

function answer(status: number, body: unknown) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  calls = [];
});

describe("executeDiscordWebhook", () => {
  test("posts to discord.com with no pings and no redirects, and returns the message id", async () => {
    answer(200, { id: "m1" });
    expect(await executeDiscordWebhook(webhook, { content: "Live! @everyone", username: "StreamWizard" })).toEqual({ id: "m1" });
    expect(calls[0]?.url).toBe(`https://discord.com/api/v10/webhooks/${webhook.id}/${webhook.token}?wait=true`);
    expect(calls[0]?.init.redirect).toBe("error");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ content: "Live! @everyone", username: "StreamWizard", allowed_mentions: { parse: [] } });
  });

  test("an avatar and embeds go along", async () => {
    answer(200, { id: "m2" });
    await executeDiscordWebhook(webhook, { content: "", avatarUrl: "https://cdn.example/a.png", embeds: [{ title: "Live", color: 0x9e7aff }] });
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ avatar_url: "https://cdn.example/a.png", embeds: [{ title: "Live", color: 0x9e7aff }] });
  });

  test("a post Discord won't take is told apart from Discord having trouble", async () => {
    answer(400, { code: 50035, message: "Invalid Form Body" });
    await expect(executeDiscordWebhook(webhook, { content: "x", username: "discord" })).rejects.toBeInstanceOf(DiscordWebhookRefusedError);
    answer(503, {});
    const down = await executeDiscordWebhook(webhook, { content: "x" }).catch((e: Error) => e);
    expect(down).toBeInstanceOf(Error);
    expect(down).not.toBeInstanceOf(DiscordWebhookRefusedError);
  });

  test("a deleted webhook, a rate limit and a bad id each say so; no error holds the token", async () => {
    answer(404, {});
    await expect(executeDiscordWebhook(webhook, { content: "x" })).rejects.toBeInstanceOf(DiscordWebhookGoneError);
    answer(429, { retry_after: 2.5 });
    await expect(executeDiscordWebhook(webhook, { content: "x" })).rejects.toMatchObject({ retryAfterSeconds: 2.5 });
    answer(500, {});
    const failed = await executeDiscordWebhook(webhook, { content: "x" }).catch((e: Error) => e);
    expect(String(failed)).not.toContain(webhook.token);
    await expect(executeDiscordWebhook({ id: "../x", token: webhook.token }, { content: "x" })).rejects.toBeInstanceOf(DiscordWebhookGoneError);
    expect(DiscordRateLimitError).toBeDefined();
  });
});
