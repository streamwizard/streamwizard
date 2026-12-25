import { createHmac } from "node:crypto";
import type { Attachment, Collection, Message, TextChannel } from "discord.js";
import { R2Storage } from "@repo/storage";
import { supabase } from "@repo/supabase";
import {
  archiveTicketMessage,
  countCopiedImages,
  insertMissingTicketMessages,
  listArchivedMessageIds,
  stampTicketTranscript,
  type ArchivedMessage,
} from "@repo/supabase/queries/tickets/archive";
import { ticketFilesPrefix } from "@repo/supabase/queries/tickets/purged-files";
import type { DiscordTicket } from "@repo/supabase/queries/tickets/tickets";
import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";
import { displayNameOf } from "@/lib/server-log/refs";
import { findCategory, getTicketConfig } from "@/lib/tickets/config";
import { isStaff } from "@/lib/tickets/staff";

// Turns a Discord message into an archive row. Small images are copied to R2
// so screenshots survive Discord's expiring CDN links; anything bigger, and
// every non-image file, keeps metadata only to keep storage cheap. The live
// archive (lib/tickets/transcript/archive.ts) does this per message as it arrives; the
// reconcile below walks the channel once, at close and at startup, and only
// inserts what the archive missed. A person's message counts as ticket
// activity either way.

export const MAX_IMAGE_BYTES = 500 * 1024;
export const MAX_IMAGES_PER_TICKET = 20;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

interface StoredAttachment {
  id: string;
  name: string;
  size: number;
  content_type: string | null;
  /** Set only when the file was copied to R2. */
  r2_key: string | null;
  url: string | null;
}

interface TicketRef {
  id: string;
  guild_id: string;
}

/** What the reconcile also needs, to tell staff's messages from the opener's. */
interface ReconciledTicket extends TicketRef, TicketPeople {
  category: string;
}

type TicketPeople = Pick<DiscordTicket, "opener_discord_user_id" | "form_discord_user_id">;

/** Mutable: how many images of this ticket have an R2 copy so far. */
export interface ImageBudget {
  imagesCopied: number;
}

let r2: R2Storage | null | undefined;
function getR2(): R2Storage | null {
  if (r2 === undefined) {
    const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ASSETS_BUCKET, NEXT_PUBLIC_CDN_URL } = env;
    r2 =
      R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_ASSETS_BUCKET && NEXT_PUBLIC_CDN_URL
        ? new R2Storage({
            accountId: R2_ACCOUNT_ID,
            accessKeyId: R2_ACCESS_KEY_ID,
            secretAccessKey: R2_SECRET_ACCESS_KEY,
            bucket: R2_ASSETS_BUCKET,
          })
        : null;
  }
  return r2;
}

