import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { GivenRolesProvider } from "@/components/discord/parts/given-roles";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { TicketSetUp } from "@/components/discord/tickets/ticket-set-up";
import { discordServerPath } from "@/lib/discord/pages";
import { loadGivenRoleIds } from "@/server/discord/servers/given-roles";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";
import { loadTicketsPage } from "@/server/discord/tickets/page-data";
import { formsOf } from "@/server/discord/tickets/set-up";

export const metadata: Metadata = { title: "Set up Discord tickets" };

/** The first set-up. After that every part has its own page. */
export default async function TicketSetUpPage({ params }: { params: Promise<{ guildId: string }> }) {
  const { server, settings } = await requireDiscordServer((await params).guildId);
  const guildId = server.guild_id;
  const tickets = await loadTicketsPage(guildId);
  if (formsOf(tickets)) redirect(discordServerPath(guildId, "tickets/panels"));

  return (
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <GivenRolesProvider given={loadGivenRoleIds(settings)}>
        <TicketSetUp guildId={guildId} started={tickets.started} />
      </GivenRolesProvider>
    </ServerOptionsProvider>
  );
}
