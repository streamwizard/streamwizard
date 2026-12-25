import { ChannelType, MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { supabase } from "@repo/supabase";
import { listTicketMembers } from "@repo/supabase/queries/tickets/lifecycle";
import { formatTicketNumber, getTicketByNumber, type DiscordTicket } from "@repo/supabase/queries/tickets/tickets";
import { isHiddenFromTeam } from "@/lib/tickets/access";
import { buildTranscriptFiles } from "@/lib/tickets/close/close-dm";
import { CLOSE_RESULT_MESSAGES } from "@/lib/tickets/close/close";
import { findCategory, getTicketConfig } from "@/lib/tickets/config";
import { loadTicketContext } from "@/lib/tickets/manage/actions";
import { isStaff } from "@/lib/tickets/staff";

type Interaction = ChatInputCommandInteraction<"cached">;

/** The ticket somebody means: the one with that number, or the open one in this channel. A sentence when there is none. */
async function findTicket({ guildId, channel }: Interaction, number: number | null): Promise<DiscordTicket | string> {
  if (number !== null) {
    return (await getTicketByNumber(supabase, guildId, number)) ?? `There's no ticket ${formatTicketNumber(number)} in this server.`;
  }
  if (channel?.type !== ChannelType.GuildText) return "This isn't a ticket channel.";
  return (await loadTicketContext(channel))?.ticket ?? CLOSE_RESULT_MESSAGES.not_a_ticket;
}

/** Whether a ticket that is hidden from the team is one for `member` too: the same people its channel lets in. */
async function isInTicket({ id, permissions }: GuildMember, ticket: DiscordTicket): Promise<boolean> {
  if (permissions.has(PermissionFlagsBits.Administrator)) return true;
  if (id === ticket.claimed_by_discord_user_id || id === ticket.opener_discord_user_id) return true;
  return (await listTicketMembers(supabase, ticket.id)).some(({ discord_user_id }) => discord_user_id === id);
}

/**
 * `/ticket transcript`: the conversation as a file, for its opener and staff.
 * With a number it also finds one that closed, whose channel is gone.
 */
export async function sendTranscript(interaction: Interaction): Promise<void> {
  const tell = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

  const ticket = await findTicket(interaction, interaction.options.getInteger("number"));
  if (typeof ticket === "string") return void (await tell(ticket));

  const config = await getTicketConfig(interaction.guildId);
  const staff = isStaff(interaction.member, config.settings, findCategory(config, ticket.category));
  if (!staff && ticket.opener_discord_user_id !== interaction.user.id) {
    return void (await tell("Only the opener and staff can get the transcript."));
  }
  if (isHiddenFromTeam(config.settings, ticket) && !(await isInTicket(interaction.member, ticket))) {
    const name = `Ticket ${formatTicketNumber(ticket.ticket_number)}`;
    return void (await tell(`${name} is only for the person who took it, the people in it and administrators.`));
  }
  if (ticket.transcript_purged_at) {
    return void (await tell(`The conversation of ticket ${formatTicketNumber(ticket.ticket_number)} is gone. It's deleted a year after a ticket closes.`));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const files = await buildTranscriptFiles(interaction.guild, ticket, config, staff ? "staff" : "member");
  await interaction.editReply({ content: ticket.status === "open" ? "The conversation so far." : "The conversation.", files });
}
