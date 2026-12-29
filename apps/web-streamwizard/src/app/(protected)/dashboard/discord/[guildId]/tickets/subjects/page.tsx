import type { Metadata } from "next";
import { Subjects } from "@/components/discord/tickets/ticket-lists";
import { TicketsPartPage } from "@/components/discord/tickets/tickets-part-page";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { requireTickets } from "@/server/discord/tickets/set-up";

export const metadata: Metadata = { title: "Discord ticket subjects" };

export default async function TicketSubjectsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const guildId = access.server.guild_id;
  const tickets = await requireTickets(guildId);
  const {
    subjects,
    forms: { settings, closing },
  } = tickets;

  return (
    <TicketsPartPage access={access} tickets={tickets}>
      <Subjects
        guildId={guildId}
        subjects={subjects}
        team={{ staffRoleId: settings.staffRoleId, blockedRoleIds: settings.blockedRoleIds, sendCopy: closing.sendCopy }}
      />
    </TicketsPartPage>
  );
}
