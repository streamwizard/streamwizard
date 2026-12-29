import { afterEach, describe, expect, test } from "bun:test";
import { inspect } from "node:util";
import { DiscordRateLimitError } from "../errors";
import { answerDiscordCommand, DiscordWebhookGoneError, DiscordWebhookRefusedError, executeDiscordWebhook } from "./webhook";

const webhook = { id: "123456789012345678", token: "t".repeat(68) };
const realFetch = globalThis.fetch;
let calls: { url: string; init: RequestInit }[] = [];

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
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
    expect(new Headers(calls[0]?.init.headers).get("user-agent")).toStartWith("DiscordBot (");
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

  test("a wait is read from the header when the answer is a page, and is a minute when nothing says how long", async () => {
    answer(429, "<html>rate limited</html>", { "retry-after": "900" });
    await expect(executeDiscordWebhook(webhook, { content: "x" })).rejects.toMatchObject({ retryAfterSeconds: 900 });
    answer(429, "<html>rate limited</html>");
    await expect(executeDiscordWebhook(webhook, { content: "x" })).rejects.toMatchObject({ retryAfterSeconds: 60 });
  });

  test("a refusal keeps Discord's own code", async () => {
    answer(400, { code: 220001, message: "Webhooks posted to forum channels must have a thread_name or thread_id" });
    await expect(executeDiscordWebhook(webhook, { content: "x" })).rejects.toMatchObject({ status: 400, code: 220001 });
  });

  test("a request that can't connect or times out throws a plain error with only its code", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response() });
    const closed = server.url.origin;
    await server.stop(true);
    globalThis.fetch = ((url: string, init: RequestInit) => realFetch(url.replace("https://discord.com", closed), init)) as unknown as typeof fetch;
    const refused = await executeDiscordWebhook(webhook, { content: "x" }).catch((e: unknown) => e);
    globalThis.fetch = (async (url: string) => {
      throw Object.assign(new DOMException(`Timed out: ${url}`, "TimeoutError"), { path: url });
    }) as unknown as typeof fetch;
    const timedOut = await executeDiscordWebhook(webhook, { content: "x" }).catch((e: unknown) => e);
    for (const error of [refused, timedOut]) {
      expect((error as Error).cause).toBeUndefined();
      const printed = `${inspect(error, { depth: 10, showHidden: true })} ${Bun.inspect(error)}`;
      expect(printed).not.toContain(webhook.token);
      expect(printed).not.toContain(webhook.id);
    }
    // Bun has named this code both ways.
    expect(refused).toMatchObject({ code: expect.stringMatching(/^(ConnectionRefused|ECONNREFUSED)$/) });
    expect(timedOut).toMatchObject({ message: "Discord webhook request failed: TimeoutError", code: "TimeoutError" });
  });
});

describe("answerDiscordCommand", () => {
  const use = { applicationId: webhook.id, token: "aW50ZXJhY3Rpb24".repeat(14) };

  test("the first answer replaces what the bot said, one more is a new message, and neither pings", async () => {
    answer(200, { id: "m1" });
    await answerDiscordCommand(use, "Hi @everyone", "first");
    await answerDiscordCommand(use, "More", "more");
    const base = `https://discord.com/api/v10/webhooks/${use.applicationId}/${use.token}`;
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([
      ["PATCH", `${base}/messages/@original`],
      ["POST", `${base}?wait=true`],
    ]);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ content: "Hi @everyone", allowed_mentions: { parse: [] } });
  });

  test("too late says so, and a token that isn't one goes nowhere", async () => {
    answer(404, { code: 10015 });
    await expect(answerDiscordCommand(use, "Hi", "first")).rejects.toBeInstanceOf(DiscordWebhookGoneError);
    calls = [];
    await expect(answerDiscordCommand({ ...use, token: "../../channels/1" }, "Hi", "first")).rejects.toBeInstanceOf(DiscordWebhookGoneError);
    expect(calls).toEqual([]);
  });
});
