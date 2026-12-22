import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Message,
  type MessageCreateOptions,
  type SendableChannels,
} from "discord.js";
import { z } from "zod";
import { guidSchema, isSnowflake } from "@repo/schemas/ids";
import type { PlatformEvent } from "@repo/supabase/queries/platform/events";
import { httpsUrl } from "./embed-kit";
import { formatPlatformEvent } from "./formatters";

// The whole Discord message for a platform event: the embed, and around it
// what an embed can't do. No env and no DB calls.

/** Discord allows 100, and the text has to fit in 2000 characters. */
const MAX_MENTIONS = 50;

const commentSchema = z.object({ content_id: guidSchema, comment_id: guidSchema });
const reviewSchema = z.object({ content_id: guidSchema });
const mentionsSchema = z.object({ mention_discord_ids: z.array(z.unknown()) });

/** Who the message notifies: the admins the database looked up for a comment, nobody for anything else. */
function mentionIds(event: PlatformEvent): string[] {
  if (event.event_type !== "content.commented") return [];
  const parsed = mentionsSchema.safeParse(event.payload);
  if (!parsed.success) return [];
  return [...new Set(parsed.data.mention_discord_ids.filter(isSnowflake))].slice(0, MAX_MENTIONS);
}

/** Where the event is dealt with in web-admin. Null when the bot doesn't know its address. */
function adminLink(event: PlatformEvent, adminUrl: string | undefined): { label: string; url: string } | null {
  // Discord refuses a message with a button to an address it can't use, like a local one.
  const base = httpsUrl(adminUrl)?.replace(/\/$/, "");
  if (!base) return null;
  if (event.event_type === "content.commented") {
    const parsed = commentSchema.safeParse(event.payload);
    if (!parsed.success) return null;
    const { content_id, comment_id } = parsed.data;
    return { label: "Open the comment", url: `${base}/content/${content_id}?comment=${comment_id}` };
  }
  if (event.event_type === "content.review_changed") {
    const parsed = reviewSchema.safeParse(event.payload);
    return parsed.success ? { label: "Open the post", url: `${base}/content/${parsed.data.content_id}` } : null;
  }
  if (event.event_type === "content.reader_comment_waiting") {
    return { label: "Open waiting comments", url: `${base}/content/reader-comments` };
  }
  if (event.event_type === "content.reader_comment_reported") {
    return { label: "Open reported comments", url: `${base}/content/reader-comments?view=reported` };
  }
  return null;
}

/**
 * Text someone wrote only ever goes in the embed, where a mention never
 * notifies. Mentions that should are in `content`, and `allowedMentions` lists
 * exactly those accounts: no roles, no @everyone, whatever the message says.
 */
export function buildLogMessage(event: PlatformEvent, adminUrl: string | undefined): MessageCreateOptions {
  const ids = mentionIds(event);
  const link = adminLink(event, adminUrl);
  return {
    ...(ids.length > 0 && { content: `${ids.map((id) => `<@${id}>`).join(" ")} You're mentioned in a comment.` }),
    embeds: [formatPlatformEvent(event)],
    ...(link && {
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setLabel(link.label).setStyle(ButtonStyle.Link).setURL(link.url),
        ),
      ],
    }),
    nonce: String(event.id),
    enforceNonce: true,
    allowedMentions: { parse: [], users: ids },
  };
}

export function sendLogMessage(
  channel: SendableChannels,
  event: PlatformEvent,
  adminUrl: string | undefined,
): Promise<Message> {
  return channel.send(buildLogMessage(event, adminUrl));
}
