import { ActionRowBuilder, MessageFlags, StringSelectMenuBuilder } from "discord.js";
import type { ButtonInteraction, Client, Guild, GuildMember, ModalSubmitInteraction, StringSelectMenuInteraction, User } from "discord.js";
import { supabase } from "@repo/supabase";
import type { TicketCategory } from "@repo/supabase/queries/tickets/config";
import { getOpenerTicketStats } from "@repo/supabase/queries/tickets/lifecycle";
import { countOpenTickets } from "@repo/supabase/queries/tickets/tickets";
import { expireReply } from "@/lib/ephemeral";
import { whyCannotOpen } from "@/lib/tickets/access";
import {
  activeCategories,
  activeProducts,
  categoryFields,
  getTicketConfig,
  ticketsReady,
  type TicketConfig,
} from "@/lib/tickets/config";
import { FIELD_IDS, TICKET_IDS, ticketId } from "@/lib/tickets/ids";
import { createTicketChannel } from "@/lib/tickets/open/create-channel";
import { buildTicketModal, readTicketForm, type TicketFormResult } from "@/lib/tickets/open/form";
import { getPendingOpen, isForMember, type PendingOpen } from "@/lib/tickets/open/pending";
import { answer, defer, finish, type AnyOpenInteraction, type OpenInteraction } from "@/lib/tickets/open/replies";
import { legacyReader, modalReader } from "@/lib/tickets/open/submitted-form";
import { isOwnServer, mayStart, readServerAccess } from "@/modules/servers/access";
import { findOpeningProblem } from "@/modules/ticket-panels/check-tickets";

const NOT_OPEN = "Ticketing isn't set up in this server yet.";
const NOT_FROM_DM = "Tickets can't be opened from a DM here. Head to the server and use the ticket panel.";
const NOTE_GONE = "That form expired. Run Create ticket for user again.";
const COULD_NOT_ASK = "Something went wrong, so no ticket was opened. Try again in a moment.";
const MEMBER_NOT_FOUND = "Couldn't find that member in the server, so no ticket was opened.";

/** StreamWizard's own panel has a button called Create Ticket. What a streamer's says is up to them. */
const OWN_WORDS = {
  categoryGone: "That ticket category isn't available anymore. Hit Create Ticket again to pick another.",
  formChanged: "The ticket form changed while you had it open. Hit Create Ticket again, it only takes a moment.",
};
const SERVER_WORDS: typeof OWN_WORDS = {
  categoryGone: "You can't open that kind of ticket here any more. Pick another one.",
  formChanged: "The ticket form changed while you had it open. Open it again, it only takes a moment.",
};
const wordsOf = ({ isOwn }: Pick<OpenContext, "isOwn">) => (isOwn ? OWN_WORDS : SERVER_WORDS);

/**
 * Who is opening a ticket, and for whom. Resolved once per interaction, so
 * the rest of the flow never asks whether it came from a server or a DM.
 */
