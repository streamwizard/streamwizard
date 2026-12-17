import { describe, expect, test } from "bun:test";
import { DiscordWebhookUrlSchema, maskDiscordWebhookUrl, parseDiscordWebhookUrl } from "./discord-webhook";

const token = "a".repeat(68);
const good = `https://discord.com/api/webhooks/123456789012345678/${token}`;

describe("Discord webhook URLs", () => {
  test("Discord's own webhook URLs pass, from any of its hosts", () => {
    for (const url of [good, `https://ptb.discord.com/api/webhooks/123456789012345678/${token}`, `https://discordapp.com/api/v10/webhooks/123456789012345678/${token}`]) {
      expect(DiscordWebhookUrlSchema.safeParse(url).success).toBe(true);
    }
  });

  test("anything else is refused: other hosts, http, look-alikes, extra paths", () => {
    for (const url of [
      `http://discord.com/api/webhooks/123456789012345678/${token}`,
      `https://discord.com.evil.example/api/webhooks/123456789012345678/${token}`,
      `https://evil.example/discord.com/api/webhooks/123456789012345678/${token}`,
      `https://discord.com/api/webhooks/123456789012345678/${token}/slack`,
      `https://127.0.0.1/api/webhooks/123456789012345678/${token}`,
      "https://discord.com/api/webhooks/1/2",
    ]) {
      expect(DiscordWebhookUrlSchema.safeParse(url).success).toBe(false);
    }
  });

  test("split into id and token", () => {
    expect(parseDiscordWebhookUrl(good)).toEqual({ id: "123456789012345678", token });
    expect(parseDiscordWebhookUrl("https://evil.example/webhooks/1/x")).toBeNull();
  });

  test("shown back without its token", () => {
    expect(maskDiscordWebhookUrl(good)).toBe("Discord webhook 1234…");
    expect(maskDiscordWebhookUrl(good)).not.toContain(token);
  });
});
