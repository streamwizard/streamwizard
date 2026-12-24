import { ChannelType, ComponentType, InteractionType, PermissionFlagsBits } from "discord.js";
import type { APIActionRowComponent, APIButtonComponent, Client } from "discord.js";
import { SERVER_TICKET_PANEL } from "@repo/supabase/queries/tickets/server-defaults";
import * as bot from "@/test/fake-bot";
import { rowsOf, type Row } from "@/test/fake-database";
import { postsIn, refusal, resetMessages, type FakePost } from "@/test/fake-messages";
import { fillServer, linkServer } from "@/test/fill-server";

// Only for tests of ticket panels: streamers' servers with tickets switched on,
// on top of fake-bot.ts and fake-messages.ts.

const ASKED_FOR =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.AttachFiles |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageChannels;

/** Discord also says whether one message is still there. */
function answerOneMessage(method: string, path: string): Response | null {
  const [, channelId = "", messageId] = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(path) ?? [];
  if (method !== "GET" || !messageId) return null;
  if (!postsIn(channelId).some(({ id }) => id === messageId)) return refusal(404, 10008);
  return Response.json(bot.messagePayload(null, "", { id: messageId, channel_id: channelId }));
}

/** The bot, without discord.js's own limit of 50 requests a second: work that waits for it runs on into the next test. */
export async function startPanelBot(): Promise<Client<true>> {
  const client = await bot.startBot();
  Object.assign(client.rest.options, { globalRequestsPerSecond: Infinity });
  Object.assign(client.rest, { globalRemaining: Infinity });
  return client;
}

export function resetPanelTest(): void {
  bot.resetBot();
  resetMessages();
  const usual = bot.discordAnswers.with;
  bot.discordAnswers.with = (method, path) => answerOneMessage(method, path) ?? usual?.(method, path) ?? null;
}

/** The bot is added to a streamer's server, and gets everything it asks for. */
export function joinStreamerServer(guildId: string): void {
  bot.makeServer(guildId).roles.set(bot.idsIn(guildId).botRole, ASKED_FOR);
  fillServer(guildId);
  linkServer(guildId);
  bot.gateway("GUILD_CREATE", bot.serverPayload(guildId));
}

/** Somebody takes these permissions off the bot. */
export const takeFromBot = (guildId: string, permissions: bigint): void =>
  bot.gateway("GUILD_ROLE_UPDATE", { guild_id: guildId, role: bot.rolePayload(bot.idsIn(guildId).botRole, ASKED_FOR & ~permissions) });

export const panelIdIn = (guildId: string): string => `0b6f7b0e-6a2e-4a53-9d0e-0000000000${guildId.slice(-2)}`;
export const categoryIdIn = (guildId: string, slug: "bug" | "question"): string => `category-${guildId}-${slug}`;

/** A saved panel that isn't in Discord yet. It offers both categories of the server. */
export function addPanel(guildId: string, patch: Row = {}): Row {
  const row: Row = {
    id: panelIdIn(guildId),
    guild_id: guildId,
    name: "Help",
    panel: SERVER_TICKET_PANEL,
    category_ids: [categoryIdIn(guildId, "bug"), categoryIdIn(guildId, "question")],
    channel_id: null,
    message_ids: [],
    position: 0,
    ...patch,
  };
  rowsOf("discord_ticket_panels").push(row);
  return row;
}

const TICKET_DEFAULTS: Row = { status: "open", priority: null, claimed_by_discord_user_id: null, claimed_by_name: null, feedback_rating: null, transcript_purged_at: null, closed_at: null };

/** Nobody has a ticket yet. A new one gets what the database fills in by itself. */
export function emptyTickets(): void {
  const rows = rowsOf("discord_tickets");
  rows.length = 0;
  rows.push = (...added) => added.reduce((_count, row) => (rows[rows.length] = Object.assign(row, { ...TICKET_DEFAULTS, ...row }), rows.length), rows.length);
}

type PanelBody = FakePost["body"] & { components?: APIActionRowComponent<APIButtonComponent>[] };
/** The ids of the buttons under a message, or of its menu. */
export const controls = (post: FakePost | undefined): string[] =>
  ((post?.body as PanelBody | undefined)?.components ?? []).flatMap((row) => row.components.map((control) => ("custom_id" in control ? control.custom_id : "")));

/** What is wrong with tickets in a server, as the dashboard reads it. */
export const problemsIn = (guildId: string): string[] =>
  rowsOf("discord_server_problems")
    .filter((row) => row.guild_id === guildId && row.feature === "tickets")
    .map((row) => (row.subject_id ? `${row.code} ${row.subject_id}` : String(row.code)));

interface Pressed {
  /** Who uses it. Left out: an ordinary member. */
  userId?: string;
  /** Left out: the general channel, where the panel is. */
  channelId?: string;
  /** What was picked in a menu. Left out: it is a button. */
  picked?: string;
}

let nextPress = 0;

/** Somebody uses a button or a menu under a message of the bot. */
export function press(guildId: string, customId: string, { userId = bot.MEMBER_ID, channelId = bot.idsIn(guildId).general, picked }: Pressed = {}): void {
  bot.gateway("INTERACTION_CREATE", {
    id: `6400000000000000${10 + nextPress++}`,
    application_id: bot.BOT_ID,
    type: InteractionType.MessageComponent,
    token: "interaction-token",
    version: 1,
    locale: "en-US",
    app_permissions: "0",
    entitlements: [],
    authorizing_integration_owners: {},
    attachment_size_limit: 1,
    guild_id: guildId,
    guild_locale: "en-US",
    channel_id: channelId,
    channel: { id: channelId, type: ChannelType.GuildText },
    member: { ...bot.memberPayload(guildId, userId), permissions: "0" },
    message: bot.messagePayload(guildId, "", { channel_id: channelId }),
    data: picked === undefined ? { custom_id: customId, component_type: ComponentType.Button } : { custom_id: customId, component_type: ComponentType.StringSelect, values: [picked] },
  });
}
