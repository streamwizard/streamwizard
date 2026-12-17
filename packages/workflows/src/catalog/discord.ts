import { DiscordWebhookUrlSchema } from "@repo/schemas/discord-webhook";
import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Discord, through a webhook the streamer makes in their own server (Server
 * settings › Integrations › Webhooks). No bot joins their server: the step
 * can post, and that's all. The webhook URL holds a token, so it's a secret
 * field: never shown back in full, never logged.
 */

export const discordWebhookPost = defineAction({
  type: "discord.webhook_post",
  kind: "action",
  provider: "discord",
  label: "Post to Discord",
  icon: "send",
  help: "Post a message in a channel of your Discord server, through a webhook you make there. Mentions in it never ping anyone.",
  config: z.object({
    webhookUrl: DiscordWebhookUrlSchema,
    message: z.string().trim().min(1).max(2000),
    username: z.string().trim().max(80).default(""),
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
    { key: "message", label: "Message", input: "template", testTagged: true },
    { key: "username", label: "Post as", input: "text", placeholder: "Your webhook's own name", advanced: true },
  ],
  outputs: [{ key: "messageId", label: "Discord message id", type: "string", hidden: true }],
  summary: (c) => `Post to Discord: ${c.message}`,
});

export const DISCORD_STEPS: readonly StepDef[] = [discordWebhookPost];
