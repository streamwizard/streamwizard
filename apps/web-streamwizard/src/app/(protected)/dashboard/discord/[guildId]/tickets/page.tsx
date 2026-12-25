import type { Metadata } from "next";
import { GivenRolesProvider } from "@/components/discord/parts/given-roles";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { MoreSettings } from "@/components/discord/tickets/more-settings";
import { RoleFactsProvider } from "@/components/discord/tickets/role-warnings";
import { Panels, Subjects } from "@/components/discord/tickets/ticket-lists";
import { TicketSetUp } from "@/components/discord/tickets/ticket-set-up";
import { TicketSettingsForm } from "@/components/discord/tickets/ticket-settings-form";
import { TicketsHead } from "@/components/discord/tickets/tickets-head";
import { loadGivenRoleIds } from "@/server/discord/servers/given-roles";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";
import { loadTicketsPage } from "@/server/discord/tickets/page-data";
import { loadRoleFacts } from "@/server/discord/tickets/role-facts";

export const metadata: Metadata = { title: "Discord tickets" };

export default async function TicketsPage({ params }: { params: Promise<{ guildId: string }> }) {
  const { server, settings, limits } = await requireDiscordServer((await params).guildId);
  const guildId = server.guild_id;
  const tickets = await loadTicketsPage(guildId);
  const forms = tickets.enabled || tickets.panels.length > 0 ? tickets.forms : null;

  return (
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <GivenRolesProvider given={loadGivenRoleIds(settings)}>
        {forms ? (
          <RoleFactsProvider facts={loadRoleFacts(guildId)}>
            <div className="space-y-8">
              <TicketsHead
                // A new key when it was switched elsewhere: the switch keeps its own state.
                key={String(tickets.enabled)}
                guildId={guildId}
                enabled={tickets.enabled}
                openTickets={tickets.openTickets}
                problems={tickets.problems}
                missesPermission={tickets.missesPermission}
              />
              <Panels guildId={guildId} panels={tickets.panels} subjects={tickets.subjects} usage={{ used: tickets.panels.length, allowed: limits.max_ticket_panels }} />
              <Subjects
                guildId={guildId}
                subjects={tickets.subjects}
                team={{ staffRoleId: forms.settings.staffRoleId, blockedRoleIds: forms.settings.blockedRoleIds, sendCopy: forms.closing.sendCopy }}
              />
              <section className="space-y-3">
                <h2 className="font-medium">Settings</h2>
                <TicketSettingsForm guildId={guildId} saved={forms.settings} />
                <MoreSettings guildId={guildId} closing={forms.closing} hours={forms.hours} />
              </section>
            </div>
          </RoleFactsProvider>
        ) : (
          <TicketSetUp guildId={guildId} started={tickets.started} />
        )}
      </GivenRolesProvider>
    </ServerOptionsProvider>
  );
}
