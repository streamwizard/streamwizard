import type { Metadata } from "next";
import { Panels } from "@/components/discord/tickets/ticket-lists";
import { TicketsPartPage } from "@/components/discord/tickets/tickets-part-page";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { requireTickets } from "@/server/discord/tickets/set-up";

export const metadata: Metadata = { title: "Discord ticket panels" };

export default async function TicketPanelsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const guildId = access.server.guild_id;
  const tickets = await requireTickets(guildId);
  const { panels, subjects } = tickets;

  return (
    <TicketsPartPage access={access} tickets={tickets}>
      <Panels guildId={guildId} panels={panels} subjects={subjects} usage={{ used: panels.length, allowed: access.limits.max_ticket_panels }} />
    </TicketsPartPage>
  );
}
