import type { Guild } from "discord.js";
import { supabase } from "@repo/supabase";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { panelLocation, postTicketPanel, saveTicketSettings } from "@/lib/tickets";

/** Posts the ticket panel in the channel picked in /setup, and switches tickets on when the steps before it are filled in. */
export async function postPanelIn(guild: Guild, channelId: string): Promise<void> {
  const channel = await guild.channels.fetch(channelId);
  if (!channel?.isTextBased()) return;
  const previous = await getTicketSettings(supabase, guild.id);
  const posted = await postTicketPanel(guild, channel, previous);
  await saveTicketSettings(guild.id, {
    ...panelLocation(channelId, posted),
    enabled: Boolean(previous?.staff_role_id && previous.category_id),
  });
}
