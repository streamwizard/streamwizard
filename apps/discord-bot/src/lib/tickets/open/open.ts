import { ActionRowBuilder, ChannelType, MessageFlags, PermissionFlagsBits, StringSelectMenuBuilder } from "discord.js";
import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  Guild,
  GuildMember,
  MessageContextMenuCommandInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
  User,
  UserContextMenuCommandInteraction,
} from "discord.js";
import { supabase } from "@repo/supabase";
import { getDiscordIntegrationByDiscordUserId } from "@repo/supabase/queries/discord/discord";
import { insertTicketAnswers, type TicketCategory } from "@repo/supabase/queries/tickets/config";
import {
  closeTicket,
  countOpenTickets,
  createTicket,
  getTicketOpenerProfile,
  nextTicketNumber,
  ticketChannelName,
} from "@repo/supabase/queries/tickets/tickets";
import { getOpenerTicketStats } from "@repo/supabase/queries/tickets/lifecycle";
import { reportError } from "@repo/sentry";
import { expireReply } from "@/lib/ephemeral";
import { isOwnGuild } from "@/lib/own-guild";
import { markSelfAction } from "@/lib/server-log/self-actions";
import { computeTicketOverwrites, renderChannelName, whyCannotOpen } from "@/lib/tickets/access";
import { trackTicketChannel } from "@/lib/tickets/ticket-activity";
import {
  activeCategories,
  activeProducts,
  categoryFields,
  getTicketConfig,
  ticketsReady,
  type TicketConfig,
} from "@/lib/tickets/config";
import { recordTicketEvent } from "@/lib/tickets/events";
import { buildTicketModal, readTicketForm, storedDescription, type FormReader, type TicketFormResult } from "@/lib/tickets/open/form";
import { FIELD_IDS, TICKET_IDS, ticketId } from "@/lib/tickets/ids";
import { buildTicketIntroMessage } from "@/lib/tickets/intro";
import { dropPendingOpen, getPendingOpen, isForMember, type PendingOpen } from "@/lib/tickets/open/pending";
import { ticketStatsValues } from "@/lib/tickets/stats";
import { guildUploadLimit, postWithUploads, skippedForOpener, skippedForStaff, type SkippedUpload } from "@/lib/tickets/open/uploads";

const NOT_SET_UP = "Ticketing isn't set up in this server yet.";
const NOT_FROM_DM = "Tickets can't be opened from a DM here. Head to the server and use the ticket panel.";
const CATEGORY_GONE = "That ticket category isn't available anymore. Hit Create Ticket again to pick another.";
const NOTE_GONE = "That form expired. Run Create ticket for user again.";
const MEMBER_NOT_FOUND = "Couldn't find that member in the server, so no ticket was opened.";
const FORM_CHANGED = "The ticket form changed while you had it open. Hit Create Ticket again, it only takes a moment.";

/** Where a ticket can start. All of these can show the form. */
type OpenInteraction =
  | ButtonInteraction
  | StringSelectMenuInteraction
  | ChatInputCommandInteraction
  | MessageContextMenuCommandInteraction
  | UserContextMenuCommandInteraction;

type AnyOpenInteraction = OpenInteraction | ModalSubmitInteraction;

/**
 * Picked from the bot's own ephemeral "which category?" prompt, directly or
 * through the form it led to. Answers then replace that prompt instead of
 * stacking a second ephemeral message under it.
 */
function fromPicker(interaction: AnyOpenInteraction) {
  const onMessage = interaction.isStringSelectMenu() || (interaction.isModalSubmit() && interaction.isFromMessage());
  return onMessage && interaction.message.flags.has(MessageFlags.Ephemeral) ? interaction : null;
}

/** A one-off ephemeral answer that removes itself after a few minutes. */
async function answer(interaction: AnyOpenInteraction, content: string): Promise<void> {
  if (!(await inPlace(interaction, (picker) => picker.update({ content, components: [] })))) {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  }
  expireReply(interaction);
}

/** Acknowledges before the slow part. `finish` then writes the answer. */
async function defer(interaction: AnyOpenInteraction): Promise<void> {
  if (!(await inPlace(interaction, (picker) => picker.deferUpdate()))) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
}

/**
 * Runs `respond` on the prompt when there is one. False when there isn't, or
 * when the prompt already expired while the form was open, so the caller
 * answers with a fresh message instead.
 */
