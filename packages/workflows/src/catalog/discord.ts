import { DiscordWebhookUrlSchema } from "@repo/schemas/discord-webhook";
import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * "Post to Discord", through a webhook the streamer makes in their own server
 * (Server settings › Integrations › Webhooks). It works without our bot in
 * their server, for everyone: it can post, and that's all. The webhook URL
 * holds a token, so it's a secret field: never shown back in full, never
 * logged. The steps that use the bot are in discord-messages.ts,
 * discord-members.ts and discord-triggers.ts.
 *
 * A post is a message, an embed, or both, filled in like a form; every text
 * takes values (@). Caps here are structural only: the engine cuts the filled
 * in text to Discord's own limits (DISCORD_LIMITS) when it posts.
 */

export const text = (max: number) => z.string().trim().max(max).default("");

export const DiscordEmbedFieldSchema = z.object({
  name: text(1024),
  value: text(4096),
  inline: z.boolean().default(false),
});

export const DiscordEmbedSchema = z.object({
  title: text(1024),
  /** Makes the title a link. */
  url: text(2048),
  description: text(16384),
  /** "#RRGGBB": the stripe down the embed's side. */
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default("#9e7aff"),
  authorName: text(1024),
  authorIconUrl: text(2048),
  thumbnailUrl: text(2048),
  imageUrl: text(2048),
  footer: text(8192),
  /** Show the time it was posted next to the footer. */
  timestamp: z.boolean().default(false),
  fields: z.array(DiscordEmbedFieldSchema).max(25).default([]),
});
export type DiscordEmbedConfig = z.infer<typeof DiscordEmbedSchema>;

/** Whether an embed has anything Discord would show. */
export function embedHasContent(embed: DiscordEmbedConfig): boolean {
  return [embed.title, embed.description, embed.authorName, embed.imageUrl, embed.thumbnailUrl, embed.footer].some((t) => t !== "") || embed.fields.length > 0;
}

export const discordWebhookPost = defineAction({
  type: "discord.webhook_post",
  kind: "action",
  provider: "discord",
  label: "Post to Discord",
  icon: "send",
  help: "Post a message, an embed or both in a channel of your Discord server, through a webhook you make there. Mentions in it never ping anyone.",
  config: z
    .object({
      webhookUrl: DiscordWebhookUrlSchema,
      message: text(2000),
      username: text(200),
      avatarUrl: text(2048),
      embed: DiscordEmbedSchema.nullable().default(null),
    })
    .refine((c) => c.message !== "" || (c.embed !== null && embedHasContent(c.embed)), {
      message: "Write a message or fill in the embed.",
    }),
  fields: [
    {
      key: "webhookUrl",
      label: "Webhook URL",
      input: "text",
      secret: true,
      placeholder: "https://discord.com/api/webhooks/…",
      help: "In Discord: Server settings › Integrations › Webhooks › New webhook, pick the channel, then Copy webhook URL.",
    },
    { key: "message", label: "Message", input: "template", testTagged: true, help: "The text above the embed. Leave empty to post only the embed." },
    { key: "embed", label: "Embed", input: "discord_embed" },
    { key: "username", label: "Post as", input: "template", placeholder: "Your webhook's own name", advanced: true },
    { key: "avatarUrl", label: "Avatar picture", input: "image", help: "From your media. Leave empty for the webhook's own.", advanced: true },
  ],
  initialConfig: { message: "", embed: null },
  outputs: [{ key: "messageId", label: "Discord message id", type: "string", hidden: true }],
  summary: (c) => (c.message ? `Post to Discord: ${c.message}` : `Post to Discord: ${c.embed?.title || "an embed"}`),
});

export const DISCORD_STEPS: readonly StepDef[] = [discordWebhookPost];