export interface OpenContext {
  guild: Guild;
  /** StreamWizard's own server. In a streamer's server nothing says a word about StreamWizard. */
  isOwn: boolean;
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
 * The server a DM can open tickets in: StreamWizard's own, when it turned DM
 * tickets on and has this person as a member. Null otherwise.
 */
export async function findDmTicketGuild(client: Client<true>, user: User): Promise<{ guild: Guild; member: GuildMember; config: TicketConfig } | null> {
  for (const guild of client.guilds.cache.values()) {
    if (!(await isOwnServer(guild.id))) continue;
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
  let isOwn = true;
  if (interaction.inCachedGuild()) {
    guild = interaction.guild;
    member = interaction.member;
    const access = await readServerAccess(guild.id);
    if (!access) return COULD_NOT_ASK;
    isOwn = access.kind === "own";
    if (!mayStart(access, "tickets")) return NOT_OPEN;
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
  return { guild, isOwn, config, member, opener, noteId, note };
}

/** A panel in a streamer's server: it offers some of the server's categories. */
export interface OfferingPanel {
  offers(categories: TicketCategory[]): TicketCategory[];
  /** The id for the question which category it is, so the answer comes back to this panel. */
  menuId: string;
}

function buildCategoryPicker(categories: TicketCategory[], customId: string) {
  const select = new StringSelectMenuBuilder()
    .setCustomId(customId)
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
 * what a right-click menu kept for this ticket (open/pending.ts). Without a
 * `panel` every category of the server counts.
 */
export async function handleCreate(
  interaction: OpenInteraction,
  slug: string | null,
  noteId: string | null = null,
  panel: OfferingPanel | null = null,
): Promise<void> {
  const context = await resolveContext(interaction, noteId);
  if (typeof context === "string") {
    await answer(interaction, context);
    return;
  }
  const { config } = context;
  const categories = panel ? panel.offers(config.categories) : activeCategories(config);
  if (!ticketsReady(config.settings) || categories.length === 0) {
    await answer(interaction, NOT_OPEN);
    return;
  }

  if (slug === null && categories.length > 1) {
    await interaction.reply(buildCategoryPicker(categories, panel?.menuId ?? ticketId(TICKET_IDS.pickCategory, noteId)));
    expireReply(interaction);
    return;
  }

  const category = slug === null ? categories[0] : categories.find((c) => c.slug === slug);
  if (!category) {
    await answer(interaction, wordsOf(context).categoryGone);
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
async function whyNot(context: OpenContext, category: TicketCategory): Promise<string | null> {
  const { guild, config, opener, isOwn } = context;
  if (!config.settings) return NOT_OPEN;
  if (!isOwn) {
    const problem = await findOpeningProblem(guild, config.settings, category);
    if (problem === "discord_category_full") return `${category.name} tickets are full right now. Try again later.`;
    if (problem) return "The bot can't open a ticket here right now. Tell the team of this server that the ticket settings need a look.";
  }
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
export async function handleCategoryPick(
  interaction: StringSelectMenuInteraction,
  noteId: string | null,
  panel: OfferingPanel | null = null,
): Promise<void> {
  await handleCreate(interaction, interaction.values[0] ?? null, noteId, panel);

  // A menu on the panel keeps showing this member's pick. Sending the same
  // components again clears it, so the next ticket starts from the placeholder.
  if (interaction.inGuild() && !interaction.message.flags.has(MessageFlags.Ephemeral)) {
    const rows = interaction.message.components.map((row) => row.toJSON());
    await interaction.message.edit({ components: rows }).catch(() => {});
  }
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
    await answer(interaction, NOT_OPEN);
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
    await answer(interaction, wordsOf(context).categoryGone);
    return;
  }

  const form = readTicketForm(
    category,
    categoryFields(config, category),
    activeProducts(config),
    isLegacy ? legacyReader(interaction, config, category) : modalReader(interaction),
  );
  if (form === "stale") {
    await answer(interaction, wordsOf(context).formChanged);
    return;
  }

  // Defer ephemerally: channel creation + DB writes can take a moment.
  await defer(interaction);
  await openTicket(interaction, context, category, form);
}

/** Creates the channel, the ticket row and the opening message. The interaction is already deferred. */
async function openTicket(
  interaction: AnyOpenInteraction,
  context: OpenContext,
  category: TicketCategory,
  form: TicketFormResult,
): Promise<void> {
  const { guild, config, opener } = context;
  const { settings } = config;
  // Where the channel goes: the category's own Discord category, else the server-wide one.
  const parent = category.discord_category_id ?? settings?.category_id;
  if (!ticketsReady(settings) || !parent) {
    await finish(interaction, NOT_OPEN);
    return;
  }

  // Again, now that it counts: the form can sit open for minutes, and a
  // double-click submits twice. The second submit waits here for the first.
  const attempt = `${guild.id}:${opener.id}`;
  const refusal = await inTurn(attempt, async () => {
    // Asked when it is this attempt's turn: the one before it may have just got through.
    if (reserved.has(attempt)) return "Your ticket is being opened. Give it a second.";
    const reason = await whyNot(context, category);
    if (!reason) reserved.add(attempt);
    return reason;
  });
  if (refusal) {
    await finish(interaction, refusal);
    return;
  }

  const create = () => createTicketChannel(interaction, context, category, form, parent);
  try {
    if (category.total_limit === null) {
      await create();
      return;
    }
    // A limit for everybody together: one at a time, and each counts the ticket of the one before.
    await inTurn(`${guild.id}/${category.slug}`, async () => {
      const full = await whyNot(context, category);
      await (full ? finish(interaction, full) : create());
    });
  } finally {
    reserved.delete(attempt);
  }
}

// One open attempt per opener at a time, in each server. `reserved` covers the
// gap between passing the checks and the ticket row existing, which is what the
// next attempt's count would otherwise miss.
const queues = new Map<string, Promise<unknown>>();
const reserved = new Set<string>();

/** Runs `task` after every earlier one with the same key. */
async function inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(task);
  queues.set(key, run);
  try {
    return await run;
  } finally {
    if (queues.get(key) === run) queues.delete(key);
  }
}

