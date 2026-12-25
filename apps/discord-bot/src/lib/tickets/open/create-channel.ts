import { ChannelType, PermissionFlagsBits } from "discord.js";
import { renderTicketChannelName } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { getDiscordIntegrationByDiscordUserId } from "@repo/supabase/queries/discord/discord";
import { insertTicketAnswers, type TicketCategory } from "@repo/supabase/queries/tickets/config";
import { closeTicket, createTicket, getTicketOpenerProfile, nextTicketNumber, ticketChannelName } from "@repo/supabase/queries/tickets/tickets";
import { reportError } from "@repo/sentry";
import { markSelfAction } from "@/lib/server-log/self-actions";
import { computeTicketOverwrites } from "@/lib/tickets/access";
import { recordTicketEvent } from "@/lib/tickets/events";
import { CONTENT_MAX, cutFilledText } from "@/lib/tickets/fit-text";
import { buildTicketIntroMessage, type OwnSupport } from "@/lib/tickets/intro";
import { storedDescription, type TicketFormResult } from "@/lib/tickets/open/form";
import type { OpenContext } from "@/lib/tickets/open/open";
import { dropPendingOpen } from "@/lib/tickets/open/pending";
import { finish, type AnyOpenInteraction } from "@/lib/tickets/open/replies";
import { guildUploadLimit, postWithUploads, skippedForOpener, skippedForStaff, type SkippedUpload } from "@/lib/tickets/open/uploads";
import { ticketStatsValues } from "@/lib/tickets/stats";
import { trackTicketChannel } from "@/lib/tickets/ticket-activity";

/** The StreamWizard account of whoever opened it, for our own support. In a streamer's server nobody has any business with it. */
async function readOwnSupport({ isOwn, opener }: OpenContext): Promise<{ userId: string | null; support: OwnSupport | null }> {
  if (!isOwn) return { userId: null, support: null };
  const { data: integration } = await getDiscordIntegrationByDiscordUserId(supabase, opener.id);
  const userId = integration?.user_id ?? null;
  return { userId, support: { opener: userId ? await getTicketOpenerProfile(supabase, userId) : null } };
}

