import { z } from "zod";

/**
 * A Discord webhook URL as Discord hands it out (Server settings ›
 * Integrations › Webhooks › Copy URL). Strict on purpose: the workflow
 * engine POSTs to it, so it must only ever reach Discord's own webhook API.
 * The token part is a secret: never log it or put it in an error.
 */
export const DISCORD_WEBHOOK_URL = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d{1,2})?\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{60,100}$/;

export const DiscordWebhookUrlSchema = z
  .string()
  .trim()
  .regex(DISCORD_WEBHOOK_URL, "Paste a Discord webhook URL: it starts with https://discord.com/api/webhooks/.");

/** A webhook URL's id and token, or null when it isn't one. */
export function parseDiscordWebhookUrl(url: string): { id: string; token: string } | null {
  if (!DISCORD_WEBHOOK_URL.test(url.trim())) return null;
  const match = /\/webhooks\/(\d+)\/([A-Za-z0-9_-]+)$/.exec(url.trim());
  return match?.[1] && match[2] ? { id: match[1], token: match[2] } : null;
}

/** The URL with its token hidden, for anywhere it's shown back: "…/webhooks/1234…/••••". */
export function maskDiscordWebhookUrl(url: string): string {
  const match = /\/webhooks\/(\d+)\//.exec(url);
  return match ? `Discord webhook ${match[1]?.slice(0, 4)}…` : "Discord webhook";
}