async function inPlace(
  interaction: AnyOpenInteraction,
  respond: (picker: NonNullable<ReturnType<typeof fromPicker>>) => Promise<unknown>,
): Promise<boolean> {
  const picker = fromPicker(interaction);
  if (!picker) return false;
  try {
    await respond(picker);
    return true;
  } catch (error) {
    if (interaction.replied || interaction.deferred) throw error;
    return false;
  }
}

async function finish(interaction: AnyOpenInteraction, content: string): Promise<void> {
  await interaction.editReply({ content, components: [] });
  expireReply(interaction);
}

/**
 * Who is opening a ticket, and for whom. Resolved once per interaction, so
 * the rest of the flow never asks whether it came from a server or a DM.
 */
export interface OpenContext {
  guild: Guild;
  config: TicketConfig;
  /** Who is clicking. */
  member: GuildMember;
  /** Whose ticket it becomes: the member, unless staff open one for someone else. */
  opener: GuildMember;
  /** What the ticket starts from, when it came from a right-click menu. The picker and the form carry the id. */
  noteId: string | null;
  note: PendingOpen | null;
}

/**
 * The single server a DM can open tickets in: the one that turned DM tickets
 * on and has this person as a member. Null when there is none.
 */
export async function findDmTicketGuild(client: Client<true>, user: User): Promise<{ guild: Guild; member: GuildMember; config: TicketConfig } | null> {
  for (const guild of client.guilds.cache.values()) {
    if (!isOwnGuild(guild.id)) continue;
    const config = await getTicketConfig(guild.id);
    if (!config.settings?.dm_open_enabled) continue;
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (member) return { guild, member, config };
  }
  return null;
}

/** The context, or why there is no ticket to open, as a sentence for whoever clicked. */
async function resolveContext(interaction: AnyOpenInteraction, noteId: string | null): Promise<OpenContext | string> {
  let guild: Guild;
  let member: GuildMember;
  let config: TicketConfig;
  if (interaction.inCachedGuild()) {
    guild = interaction.guild;
    member = interaction.member;
    config = await getTicketConfig(guild.id);
  } else {
    const found = await findDmTicketGuild(interaction.client, interaction.user);
    if (!found) return NOT_FROM_DM;
    ({ guild, member, config } = found);
  }

  const note = noteId ? getPendingOpen(guild.id, member.id, noteId) : null;
  // A note about a message only adds its link: the ticket opens without it.
  if (noteId && !note && isForMember(noteId)) return NOTE_GONE;
  // Staff opening a ticket for someone: the note says who. Never their own instead.
  const opener = note?.onBehalfOfId ? await guild.members.fetch(note.onBehalfOfId).catch(() => null) : member;
  if (!opener) return MEMBER_NOT_FOUND;
  return { guild, config, member, opener, noteId, note };
}

function buildCategoryPicker(categories: TicketCategory[], noteId: string | null) {
  const select = new StringSelectMenuBuilder()
    .setCustomId(ticketId(TICKET_IDS.pickCategory, noteId))
    .setPlaceholder("Pick a category")
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      categories.map((category) => ({
        label: category.name,
        value: category.slug,
        // Discord rejects an empty description, so it is left off.
        ...(category.description ? { description: category.description } : {}),
        ...(category.emoji ? { emoji: category.emoji } : {}),
      })),
    );

  return {
    content: "What kind of ticket is this?",
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)],
    flags: MessageFlags.Ephemeral,
  } as const;
}

/** Shows the category's form, or opens the ticket straight away when the form asks nothing. */
async function startTicket(interaction: OpenInteraction, context: OpenContext, category: TicketCategory): Promise<void> {
  const { config, note, noteId } = context;
  const prefill = { description: note?.description };
  const modal = buildTicketModal(category, categoryFields(config, category), activeProducts(config), prefill, noteId);
  if (modal) {
    await interaction.showModal(modal);
    return;
  }
  await defer(interaction);
  await openTicket(interaction, context, category, {
    subject: category.name,
    description: note?.description ?? "",
    product: null,
    answers: [],
    files: [],
  });
}

/**
 * The panel. With a category slug (a per-category button, a select menu
 * option) it goes to that category. Bare (the single Create Ticket button,
 * including panels posted before categories were configurable, and the DM
 * button) it asks which category first, unless there is only one. `noteId` is
 * what a right-click menu kept for this ticket (open/pending.ts).
 */
