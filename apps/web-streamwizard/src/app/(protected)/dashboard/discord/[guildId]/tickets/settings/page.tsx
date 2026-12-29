import type { Metadata } from "next";
import { MoreSettings } from "@/components/discord/tickets/more-settings";
import { TicketSettingsForm } from "@/components/discord/tickets/ticket-settings-form";
import { TicketsPartPage } from "@/components/discord/tickets/tickets-part-page";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { requireTickets } from "@/server/discord/tickets/set-up";

export const metadata: Metadata = { title: "Discord ticket settings" };

export default async function TicketSettingsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const guildId = access.server.guild_id;
  const tickets = await requireTickets(guildId);
  const { forms } = tickets;

  return (
    <TicketsPartPage access={access} tickets={tickets}>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Settings</h2>
        <TicketSettingsForm guildId={guildId} saved={forms.settings} />
        <MoreSettings guildId={guildId} closing={forms.closing} hours={forms.hours} />
      </section>
    </TicketsPartPage>
  );
}
