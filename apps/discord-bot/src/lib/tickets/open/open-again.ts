import { PermissionFlagsBits, type Guild, type GuildMember } from "discord.js";
import { supabase } from "@repo/supabase";
import { listTicketPanels } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { getOpenerTicketStats } from "@repo/supabase/queries/tickets/lifecycle";
import { findMember } from "@/lib/find-member";
import { hasRequiredRoles, isBlocked, secondsToWait } from "@/lib/tickets/access";
import { activeCategories, ticketsReady, type TicketConfig } from "@/lib/tickets/config";
import { findOpeningProblem, isPosted } from "@/modules/ticket-panels/check-tickets";
import { categoriesOnPanel } from "@/modules/ticket-panels/panel-content";
import { getServerAccess, mayStart } from "@/modules/servers/access";

/** What it takes to see a message from before. */
const TO_SEE_A_PANEL = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;

/** False when they surely can't. The bot doesn't know that of a channel it can't see itself. */
function maySee(channelId: string, member: GuildMember): boolean {
  const channel = member.guild.channels.cache.get(channelId);
  return !channel || channel.permissionsFor(member).has(TO_SEE_A_PANEL);
}

/**
 * Whether somebody can open another ticket in a streamer's server: there is a
 * panel where they can see it, with something on it for them that they don't
 * have to wait for. What may be over any moment doesn't count: a limit, a
 * time-out, or a Discord category that is full. Throws when Discord or the
 * database doesn't say.
 */
export async function canOpenAnother(guild: Guild, config: TicketConfig, discordUserId: string): Promise<boolean> {
  const { settings } = config;
  if (!ticketsReady(settings) || !mayStart(await getServerAccess(guild.id), "tickets")) return false;
  const member = await findMember(guild, discordUserId);
  if (!member) return false;

  const roleIds = [...member.roles.cache.keys()];
  if (isBlocked(roleIds, settings)) return false;
  const stats = await getOpenerTicketStats(supabase, guild.id, discordUserId);
  const works = await Promise.all(
    activeCategories(config).map(async (category) => {
      if (!hasRequiredRoles(roleIds, category) || secondsToWait(category, stats) > 0) return false;
      const problem = await findOpeningProblem(guild, settings, category);
      return problem === null || problem === "discord_category_full";
    }),
  );
  const forThem = activeCategories(config).filter((_, index) => works[index]);

  for (const panel of await listTicketPanels(supabase, guild.id)) {
    if (panel.channel_id === null || categoriesOnPanel(panel, forThem).length === 0 || !maySee(panel.channel_id, member)) continue;
    if (await isPosted(guild, panel.channel_id, panel.message_ids)) return true;
  }
  return false;
}
