import { ticketPanelSchema, type TicketPanel } from "@repo/discord-message";
import type { DiscordTicketPanel } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { isActiveCategory, type TicketCategory } from "@repo/supabase/queries/tickets/config";

/**
 * The saved design, or null when it can't be read. Never parseTicketPanel():
 * that one falls back to StreamWizard's own panel.
 */
export function readPanelDesign(panel: Pick<DiscordTicketPanel, "panel">): TicketPanel | null {
  const parsed = ticketPanelSchema.safeParse(panel.panel);
  return parsed.success ? parsed.data : null;
}

/**
 * The categories somebody can pick on this panel now, in the order of the
 * server's list. A category that was deleted, archived or switched off since
 * the panel was saved isn't one of them.
 */
export const categoriesOnPanel = (panel: Pick<DiscordTicketPanel, "category_ids">, categories: readonly TicketCategory[]): TicketCategory[] =>
  categories.filter((category) => isActiveCategory(category) && panel.category_ids.includes(category.id));
