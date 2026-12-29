"use server";

import type { z } from "zod";
import { createMessage, parseBuiltMessage } from "@repo/discord-message";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { createBuiltMessage, deleteBuiltMessage, getBuiltMessage, saveBuiltMessageDraft } from "@repo/supabase/queries/discord/built-messages";
import { deleteMessageSchedule, listMessageSchedules } from "@repo/supabase/queries/discord/servers/message-schedules";
import { ActionError } from "@/lib/action-error";
import { copyName, messageIssues } from "@/lib/discord/messages/design";
import type { Refusal } from "@/lib/discord/messages/refusal";
import { startMessage } from "@/lib/discord/messages/starting-points";
import { createMessageSchema, oneMessageSchema, saveMessageSchema } from "@/schemas/discord/messages";
import { refuseChannel, refuseDraft, refusePosting } from "@/server/discord/messages/checks";
import { getMessage, MESSAGE_GONE, revalidateMessages, tellAboutRoles } from "@/server/discord/messages/rows";
import { type DiscordActionResult, discordServerAction } from "@/server/discord/servers/action";
import { discordBot } from "@/server/discord/servers/bot";
import { countSend } from "@/server/discord/servers/send-limit";
import { giveRoleIfButtonIsGone, giveRoleWithout } from "@/server/discord/welcome/rules";

/** Makes a message from a starting point. Nothing goes to Discord. */
export async function createDiscordMessage(input: z.input<typeof createMessageSchema>): Promise<DiscordActionResult<{ id: string }>> {
  return discordServerAction(
    input,
    { schema: createMessageSchema, tag: "discord.messages.create", failed: "Couldn't make that message. Try again in a minute." },
    async (_active, { guildId, start }) => {
      const { name, message } = startMessage(start);
      const id = await createBuiltMessage(supabaseAdmin, guildId, { name, draft: message });
      revalidateMessages(guildId);
      return { id };
    },
  );
}

/** Copies what is saved, as a draft of its own. */
export async function duplicateDiscordMessage(input: z.input<typeof oneMessageSchema>): Promise<DiscordActionResult<{ id: string }>> {
  return discordServerAction(
    input,
    { schema: oneMessageSchema, tag: "discord.messages.duplicate", failed: "Couldn't copy that message. Try again in a minute." },
    async (_active, { guildId, id }) => {
      const row = await getMessage(guildId, id);
      const design = parseBuiltMessage(row.draft);
      // Its parts get ids of their own: the bot finds a button or a dropdown somebody used by its id.
      const draft = design ? createMessage(design.elements, design.themeId) : row.draft;
      const copy = await createBuiltMessage(supabaseAdmin, guildId, { name: copyName(row.name), draft });
      revalidateMessages(guildId);
      return { id: copy };
    },
  );
}

async function listTimes(guildId: string, id: string) {
  const schedules = await listMessageSchedules(supabaseAdmin, guildId);
  return schedules.filter((schedule) => schedule.message_id === id);
}

/**
 * Saves the message. What is in Discord stays as it is until it is posted
 * again. `refused`: nothing is saved, and which field has to change.
 */
export async function saveDiscordMessage(input: z.input<typeof saveMessageSchema>): Promise<DiscordActionResult<{ refused: Refusal | null }>> {
  return discordServerAction(
    input,
    { schema: saveMessageSchema, tag: "discord.messages.save", failed: "Couldn't save your message. Try again in a minute." },
    async (active, { guildId, id, name, channelId, sendToFollowers, message }, auth) => {
      const saved = await getMessage(guildId, id);
      const refused = await refuseDraft({ active, auth, message, saved });
      if (refused) return { refused };

      const [issue] = messageIssues(message);
      if (issue && (await listTimes(guildId, id)).some(({ enabled }) => enabled)) {
        return { refused: { field: "message", text: `This message goes out by itself, so it has to be complete. ${issue.message}` } };
      }
      if (channelId && channelId !== saved.draft_channel_id) {
        const refusedChannel = await refuseChannel(active.server, channelId, message);
        if (refusedChannel) return { refused: refusedChannel };
      }

      const isSaved = await saveBuiltMessageDraft(supabaseAdmin, guildId, id, {
        name,
        draft: message,
        draft_channel_id: channelId,
        draft_create_channel: false,
        send_to_followers: sendToFollowers,
      });
      if (!isSaved) throw new ActionError(MESSAGE_GONE);
      await tellAboutRoles(guildId, message, saved.draft);
      revalidateMessages(guildId);
      return { refused: null };
    },
  );
}