async function fetchAllMessages(channel: TextChannel): Promise<Message<true>[]> {
  const messages: Message<true>[] = [];
  let before: string | undefined;
  for (;;) {
    const batch: Collection<string, Message<true>> = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;
    messages.push(...batch.values());
    before = batch.last()?.id;
  }
  return messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

async function copyImage(ticket: TicketRef, attachment: Attachment) {
  const storage = getR2();
  if (!storage || !env.R2_SECRET_ACCESS_KEY || !env.NEXT_PUBLIC_CDN_URL) return null;

  const response = await fetch(attachment.url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return null;
  const body = new Uint8Array(await response.arrayBuffer());
  if (body.byteLength > MAX_IMAGE_BYTES) return null;

  // Not guessable, because the bucket is served publicly. Always the same for
  // one image: saving it again replaces the copy that is there, so the archive
  // names every image in the bucket.
  const name = createHmac("sha256", env.R2_SECRET_ACCESS_KEY).update(`${ticket.id}/${attachment.id}`).digest("hex").slice(0, 32);
  const safeName = attachment.name.replace(/[^\w.-]/g, "_").slice(-80);
  // In the ticket's own folder: rest-api deletes that folder once the transcript is purged.
  const key = `${ticketFilesPrefix(ticket.guild_id, ticket.id)}${name}-${safeName}`;
  await storage.putObject(key, body, attachment.contentType ?? "application/octet-stream");
  return { key, url: `${env.NEXT_PUBLIC_CDN_URL.replace(/\/$/, "")}/${key}` };
}

export const isSmallImage = (attachment: Pick<Attachment, "contentType" | "size">): boolean =>
  IMAGE_TYPES.has(attachment.contentType?.split(";")[0] ?? "") && attachment.size <= MAX_IMAGE_BYTES;

/** Whether a message counts as ticket activity: someone wrote it, not a bot, a webhook or Discord itself. */
export const isPersonsMessage = (message: Message): boolean => !message.author.bot && !message.webhookId && !message.system;

/**
 * Whether the opener, or whoever the ticket was opened for, deleted their
 * account, which emptied the bot's posts in the archive. The card in Discord
 * still holds the form, so the bot's posts aren't copied again.
 */
export const botPostsRemoved = (ticket: TicketPeople): boolean =>
  ticket.opener_discord_user_id === "deleted" || ticket.form_discord_user_id === null;

/** Whether the author counts as staff for response metrics. The opener never does, whatever their roles. */
export async function wroteAsStaff(message: Message<true>, ticket: { openerId: string; categorySlug: string }): Promise<boolean> {
  if (message.author.id === ticket.openerId) return false;
  const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member) return false;
  const config = await getTicketConfig(message.guildId);
  return isStaff(member, config.settings, findCategory(config, ticket.categorySlug));
}

/** The archive row for one message. Copies its small images to R2 while the ticket's budget lasts. */
export async function toArchivedMessage(ticket: TicketRef, message: Message, budget: ImageBudget): Promise<ArchivedMessage> {
  const attachments: StoredAttachment[] = [];
  for (const attachment of message.attachments.values()) {
    let copied: { key: string; url: string } | null = null;
    if (isSmallImage(attachment) && budget.imagesCopied < MAX_IMAGES_PER_TICKET) {
      // A failed copy only loses the preview, never the message.
      copied = await copyImage(ticket, attachment).catch((error) => {
        reportError(error, "discord-bot tickets: copy image", { ticketId: ticket.id, attachmentId: attachment.id });
        return null;
      });
      if (copied) budget.imagesCopied++;
    }
    attachments.push({
      id: attachment.id,
      name: attachment.name,
      size: attachment.size,
      content_type: attachment.contentType,
      r2_key: copied?.key ?? null,
      url: copied?.url ?? null,
    });
  }

  return {
    message_id: message.id,
    author_discord_id: message.author.id,
    author_name: displayNameOf(message.author, message.member) ?? message.author.username,
    author_avatar_url: message.author.displayAvatarURL({ size: 64 }),
    author_is_bot: message.author.bot,
    content: message.content,
    embeds: message.embeds.map((embed) => embed.toJSON()) as unknown as ArchivedMessage["embeds"],
    attachments: attachments as unknown as ArchivedMessage["attachments"],
    created_at: message.createdAt.toISOString(),
    edited_at: message.editedAt?.toISOString() ?? null,
  };
}

/**
 * Walks the channel and archives every message the live archive missed, then
 * stamps the transcript as saved. A person's message goes through the same
 * write as a live one, so it also moves the ticket's activity and takes back
 * the inactivity reminder it answers. Returns the transcript's size. Throws if the
 * channel can't be read or the rows can't be written, so a close can refuse to
 * delete the channel.
 */
export async function reconcileTicketTranscript(channel: TextChannel, ticket: ReconciledTicket): Promise<number> {
  const [messages, archived] = await Promise.all([fetchAllMessages(channel), listArchivedMessageIds(supabase, ticket.id)]);
  const withoutBots = botPostsRemoved(ticket);
  const missing = messages.filter((message) => !archived.has(message.id) && !(withoutBots && message.author.bot));

  if (missing.length > 0) {
    // Images already copied count against the cap; the rest of the budget goes to the gap.
    const budget: ImageBudget = { imagesCopied: await countCopiedImages(supabase, ticket.id) };
    const author = { openerId: ticket.opener_discord_user_id, categorySlug: ticket.category };
    const rows: ArchivedMessage[] = [];
    for (const message of missing) {
      const row = await toArchivedMessage(ticket, message, budget);
      if (isPersonsMessage(message)) {
        await archiveTicketMessage(supabase, ticket.id, row, { counts: true, byStaff: await wroteAsStaff(message, author) });
      } else {
        rows.push(row);
      }
    }
    await insertMissingTicketMessages(supabase, ticket.id, rows);
  }
  return stampTicketTranscript(supabase, ticket.id);
}