/** Makes the ticket's channel and row, and posts its first message. */
export async function createTicketChannel(
  interaction: AnyOpenInteraction,
  context: OpenContext,
  category: TicketCategory,
  form: TicketFormResult,
  parent: string,
): Promise<void> {
  const { guild, config, member, opener, note, noteId } = context;
  const forSomeoneElse = opener.id !== member.id;
  // Used up now: the ticket is being made, whatever happens next.
  if (noteId) dropPendingOpen(guild.id, member.id, noteId);

  const { userId: openerUserId, support } = await readOwnSupport(context);
  const ticketNumber = await nextTicketNumber(supabase, guild.id);

  const channel = await guild.channels.create({
    name: renderTicketChannelName(
      category.channel_name_template,
      {
        "ticket.number": String(ticketNumber).padStart(4, "0"),
        "ticket.category": category.name,
        "member.name": opener.displayName,
      },
      ticketChannelName(ticketNumber),
    ),
    type: ChannelType.GuildText,
    parent,
    rateLimitPerUser: category.slowmode_seconds || undefined,
    permissionOverwrites: computeTicketOverwrites({
      everyoneRoleId: guild.roles.everyone.id,
      botId: guild.client.user.id,
      settings: config.settings,
      category,
      ticket: { opener_discord_user_id: opener.id, claimed_by_discord_user_id: null },
      memberIds: [],
      // Without the role that answers every ticket it isn't opened: nobody would see it.
      roleExists: (roleId) => roleId === config.settings?.staff_role_id || guild.roles.cache.has(roleId),
    }),
  });
  // The server log would otherwise report the new channel as a staff action.
  markSelfAction("channel", channel.id);

  // If the ticket row or intro message fails, the channel would be left behind
  // with nothing tracking it — remove it (and close the row, if it got that far)
  // and let the handler report the error. The allocated ticket number is skipped.
  let ticketCreated = false;
  // Files from the form that couldn't be re-uploaded. The ticket opens without them.
  let skippedFiles: SkippedUpload[] = [];
  try {
    const ticket = await createTicket(supabase, {
      guildId: guild.id,
      ticketNumber,
      channelId: channel.id,
      openerDiscordUserId: opener.id,
      openerUserId,
      subject: form.subject,
      description: storedDescription(form),
      category: category.slug,
      product: form.product,
      openerName: opener.displayName,
      referencesMessageUrl: note?.referencesMessageUrl ?? null,
      createdByDiscordUserId: forSomeoneElse ? member.id : null,
    });
    ticketCreated = true;
    // Answers are history for the dashboard; the ticket works without them.
    await insertTicketAnswers(supabase, ticket.id, form.answers).catch((error) =>
      reportError(error, "discord-bot tickets: save answers", { ticketId: ticket.id }),
    );
    // Opened by staff for someone: the timeline names the staff member as actor.
    await recordTicketEvent(guild, ticket, "opened", forSomeoneElse ? member : opener, "discord");
    trackTicketChannel(guild.id, channel.id, {
      ticketId: ticket.id,
      number: ticket.ticket_number,
      channelId: channel.id,
      openerId: ticket.opener_discord_user_id,
      formOwnerId: ticket.form_discord_user_id,
      categorySlug: ticket.category,
    });

    const { leading, message: intro } = buildTicketIntroMessage(ticket, config, support, {
      answers: form.answers,
      description: form.description,
      member: opener,
      values: await ticketStatsValues(guild.id),
    });
    // The ticket opens without an opening embed Discord won't take.
    for (const embed of leading) {
      await channel
        .send({ embeds: [embed], allowedMentions: { parse: [] } })
        .catch((error) => reportError(error, "discord-bot tickets: opening embed", { ticketId: ticket.id }));
    }
    const lines = [intro.content];
    if (note?.referencesMessageUrl) lines.push(`About this message: ${note.referencesMessageUrl}`);
    if (forSomeoneElse) lines.push(`Opened by ${member} on their behalf.`);
    // The form's files go on this first message: Discord's links to them expire.
    const me = guild.members.me;
    skippedFiles = await postWithUploads(channel, { ...intro, content: cutFilledText(lines.join("\n"), CONTENT_MAX) }, form.files, {
      // The interaction knows the guild's limit; a DM interaction only knows the DM's.
      limitBytes:
        interaction.guildId === guild.id && interaction.attachmentSizeLimit > 0
          ? interaction.attachmentSizeLimit
          : guildUploadLimit(guild.premiumTier),
      canAttach: me ? channel.permissionsFor(me).has(PermissionFlagsBits.AttachFiles) : true,
      ticketId: ticket.id,
    });
    if (skippedFiles.length > 0) {
      await channel
        .send({ content: skippedForStaff(skippedFiles).slice(0, 2000), allowedMentions: { parse: [] } })
        .catch((error) => reportError(error, "discord-bot tickets: skipped files notice", { ticketId: ticket.id }));
    }
  } catch (error) {
    if (ticketCreated) {
      // Closed straight in the DB, not through finalizeTicketClose: a ticket
      // that never got its intro message shouldn't reach the log as a close.
      await closeTicket(supabase, channel.id, {
        code: "force",
        reason: "Ticket creation failed",
        closedByDiscordUserId: guild.client.user.id,
        closedByName: context.isOwn ? guild.client.user.username : null,
      }).catch(() => {});
      trackTicketChannel(guild.id, channel.id, null);
    }
    await channel.delete("Ticket creation failed").catch(() => {});
    throw error;
  }

  const opened = forSomeoneElse
    ? `✅ Opened <#${channel.id}> for ${opener.displayName}.`
    : `✅ Your ticket is open: <#${channel.id}>`;
  const notAttached = skippedForOpener(skippedFiles);
  await finish(interaction, (notAttached ? `${opened}\n${notAttached}` : opened).slice(0, 2000));
}
