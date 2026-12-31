import { describe, expect, test } from "bun:test";
import { DiscordRateLimitError, DiscordWebhookGoneError, DiscordWebhookRefusedError, DiscordWebhookRequestError } from "@repo/discord-api";
import { createRateLimits } from "@/modules/limits/rate";
import { memoryStore } from "@/modules/limits/test-kit";
import { ctx, scope, servicesWith } from "../twitch/test-kit";
import { DiscordEmbedSchema } from "@repo/workflows/catalog/discord";
import { StepError } from "../types";
import { webhookPostHandler } from "./webhook-post";

const token = "t".repeat(68);
const config = { webhookUrl: `https://discord.com/api/webhooks/123456789012345678/${token}`, message: "{{ event.from.name }} raided!", username: "", avatarUrl: "", embed: null };

function services(post: (webhook: { id: string; token: string }, message: { content: string; username?: string; embeds?: unknown[] }) => Promise<{ id: string }>) {
  return { ...servicesWith({}), discordWebhook: post };
}

describe("Post to Discord", () => {
  test("posts the filled-in message to the webhook's id and token, [test] in a test run", async () => {
    const sent: unknown[] = [];
    const s = services(async (webhook, message) => (sent.push({ webhook, message }), { id: "m1" }));
    const result = await webhookPostHandler.run({ config, scope, ctx: { ...ctx, test: true }, services: s });
    expect(result).toEqual({ ok: true, message: "Posted to Discord", outputs: { messageId: "m1" } });
    expect(sent).toEqual([{ webhook: { id: "123456789012345678", token }, message: { content: "[test] SampleViewer raided!" } }]);
  });

  test("an embed-only post sends the filled-in embed, saying [test] in a test run", async () => {
    const sent: { content: string; embeds?: unknown[] }[] = [];
    const s = services(async (_webhook, message) => (sent.push(message), { id: "m2" }));
    const embed = DiscordEmbedSchema.parse({ title: "{{ event.from.name }} raided" });
    await webhookPostHandler.run({ config: { ...config, message: "", embed }, scope, ctx: { ...ctx, test: true }, services: s });
    expect(sent[0]).toMatchObject({ content: "[test]", embeds: [{ title: "SampleViewer raided" }] });
  });

  test("a post Discord refuses isn't sent again and says what to check; Discord being down is retried", async () => {
    const refused = webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(new DiscordWebhookRefusedError(400))) });
    await expect(refused).rejects.toMatchObject({ userMessage: "Discord refused the post. Check the name, picture and embed.", retryable: false });
    const down = webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(new Error("503"))) });
    await expect(down).rejects.toMatchObject({ retryable: true });
  });

  test("a post whose answer got lost isn't sent again; one that never left is", async () => {
    for (const error of [new DiscordWebhookRequestError("TimeoutError"), new DiscordWebhookRequestError("ECONNRESET"), ...[500, 502, 504, 520, 524].map((status) => new DiscordWebhookRequestError("status", status))]) {
      const lost = await webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(error)) });
      expect(lost).toEqual({ skip: "Discord didn't answer, so this may not have happened. We didn't try again, to keep it from happening twice." });
    }
    for (const error of [new DiscordWebhookRequestError("ECONNREFUSED"), new DiscordWebhookRequestError("status", 503)]) {
      await expect(webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(error)) })).rejects.toMatchObject({ retryable: true });
    }
  });

  test("a post isn't sent again when the engine stops right after Discord took it", async () => {
    let sent = 0;
    const s = { ...services(async () => (sent++, { id: "m1" })), lostAnswers: createRateLimits(memoryStore()).lostAnswers };
    const run = () => webhookPostHandler.run({ config, scope, ctx, services: s });
    expect(await run()).toMatchObject({ ok: true });
    expect(await run()).toEqual({ skip: expect.stringContaining("may not have happened") });
    expect(sent).toBe(1);
  });

  test("a forum channel's webhook and a plain refusal each say what is wrong", async () => {
    const refusedWith = (error: Error) => webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(error)) });
    await expect(refusedWith(new DiscordWebhookRefusedError(400, 220001))).rejects.toMatchObject({ userMessage: expect.stringContaining("forum channel") });
    await expect(refusedWith(new DiscordWebhookRefusedError(403))).rejects.toMatchObject({ userMessage: "Discord refused the post." });
  });

  test("a name Discord doesn't allow falls back to the webhook's own", async () => {
    const sent: { username?: string }[] = [];
    const s = services(async (_webhook, message) => (sent.push(message), { id: "m1" }));
    const named = { ...scope, event: { ...scope.event, from: { id: "1", login: "x", name: "MyDiscordFan" } } };
    const result = await webhookPostHandler.run({ config: { ...config, username: "{{ event.from.name }}" }, scope: named, ctx, services: s });
    expect(sent[0]).not.toHaveProperty("username");
    expect(result).toMatchObject({ ok: true, message: `Posted to Discord under the webhook's own name: Discord doesn't allow "MyDiscordFan"` });
  });

  test("Discord's rate limit waits; a deleted webhook fails with its explanation", async () => {
    const limited = await webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(new DiscordRateLimitError(3))) });
    expect(limited).toMatchObject({ reason: "Discord asked us to wait before posting." });
    const gone = webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(new DiscordWebhookGoneError())) });
    await expect(gone).rejects.toBeInstanceOf(StepError);
    await expect(gone).rejects.toMatchObject({ note: "discord_webhook_gone", retryable: false });
  });

  test("other trouble is retried, without promising another try in the history's last line", async () => {
    const run = webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(new Error("down"))) });
    await expect(run).rejects.toMatchObject({ userMessage: "Posting to Discord failed.", retryable: true });
  });
});
