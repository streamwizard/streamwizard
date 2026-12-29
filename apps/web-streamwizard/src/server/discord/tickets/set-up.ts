import "server-only";

import { redirect } from "next/navigation";
import { discordServerPath } from "@/lib/discord/pages";
import { loadTicketsPage, type SettingsForms, type TicketsPageData } from "./page-data";

/** The forms of a server that finished its first set-up, or null. */
export const formsOf = ({ enabled, panels, forms }: TicketsPageData): SettingsForms | null => (enabled || panels.length > 0 ? forms : null);

/** For the page of one part of tickets. Before the first set-up there is nothing to change, so it goes to that. */
export async function requireTickets(guildId: string): Promise<TicketsPageData & { forms: SettingsForms }> {
  const tickets = await loadTicketsPage(guildId);
  const forms = formsOf(tickets);
  if (!forms) redirect(discordServerPath(guildId, "tickets"));
  return { ...tickets, forms };
}
