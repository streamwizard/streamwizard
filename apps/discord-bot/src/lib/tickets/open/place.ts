import { ChannelType, PermissionFlagsBits, type Guild } from "discord.js";
import { DISCORD_CATEGORY_CHANNELS } from "@/lib/tickets/access";
import type { TicketCategory } from "@repo/supabase/queries/tickets/config";
import type { DiscordTicketSettings } from "@repo/supabase/queries/tickets/tickets";

type Needed = readonly (readonly [bigint, string])[];

/** What the bot needs to open a ticket, in the words of Discord's settings. */
const TO_OPEN: Needed = [
  [PermissionFlagsBits.ViewChannel, "View Channel"],
  [PermissionFlagsBits.SendMessages, "Send Messages"],
  [PermissionFlagsBits.ReadMessageHistory, "Read Message History"],
  [PermissionFlagsBits.EmbedLinks, "Embed Links"],
  [PermissionFlagsBits.ManageChannels, "Manage Channels"],
];
/** And what it needs for everything after that: adding people, hiding a claimed ticket, files from the form. */
export const TO_RUN_TICKETS: Needed = [...TO_OPEN, [PermissionFlagsBits.ManageRoles, "Manage Roles"], [PermissionFlagsBits.AttachFiles, "Attach Files"]];

export type TicketPlace =
  | { parentId: string }
  | { problem: "no_discord_category" | "discord_category_gone" | "discord_category_full" }
  | { problem: "missing_permission"; missing: string[] };

/** The Discord category a ticket's channel goes in, or what is wrong with it. Asks Discord nothing: the bot knows every channel of a server. */
export function findTicketPlace(
  guild: Guild,
  settings: Pick<DiscordTicketSettings, "category_id">,
  category: Pick<TicketCategory, "discord_category_id">,
  needed: Needed = TO_OPEN,
): TicketPlace {
  const parentId = category.discord_category_id ?? settings.category_id;
  if (!parentId) return { problem: "no_discord_category" };
  const parent = guild.channels.cache.get(parentId);
  if (parent?.type !== ChannelType.GuildCategory) return { problem: "discord_category_gone" };

  // Without its own member the bot can't tell what it may do, which isn't the same as nothing.
  if (!guild.members.me) throw new Error("The bot doesn't know its own roles in this server");
  const permissions = parent.permissionsFor(guild.members.me);
  const missing = needed.filter(([flag]) => !permissions.has(flag)).map(([, name]) => name);
  if (missing.length > 0) return { problem: "missing_permission", missing };

  const channels = guild.channels.cache.filter((channel) => channel.parentId === parentId).size;
  return channels >= DISCORD_CATEGORY_CHANNELS ? { problem: "discord_category_full" } : { parentId };
}
