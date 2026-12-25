import { MessageFlags, type AnySelectMenuInteraction, type ButtonInteraction, type StringSelectMenuInteraction } from "discord.js";
import { supabase } from "@repo/supabase";
import { getTicketPanel } from "@repo/supabase/queries/discord/servers/ticket-panels";
import type { TicketCategory } from "@repo/supabase/queries/tickets/config";
import { guarded } from "@/lib/tickets/guarded";
import { handleCategoryPick, handleCreate } from "@/lib/tickets/open/open";
import { categoriesOnPanel } from "@/modules/ticket-panels/panel-content";
import { panelControlIds, parsePanelControlId } from "@/modules/ticket-panels/panel-ids";

const PANEL_GONE = "This panel isn't in use any more. Ask the team of this server where to open a ticket now.";

/**
 * A button or menu under a ticket panel, and the question which category it is
 * that a panel with one button asks. It opens a ticket like lib/tickets/open
 * always does, with only the categories the panel offers now: one that was
 * posted before a change never offers more than the saved panel.
 */
export async function handlePanelControl(interaction: ButtonInteraction | AnySelectMenuInteraction): Promise<void> {
  if (interaction.isButton() || interaction.isStringSelectMenu()) await guarded(interaction, () => openFromPanel(interaction));
}

async function openFromPanel(interaction: ButtonInteraction | StringSelectMenuInteraction): Promise<void> {
  const control = parsePanelControlId(interaction.customId);
  if (!control || !interaction.inCachedGuild()) return;

  const panel = await getTicketPanel(supabase, interaction.guildId, control.panelId);
  if (!panel) {
    await interaction.reply({ content: PANEL_GONE, flags: MessageFlags.Ephemeral });
    return;
  }

  const from = {
    offers: (categories: TicketCategory[]) => categoriesOnPanel(panel, categories),
    menuId: panelControlIds(panel.id).menu,
  };
  if (interaction.isButton()) await handleCreate(interaction, control.slug, null, from);
  else await handleCategoryPick(interaction, null, from);
}
