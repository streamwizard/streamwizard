import type { Announcement, VariableValues } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { recordAnnouncementPosted, type DiscordAnnouncement } from "@repo/supabase/queries/discord/announcements";
import type { MessageChannel } from "../channel-checks";
import { saveAfterSend } from "../save-after-send";
import { postAnnouncement, type PostAnnouncementResult } from "./post";

/** The message is in Discord, but the row doesn't say so. The message is written for the admin. */
export class AnnouncementNotSavedError extends Error {
  constructor(channelName: string, edited: boolean, cause: unknown) {
    super(
      edited
        ? `The message in #${channelName} is updated, but saving that here failed. Update it again, that doesn't ping anyone.`
        : `It's posted in #${channelName}, but saving that here failed. Don't post it again, or everyone gets it twice. To change it, delete the message in Discord first.`,
      { cause },
    );
    this.name = "AnnouncementNotSavedError";
  }
}

export interface SendAnnouncementInput {
  guildId: string;
  row: Pick<DiscordAnnouncement, "id" | "channel_id" | "message_id">;
  channel: MessageChannel;
  announcement: Announcement;
  values: VariableValues;
  /** See recordAnnouncementPosted. */
  fromStatus?: "posting";
}

/**
 * Posts the announcement, or edits the message an earlier post left in this
 * channel, and saves where it is. Used by the route and the scheduler.
 */
export async function sendAnnouncement(input: SendAnnouncementInput): Promise<PostAnnouncementResult> {
  const { guildId, row, channel, announcement, values, fromStatus } = input;
  // An id only means something in the channel the message is in.
  const previousMessageId = row.channel_id === channel.id ? row.message_id : null;
  const result = await postAnnouncement({ channel, announcement, values, previousMessageId });

  const publication = { posted: announcement, channel_id: channel.id, message_id: result.messageId };
  try {
    await saveAfterSend(() => recordAnnouncementPosted(supabase, guildId, row.id, publication, fromStatus));
  } catch (error) {
    throw new AnnouncementNotSavedError(channel.name, previousMessageId !== null && !result.resent, error);
  }
  return result;
}
