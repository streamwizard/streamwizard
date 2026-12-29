import type { ReactNode } from "react";
import { GivenRolesProvider } from "@/components/discord/parts/given-roles";
import { PartPage } from "@/components/discord/parts/part-page";
import { loadGivenRoleIds } from "@/server/discord/servers/given-roles";
import type { ActiveServer } from "@/server/discord/servers/page";
import type { TicketsPageData } from "@/server/discord/tickets/page-data";
import { loadRoleFacts } from "@/server/discord/tickets/role-facts";
import { RoleFactsProvider } from "./role-warnings";
import { TicketsHead } from "./tickets-head";

interface TicketsPartPageProps {
  access: ActiveServer;
  tickets: TicketsPageData;
  children: ReactNode;
}

/** Around the page of one part of tickets: the switch of all of them on top, and what their forms need to warn about roles. */
export function TicketsPartPage({ access, tickets: { enabled, openTickets, problems, missesPermission }, children }: TicketsPartPageProps) {
  const guildId = access.server.guild_id;
  return (
    <PartPage access={access}>
      {/* A new key when it was switched elsewhere: the switch keeps its own state. */}
      <TicketsHead key={String(enabled)} guildId={guildId} enabled={enabled} openTickets={openTickets} problems={problems} missesPermission={missesPermission} />
      <GivenRolesProvider given={loadGivenRoleIds(access.settings)}>
        <RoleFactsProvider facts={loadRoleFacts(guildId)}>{children}</RoleFactsProvider>
      </GivenRolesProvider>
    </PartPage>
  );
}
