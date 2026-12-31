import { AttachmentBuilder, DiscordAPIError, RESTJSONErrorCodes, type Guild } from "discord.js";
import { parseTicketMessages, replaceVariables, TICKET_INVITATION } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listTicketMessages } from "@repo/supabase/queries/tickets/archive";
import type { DiscordTicket } from "@repo/supabase/queries/tickets/tickets";
import { guildVariableValues } from "@/lib/built-message";
import { findCategory, getTicketConfig, type TicketConfig } from "@/lib/tickets/config";
import { feedbackRow } from "@/lib/tickets/close/feedback";
import { CONTENT_MAX, cutFilledText } from "@/lib/tickets/fit-text";
import { ticketVariableValues } from "@/lib/tickets/intro";
import { isOpenerDeleted } from "@/lib/tickets/opener";
import { canOpenAnother } from "@/lib/tickets/open/open-again";
import { ticketStatsValues } from "@/lib/tickets/stats";
import { renderTranscriptText, transcriptFileName } from "@/lib/tickets/transcript/transcript-file";
import { readTranscriptImages } from "@/lib/tickets/transcript/transcript-images";
import { isOwnServer } from "@/modules/servers/access";

// The opener's copy of a closed ticket: the dashboard-editable text plus the
// conversation as a file. Best effort. A member with DMs off, or one who left,
// can't be reached, and that is not an error.

/**
 * The conversation of a ticket as files, from the archive. The member's copy
 * leaves out messages that were deleted. In our own server saved images are
 * links in the text. In a streamer's server staff get the images themselves,
 * and the opener, who sent them or saw them, only reads their names.
 */
export async function buildTranscriptFiles(
  guild: Guild,
  ticket: DiscordTicket,
  config: TicketConfig,
  reader: "member" | "staff",
): Promise<AttachmentBuilder[]> {
  const isOwn = await isOwnServer(guild.id);
  const archived = await listTicketMessages(supabase, ticket.id);
  const rows = reader === "staff" ? archived : archived.filter((row) => !row.deleted_at);
  const text = renderTranscriptText(ticket, rows, {
    serverName: guild.name,
    categoryName: findCategory(config, ticket.category)?.name ?? ticket.category,
    fileLinks: isOwn,
  });
  const file = new AttachmentBuilder(Buffer.from(text, "utf8"), { name: transcriptFileName(ticket.ticket_number) });
  return !isOwn && reader === "staff" ? [file, ...(await readTranscriptImages(ticket.id, rows))] : [file];
}

/** DMs off or the bot blocked, and no server in common any more: nothing to do about it. */
const CANT_REACH = new Set<number | string>([
  RESTJSONErrorCodes.CannotSendMessagesToThisUser,
  RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds,
]);

/** The text of the closing message, without the invitation to open another ticket when they can't. */
async function closingText(guild: Guild, ticket: DiscordTicket, config: TicketConfig, text: string): Promise<string> {
  if (!text.includes(TICKET_INVITATION) || (await isOwnServer(guild.id))) return text;
  const isPossible = await canOpenAnother(guild, config, ticket.opener_discord_user_id).catch((error: unknown) => {
    // Not known: then it isn't promised either.
    reportError(error, "discord-bot tickets: can they open another", { ticketId: ticket.id });
    return false;
  });
  if (isPossible) return text;
  return text.split(TICKET_INVITATION).map((part) => part.trimEnd()).join("").trim();
}

export async function sendCloseDm(guild: Guild, ticket: DiscordTicket): Promise<void> {
  if (isOpenerDeleted(ticket)) return;
  try {
    const config = await getTicketConfig(guild.id);
    if (!config.settings?.dm_on_close) return;

    const messages = parseTicketMessages(config.settings.messages);
    const text = await closingText(guild, ticket, config, messages.closeDm);
    const values = {
      ...guildVariableValues(guild),
      ...ticketVariableValues(ticket, config),
      ...(await ticketStatsValues(guild.id)),
      "ticket.close_reason": ticket.close_reason ?? "",
      "ticket.closed_by": ticket.closed_by_name ?? ((await isOwnServer(guild.id)) ? "StreamWizard" : guild.name),
    };
    // The rating asks once, when the category wants feedback and nobody rated yet (a re-sent DM never re-asks).
    const asksFeedback = findCategory(config, ticket.category)?.feedback_enabled !== false && ticket.feedback_rating === null;
    // The question stands above its buttons, so a text that is too long loses its own end.
    const question = asksFeedback ? `\n\n${replaceVariables(messages.feedbackPrompt, values)}` : "";
    const content = cutFilledText(cutFilledText(replaceVariables(text, values), CONTENT_MAX - question.length) + question, CONTENT_MAX);
    const files = await buildTranscriptFiles(guild, ticket, config, "member");
    const user = await guild.client.users.fetch(ticket.opener_discord_user_id);
    await user.send({ content, files, components: asksFeedback ? [feedbackRow(ticket)] : [] });
  } catch (error) {
    if (error instanceof DiscordAPIError && CANT_REACH.has(error.code)) return;
    reportError(error, "discord-bot tickets: close DM", { ticketId: ticket.id });
  }
}