/** Posts the message as it is saved, or changes what is in Discord to it. */
export async function postDiscordMessage(input: z.input<typeof oneMessageSchema>): Promise<DiscordActionResult<{ refused: Refusal | null }>> {
  return discordServerAction(
    input,
    { schema: oneMessageSchema, tag: "discord.messages.post", failed: "Couldn't post your message. Check the channel, then try again." },
    async (active, { guildId, id }) => {
      const row = await getMessage(guildId, id);
      if (!row.draft_channel_id) return { refused: { field: "channel", text: "Pick the channel it goes to first." } };
      const refused = await refusePosting(active, row);
      if (refused) return { refused };

      countSend(guildId);
      const answer = await discordBot.publishMessage(guildId, id, { channelId: row.draft_channel_id });
      if (!answer.ok) await giveRoleIfButtonIsGone(active.settings, id);
      // Also after a no: a part of it can be in Discord now.
      revalidateMessages(guildId);
      if (answer.ok) {
        await tellAboutRoles(guildId, row.draft, row.published);
        return { refused: null };
      }
      if (answer.reason === "refused" && answer.code === "channel") return { refused: { field: "channel", text: answer.error } };
      if (answer.reason === "refused" && (answer.code === "design" || answer.code === "partly_sent")) {
        return { refused: { field: "message", text: answer.error } };
      }
      throw new ActionError(answer.error);
    },
  );
}

/** Takes the message out of Discord. It stays here as a draft, to post again later. */
export async function takeDownDiscordMessage(input: z.input<typeof oneMessageSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: oneMessageSchema, tag: "discord.messages.take-down", failed: "Couldn't take that message out of Discord. Try again in a minute." },
    async ({ settings }, { guildId, id }) => {
      const row = await getMessage(guildId, id);
      await giveRoleWithout(settings, id);
      const answer = await discordBot.takeDownMessage(guildId, id);
      // Also after a no: it can be out of Discord without us knowing.
      revalidateMessages(guildId);
      if (!answer.ok) throw new ActionError(answer.error);
      await tellAboutRoles(guildId, row.draft, row.published);
      return {};
    },
  );
}

/** Deletes the message here, takes it out of Discord, and stops the times it was sent. */
export async function deleteDiscordMessage(input: z.input<typeof oneMessageSchema>): Promise<DiscordActionResult> {
  return discordServerAction(
    input,
    { schema: oneMessageSchema, tag: "discord.messages.delete", failed: "Couldn't delete that message. Try again in a minute." },
    async ({ settings }, { guildId, id }) => {
      const row = await getBuiltMessage(supabaseAdmin, guildId, id);
      await giveRoleWithout(settings, id);
      const answer = row && (await discordBot.deleteMessage(guildId, id));
      if (row && answer && !answer.ok) {
        if (answer.reason !== "unreachable" || row.message_ids.length > 0) throw new ActionError(answer.error);
        // Nothing of it is in Discord, so this doesn't need the bot.
        for (const { id: time } of await listTimes(guildId, id)) await deleteMessageSchedule(supabaseAdmin, guildId, time);
        await deleteBuiltMessage(supabaseAdmin, guildId, id);
      }
      if (row) await tellAboutRoles(guildId, row.draft, row.published);
      revalidateMessages(guildId);
      return {};
    },
  );
}