export async function handleCreate(interaction: OpenInteraction, slug: string | null, noteId: string | null = null): Promise<void> {
  const context = await resolveContext(interaction, noteId);
  if (typeof context === "string") {
    await answer(interaction, context);
    return;
  }
  const { config } = context;
  const categories = activeCategories(config);
  if (!ticketsReady(config.settings) || categories.length === 0) {
    await answer(interaction, NOT_SET_UP);
    return;
  }

  if (slug === null && categories.length > 1) {
    await interaction.reply(buildCategoryPicker(categories, noteId));
    expireReply(interaction);
    return;
  }

  const category = slug === null ? categories[0] : categories.find((c) => c.slug === slug);
  if (!category) {
    await answer(interaction, CATEGORY_GONE);
    return;
  }

  // Checked before the form, so nobody fills one in only to be turned away.
  const refusal = await whyNot(context, category);
  if (refusal) {
    await answer(interaction, refusal);
    return;
  }
  await startTicket(interaction, context, category);
}

/** Why the opener can't have a ticket in `category` right now. Null when they can. */
async function whyNot({ guild, config, opener }: OpenContext, category: TicketCategory): Promise<string | null> {
  if (!config.settings) return NOT_SET_UP;
  const parentId = category.discord_category_id ?? config.settings.category_id;
  const [stats, openInCategory] = await Promise.all([
    getOpenerTicketStats(supabase, guild.id, opener.id),
    countOpenTickets(supabase, guild.id, category.slug),
  ]);
  return whyCannotOpen({
    member: {
      roleIds: [...opener.roles.cache.keys()],
      timedOut: opener.isCommunicationDisabled(),
    },
    settings: config.settings,
    category,
    stats,
    openInCategory,
    channelsInParent: guild.channels.cache.filter((channel) => channel.parentId === parentId).size,
  });
}

export async function handleCreateButton(interaction: ButtonInteraction, slug: string | null): Promise<void> {
  await handleCreate(interaction, slug);
}

/** A category chosen from a select: the bot's own "which category?" prompt, or a menu-style panel. */
export async function handleCategoryPick(interaction: StringSelectMenuInteraction, noteId: string | null): Promise<void> {
  await handleCreate(interaction, interaction.values[0] ?? null, noteId);

  // A menu on the panel keeps showing this member's pick. Sending the same
  // components again clears it, so the next ticket starts from the placeholder.
  if (interaction.inGuild() && !interaction.message.flags.has(MessageFlags.Ephemeral)) {
    const rows = interaction.message.components.map((row) => row.toJSON());
    await interaction.message.edit({ components: rows }).catch(() => {});
  }
}

/** Reads a submitted modal by field id. A field the modal never had reads as null. */
function modalReader(interaction: ModalSubmitInteraction): FormReader {
  const has = (id: string) => interaction.fields.fields.has(id);
  return {
    text: (id) => (has(id) ? interaction.fields.getTextInputValue(id) : null),
    select: (id) => (has(id) ? (interaction.fields.getStringSelectValues(id)[0] ?? "") : null),
    files: (id) =>
      has(id)
        ? [...(interaction.fields.getUploadedFiles(id)?.values() ?? [])].map((file) => ({
            name: file.name,
            url: file.url,
            size: file.size,
            contentType: file.contentType,
          }))
        : null,
  };
}

/**
 * A form opened before forms were configurable asks under fixed ids instead of
 * field ids. It is read by kind, so a member mid-form during that deploy still
 * gets their ticket.
 */
function legacyReader(interaction: ModalSubmitInteraction, config: TicketConfig, category: TicketCategory): FormReader {
  const byId = new Map(categoryFields(config, category).map((field) => [field.id, field.kind]));
  const legacyId = (id: string) => {
    const kind = byId.get(id);
    return kind === "subject" || kind === "description" || kind === "product" ? FIELD_IDS[kind] : null;
  };
  const has = (id: string | null): id is string => id !== null && interaction.fields.fields.has(id);
  return {
    text: (id) => (has(legacyId(id)) ? interaction.fields.getTextInputValue(legacyId(id)!) : null),
    select: (id) => (has(legacyId(id)) ? (interaction.fields.getStringSelectValues(legacyId(id)!)[0] ?? "") : null),
    // Those forms predate uploads.
    files: () => null,
  };
}

