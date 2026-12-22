import { describe, expect, test } from "bun:test";
import { DiscordRateLimitError, DiscordWebhookGoneError, DiscordWebhookRefusedError } from "@repo/discord-api";
import { ctx, scope, servicesWith } from "../twitch/test-kit";
import { DiscordEmbedSchema } from "@repo/workflows/catalog/discord";
import { StepError } from "../types";
import { webhookPostHandler } from "./webhook-post";

const token = "t".repeat(68);
const config = { webhookUrl: `https://discord.com/api/webhooks/123456789012345678/${token}`, message: "{{ event.from.name }} raided!", username: "", avatarUrl: "", embed: null };

function services(post: (webhook: { id: string; token: string }, message: { content: string; embeds?: unknown[] }) => Promise<{ id: string }>) {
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
