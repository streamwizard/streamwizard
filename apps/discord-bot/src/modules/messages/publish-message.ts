import type { Guild } from "discord.js";
import { publishToFollowers } from "@repo/discord-api";
import { parseBuiltMessage } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { deleteBuiltMessage, getBuiltMessage, recordBuiltMessagePublication } from "@repo/supabase/queries/discord/built-messages";
import { listMessageSchedules } from "@repo/supabase/queries/discord/servers/message-schedules";
import { clearProblems } from "@repo/supabase/queries/discord/servers/problems";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { createOneAtATime } from "@/lib/one-at-a-time";
import { saveAfterSend } from "@/lib/save-after-send";
import { postDesign, takeDownDesign } from "@/modules/messages/post-design";
import { refuse, type Refused } from "@/modules/messages/refusal";
import { forgetServerButtons } from "@/modules/role-buttons/designs";
import { agreeRows } from "@/modules/welcome/agree";

// A streamer's own message in their server: posting it, bringing what is
// posted up to date, and taking it away. The row in discord_built_messages
// holds the design and which messages in Discord are its.

const BUSY = refuse("busy", "The bot is still busy with this message. Give it a moment.");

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

/** Posts the saved design in the channel, in place of what is already in Discord of it. */
export const publishMessage = async (input: PublishInput): Promise<PublishResult> => (await alone(input.id, () => publish(input))) ?? BUSY;

async function publish({ guild, id, channelId, userId }: PublishInput): Promise<PublishResult> {
  // Read now that nothing else works on it: an older copy doesn't know what is in the channel.
  const row = await getBuiltMessage(supabase, guild.id, id);
  if (!row) return refuse("not_found", "That message was deleted. Reload the page.");
  const design = parseBuiltMessage(row.draft);
  if (!design) return refuse("design", "The bot can't read this message. Save it again, then post it.");

  // Asked now, not remembered: the dashboard saves the settings right before it posts the rules.
  const extraRows = agreeRows(id, await getServerSettings(supabase, guild.id));
  const sentToFollowers = row.send_to_followers && row.published !== null;
  const { refused, posted } = await postDesign({ guild, what: "message", postedAt: row, userId, channelId, design, extraRows, sentToFollowers });
  if (!posted) return refused;

  const { channel, messageIds, isWhole, atFollowers = [] } = posted;
  const isSame = messageIds.join() === row.message_ids.join();
  // The old one is still there as it was: nothing to save.
  if (refused && row.message_ids.length > 0 && isSame) return refused;
  try {
    // A part of it doesn't count as published.
    const publication = { published: isWhole ? design : row.published, channel_id: channel.id, message_ids: messageIds };
    await saveAfterSend(() => recordBuiltMessagePublication(supabase, guild.id, id, publication));
  } catch (error) {
    reportError(error, "discord-bot messages: save", { guildId: guild.id });
    if (isSame) return refuse("other", `The message in #${channel.name} has changed, but saving that here failed. Try again.`);
    return refuse("other", `The message is in #${channel.name}, but saving that here failed. Delete it in Discord before you post it again, or it's there twice.`);
  }
  forgetServerButtons(guild.id);
  // Only what they don't have yet: Discord brings an edit to them by itself. And not next to an old one that is still in the channel.
  const isTwice = refused !== null && row.channel_id === channel.id;
  if (row.send_to_followers && isWhole && !isTwice) await publishAll(guild.id, channel.id, messageIds.filter((messageId) => !atFollowers.includes(messageId)));
  return refused ?? { ok: true, channelId: channel.id, messageIds };
}

/** Best effort: the message is posted, whatever comes of this. */
async function publishAll(guildId: string, channelId: string, messageIds: string[]): Promise<void> {
  try {
    for (const messageId of messageIds) await publishToFollowers(channelId, messageId);
  } catch (error) {
    reportError(error, "discord-bot messages: publish to followers", { guildId });
  }
}

/** Also `ok` when somebody already deleted the message or the row. */
export type RemoveResult = { ok: true } | Refused;

/** Takes the message out of Discord, and then does the rest: with nothing left there, nobody needs to know where it was. */
async function takeOut({ guild, id }: MessageOfServer, rest: () => Promise<RemoveResult>): Promise<RemoveResult> {
  const row = await getBuiltMessage(supabase, guild.id, id);
  if (!row) return { ok: true };
  return (await takeDownDesign({ guild, what: "message", postedAt: row })) ?? rest();
}

/** Takes the message out of Discord. The row stays, as a draft that can be posted again. */
export const takeDownMessage = async (input: MessageOfServer): Promise<RemoveResult> =>
  (await alone(input.id, () => takeOut(input, () => makeDraft(input)))) ?? BUSY;

async function makeDraft({ guild, id }: MessageOfServer): Promise<RemoveResult> {
  try {
    await saveAfterSend(() => recordBuiltMessagePublication(supabase, guild.id, id, null));
  } catch (error) {
    reportError(error, "discord-bot messages: save", { guildId: guild.id });
    return refuse("other", "The message is out of Discord, but saving that here failed. Take it out once more.");
  }
  forgetServerButtons(guild.id);
  return { ok: true };
}

/** Takes the message out of Discord and deletes the row. */
export const deleteMessage = async (input: MessageOfServer): Promise<RemoveResult> =>
  (await alone(input.id, () => takeOut(input, () => deleteRow(input)))) ?? BUSY;

async function deleteRow({ guild, id }: MessageOfServer): Promise<RemoveResult> {
  // Its timed messages go with the row, but what was wrong with them is kept apart from it.
  for (const schedule of await listMessageSchedules(supabase, guild.id)) {
    if (schedule.message_id === id) await clearProblems(supabase, { guildId: guild.id, feature: "messages", subjectId: schedule.id });
  }
  await deleteBuiltMessage(supabase, guild.id, id);
  forgetServerButtons(guild.id);
  return { ok: true };
}
