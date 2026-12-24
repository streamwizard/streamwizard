import type { Guild } from "discord.js";
import { parseBuiltMessage } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { deleteBuiltMessage, getBuiltMessage, recordBuiltMessagePublication } from "@repo/supabase/queries/discord/built-messages";
import { listMessageSchedules } from "@repo/supabase/queries/discord/servers/message-schedules";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { createOneAtATime } from "@/lib/one-at-a-time";
import { saveAfterSend } from "@/lib/save-after-send";
import { postDesign, takeDownDesign } from "@/modules/messages/post-design";
import { refuse, type Refused } from "@/modules/messages/refusal";
import { forgetServerButtons } from "@/modules/role-buttons/designs";

// A streamer's own message in their server: posting it, bringing what is
// posted up to date, and taking it away. The row in discord_built_messages
// holds the design and which messages in Discord are its.

const BUSY = refuse("busy", "This message is being posted right now. Give it a moment.");

const alone = createOneAtATime();

interface MessageOfServer {
  guild: Guild;
  /** The row in discord_built_messages. */
  id: string;
}

export interface PublishInput extends MessageOfServer {
  channelId: string;
  /** The account the server belongs to. */
  userId: string;
}

export type PublishResult = { ok: true; channelId: string; messageIds: string[] } | Refused;

/** Posts the saved design in the channel, or changes the messages that are already there. */
export const publishMessage = async (input: PublishInput): Promise<PublishResult> => (await alone(input.id, () => publish(input))) ?? BUSY;

async function publish({ guild, id, channelId, userId }: PublishInput): Promise<PublishResult> {
  // Read now that nothing else works on it: an older copy doesn't know what is in the channel.
  const row = await getBuiltMessage(supabase, guild.id, id);
  if (!row) return refuse("not_found", "That message was deleted. Reload the page.");
  const design = parseBuiltMessage(row.draft);
  if (!design) return refuse("design", "The bot can't read this message. Save it again, then publish it.");

  const { refused, posted } = await postDesign({ guild, what: "message", postedAt: row, userId, channelId, design });
  if (!posted) return refused;

  const { channel, messageIds, isWhole } = posted;
  try {
    // A part of it doesn't count as published.
    const publication = { published: isWhole ? design : row.published, channel_id: channel.id, message_ids: messageIds };
    await saveAfterSend(() => recordBuiltMessagePublication(supabase, guild.id, id, publication));
  } catch (error) {
    reportError(error, "discord-bot messages: save", { guildId: guild.id });
    return explainNotSaved(channel.name, messageIds.join() === row.message_ids.join());
  }
  forgetServerButtons(guild.id);
  return refused ?? { ok: true, channelId: channel.id, messageIds };
}

const explainNotSaved = (channelName: string, changedInPlace: boolean): Refused =>
  refuse(
    "other",
    changedInPlace
      ? `The message in #${channelName} is changed, but saving that here failed. Publish it again.`
      : `The message is in #${channelName}, but saving that here failed. Delete it in Discord before you publish it again, or it's there twice.`,
  );

export type DeleteResult = { ok: true } | Refused;

/** Takes the message out of Discord and deletes the row. One that somebody already deleted doesn't stand in the way. */
export const deleteMessage = async (input: MessageOfServer): Promise<DeleteResult> => (await alone(input.id, () => remove(input))) ?? BUSY;

async function remove({ guild, id }: MessageOfServer): Promise<DeleteResult> {
  const row = await getBuiltMessage(supabase, guild.id, id);
  if (!row) return { ok: true };

  const refused = await takeDownDesign({ guild, what: "message", postedAt: row });
  if (refused) return refused;

  // Its timed messages go with the row, but what was wrong with them is kept apart from it.
  for (const schedule of await listMessageSchedules(supabase, guild.id)) {
    if (schedule.message_id === id) await clearProblems(supabase, { guildId: guild.id, feature: "messages", subjectId: schedule.id });
  }
  await deleteBuiltMessage(supabase, guild.id, id);
  forgetServerButtons(guild.id);
  return { ok: true };
}
