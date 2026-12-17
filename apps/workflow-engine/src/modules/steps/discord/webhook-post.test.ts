import { describe, expect, test } from "bun:test";
import { DiscordRateLimitError, DiscordWebhookGoneError } from "@repo/discord-api";
import { ctx, scope, servicesWith } from "../twitch/test-kit";
import { StepError } from "../types";
import { webhookPostHandler } from "./webhook-post";

const token = "t".repeat(68);
const config = { webhookUrl: `https://discord.com/api/webhooks/123456789012345678/${token}`, message: "{{ event.from.name }} raided!", username: "" };

function services(post: (webhook: { id: string; token: string }, message: { content: string }) => Promise<{ id: string }>) {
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

  test("Discord's rate limit waits; a deleted webhook fails with its explanation", async () => {
    const limited = await webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(new DiscordRateLimitError(3))) });
    expect(limited).toMatchObject({ reason: "Discord asked us to wait before posting." });
    const gone = webhookPostHandler.run({ config, scope, ctx, services: services(async () => Promise.reject(new DiscordWebhookGoneError())) });
    await expect(gone).rejects.toBeInstanceOf(StepError);
    await expect(gone).rejects.toMatchObject({ note: "discord_webhook_gone", retryable: false });
  });
});
