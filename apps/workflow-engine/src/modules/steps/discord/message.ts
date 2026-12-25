import type { DiscordActionRow, DiscordEmbed } from "@repo/discord-api";
import { breakMentions } from "@repo/discord-api/mentions";
import { DISCORD_LIMITS, toApiActionRow } from "@repo/discord-message";
import type { DiscordEmbedConfig } from "@repo/workflows/catalog/discord";
import type { DiscordButton } from "@repo/workflows/catalog/discord-fields";
import { cutText } from "@repo/workflows/lib/text";
import type { TemplateScope } from "@repo/workflows/variables/resolve";
import { stepText } from "../twitch/text";
import { buildEmbed } from "./embed";

/** Discord's limit for the text of a message. */
const TEXT_MAX = 2000;
const TEST = "[test]";

export type MessageConfig = { text: string; embed: DiscordEmbedConfig | null; buttons: DiscordButton[] };
export type BuiltStepMessage = { content: string; embeds: DiscordEmbed[]; components: DiscordActionRow[] };

/**
 * A step's text for Discord: the values filled in, then every @ in it that
 * could ping broken up, then cut. In that order: two values next to each
 * other can make a mention together, and breaking one up adds a character.
 */
export function discordText(template: string, scope: TemplateScope, max: number, test = false): string {
  return template ? cutText(breakMentions(stepText(template, scope, test, max)), max).trim() : "";
}

/** The same for an embed or an event, where nothing pings anyway. A link stays whole: an @ is part of many of them. */
export function quietText(template: string, scope: TemplateScope, max: number): string {
  const filled = template ? stepText(template, scope, false, max) : "";
  return /^https:\/\/\S+$/.test(filled) ? filled : cutText(breakMentions(filled), max);
}

/** A step's message, all of it, or null when nothing is left once its values are filled in. `line` is our own ping, above the text. */
export function buildMessage(config: MessageConfig, scope: TemplateScope, { test, line = "" }: { test: boolean; line?: string }): BuiltStepMessage | null {
  const embed = config.embed ? buildEmbed(config.embed, (template, max) => quietText(template, scope, max), new Date()) : null;
  const text = discordText(config.text, scope, TEXT_MAX - line.length - 1, test);
  // The tag alone isn't a message. Under an embed it still says that this is a test.
  const written = text === TEST ? "" : text;
  if (!written && !embed) return null;
  const buttons = config.buttons.map(({ id, label, name, style }) => ({
    id,
    kind: "workflow" as const,
    // Discord refuses a button without a text.
    label: discordText(label, scope, DISCORD_LIMITS.buttonLabel) || name,
    style,
    name,
  }));
  return {
    content: [line, written || (test ? TEST : "")].filter(Boolean).join("\n"),
    embeds: embed ? [embed] : [],
    components: buttons.length > 0 ? [toApiActionRow({ id: "buttons", type: "buttons", buttons })] : [],
  };
}
