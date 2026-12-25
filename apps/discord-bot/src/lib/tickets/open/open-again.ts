import type { Guild } from "discord.js";
import { supabase } from "@repo/supabase";
import { listTicketPanels } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { findMember } from "@/lib/find-member";
import { hasRequiredRoles, isBlocked } from "@/lib/tickets/access";
import { activeCategories, ticketsReady, type TicketConfig } from "@/lib/tickets/config";
import { findOpeningProblem, isPosted } from "@/modules/ticket-panels/check-tickets";
import { categoriesOnPanel } from "@/modules/ticket-panels/panel-content";
import { getServerAccess, mayStart } from "@/modules/servers/access";

/**
 * Whether somebody can open another ticket in a streamer's server: there is a
 * panel in Discord with something on it for them. What passes by itself doesn't
 * count: a limit, a time-out, or a Discord category that is full. Throws when
 * Discord or the database doesn't say.
 */
export async function canOpenAnother(guild: Guild, config: TicketConfig, discordUserId: string): Promise<boolean> {
  const { settings } = config;
  if (!ticketsReady(settings) || !mayStart(await getServerAccess(guild.id), "tickets")) return false;
  const member = await findMember(guild, discordUserId);
  if (!member) return false;

  const roleIds = [...member.roles.cache.keys()];
  if (isBlocked(roleIds, settings)) return false;
  const works = await Promise.all(
    activeCategories(config).map(async (category) => {
      if (!hasRequiredRoles(roleIds, category)) return false;
      const problem = await findOpeningProblem(guild, settings, category);
      return problem === null || problem === "discord_category_full";
    }),
  );
  const forThem = activeCategories(config).filter((_, index) => works[index]);

  for (const panel of await listTicketPanels(supabase, guild.id)) {
    if (panel.channel_id === null || categoriesOnPanel(panel, forThem).length === 0) continue;
    if (await isPosted(guild, panel.channel_id, panel.message_ids)) return true;
  }
  return false;
}