export async function handleModalSubmit(
  interaction: ModalSubmitInteraction,
  slug: string | null,
  noteId: string | null,
): Promise<void> {
  const context = await resolveContext(interaction, noteId);
  if (typeof context === "string") {
    await answer(interaction, context);
    return;
  }
  const { config } = context;
  if (!ticketsReady(config.settings)) {
    await answer(interaction, NOT_SET_UP);
    return;
  }

  // A bare submit id is a form from before the category moved out of the modal.
  const isLegacy = slug === null;
  const pickedSlug =
    slug ??
    (interaction.fields.fields.has(FIELD_IDS.category)
      ? interaction.fields.getStringSelectValues(FIELD_IDS.category)[0]
      : null);
  const category = activeCategories(config).find((c) => c.slug === pickedSlug);
  if (!category) {
    await answer(interaction, CATEGORY_GONE);
    return;
  }

  const form = readTicketForm(
    category,
    categoryFields(config, category),
    activeProducts(config),
    isLegacy ? legacyReader(interaction, config, category) : modalReader(interaction),
  );
  if (form === "stale") {
    await answer(interaction, FORM_CHANGED);
    return;
  }

  // Defer ephemerally: channel creation + DB writes can take a moment.
  await defer(interaction);
  await openTicket(interaction, context, category, form);
}

/** Creates the channel, the ticket row and the opening message. The interaction is already deferred. */
async function openTicket(
  interaction: OpenInteraction | ModalSubmitInteraction,
  context: OpenContext,
  category: TicketCategory,
  form: TicketFormResult,
): Promise<void> {
  const { config, opener } = context;
  const { settings } = config;
  // Where the channel goes: the category's own Discord category, else the server-wide one.
  const parent = category.discord_category_id ?? settings?.category_id;
  if (!ticketsReady(settings) || !parent) {
    await finish(interaction, NOT_SET_UP);
    return;
  }

  // Again, now that it counts: the form can sit open for minutes, and a
  // double-click submits twice. The second submit waits here for the first.
  const refusal = await serialised(opener.id, async () => {
    const reason = await whyNot(context, category);
    if (!reason) reserved.add(opener.id);
    return reason;
  });
  if (refusal) {
    await finish(interaction, refusal);
    return;
  }

  try {
    await createTicketChannel(interaction, context, category, form, parent);
  } finally {
    reserved.delete(opener.id);
  }
}

// One open attempt per opener at a time. `reserved` covers the gap between
// passing the checks and the ticket row existing, which is what the next
// attempt's count would otherwise miss.
const queues = new Map<string, Promise<unknown>>();
const reserved = new Set<string>();

async function serialised<T>(userId: string, task: () => Promise<T>): Promise<T | string> {
  if (reserved.has(userId)) return "Your ticket is being opened. Give it a second.";
  const previous = queues.get(userId) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(task);
  queues.set(userId, run);
  try {
    return await run;
  } finally {
    if (queues.get(userId) === run) queues.delete(userId);
  }
}

async function createTicketChannel(
  interaction: OpenInteraction | ModalSubmitInteraction,
  context: OpenContext,
  category: TicketCategory,
  form: TicketFormResult,
  parent: string,
): Promise<void> {
  const { guild, config, member, opener, note, noteId } = context;
  const forSomeoneElse = opener.id !== member.id;
  // Used up now: the ticket is being made, whatever happens next.
  if (noteId) dropPendingOpen(guild.id, member.id, noteId);

  const { data: integration } = await getDiscordIntegrationByDiscordUserId(supabase, opener.id);
  const openerUserId = integration?.user_id ?? null;
  const openerProfile = openerUserId ? await getTicketOpenerProfile(supabase, openerUserId) : null;
  const ticketNumber = await nextTicketNumber(supabase, guild.id);

  const channel = await guild.channels.create({
    name: renderChannelName(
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
      categorySlug: ticket.category,
    });

    const { leading, message: intro } = buildTicketIntroMessage(ticket, config, openerProfile, {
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
    skippedFiles = await postWithUploads(channel, { ...intro, content: lines.join("\n").slice(0, 2000) }, form.files, {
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
        closedByName: guild.client.user.username,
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
